const cron = require('node-cron');
const fs = require('fs-extra');
const path = require('path');
const { createLogger } = require('../utils/logger');

const log = createLogger('scheduler');

const EXPORTS_DIR = path.join(process.cwd(), 'exports');
const ONE_MONTH_MS = 30 * 24 * 60 * 60 * 1000;

async function cleanOldExports() {
  log.info('Running monthly export cleanup...');
  try {
    const files = await fs.readdir(EXPORTS_DIR);
    const now = Date.now();
    let removed = 0;
    for (const file of files) {
      if (!file.endsWith('.zip')) continue;
      const filePath = path.join(EXPORTS_DIR, file);
      const stat = await fs.stat(filePath);
      if (now - stat.mtimeMs > ONE_MONTH_MS) {
        await fs.remove(filePath);
        removed++;
        log.info(`Removed old export: ${file}`);
      }
    }
    log.info(`Cleanup complete: removed ${removed} files`);
  } catch (err) {
    log.error(`Cleanup failed: ${err.message}`);
  }
}

function startScheduler() {
  // Run at midnight on the 1st of every month
  cron.schedule('0 0 1 * *', () => {
    cleanOldExports();
  });
  log.info('Scheduler started — monthly export cleanup cron registered (runs on the 1st of each month)');
}

module.exports = { startScheduler };
