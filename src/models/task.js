const mongoose = require('mongoose');

const tableProgressSchema = new mongoose.Schema({
  name:          { type: String, required: true },
  totalRows:     { type: Number, default: 0 },
  processedRows: { type: Number, default: 0 },
  status:        { type: String, enum: ['pending', 'processing', 'done', 'error'], default: 'pending' },
}, { _id: false });

const taskSchema = new mongoose.Schema({
  type: {
    type: String,
    enum: ['sql-export', 'sql-import', 'sql-sync', 'mongo-export', 'mongo-import', 'mongo-sync'],
    required: true,
  },
  status: {
    type: String,
    enum: ['pending', 'running', 'completed', 'failed'],
    default: 'pending',
  },
  params: {
    type: mongoose.Schema.Types.Mixed,
    required: true,
  },
  progress: {
    totalTables:     { type: Number, default: 0 },
    processedTables: { type: Number, default: 0 },
    currentTable:    { type: String, default: null },
    tables:          { type: [tableProgressSchema], default: [] },
  },
  result:      { type: mongoose.Schema.Types.Mixed, default: null },
  error:       { type: String, default: null },
  startedAt:   { type: Date, default: null },
  completedAt: { type: Date, default: null },
}, {
  timestamps: { createdAt: 'createdAt', updatedAt: false },
});

const Task = mongoose.model('Task', taskSchema);

module.exports = Task;
