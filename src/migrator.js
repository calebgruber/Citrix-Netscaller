'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const { connectionOptions } = require('./db');

const MIGRATIONS_DIR = path.join(__dirname, '..', 'migrations');
const FILE_PATTERN = /^(\d+)_([A-Za-z0-9_-]+)\.sql$/;
const LOCK_NAME = 'apps_portal_migrations';

function checksum(sql) {
  return crypto.createHash('sha256').update(sql).digest('hex');
}

function loadMigrationFiles(dir = MIGRATIONS_DIR) {
  return fs
    .readdirSync(dir)
    .filter((file) => FILE_PATTERN.test(file))
    .map((file) => {
      const [, version, name] = file.match(FILE_PATTERN);
      const sql = fs.readFileSync(path.join(dir, file), 'utf8');
      return { version, name: name.replace(/_/g, ' '), file, sql, checksum: checksum(sql) };
    })
    .sort((a, b) => Number(a.version) - Number(b.version));
}

async function ensureMigrationsTable(conn) {
  await conn.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version VARCHAR(32) NOT NULL PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    checksum CHAR(64) NOT NULL,
    execution_ms INT UNSIGNED NOT NULL DEFAULT 0,
    applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
}

class Migrator {
  constructor(dbConfig, { dir = MIGRATIONS_DIR } = {}) {
    this.dbConfig = dbConfig;
    this.dir = dir;
  }

  async connect() {
    return mysql.createConnection({ ...connectionOptions(this.dbConfig), multipleStatements: true });
  }

  async status() {
    const conn = await this.connect();
    try {
      await ensureMigrationsTable(conn);
      return await this.#status(conn);
    } finally {
      await conn.end();
    }
  }

  async #status(conn) {
    const [rows] = await conn.query('SELECT version, name, checksum, execution_ms, applied_at FROM schema_migrations');
    const applied = new Map(rows.map((r) => [r.version, r]));
    const files = loadMigrationFiles(this.dir);
    const known = new Set(files.map((f) => f.version));
    const list = files.map((f) => {
      const row = applied.get(f.version);
      return {
        version: f.version,
        name: f.name,
        file: f.file,
        status: row ? 'applied' : 'pending',
        appliedAt: row ? row.applied_at : null,
        executionMs: row ? row.execution_ms : null,
        checksumMismatch: Boolean(row && row.checksum !== f.checksum),
      };
    });
    // Migrations recorded in the DB but no longer present on disk.
    for (const row of rows) {
      if (!known.has(row.version)) {
        list.push({
          version: row.version,
          name: row.name,
          file: null,
          status: 'missing',
          appliedAt: row.applied_at,
          executionMs: row.execution_ms,
          checksumMismatch: false,
        });
      }
    }
    list.sort((a, b) => Number(a.version) - Number(b.version));
    return list;
  }

  getMigration(version) {
    return loadMigrationFiles(this.dir).find((f) => f.version === version) || null;
  }

  /**
   * Apply all pending migrations in order. Returns the list of applied versions.
   * Uses a MySQL named lock so concurrent runs (e.g. two instances starting) are serialised.
   */
  async migrate() {
    const conn = await this.connect();
    const applied = [];
    try {
      const [[lock]] = await conn.query('SELECT GET_LOCK(?, 30) AS acquired', [LOCK_NAME]);
      if (!lock || lock.acquired !== 1) {
        throw new Error('Could not acquire migration lock; another migration may be running.');
      }
      try {
        await ensureMigrationsTable(conn);
        const status = await this.#status(conn);
        const pending = new Set(status.filter((s) => s.status === 'pending').map((s) => s.version));
        for (const migration of loadMigrationFiles(this.dir)) {
          if (!pending.has(migration.version)) continue;
          const started = Date.now();
          try {
            await conn.query(migration.sql);
          } catch (err) {
            const wrapped = new Error(`Migration ${migration.file} failed: ${err.message}`);
            wrapped.cause = err;
            wrapped.applied = applied;
            throw wrapped;
          }
          await conn.query(
            'INSERT INTO schema_migrations (version, name, checksum, execution_ms) VALUES (?, ?, ?, ?)',
            [migration.version, migration.name, migration.checksum, Date.now() - started]
          );
          applied.push(migration.version);
        }
      } finally {
        await conn.query('SELECT RELEASE_LOCK(?)', [LOCK_NAME]);
      }
    } finally {
      await conn.end();
    }
    return applied;
  }
}

module.exports = { Migrator, loadMigrationFiles, MIGRATIONS_DIR };
