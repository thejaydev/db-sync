const express = require('express');
const router = express.Router();
const { createTask } = require('../utils/taskUtils');
const { enqueueWorker } = require('../workers');

// POST /api/sql/sync — create background sync task, return taskId immediately
router.post('/', async (req, res) => {
  const { source, target, tables, syncMode = 'merge' } = req.body;

  if (!source || !target) {
    return res.status(400).json({ success: false, error: 'source and target connection info required' });
  }
  if (!source.database || !source.dialect || !target.database || !target.dialect) {
    return res.status(400).json({ success: false, error: 'dialect and database required for both source and target' });
  }

  try {
    const taskId = await createTask('sql-sync', { source, target, tables, syncMode });
    enqueueWorker(taskId);
    res.json({ success: true, taskId, message: 'Sync task queued — poll /api/tasks/:taskId for progress' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
