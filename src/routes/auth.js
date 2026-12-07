'use strict';

const express = require('express');
const bcrypt = require('bcryptjs');
const { ensureCsrfToken } = require('../security');
const { getSettings } = require('../settings');

const USERNAME_RE = /^[A-Za-z0-9._@-]{1,64}$/;
const MIN_PASSWORD = 8;
const MAX_PASSWORD = 128;
const BCRYPT_ROUNDS = 12;
// Used to keep login timing consistent when the username does not exist.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', BCRYPT_ROUNDS);

function validatePassword(password) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD) {
    return `Password must be at least ${MIN_PASSWORD} characters.`;
  }
  if (password.length > MAX_PASSWORD) return `Password must be at most ${MAX_PASSWORD} characters.`;
  return null;
}

function regenerate(req) {
  return new Promise((resolve, reject) => req.session.regenerate((err) => (err ? reject(err) : resolve())));
}

async function signIn(req, user) {
  await regenerate(req);
  req.session.userId = user.id;
  req.session.username = user.username;
  ensureCsrfToken(req);
}

function authRouter({ pool, loginLimiter }) {
  const router = express.Router();

  async function userCount() {
    const [[row]] = await pool.query('SELECT COUNT(*) AS n FROM users');
    return Number(row.n);
  }

  router.get('/status', async (req, res) => {
    const settings = await getSettings(pool);
    res.set('Cache-Control', 'no-store');
    res.json({
      portalTitle: settings.portalTitle,
      accentColor: settings.accentColor,
      setupRequired: (await userCount()) === 0,
      authenticated: Boolean(req.session.userId),
      username: req.session.username || null,
      csrfToken: ensureCsrfToken(req),
    });
  });

  router.post('/setup', loginLimiter, async (req, res) => {
    const { username, password } = req.body || {};
    if (typeof username !== 'string' || !USERNAME_RE.test(username)) {
      return res.status(400).json({ error: 'Username must be 1-64 characters (letters, numbers, . _ @ -).' });
    }
    const pwError = validatePassword(password);
    if (pwError) return res.status(400).json({ error: pwError });
    const hash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    // Atomic: only inserts when no user exists yet, so setup can never be used to add a second admin.
    const [result] = await pool.query(
      'INSERT INTO users (username, password_hash) SELECT ?, ? FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM users)',
      [username, hash]
    );
    if (result.affectedRows !== 1) return res.status(409).json({ error: 'Setup has already been completed.' });
    await signIn(req, { id: result.insertId, username });
    return res.status(201).json({ ok: true, username, csrfToken: req.session.csrfToken });
  });

  router.post('/login', loginLimiter, async (req, res) => {
    const { username, password } = req.body || {};
    if (typeof username !== 'string' || typeof password !== 'string' || password.length > MAX_PASSWORD) {
      return res.status(400).json({ error: 'Username and password are required.' });
    }
    const [rows] = await pool.query('SELECT id, username, password_hash FROM users WHERE username = ?', [username]);
    const user = rows[0];
    const ok = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH);
    if (!user || !ok) return res.status(401).json({ error: 'Incorrect user name or password.' });
    await signIn(req, user);
    return res.json({ ok: true, username: user.username, csrfToken: req.session.csrfToken });
  });

  router.post('/logout', (req, res, next) => {
    req.session.destroy((err) => {
      if (err) return next(err);
      res.clearCookie('portal.sid');
      return res.json({ ok: true });
    });
  });

  return router;
}

module.exports = { authRouter, validatePassword, BCRYPT_ROUNDS };
