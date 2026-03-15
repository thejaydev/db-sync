const express = require('express');

const { createLogger } = require('../utils/logger');
const { createTask } = require('../utils/taskUtils');
const { enqueueWorker } = require('../workers');
const log = createLogger('sync');

const router = express.Router();

// POST /api/sync — create background mongo-sync task, return taskId immediately
router.post('/', async (req, res) => {
  const {
    sourceConnectionString,
    targetConnectionString,
    sourceDatabaseName,
    targetDatabaseName,
    syncMode = 'merge',
    collections,
  } = req.body;

  if (!sourceConnectionString || !targetConnectionString || !sourceDatabaseName || !targetDatabaseName) {
    return res.status(400).json({ success: false, error: 'sourceConnectionString, targetConnectionString, sourceDatabaseName and targetDatabaseName are required' });
  }

  try {
    const taskId = await createTask('mongo-sync', {
      sourceConnectionString,
      targetConnectionString,
      sourceDatabaseName,
      targetDatabaseName,
      syncMode,
      collections,
    });
    enqueueWorker(taskId);
    log.info(`Sync task ${taskId} queued: ${sourceDatabaseName} → ${targetDatabaseName}`);
    res.json({ success: true, taskId, message: 'Sync task queued — poll /api/tasks/:taskId for progress' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
