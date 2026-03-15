const mongoose = require('mongoose');
const { createLogger } = require('../utils/logger');

const log = createLogger('db');

async function connectDb() {
  const uri = process.env.TASK_MONGO_URI || 'mongodb://localhost:27017/db-sync-tasks';

  await mongoose.connect(uri);
  log.info(`Task DB connected: ${uri}`);
}

async function closeDb() {
  await mongoose.disconnect();
}

module.exports = { connectDb, closeDb };
