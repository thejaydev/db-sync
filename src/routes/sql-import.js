const express = require('express');
const router = express.Router();
const { createTask } = require('../utils/taskUtils');
const { enqueueWorker } = require('../workers');

// POST /api/sql/import — create background import task, return taskId immediately
router.post('/', async (req, res) => {
  const { dialect, host, port, username, password, database, importMode = 'merge' } = req.body;

  if (!req.file) {
    return res.status(400).json({ success: false, error: 'No backup file uploaded' });
  }
  if (!dialect || !database) {
    return res.status(400).json({ success: false, error: 'dialect and database are required' });
  }

  try {
    const taskId = await createTask('sql-import', {
      dialect, host, port, username, password, database, importMode,
      filePath: req.file.path,
    });
    enqueueWorker(taskId);
    res.json({ success: true, taskId, message: 'Import task queued — poll /api/tasks/:taskId for progress' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
