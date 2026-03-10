const express = require('express');
const { MongoClient } = require('mongodb');
const fs = require('fs-extra');
const archiver = require('archiver');
const path = require('path');

const { createLogger } = require('../utils/logger');
const log = createLogger('export');

const router = express.Router();

// Export database endpoint
router.post('/', async (req, res) => {
  let client;
  let exportDir;
  const startTime = Date.now();

  try {
    const { connectionString, databaseName, collections } = req.body;

    if (!connectionString || !databaseName) {
      return res.status(400).json({
        success: false,
        error: 'Connection string and database name are required'
      });
    }

    log.info(`Starting export for database: ${databaseName}`);

    client = new MongoClient(connectionString);
    await client.connect();
    log.info('Connected to MongoDB');

    const db = client.db(databaseName);

    let collectionsToExport = [];
    if (collections && collections.length > 0) {
      collectionsToExport = collections;
    } else {
      const collectionList = await db.listCollections().toArray();
      collectionsToExport = collectionList.map(c => c.name);
    }

    if (collectionsToExport.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'No collections found to export'
      });
    }

    log.info(`Collections to export: ${collectionsToExport.join(', ')}`);

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    exportDir = path.join('./exports', `${databaseName}_${timestamp}`);
    await fs.ensureDir(exportDir);

    const metadata = {
      database: databaseName,
      exported_at: new Date().toISOString(),
      collections: collectionsToExport,
      total_collections: collectionsToExport.length,
      mongodb_version: (await db.admin().serverStatus()).version
    };

    try {
      await fs.writeJson(path.join(exportDir, 'metadata.json'), metadata, { spaces: 2 });
      log.debug('Wrote metadata.json');
    } catch (writeError) {
      log.error('Error writing metadata.json:', writeError);
      throw writeError;
    }

    let totalDocuments = 0;
    const exportStats = {};

    for (const collectionName of collectionsToExport) {
      try {
        log.info(`Exporting collection: ${collectionName}`);

        const collection = db.collection(collectionName);
        const stats = await collection.estimatedDocumentCount();
        const documents = await collection.find({}).toArray();

        const collectionFile = path.join(exportDir, `${collectionName}.json`);
        await fs.writeJson(collectionFile, {
          collection: collectionName,
          count: documents.length,
          documents
        }, { spaces: 2 });

        const indexes = await collection.indexes();
        const indexFile = path.join(exportDir, `${collectionName}_indexes.json`);
        await fs.writeJson(indexFile, indexes, { spaces: 2 });

        exportStats[collectionName] = {
          documents: documents.length,
          estimated_count: stats,
          file_size: (await fs.stat(collectionFile)).size
        };

        totalDocuments += documents.length;
        log.info(`Exported ${documents.length} documents from ${collectionName}`);

      } catch (collectionError) {
        log.error(`Error exporting collection ${collectionName}:`, collectionError);
        exportStats[collectionName] = {
          error: collectionError.message,
          documents: 0
        };
      }
    }

    metadata.total_documents = totalDocuments;
    metadata.export_stats = exportStats;
    metadata.export_duration = Date.now() - startTime;
    await fs.writeJson(path.join(exportDir, 'metadata.json'), metadata, { spaces: 2 });

    const zipFileName = `${databaseName}_backup_${timestamp}.zip`;
    const zipFilePath = path.join('./exports', zipFileName);

    await createZipFile(exportDir, zipFilePath);

    const fileStats = await fs.stat(zipFilePath);
    const durationSec = ((Date.now() - startTime) / 1000).toFixed(2);

    log.info(`Export completed: file=${zipFileName} size=${(fileStats.size / 1024 / 1024).toFixed(2)}MB duration=${durationSec}s`);

    res.json({
      success: true,
      message: 'Database exported successfully',
      data: {
        filename: zipFileName,
        database: databaseName,
        collections: collectionsToExport.length,
        total_documents: totalDocuments,
        file_size: fileStats.size,
        export_duration: Date.now() - startTime,
        download_url: `/api/export/download/${zipFileName}`
      }
    });

  } catch (error) {
    log.error('Export failed:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Export failed'
    });
  } finally {
    if (client) await client.close();
    if (exportDir) {
      try {
        await fs.remove(exportDir);
      } catch (cleanupError) {
        log.warn(`Failed to remove export directory: ${cleanupError.message}`);
      }
    }
  }
});

// Download exported file
router.get('/download/:filename', async (req, res) => {
  try {
    const { filename } = req.params;
    log.debug(`Download requested: filename="${filename}"`);

    if (!filename || filename.includes(':') || !filename.match(/^[a-zA-Z0-9_-]+\.(zip|json)$/)) {
      log.warn(`Invalid filename requested: "${filename}"`);
      return res.status(400).json({
        success: false,
        error: 'Invalid filename. Must be a ZIP or JSON file.'
      });
    }

    const filePath = path.join('./exports', filename);
    log.debug(`Resolved file path: ${filePath}`);

    if (!(await fs.pathExists(filePath))) {
      log.warn(`File not found: ${filePath}`);
      return res.status(404).json({
        success: false,
        error: 'File not found'
      });
    }

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);

    const fileStream = fs.createReadStream(filePath);
    fileStream.pipe(res);
    fileStream.on('end', () => {
      log.info(`File downloaded successfully: ${filename}`);
    });

  } catch (error) {
    log.error(`Download failed for filename "${req.params.filename}":`, error);
    res.status(500).json({
      success: false,
      error: 'Download failed'
    });
  }
});

// Helper: create ZIP from directory
function createZipFile(sourceDir, outputPath) {
  return new Promise((resolve, reject) => {
    const output = fs.createWriteStream(outputPath);
    const archive = archiver('zip', { zlib: { level: 9 } });

    output.on('close', () => {
      log.debug(`ZIP created: ${archive.pointer()} bytes`);
      resolve();
    });

    archive.on('error', reject);
    archive.pipe(output);
    archive.directory(sourceDir, false);
    archive.finalize();
  });
}

module.exports = router;
