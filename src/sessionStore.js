'use strict';

const session = require('express-session');

/**
 * Minimal express-session store backed by the `sessions` MySQL table.
 */
class MySQLSessionStore extends session.Store {
  constructor(pool, { ttlSeconds = 30 * 24 * 3600, cleanupIntervalMs = 15 * 60 * 1000 } = {}) {
    super();
    this.pool = pool;
    this.ttlSeconds = ttlSeconds;
    if (cleanupIntervalMs > 0) {
      this.timer = setInterval(() => this.cleanup().catch(() => {}), cleanupIntervalMs);
      this.timer.unref();
    }
  }

  #expiry(sess) {
    if (sess && sess.cookie && sess.cookie.expires) {
      return Math.floor(new Date(sess.cookie.expires).getTime() / 1000);
    }
    return Math.floor(Date.now() / 1000) + this.ttlSeconds;
  }

  get(sid, cb) {
    this.pool
      .query('SELECT data FROM sessions WHERE session_id = ? AND expires > UNIX_TIMESTAMP()', [sid])
      .then(([rows]) => cb(null, rows.length ? JSON.parse(rows[0].data) : null))
      .catch((err) => cb(err));
  }

  set(sid, sess, cb = () => {}) {
    this.pool
      .query(
        'INSERT INTO sessions (session_id, expires, data) VALUES (?, ?, ?) ' +
          'ON DUPLICATE KEY UPDATE expires = VALUES(expires), data = VALUES(data)',
        [sid, this.#expiry(sess), JSON.stringify(sess)]
      )
      .then(() => cb(null))
      .catch((err) => cb(err));
  }

  touch(sid, sess, cb = () => {}) {
    this.pool
      .query('UPDATE sessions SET expires = ? WHERE session_id = ?', [this.#expiry(sess), sid])
      .then(() => cb(null))
      .catch((err) => cb(err));
  }

  destroy(sid, cb = () => {}) {
    this.pool
      .query('DELETE FROM sessions WHERE session_id = ?', [sid])
      .then(() => cb(null))
      .catch((err) => cb(err));
  }

  async cleanup() {
    await this.pool.query('DELETE FROM sessions WHERE expires <= UNIX_TIMESTAMP()');
  }

  close() {
    if (this.timer) clearInterval(this.timer);
  }
}

module.exports = { MySQLSessionStore };
