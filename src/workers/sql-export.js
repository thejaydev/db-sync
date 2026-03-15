const path = require('path');
const fs = require('fs-extra');
const nativeFs = require('fs');
const archiver = require('archiver');
const { createSequelizeClient, getTables, getTableSchema, getTableRowCount, getTableRowsBatch } = require('../utils/sqlClient');
const { updateTask } = require('../utils/taskUtils');
const { createLogger } = require('../utils/logger');

const log = createLogger('worker:sql-export');
const BATCH_SIZE = 50;

async function sqlExportWorker(taskId, params) {
  const { dialect, host, port, username, password, database, tables } = params;

  await updateTask(taskId, { status: 'running', startedAt: new Date() });

  let sequelize;
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dbLabel = path.basename(database, path.extname(database));
  const exportDirName = `sql-export-${dbLabel}-${timestamp}`;
  const exportDir = path.join('exports', exportDirName);
  const zipFileName = `${exportDirName}.zip`;
  const zipFilePath = path.join('exports', zipFileName);

  try {
    sequelize = createSequelizeClient({ dialect, host, port: Number(port), username, password, database });
    await sequelize.authenticate();
    log.info(`Connected to ${dialect}/${database}`);

    await fs.ensureDir(exportDir);

    const allTables = await getTables(sequelize);
    const tablesToExport = (tables && tables.length > 0)
      ? tables.filter(t => allTables.includes(t))
      : allTables;

    if (tablesToExport.length === 0) {
      await updateTask(taskId, {
        status: 'failed',
        error: 'No tables found to export',
        completedAt: new Date(),
      });
      return;
    }

    // Pre-fetch row counts and init progress
    const progressTables = [];
    for (const tableName of tablesToExport) {
      const totalRows = await getTableRowCount(sequelize, tableName);
      progressTables.push({ name: tableName, totalRows, processedRows: 0, status: 'pending' });
    }

    await updateTask(taskId, {
      'progress.totalTables': tablesToExport.length,
      'progress.processedTables': 0,
      'progress.tables': progressTables,
    });

    const stats = { tables: {}, totalRows: 0 };

    for (let ti = 0; ti < tablesToExport.length; ti++) {
      const tableName = tablesToExport[ti];
      const rowCount = progressTables[ti].totalRows;

      progressTables[ti].status = 'processing';
      await updateTask(taskId, {
        'progress.currentTable': tableName,
        'progress.tables': progressTables,
      });

      log.info(`Exporting "${tableName}" — ${rowCount} rows`);

      const schema = await getTableSchema(sequelize, tableName);
      const tableFile = path.join(exportDir, `${tableName}.ndjson`);
      const writeStream = nativeFs.createWriteStream(tableFile, { encoding: 'utf8' });

      writeStream.write(JSON.stringify({ _meta: true, table: tableName, schema, rowCount }) + '\n');

      let offset = 0;
      let written = 0;

      while (offset < rowCount) {
        const rows = await getTableRowsBatch(sequelize, tableName, offset, BATCH_SIZE);
        if (rows.length === 0) break;

        for (const row of rows) {
          writeStream.write(JSON.stringify(row) + '\n');
        }

        written += rows.length;
        offset += rows.length;

        progressTables[ti].processedRows = written;
        await updateTask(taskId, { 'progress.tables': progressTables });

        if (!writeStream.write('')) {
          await new Promise(resolve => writeStream.once('drain', resolve));
        }
      }

      await new Promise((resolve, reject) => {
        writeStream.end();
        writeStream.on('finish', resolve);
        writeStream.on('error', reject);
      });

      progressTables[ti].status = 'done';
      progressTables[ti].processedRows = written;
      await updateTask(taskId, {
        'progress.processedTables': ti + 1,
        'progress.tables': progressTables,
      });

      stats.tables[tableName] = written;
      stats.totalRows += written;
      log.info(`Exported "${tableName}" — ${written} rows`);
    }

    await fs.writeJson(path.join(exportDir, 'metadata.json'), {
      type: 'sql-export',
      dialect,
      database,
      exportedAt: new Date().toISOString(),
      tables: tablesToExport,
      stats,
    });

    await createZip(exportDir, zipFilePath);
    await fs.remove(exportDir);

    const fileStats = await fs.stat(zipFilePath);

    await updateTask(taskId, {
      status: 'completed',
      result: {
        filename: zipFileName,
        dialect,
        database,
        tablesExported: tablesToExport.length,
        totalRows: stats.totalRows,
        fileSize: fileStats.size,
        downloadUrl: `/api/sql/export/download/${zipFileName}`,
      },
      'progress.currentTable': null,
      completedAt: new Date(),
    });

    log.info(`Export task ${taskId} completed — ${zipFileName}`);
  } catch (err) {
    log.error(`Export task ${taskId} failed: ${err.message}`);
    await fs.remove(exportDir).catch(() => {});
    await updateTask(taskId, { status: 'failed', error: err.message, completedAt: new Date() });
  } finally {
    if (sequelize) await sequelize.close();
  }
}

function createZip(sourceDir, destPath) {
  return new Promise((resolve, reject) => {
    const output = nativeFs.createWriteStream(destPath);
    const archive = archiver('zip', { zlib: { level: 9 } });
    output.on('close', resolve);
    archive.on('error', reject);
    archive.pipe(output);
    archive.directory(sourceDir, false);
    archive.finalize();
  });
}

module.exports = { sqlExportWorker };
