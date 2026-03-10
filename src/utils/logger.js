const LEVELS = { DEBUG: 0, INFO: 1, WARN: 2, ERROR: 3 };
const ACTIVE_LEVEL = LEVELS[process.env.LOG_LEVEL?.toUpperCase()] ?? LEVELS.INFO;

function timestamp() {
  return new Date().toISOString();
}

function log(level, context, message, meta) {
  if (LEVELS[level] < ACTIVE_LEVEL) return;

  const prefix = `[${timestamp()}] [${level.padEnd(5)}] [${context}]`;

  if (level === 'ERROR') {
    meta !== undefined ? console.error(prefix, message, meta) : console.error(prefix, message);
  } else if (level === 'WARN') {
    meta !== undefined ? console.warn(prefix, message, meta) : console.warn(prefix, message);
  } else {
    meta !== undefined ? console.log(prefix, message, meta) : console.log(prefix, message);
  }
}

function createLogger(context) {
  return {
    debug: (msg, meta) => log('DEBUG', context, msg, meta),
    info:  (msg, meta) => log('INFO',  context, msg, meta),
    warn:  (msg, meta) => log('WARN',  context, msg, meta),
    error: (msg, meta) => log('ERROR', context, msg, meta),
  };
}

module.exports = { createLogger };
