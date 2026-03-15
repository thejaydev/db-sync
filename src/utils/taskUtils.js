const Task = require('../models/task');

/**
 * Create a new task and return its string ID.
 * @param {string} type   - 'sql-export' | 'sql-import' | 'sql-sync'
 * @param {object} params - connection info + operation options
 */
async function createTask(type, params) {
  const task = await Task.create({ type, params });
  return task._id.toString();
}

/**
 * Partial update using Mongoose $set.
 * @param {string} taskId
 * @param {object} fields - dot-notation or nested fields to $set
 */
async function updateTask(taskId, fields) {
  await Task.findByIdAndUpdate(taskId, { $set: fields });
}

/**
 * Fetch a single task by ID. Returns plain object or null.
 */
async function getTask(taskId) {
  const task = await Task.findById(taskId).lean();
  if (!task) return null;
  return { ...task, _id: task._id.toString() };
}

/**
 * List tasks newest-first.
 * @param {object} filter - Mongoose filter (default: all)
 * @param {number} limit  - max results (default: 100)
 */
async function listTasks(filter = {}, limit = 100) {
  const tasks = await Task.find(filter).sort({ createdAt: -1 }).limit(limit).lean();
  return tasks.map(t => ({ ...t, _id: t._id.toString() }));
}

module.exports = { createTask, updateTask, getTask, listTasks };
