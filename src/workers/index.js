const { getTask, updateTask } = require('../utils/taskUtils');
const { sqlExportWorker } = require('./sql-export');
const { sqlImportWorker } = require('./sql-import');
const { sqlSyncWorker } = require('./sql-sync');
const { mongoExportWorker } = require('./mongo-export');
const { mongoImportWorker } = require('./mongo-import');
const { mongoSyncWorker } = require('./mongo-sync');
const { createLogger } = require('../utils/logger');

const log = createLogger('workers');

const WORKERS = {
  'sql-export':    sqlExportWorker,
  'sql-import':    sqlImportWorker,
  'sql-sync':      sqlSyncWorker,
  'mongo-export':  mongoExportWorker,
  'mongo-import':  mongoImportWorker,
  'mongo-sync':    mongoSyncWorker,
};

/**
 * Enqueue a task for background execution.
 * Returns immediately — the worker runs asynchronously via setImmediate.
 */
function enqueueWorker(taskId) {
  setImmediate(() => _run(taskId));
}

async function _run(taskId) {
  try {
    const task = await getTask(taskId);
    if (!task) {
      log.error(`Worker: task ${taskId} not found`);
      return;
    }

    const worker = WORKERS[task.type];
    if (!worker) {
      await updateTask(taskId, {
        status: 'failed',
        error: `Unknown task type: ${task.type}`,
        completedAt: new Date(),
      });
      return;
    }

    log.info(`Starting worker for task ${taskId} (${task.type})`);
    await worker(taskId, task.params);
  } catch (err) {
    log.error(`Unhandled worker error for task ${taskId}: ${err.message}`);
    await updateTask(taskId, { status: 'failed', error: err.message, completedAt: new Date() }).catch(() => {});
  }
}

module.exports = { enqueueWorker };
