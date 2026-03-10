const express = require('express');
const { MongoClient } = require('mongodb');
const fs = require('fs-extra');
const unzipper = require('unzipper');
const path = require('path');

const { createLogger } = require('../utils/logger');
const log = createLogger('import');

const router = express.Router();

// Import database endpoint
router.post('/', async (req, res) => {
  let client;
  const startTime = Date.now();
  let tempDir;

  try {
    const { connectionString, databaseName, importMode = 'merge' } = req.body;
    const backupFile = req.file;

    if (!connectionString || !databaseName) {
      return res.status(400).json({
        success: false,
        error: 'Connection string and database name are required'
      });
    }

    if (!backupFile) {
      return res.status(400).json({
        success: false,
        error: 'Backup file is required'
      });
    }

    log.info(`Starting import to database: ${databaseName}`);
    log.info(`File: ${backupFile.originalname} (${(backupFile.size / 1024 / 1024).toFixed(2)} MB)`);
    log.info(`Import mode: ${importMode}`);

    client = new MongoClient(connectionString);
    await client.connect();
    log.info('Connected to MongoDB');

    const db = client.db(databaseName);

    tempDir = path.join('./temp', `import_${Date.now()}`);
    await fs.ensureDir(tempDir);

    let extractedFiles = [];

    if (path.extname(backupFile.originalname).toLowerCase() === '.zip') {
      log.info('Extracting ZIP file');
      extractedFiles = await extractZipFile(backupFile.path, tempDir);
    } else if (path.extname(backupFile.originalname).toLowerCase() === '.json') {
      const targetPath = path.join(tempDir, backupFile.originalname);
      await fs.copy(backupFile.path, targetPath);
      extractedFiles = [backupFile.originalname];
    }

    log.debug(`Extracted ${extractedFiles.length} files`);

    let metadata = null;
    const metadataPath = path.join(tempDir, 'metadata.json');
    if (await fs.pathExists(metadataPath)) {
      metadata = await fs.readJson(metadataPath);
      log.info(`Metadata: ${metadata.total_collections} collections, ${metadata.total_documents} documents`);
    }

    let importStats = {};
    let totalImported = 0;
    let totalErrors = 0;

    const collectionFiles = extractedFiles.filter(file =>
      file.endsWith('.json') &&
      !file.includes('_indexes.json') &&
      file !== 'metadata.json'
    );

    log.info(`Processing ${collectionFiles.length} collections`);

    for (const collectionFile of collectionFiles) {
      try {
        const filePath = path.join(tempDir, collectionFile);
        const collectionData = await fs.readJson(filePath);

        const collectionName = collectionData.collection || path.basename(collectionFile, '.json');
        const documents = collectionData.documents || collectionData;

        if (!Array.isArray(documents)) {
          throw new Error(`Invalid data format in ${collectionFile}`);
        }

        log.info(`Processing collection: ${collectionName} (${documents.length} documents)`);

        const collection = db.collection(collectionName);
        let processedDocs = 0;
        let skippedDocs = 0;

        if (importMode === 'replace') {
          try {
            await collection.drop();
            log.info(`Dropped existing collection: ${collectionName}`);
          } catch (dropError) {
            if (!dropError.message.includes('ns not found')) {
              log.warn(`Failed to drop collection ${collectionName}: ${dropError.message}`);
            }
          }
        }

        const batchSize = 100;
        for (let i = 0; i < documents.length; i += batchSize) {
          const batch = documents.slice(i, i + batchSize);
          const batchNum = Math.floor(i / batchSize) + 1;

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
                } catch (docError) {
                  log.warn(`Skipping document in ${collectionName}: ${docError.message}`);
                  skippedDocs++;
                }
              }
            } else if (importMode === 'append') {
              const results = await collection.insertMany(batch, {
                ordered: false,
                writeConcern: { w: 1 }
              }).catch(async (error) => {
                if (error.code === 11000) {
                  for (const doc of batch) {
                    try {
                      await collection.insertOne(doc);
                      processedDocs++;
                    } catch (dupError) {
                      if (dupError.code === 11000) {
                        skippedDocs++;
                      } else {
                        throw dupError;
                      }
                    }
                  }
                } else {
                  throw error;
                }
              });

              if (results && results.insertedCount) {
                processedDocs += results.insertedCount;
              }
            }
          } catch (batchError) {
            log.error(`Batch ${batchNum} failed for collection ${collectionName}: ${batchError.message}`);
            totalErrors++;
          }
        }

        const indexFile = path.join(tempDir, `${collectionName}_indexes.json`);
        if (await fs.pathExists(indexFile)) {
          try {
            const indexes = await fs.readJson(indexFile);
            const indexesToCreate = indexes.filter(idx => idx.name !== '_id_');

            if (indexesToCreate.length > 0) {
              await collection.createIndexes(indexesToCreate.map(idx => ({
                key: idx.key,
                name: idx.name,
                ...idx
              })));
              log.info(`Restored ${indexesToCreate.length} indexes for ${collectionName}`);
            }
          } catch (indexError) {
            log.warn(`Failed to restore indexes for ${collectionName}: ${indexError.message}`);
          }
        }

        importStats[collectionName] = {
          processed: processedDocs,
          skipped: skippedDocs,
          total: documents.length
        };

        totalImported += processedDocs;
        log.info(`Collection ${collectionName}: processed=${processedDocs} skipped=${skippedDocs}`);

      } catch (collectionError) {
        log.error(`Failed to process ${collectionFile}: ${collectionError.message}`);
        importStats[collectionFile] = {
          error: collectionError.message,
          processed: 0,
          skipped: 0
        };
        totalErrors++;
      }
    }

    const durationSec = ((Date.now() - startTime) / 1000).toFixed(2);
    log.info(`Import completed: total_documents=${totalImported} errors=${totalErrors} duration=${durationSec}s`);

    res.json({
      success: true,
      message: 'Database imported successfully',
      data: {
        database: databaseName,
        import_mode: importMode,
        total_documents_processed: totalImported,
        total_collections: Object.keys(importStats).length,
        total_errors: totalErrors,
        import_duration: Date.now() - startTime,
        import_stats: importStats,
        original_file: backupFile.originalname
      }
    });

  } catch (error) {
    log.error('Import failed:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Import failed'
    });
  } finally {
    if (client) await client.close();

    if (req.file) {
      try {
        await fs.remove(req.file.path);
      } catch (cleanupError) {
        log.warn(`Failed to remove uploaded file: ${cleanupError.message}`);
      }
    }

    if (tempDir) {
      try {
        await fs.remove(tempDir);
      } catch (cleanupError) {
        log.warn(`Failed to remove temp directory: ${cleanupError.message}`);
      }
    }
  }
});

// Helper: extract ZIP file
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

module.exports = router;
