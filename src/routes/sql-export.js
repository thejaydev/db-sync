const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs-extra');
const { createTask } = require('../utils/taskUtils');
const { enqueueWorker } = require('../workers');
const { createSequelizeClient, getTables } = require('../utils/sqlClient');

// POST /api/sql/export — create background export task, return taskId immediately
router.post('/', async (req, res) => {
  const { dialect, host, port, username, password, database, tables } = req.body;

  if (!dialect || !database) {
    return res.status(400).json({ success: false, error: 'dialect and database are required' });
  }

  try {
    const taskId = await createTask('sql-export', { dialect, host, port, username, password, database, tables });
    enqueueWorker(taskId);
    res.json({ success: true, taskId, message: 'Export task queued — poll /api/tasks/:taskId for progress' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/sql/export/tables — fetch all table names from the source SQL database
router.post('/tables', async (req, res) => {
  const { dialect, host, port, username, password, database } = req.body;

  if (!dialect || !database) {
    return res.status(400).json({ success: false, error: 'dialect and database are required' });
  }

  let sequelize;
  try {
    sequelize = createSequelizeClient({ dialect, host, port: port ? Number(port) : undefined, username, password, database });
    await sequelize.authenticate();
    const tables = await getTables(sequelize);
    res.json({ success: true, tables });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  } finally {
    if (sequelize) await sequelize.close().catch(() => {});
  }
});

// GET /api/sql/export/download/:filename — serve file then delete (one-time download)
router.get('/download/:filename', async (req, res) => {
  const filename = path.basename(req.params.filename);
  const filePath = path.resolve(process.cwd(), 'exports', filename);
  try {
    await fs.access(filePath);
    res.download(filePath, filename, (err) => {
      if (!err) fs.remove(filePath).catch(() => {});
    });
  } catch {
    res.status(404).json({ success: false, error: 'File not found' });
  }
});

module.exports = router;
