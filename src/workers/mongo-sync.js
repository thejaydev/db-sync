const { MongoClient } = require('mongodb');
const { updateTask } = require('../utils/taskUtils');
const { createLogger } = require('../utils/logger');

const log = createLogger('worker:mongo-sync');
const BATCH_SIZE = 200;

async function mongoSyncWorker(taskId, params) {
  const {
    sourceConnectionString,
    sourceDatabaseName,
    targetConnectionString,
    targetDatabaseName,
    syncMode = 'merge',
    collections,
  } = params;

  await updateTask(taskId, { status: 'running', startedAt: new Date() });

  let sourceClient;
  let targetClient;

  try {
    sourceClient = new MongoClient(sourceConnectionString);
    await sourceClient.connect();
    log.info(`Connected to source MongoDB — database: ${sourceDatabaseName}`);

    targetClient = new MongoClient(targetConnectionString);
    await targetClient.connect();
    log.info(`Connected to target MongoDB — database: ${targetDatabaseName}`);

    const sourceDb = sourceClient.db(sourceDatabaseName);
    const targetDb = targetClient.db(targetDatabaseName);

    let collectionsToSync = [];
    if (collections && collections.length > 0) {
      collectionsToSync = collections;
    } else {
      const collectionList = await sourceDb.listCollections().toArray();
      collectionsToSync = collectionList.map(c => c.name);
    }

    if (collectionsToSync.length === 0) {
      await updateTask(taskId, {
        status: 'failed',
        error: 'No collections found to sync',
        completedAt: new Date(),
      });
      return;
    }

    // Pre-fetch source estimated doc counts for progress init
    const progressTables = [];
    for (const collectionName of collectionsToSync) {
      const srcCol = sourceDb.collection(collectionName);
      const totalRows = await srcCol.estimatedDocumentCount();
      progressTables.push({ name: collectionName, totalRows, processedRows: 0, status: 'pending' });
    }

    await updateTask(taskId, {
      'progress.totalTables': collectionsToSync.length,
      'progress.processedTables': 0,
      'progress.tables': progressTables,
    });

    let totalSynced = 0;

    for (let ci = 0; ci < collectionsToSync.length; ci++) {
      const collectionName = collectionsToSync[ci];
      const srcCol = sourceDb.collection(collectionName);
      const tgtCol = targetDb.collection(collectionName);

      progressTables[ci].status = 'processing';
      await updateTask(taskId, {
        'progress.currentTable': collectionName,
        'progress.tables': progressTables,
      });

      log.info(`Syncing collection "${collectionName}" (mode: ${syncMode})`);

      try {
        const documents = await srcCol.find({}).toArray();
        let processedDocs = 0;

        if (syncMode === 'replace') {
          try {
            await tgtCol.drop();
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
            if (syncMode === 'replace') {
              const result = await tgtCol.insertMany(batch, { ordered: false });
              processedDocs += result.insertedCount;
            } else if (syncMode === 'merge') {
              for (const doc of batch) {
                try {
                  if (doc._id) {
                    await tgtCol.replaceOne({ _id: doc._id }, doc, { upsert: true });
                  } else {
                    await tgtCol.insertOne(doc);
                  }
                  processedDocs++;
                } catch (docErr) {
                  log.warn(`Skipping document in ${collectionName}: ${docErr.message}`);
                }
              }
            } else if (syncMode === 'append') {
              const results = await tgtCol.insertMany(batch, {
                ordered: false,
                writeConcern: { w: 1 },
              }).catch(async (error) => {
                if (error.code === 11000) {
                  for (const doc of batch) {
                    try {
                      await tgtCol.insertOne(doc);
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

          progressTables[ci].processedRows = processedDocs;
          await updateTask(taskId, { 'progress.tables': progressTables });
        }

        // Sync indexes
        const indexes = await srcCol.indexes();
        const indexesToCreate = indexes.filter(idx => idx.name !== '_id_');
        if (indexesToCreate.length > 0) {
          try {
            await tgtCol.createIndexes(indexesToCreate.map(idx => ({
              key: idx.key,
              name: idx.name,
              ...idx,
            })));
            log.info(`Synced ${indexesToCreate.length} indexes for "${collectionName}"`);
          } catch (idxErr) {
            log.warn(`Failed to sync indexes for "${collectionName}": ${idxErr.message}`);
          }
        }

        progressTables[ci].status = 'done';
        progressTables[ci].processedRows = documents.length;
        totalSynced += processedDocs;

        await updateTask(taskId, {
          'progress.processedTables': ci + 1,
          'progress.tables': progressTables,
        });

        log.info(`Synced "${collectionName}" — ${processedDocs} docs`);
      } catch (colErr) {
        log.error(`Failed to sync "${collectionName}": ${colErr.message}`);
        progressTables[ci].status = 'error';
        await updateTask(taskId, { 'progress.tables': progressTables });
      }
    }

    await updateTask(taskId, {
      status: 'completed',
      result: {
        sourceDatabase: sourceDatabaseName,
        targetDatabase: targetDatabaseName,
        syncMode,
        collectionssynced: collectionsToSync.length,
        totalDocuments: totalSynced,
      },
      'progress.currentTable': null,
      completedAt: new Date(),
    });

    log.info(`Sync task ${taskId} completed`);
  } catch (err) {
    log.error(`Sync task ${taskId} failed: ${err.message}`);
    await updateTask(taskId, { status: 'failed', error: err.message, completedAt: new Date() });
  } finally {
    if (sourceClient) await sourceClient.close();
    if (targetClient) await targetClient.close();
  }
}

module.exports = { mongoSyncWorker };
