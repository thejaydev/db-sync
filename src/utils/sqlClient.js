const { Sequelize } = require('sequelize');

/**
 * Create a Sequelize instance from connection params.
 * @param {object} params
 * @param {string} params.dialect  - 'mysql' | 'postgres' | 'sqlite' | 'mariadb' | 'mssql'
 * @param {string} [params.host]
 * @param {number} [params.port]
 * @param {string} [params.username]
 * @param {string} [params.password]
 * @param {string} params.database  - DB name, or file path for sqlite
 */
function createSequelizeClient(params) {
  const { dialect, host, port, username, password, database } = params;

  const options = {
    dialect,
    logging: false,
  };

  if (dialect === 'sqlite') {
    options.storage = database;
  } else {
    options.host = host || 'localhost';
    options.port = port || defaultPort(dialect);
    options.username = username;
    options.password = password;
    options.database = database;
  }

  return new Sequelize(options);
}

function defaultPort(dialect) {
  const ports = { mysql: 3306, mariadb: 3306, postgres: 5432, mssql: 1433 };
  return ports[dialect] || 5432;
}

/**
 * Get all table names in the connected database.
 */
async function getTables(sequelize) {
  const qi = sequelize.getQueryInterface();
  return qi.showAllTables();
}

/**
 * Get column definitions for a table.
 */
async function getTableSchema(sequelize, tableName) {
  const qi = sequelize.getQueryInterface();
  return qi.describeTable(tableName);
}

/**
 * Fetch all rows from a table (use only for small tables / tests).
 */
async function getTableRows(sequelize, tableName) {
  const [rows] = await sequelize.query(
    `SELECT * FROM ${escapeTable(sequelize, tableName)}`
  );
  return rows;
}

/**
 * Count rows in a table.
 */
async function getTableRowCount(sequelize, tableName) {
  const quoted = escapeTable(sequelize, tableName);
  const [result] = await sequelize.query(`SELECT COUNT(*) AS cnt FROM ${quoted}`);
  // Different dialects return different key casings
  const row = result[0];
  return Number(row.cnt ?? row.CNT ?? row['COUNT(*)'] ?? 0);
}

/**
 * Fetch a page of rows using LIMIT / OFFSET — memory-safe for large tables.
 */
async function getTableRowsBatch(sequelize, tableName, offset, limit) {
  const quoted = escapeTable(sequelize, tableName);
  const [rows] = await sequelize.query(
    `SELECT * FROM ${quoted} LIMIT ${limit} OFFSET ${offset}`
  );
  return rows;
}

/**
 * Dialect-safe table name quoting.
 */
function escapeTable(sequelize, tableName) {
  const q = sequelize.getQueryInterface().queryGenerator;
  return q.quoteTable(tableName);
}

module.exports = {
  createSequelizeClient,
  getTables,
  getTableSchema,
  getTableRows,
  getTableRowCount,
  getTableRowsBatch,
  escapeTable,
};
