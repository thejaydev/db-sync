const path = require('path');
const fs = require('fs-extra');
const nativeFs = require('fs');
const readline = require('readline');
const unzipper = require('unzipper');
const { createSequelizeClient, escapeTable } = require('../utils/sqlClient');
const { DataTypes } = require('sequelize');
const { updateTask } = require('../utils/taskUtils');
const { createLogger } = require('../utils/logger');

const log = createLogger('worker:sql-import');
const BATCH_SIZE = 50;

async function sqlImportWorker(taskId, params) {
  const { dialect, host, port, username, password, database, importMode = 'merge', filePath } = params;

  await updateTask(taskId, { status: 'running', startedAt: new Date() });

  const extractDir = path.join('temp', `sql-import-${Date.now()}`);
  let sequelize;

  try {
    await fs.ensureDir(extractDir);
    await fs.createReadStream(filePath)
      .pipe(unzipper.Extract({ path: extractDir }))
      .promise();

    const files = await fs.readdir(extractDir);
    const tableFiles = files.filter(f =>
      f.endsWith('.ndjson') || (f.endsWith('.json') && f !== 'metadata.json')
    );

    if (tableFiles.length === 0) {
      await updateTask(taskId, { status: 'failed', error: 'No table data found in backup', completedAt: new Date() });
      return;
    }

    sequelize = createSequelizeClient({ dialect, host, port: Number(port), username, password, database });
    await sequelize.authenticate();
    log.info(`Connected to ${dialect}/${database}`);

    const progressTables = tableFiles.map(f => ({
      name: path.basename(f, path.extname(f)),
      totalRows: 0,
      processedRows: 0,
      status: 'pending',
    }));

    await updateTask(taskId, {
      'progress.totalTables': tableFiles.length,
      'progress.processedTables': 0,
      'progress.tables': progressTables,
    });

    const results = { tables: {}, totalInserted: 0, totalUpdated: 0, totalSkipped: 0, errors: [] };

    for (let fi = 0; fi < tableFiles.length; fi++) {
      const tableName = progressTables[fi].name;
      const tableFilePath = path.join(extractDir, tableFiles[fi]);

      progressTables[fi].status = 'processing';
      await updateTask(taskId, {
        'progress.currentTable': tableName,
        'progress.tables': progressTables,
      });

      log.info(`Importing "${tableName}" (mode: ${importMode})`);

      try {
        const tableResult = await importTableStream(
          sequelize, tableName, tableFilePath, importMode,
          async (processedRows, totalRows) => {
            progressTables[fi].processedRows = processedRows;
            if (totalRows) progressTables[fi].totalRows = totalRows;
            await updateTask(taskId, { 'progress.tables': progressTables });
          }
        );

        results.tables[tableName] = tableResult;
        results.totalInserted += tableResult.inserted;
        results.totalUpdated  += tableResult.updated;
        results.totalSkipped  += tableResult.skipped;

        progressTables[fi].status = 'done';
        progressTables[fi].processedRows = progressTables[fi].totalRows;
        await updateTask(taskId, {
          'progress.processedTables': fi + 1,
          'progress.tables': progressTables,
        });

        log.info(`Imported "${tableName}" — ${tableResult.inserted} inserted, ${tableResult.updated} updated`);
      } catch (err) {
        log.error(`Failed to import "${tableName}": ${err.message}`);
        results.errors.push({ table: tableName, error: err.message });
        progressTables[fi].status = 'error';
        await updateTask(taskId, { 'progress.tables': progressTables });
      }
    }

    await updateTask(taskId, {
      status: 'completed',
      result: { dialect, database, importMode, results },
      'progress.currentTable': null,
      completedAt: new Date(),
    });

    log.info(`Import task ${taskId} completed`);
  } catch (err) {
    log.error(`Import task ${taskId} failed: ${err.message}`);
    await updateTask(taskId, { status: 'failed', error: err.message, completedAt: new Date() });
  } finally {
    if (sequelize) await sequelize.close();
    await fs.remove(extractDir).catch(() => {});
    await fs.remove(filePath).catch(() => {});
  }
}

async function importTableStream(sequelize, tableName, filePath, importMode, onProgress) {
  const result = { inserted: 0, updated: 0, skipped: 0 };
  const rl = readline.createInterface({
    input: nativeFs.createReadStream(filePath, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });

  let schema = null;
  let pkCol = null;
  let tableReady = false;
  let batch = [];
  let totalRows = 0;

  for await (const line of rl) {
    if (!line.trim()) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }

    if (obj._meta) {
      schema = obj.schema || null;
      totalRows = obj.rowCount || 0;
      pkCol = schema ? Object.keys(schema).find(k => schema[k].primaryKey) : null;
      await ensureTable(sequelize, tableName, schema);
      if (importMode === 'replace') {
        await sequelize.query(`DELETE FROM ${escapeTable(sequelize, tableName)}`);
      }
      tableReady = true;
      continue;
    }

    if (!tableReady) {
      // Legacy JSON format
      if (obj.rows && Array.isArray(obj.rows)) {
        schema = obj.schema || null;
        pkCol = schema ? Object.keys(schema).find(k => schema[k].primaryKey) : null;
        await ensureTable(sequelize, tableName, schema);
        if (importMode === 'replace') {
          await sequelize.query(`DELETE FROM ${escapeTable(sequelize, tableName)}`);
        }
        for (let i = 0; i < obj.rows.length; i += BATCH_SIZE) {
          const r = await flushBatch(sequelize, tableName, obj.rows.slice(i, i + BATCH_SIZE), importMode, pkCol);
          result.inserted += r.inserted;
          result.updated  += r.updated;
          result.skipped  += r.skipped;
          await onProgress(result.inserted + result.updated + result.skipped, obj.rows.length);
        }
      }
      continue;
    }

    batch.push(obj);
    if (batch.length >= BATCH_SIZE) {
      const r = await flushBatch(sequelize, tableName, batch, importMode, pkCol);
      result.inserted += r.inserted;
      result.updated  += r.updated;
      result.skipped  += r.skipped;
      batch = [];
      await onProgress(result.inserted + result.updated + result.skipped, totalRows);
    }
  }

  if (batch.length > 0) {
    const r = await flushBatch(sequelize, tableName, batch, importMode, pkCol);
    result.inserted += r.inserted;
    result.updated  += r.updated;
    result.skipped  += r.skipped;
  }

  return result;
}

async function flushBatch(sequelize, tableName, rows, importMode, pkCol) {
  const r = { inserted: 0, updated: 0, skipped: 0 };
  for (const row of rows) {
    try {
      if (importMode === 'merge' && pkCol && row[pkCol] !== undefined) {
        const [, created] = await sequelize.getQueryInterface().upsert(tableName, row, row, { [pkCol]: row[pkCol] });
        if (created) r.inserted++; else r.updated++;
      } else if (importMode === 'append') {
        await insertIgnore(sequelize, tableName, row);
        r.inserted++;
      } else {
        await sequelize.getQueryInterface().bulkInsert(tableName, [row]);
        r.inserted++;
      }
    } catch (err) {
      r.skipped++;
      log.warn(`Row skipped in "${tableName}": ${err.message}`);
    }
  }
  return r;
}

async function ensureTable(sequelize, tableName, schema) {
  if (!schema) return;
  const qi = sequelize.getQueryInterface();
  const existing = await qi.showAllTables();
  if (existing.includes(tableName)) return;
  await qi.createTable(tableName, buildColumnDefs(schema));
  log.info(`Created table "${tableName}"`);
}

function buildColumnDefs(schema) {
  const cols = {};
  for (const [col, meta] of Object.entries(schema || {})) {
    cols[col] = mapColumnType(meta);
  }
  return cols;
}

function mapColumnType(meta) {
  const t = (meta.type || '').toUpperCase();
  let type;
  if (t.includes('INT')) type = DataTypes.INTEGER;
  else if (t.includes('FLOAT') || t.includes('DOUBLE') || t.includes('REAL') || t.includes('NUMERIC') || t.includes('DECIMAL')) type = DataTypes.FLOAT;
  else if (t.includes('BOOL')) type = DataTypes.BOOLEAN;
  else if (t.includes('DATE') && t.includes('TIME')) type = DataTypes.DATE;
  else if (t.includes('DATE')) type = DataTypes.DATEONLY;
  else if (t.includes('TEXT') || t.includes('CLOB')) type = DataTypes.TEXT;
  else if (t.includes('JSON')) type = DataTypes.JSON;
  else type = DataTypes.STRING;
  return { type, allowNull: meta.allowNull !== false, primaryKey: meta.primaryKey || false, autoIncrement: meta.autoIncrement || false };
}

async function insertIgnore(sequelize, tableName, row) {
  const dialect = sequelize.getDialect();
  const qi = sequelize.getQueryInterface();
  const cols = Object.keys(row).map(c => qi.queryGenerator.quoteIdentifier(c)).join(', ');
  const vals = Object.values(row).map(v => sequelize.escape(v)).join(', ');
  const table = escapeTable(sequelize, tableName);
  let sql;
  if (dialect === 'mysql' || dialect === 'mariadb') sql = `INSERT IGNORE INTO ${table} (${cols}) VALUES (${vals})`;
  else if (dialect === 'postgres') sql = `INSERT INTO ${table} (${cols}) VALUES (${vals}) ON CONFLICT DO NOTHING`;
  else if (dialect === 'sqlite') sql = `INSERT OR IGNORE INTO ${table} (${cols}) VALUES (${vals})`;
  else sql = `INSERT INTO ${table} (${cols}) VALUES (${vals})`;
  await sequelize.query(sql);
}

module.exports = { sqlImportWorker };
