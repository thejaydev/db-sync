const express = require('express');
const cors = require('cors');
const multer = require('multer');
const path = require('path');
const fs = require('fs-extra');
require('dotenv').config();

const { createLogger } = require('./src/utils/logger');
const { connectDb } = require('./src/config/db');
const log = createLogger('app');

const app = express();
const PORT = process.env.PORT || 3000;

// Route handlers
const authHandler = require('./src/routes/auth');
const exportHandler = require('./src/routes/export');
const importHandler = require('./src/routes/import');
const syncHandler = require('./src/routes/sync');
const sqlExportHandler = require('./src/routes/sql-export');
const sqlImportHandler = require('./src/routes/sql-import');
const sqlSyncHandler = require('./src/routes/sql-sync');
const tasksHandler = require('./src/routes/tasks');
const { requireAuth } = require('./src/middleware/auth');

// Middleware
app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// File upload configuration
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, './uploads/');
  },
  filename: (req, file, cb) => {
    const uniqueName = Date.now() + '-' + Math.round(Math.random() * 1E9) + path.extname(file.originalname);
    cb(null, uniqueName);
  }
});

const upload = multer({
  storage: storage,
  limits: {
    fileSize: 100 * 1024 * 1024 // 100MB limit
  },
  fileFilter: (_req, file, cb) => {
    const allowedTypes = ['.zip', '.json', '.bson'];
    const fileExt = path.extname(file.originalname).toLowerCase();

    if (allowedTypes.includes(fileExt)) {
      cb(null, true);
    } else {
      cb(new Error('Invalid file type. Only ZIP, JSON, and BSON files are allowed.'));
    }
  }
});

app.use(express.static(path.join(__dirname, 'public')));

// Routes
app.use('/api/auth', authHandler);
app.use('/api/export', requireAuth, exportHandler);
app.use('/api/import', requireAuth, upload.single('backupFile'), importHandler);
app.use('/api/sync', requireAuth, syncHandler);
app.use('/api/sql/export', requireAuth, sqlExportHandler);
app.use('/api/sql/import', requireAuth, upload.single('backupFile'), sqlImportHandler);
app.use('/api/sql/sync', requireAuth, sqlSyncHandler);
app.use('/api/tasks', requireAuth, tasksHandler);

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.get('/api/health', (req, res) => {
  res.json({
    status: 'OK',
    timestamp: new Date().toISOString(),
    version: '1.0.0'
  });
});

const { startScheduler } = require('./src/schedulers/scheduler');

// Start server
app.listen(PORT, async () => {
  log.info(`Server running on http://localhost:${PORT}`);
  await fs.mkdir("exports", { recursive: true });
  await fs.mkdir("uploads", { recursive: true });
  await fs.mkdir("temp", { recursive: true });
  await connectDb();
  startScheduler();
});
