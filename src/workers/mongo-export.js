const path = require('path');
const fs = require('fs-extra');
const nativeFs = require('fs');
const archiver = require('archiver');
const { MongoClient } = require('mongodb');
const { updateTask } = require('../utils/taskUtils');
const { createLogger } = require('../utils/logger');

const log = createLogger('worker:mongo-export');

async function mongoExportWorker(taskId, params) {
  const { connectionString, databaseName, collections } = params;

  await updateTask(taskId, { status: 'running', startedAt: new Date() });

  let client;
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const exportDirName = `mongo-export-${databaseName}-${timestamp}`;
  const exportDir = path.join('exports', exportDirName);
  const zipFileName = `${exportDirName}.zip`;
  const zipFilePath = path.join('exports', zipFileName);

  try {
    client = new MongoClient(connectionString);
    await client.connect();
    log.info(`Connected to MongoDB — database: ${databaseName}`);

    const db = client.db(databaseName);

    let collectionsToExport = [];
    if (collections && collections.length > 0) {
      collectionsToExport = collections;
    } else {
      const collectionList = await db.listCollections().toArray();
      collectionsToExport = collectionList.map(c => c.name);
    }

    if (collectionsToExport.length === 0) {
      await updateTask(taskId, {
        status: 'failed',
        error: 'No collections found to export',
        completedAt: new Date(),
      });
      return;
    }

    await fs.ensureDir(exportDir);

    // Pre-fetch estimated doc counts and init progress
    const progressTables = [];
    for (const collectionName of collectionsToExport) {
      const col = db.collection(collectionName);
      const totalRows = await col.estimatedDocumentCount();
      progressTables.push({ name: collectionName, totalRows, processedRows: 0, status: 'pending' });
    }

    await updateTask(taskId, {
      'progress.totalTables': collectionsToExport.length,
      'progress.processedTables': 0,
      'progress.tables': progressTables,
    });

    const exportStats = {};
    let totalDocuments = 0;

    for (let ci = 0; ci < collectionsToExport.length; ci++) {
      const collectionName = collectionsToExport[ci];
      const col = db.collection(collectionName);

      progressTables[ci].status = 'processing';
      await updateTask(taskId, {
        'progress.currentTable': collectionName,
        'progress.tables': progressTables,
      });

      log.info(`Exporting collection "${collectionName}" — ~${progressTables[ci].totalRows} docs`);

      try {
        const documents = await col.find({}).toArray();

        const collectionFile = path.join(exportDir, `${collectionName}.json`);
        await fs.writeJson(collectionFile, {
          collection: collectionName,
          count: documents.length,
          documents,
        }, { spaces: 2 });

        const indexes = await col.indexes();
        const indexFile = path.join(exportDir, `${collectionName}_indexes.json`);
        await fs.writeJson(indexFile, indexes, { spaces: 2 });

        progressTables[ci].processedRows = documents.length;
        progressTables[ci].status = 'done';
        exportStats[collectionName] = { documents: documents.length };
        totalDocuments += documents.length;

        await updateTask(taskId, {
          'progress.processedTables': ci + 1,
          'progress.tables': progressTables,
        });

        log.info(`Exported "${collectionName}" — ${documents.length} docs`);
      } catch (colErr) {
        log.error(`Error exporting "${collectionName}": ${colErr.message}`);
        progressTables[ci].status = 'error';
        exportStats[collectionName] = { error: colErr.message, documents: 0 };
        await updateTask(taskId, { 'progress.tables': progressTables });
      }
    }

    await fs.writeJson(path.join(exportDir, 'metadata.json'), {
      type: 'mongo-export',
      database: databaseName,
      exportedAt: new Date().toISOString(),
      collections: collectionsToExport,
      total_collections: collectionsToExport.length,
      total_documents: totalDocuments,
      export_stats: exportStats,
    }, { spaces: 2 });

    await createZip(exportDir, zipFilePath);
    await fs.remove(exportDir);

    const fileStats = await fs.stat(zipFilePath);

    await updateTask(taskId, {
      status: 'completed',
      result: {
        filename: zipFileName,
        database: databaseName,
        collectionsExported: collectionsToExport.length,
        totalDocuments,
        fileSize: fileStats.size,
        downloadUrl: `/api/export/download/${zipFileName}`,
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
    if (client) await client.close();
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

module.exports = { mongoExportWorker };
