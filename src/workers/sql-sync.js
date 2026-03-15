const { createSequelizeClient, getTables, getTableSchema, getTableRowCount, getTableRowsBatch, escapeTable } = require('../utils/sqlClient');
const { DataTypes } = require('sequelize');
const { updateTask } = require('../utils/taskUtils');
const { createLogger } = require('../utils/logger');

const log = createLogger('worker:sql-sync');
const BATCH_SIZE = 50;

async function sqlSyncWorker(taskId, params) {
  const { source, target, tables, syncMode = 'merge' } = params;

  await updateTask(taskId, { status: 'running', startedAt: new Date() });

  let srcSeq, tgtSeq;

  try {
    srcSeq = createSequelizeClient({ ...source, port: Number(source.port) });
    tgtSeq = createSequelizeClient({ ...target, port: Number(target.port) });

    await srcSeq.authenticate();
    log.info(`Source connected: ${source.dialect}/${source.database}`);
    await tgtSeq.authenticate();
    log.info(`Target connected: ${target.dialect}/${target.database}`);

    const allTables = await getTables(srcSeq);
    const tablesToSync = (tables && tables.length > 0)
      ? tables.filter(t => allTables.includes(t))
      : allTables;

    if (tablesToSync.length === 0) {
      await updateTask(taskId, { status: 'failed', error: 'No tables found to sync', completedAt: new Date() });
      return;
    }

    // Pre-fetch row counts and init progress
    const progressTables = [];
    for (const tableName of tablesToSync) {
      const totalRows = await getTableRowCount(srcSeq, tableName);
      progressTables.push({ name: tableName, totalRows, processedRows: 0, status: 'pending' });
    }

    await updateTask(taskId, {
      'progress.totalTables': tablesToSync.length,
      'progress.processedTables': 0,
      'progress.tables': progressTables,
    });

    const results = { tables: {}, totalRows: 0, errors: [] };

    for (let ti = 0; ti < tablesToSync.length; ti++) {
      const tableName = tablesToSync[ti];
      const rowCount = progressTables[ti].totalRows;

      progressTables[ti].status = 'processing';
      await updateTask(taskId, {
        'progress.currentTable': tableName,
        'progress.tables': progressTables,
      });

      log.info(`Syncing "${tableName}" — ${rowCount} rows (mode: ${syncMode})`);

      try {
        const schema = await getTableSchema(srcSeq, tableName);
        await ensureTargetTable(tgtSeq, tableName, schema);

        if (syncMode === 'replace') {
          await tgtSeq.query(`DELETE FROM ${escapeTable(tgtSeq, tableName)}`);
          log.info(`  Cleared target table "${tableName}"`);
        }

        const pkCol = schema ? Object.keys(schema).find(k => schema[k].primaryKey) : null;
        const tableResult = { inserted: 0, updated: 0, skipped: 0, rowsInSource: rowCount };

        let offset = 0;
        while (offset < rowCount) {
          const rows = await getTableRowsBatch(srcSeq, tableName, offset, BATCH_SIZE);
          if (rows.length === 0) break;

          for (const row of rows) {
            try {
              if (syncMode === 'merge' && pkCol && row[pkCol] !== undefined) {
                const [, created] = await tgtSeq.getQueryInterface().upsert(tableName, row, row, { [pkCol]: row[pkCol] });
                if (created) tableResult.inserted++; else tableResult.updated++;
              } else if (syncMode === 'append') {
                await insertIgnore(tgtSeq, tableName, row);
                tableResult.inserted++;
              } else {
                await tgtSeq.getQueryInterface().bulkInsert(tableName, [row]);
                tableResult.inserted++;
              }
            } catch (err) {
              tableResult.skipped++;
              log.warn(`Row skipped in "${tableName}": ${err.message}`);
            }
          }

          offset += rows.length;
          progressTables[ti].processedRows = offset;
          await updateTask(taskId, { 'progress.tables': progressTables });
        }

        progressTables[ti].status = 'done';
        progressTables[ti].processedRows = rowCount;
        await updateTask(taskId, {
          'progress.processedTables': ti + 1,
          'progress.tables': progressTables,
        });

        results.tables[tableName] = tableResult;
        results.totalRows += rowCount;
        log.info(`Synced "${tableName}" — ${tableResult.inserted} inserted, ${tableResult.updated} updated`);
      } catch (err) {
        log.error(`Failed to sync "${tableName}": ${err.message}`);
        results.errors.push({ table: tableName, error: err.message });
        progressTables[ti].status = 'error';
        await updateTask(taskId, { 'progress.tables': progressTables });
      }
    }

    await updateTask(taskId, {
      status: 'completed',
      result: {
        source: { dialect: source.dialect, database: source.database },
        target: { dialect: target.dialect, database: target.database },
        syncMode,
        tablesSynced: tablesToSync.length,
        results,
      },
      'progress.currentTable': null,
      completedAt: new Date(),
    });

    log.info(`Sync task ${taskId} completed`);
  } catch (err) {
    log.error(`Sync task ${taskId} failed: ${err.message}`);
    await updateTask(taskId, { status: 'failed', error: err.message, completedAt: new Date() });
  } finally {
    if (srcSeq) await srcSeq.close();
    if (tgtSeq) await tgtSeq.close();
  }
}

async function ensureTargetTable(sequelize, tableName, schema) {
  const qi = sequelize.getQueryInterface();
  const existing = await qi.showAllTables();
  if (!existing.includes(tableName)) {
    await qi.createTable(tableName, buildColumnDefs(schema));
    log.info(`Created target table "${tableName}"`);
  }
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

module.exports = { sqlSyncWorker };
