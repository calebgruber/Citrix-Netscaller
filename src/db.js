'use strict';

const fs = require('fs');
const mysql = require('mysql2/promise');

/** Connection options shared by the pool, the migrator and database bootstrap. */
function connectionOptions(dbConfig, { withDatabase = true } = {}) {
  const opts = {
    user: dbConfig.user,
    password: dbConfig.password,
    charset: 'utf8mb4',
  };
  if (dbConfig.socketPath) opts.socketPath = dbConfig.socketPath;
  else {
    opts.host = dbConfig.host;
    opts.port = dbConfig.port;
  }
  if (withDatabase) opts.database = dbConfig.database;
  if (dbConfig.ssl) {
    opts.ssl = { rejectUnauthorized: dbConfig.sslRejectUnauthorized };
    if (dbConfig.sslCa) opts.ssl.ca = fs.readFileSync(dbConfig.sslCa, 'utf8');
  }
  if (dbConfig.allowPublicKeyRetrieval) opts.allowPublicKeyRetrieval = true;
  return opts;
}

async function ensureDatabase(dbConfig) {
  // Best effort: create the database if the configured user is allowed to.
  let conn;
  try {
    conn = await mysql.createConnection(connectionOptions(dbConfig, { withDatabase: false }));
    await conn.query(
      `CREATE DATABASE IF NOT EXISTS ${mysql.escapeId(dbConfig.database)} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
  } catch (err) {
    if (err && err.code !== 'ER_DBACCESS_DENIED_ERROR' && err.code !== 'ER_ACCESS_DENIED_ERROR') {
      throw err;
    }
  } finally {
    if (conn) await conn.end();
  }
}

function createPool(dbConfig) {
  return mysql.createPool({
    ...connectionOptions(dbConfig),
    connectionLimit: 10,
    supportBigNumbers: true,
  });
}

module.exports = { ensureDatabase, createPool, connectionOptions };
