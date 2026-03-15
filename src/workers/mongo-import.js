const path = require('path');
const fs = require('fs-extra');
const unzipper = require('unzipper');
const { MongoClient } = require('mongodb');
const { updateTask } = require('../utils/taskUtils');
const { createLogger } = require('../utils/logger');

const log = createLogger('worker:mongo-import');
const BATCH_SIZE = 100;

async function mongoImportWorker(taskId, params) {
  const { connectionString, databaseName, importMode = 'merge', filePath } = params;

  await updateTask(taskId, { status: 'running', startedAt: new Date() });

  let client;
  const tempDir = path.join('temp', `mongo-import-${Date.now()}`);

  try {
    await fs.ensureDir(tempDir);

    // Extract zip
    log.info(`Extracting ZIP: ${filePath}`);
    const extractedFiles = await extractZipFile(filePath, tempDir);
    log.info(`Extracted ${extractedFiles.length} files`);

    const collectionFiles = extractedFiles.filter(f =>
      f.endsWith('.json') &&
      !f.includes('_indexes.json') &&
      f !== 'metadata.json'
    );

    if (collectionFiles.length === 0) {
      await updateTask(taskId, { status: 'failed', error: 'No collection data found in backup', completedAt: new Date() });
      return;
    }

    // Read doc counts for progress init
    const progressTables = [];
    for (const colFile of collectionFiles) {
      const fileFull = path.join(tempDir, colFile);
      let docCount = 0;
      try {
        const data = await fs.readJson(fileFull);
        const docs = data.documents || data;
        docCount = Array.isArray(docs) ? docs.length : (data.count || 0);
      } catch { /* leave 0 */ }
      const name = path.basename(colFile, '.json');
      progressTables.push({ name, totalRows: docCount, processedRows: 0, status: 'pending' });
    }

    await updateTask(taskId, {
      'progress.totalTables': collectionFiles.length,
      'progress.processedTables': 0,
      'progress.tables': progressTables,
    });

    client = new MongoClient(connectionString);
    await client.connect();
    log.info(`Connected to MongoDB — database: ${databaseName}`);

    const db = client.db(databaseName);
    let totalImported = 0;

    for (let fi = 0; fi < collectionFiles.length; fi++) {
      const colFile = collectionFiles[fi];
      const collectionName = progressTables[fi].name;
      const fileFull = path.join(tempDir, colFile);

      progressTables[fi].status = 'processing';
      await updateTask(taskId, {
        'progress.currentTable': collectionName,
        'progress.tables': progressTables,
      });

      log.info(`Importing collection "${collectionName}" (mode: ${importMode})`);

      try {
        const collectionData = await fs.readJson(fileFull);
        const documents = collectionData.documents || collectionData;

        if (!Array.isArray(documents)) {
          throw new Error(`Invalid data format in ${colFile}`);
        }

        const collection = db.collection(collectionName);
        let processedDocs = 0;

        if (importMode === 'replace') {
          try {
            await collection.drop();
            log.info(`Dropped existing collection: ${collectionName}`);
          } catch (dropErr) {
            if (!dropErr.message.includes('ns not found')) {
              log.warn(`Failed to drop collection ${collectionName}: ${dropErr.message}`);
            }
          }
        }

        for (let i = 0; i < documents.length; i += BATCH_SIZE) {
          const batch = documents.slice(i, i + BATCH_SIZE);

          try {
            if (importMode === 'replace') {
              const result = await collection.insertMany(batch, { ordered: false });
              processedDocs += result.insertedCount;
            } else if (importMode === 'merge') {
              for (const doc of batch) {
                try {
                  if (doc._id) {
                    await collection.replaceOne({ _id: doc._id }, doc, { upsert: true });
                  } else {
                    await collection.insertOne(doc);
                  }
                  processedDocs++;
                } catch (docErr) {
                  log.warn(`Skipping document in ${collectionName}: ${docErr.message}`);
                }
              }
            } else if (importMode === 'append') {
              const results = await collection.insertMany(batch, {
                ordered: false,
                writeConcern: { w: 1 },
              }).catch(async (error) => {
                if (error.code === 11000) {
                  for (const doc of batch) {
                    try {
                      await collection.insertOne(doc);
                      processedDocs++;
                    } catch (dupErr) {
                      if (dupErr.code !== 11000) throw dupErr;
                    }
                  }
                  return null;
                }
                throw error;
              });
              if (results && results.insertedCount) {
                processedDocs += results.insertedCount;
              }
            }
          } catch (batchErr) {
            log.error(`Batch failed for "${collectionName}": ${batchErr.message}`);
          }

          progressTables[fi].processedRows = processedDocs;
          await updateTask(taskId, { 'progress.tables': progressTables });
        }

        // Restore indexes
        const indexFile = path.join(tempDir, `${collectionName}_indexes.json`);
        if (await fs.pathExists(indexFile)) {
          try {
            const indexes = await fs.readJson(indexFile);
            const indexesToCreate = indexes.filter(idx => idx.name !== '_id_');
            if (indexesToCreate.length > 0) {
              await collection.createIndexes(indexesToCreate.map(idx => ({
                key: idx.key,
                name: idx.name,
                ...idx,
              })));
              log.info(`Restored ${indexesToCreate.length} indexes for "${collectionName}"`);
            }
          } catch (idxErr) {
            log.warn(`Failed to restore indexes for "${collectionName}": ${idxErr.message}`);
          }
        }

        progressTables[fi].status = 'done';
        progressTables[fi].processedRows = documents.length;
        totalImported += processedDocs;

        await updateTask(taskId, {
          'progress.processedTables': fi + 1,
          'progress.tables': progressTables,
        });

        log.info(`Imported "${collectionName}" — ${processedDocs} docs processed`);
      } catch (colErr) {
        log.error(`Failed to import "${collectionName}": ${colErr.message}`);
        progressTables[fi].status = 'error';
        await updateTask(taskId, { 'progress.tables': progressTables });
      }
    }

    await updateTask(taskId, {
      status: 'completed',
      result: {
        database: databaseName,
        importMode,
        collectionsImported: collectionFiles.length,
        totalDocuments: totalImported,
      },
      'progress.currentTable': null,
      completedAt: new Date(),
    });

    log.info(`Import task ${taskId} completed`);
  } catch (err) {
    log.error(`Import task ${taskId} failed: ${err.message}`);
    await updateTask(taskId, { status: 'failed', error: err.message, completedAt: new Date() });
  } finally {
    if (client) await client.close();
    await fs.remove(tempDir).catch(() => {});
    await fs.remove(filePath).catch(() => {});
  }
}

function extractZipFile(zipPath, outputDir) {
  return new Promise((resolve, reject) => {
    const extractedFiles = [];
    fs.createReadStream(zipPath)
      .pipe(unzipper.Parse())
      .on('entry', (entry) => {
        if (entry.type === 'File') {
          extractedFiles.push(entry.path);
          entry.pipe(fs.createWriteStream(path.join(outputDir, entry.path)));
        } else {
          entry.autodrain();
        }
      })
      .on('close', () => resolve(extractedFiles))
      .on('error', reject);
  });
}

module.exports = { mongoImportWorker };
