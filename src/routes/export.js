const express = require('express');
const fs = require('fs-extra');
const path = require('path');
const { MongoClient } = require('mongodb');

const { createLogger } = require('../utils/logger');
const { createTask } = require('../utils/taskUtils');
const { enqueueWorker } = require('../workers');
const log = createLogger('export');

const router = express.Router();

// POST /api/export — create background mongo-export task, return taskId immediately
router.post('/', async (req, res) => {
  const { connectionString, databaseName, collections } = req.body;
  if (!connectionString || !databaseName) {
    return res.status(400).json({ success: false, error: 'connectionString and databaseName required' });
  }
  try {
    const taskId = await createTask('mongo-export', { connectionString, databaseName, collections });
    enqueueWorker(taskId);
    res.json({ success: true, taskId, message: 'Export task queued — poll /api/tasks/:taskId for progress' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/export/collections — list all collection names from a MongoDB database
router.post('/collections', async (req, res) => {
  const { connectionString, databaseName } = req.body;
  if (!connectionString || !databaseName) {
    return res.status(400).json({ success: false, error: 'connectionString and databaseName are required' });
  }
  let client;
  try {
    client = new MongoClient(connectionString);
    await client.connect();
    const db = client.db(databaseName);
    const cols = await db.listCollections().toArray();
    const collections = cols.map(c => c.name).filter(n => !n.startsWith('system.'));
    res.json({ success: true, collections });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  } finally {
    if (client) await client.close().catch(() => {});
  }
});

// GET /api/export/download/:filename — serve file once then delete
router.get('/download/:filename', async (req, res) => {
  try {
    const { filename } = req.params;
    log.debug(`Download requested: filename="${filename}"`);

    if (!filename || filename.includes(':') || !filename.match(/^[a-zA-Z0-9_-]+\.(zip|json)$/)) {
      log.warn(`Invalid filename requested: "${filename}"`);
      return res.status(400).json({ success: false, error: 'Invalid filename. Must be a ZIP or JSON file.' });
    }

    const filePath = path.resolve(process.cwd(), 'exports', filename);
    log.debug(`Resolved file path: ${filePath}`);

    if (!(await fs.pathExists(filePath))) {
      log.warn(`File not found: ${filePath}`);
      return res.status(404).json({ success: false, error: 'File not found' });
    }

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);

    const fileStream = fs.createReadStream(filePath);
    fileStream.pipe(res);
    fileStream.on('end', () => {
      log.info(`File downloaded successfully: ${filename}`);
      fs.remove(filePath).catch(() => {});
    });

  } catch (error) {
    log.error(`Download failed for filename "${req.params.filename}":`, error);
    res.status(500).json({ success: false, error: 'Download failed' });
  }
});

module.exports = router;
