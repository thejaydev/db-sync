const express = require('express');

const { createLogger } = require('../utils/logger');
const { createTask } = require('../utils/taskUtils');
const { enqueueWorker } = require('../workers');
const log = createLogger('import');

const router = express.Router();

// POST /api/import — create background mongo-import task, return taskId immediately
router.post('/', async (req, res) => {
  const { connectionString, databaseName, importMode = 'merge' } = req.body;
  const backupFile = req.file;

  if (!connectionString || !databaseName) {
    return res.status(400).json({ success: false, error: 'connectionString and databaseName required' });
  }
  if (!backupFile) {
    return res.status(400).json({ success: false, error: 'Backup file is required' });
  }

  try {
    const taskId = await createTask('mongo-import', {
      connectionString,
      databaseName,
      importMode,
      filePath: backupFile.path,
    });
    enqueueWorker(taskId);
    log.info(`Import task ${taskId} queued for database: ${databaseName}`);
    res.json({ success: true, taskId, message: 'Import task queued — poll /api/tasks/:taskId for progress' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
