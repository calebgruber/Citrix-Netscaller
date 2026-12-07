'use strict';

const path = require('path');
const express = require('express');
const session = require('express-session');
const helmet = require('helmet');
const { rateLimit } = require('express-rate-limit');
const multer = require('multer');
const { MySQLSessionStore } = require('./sessionStore');
const { csrfProtection } = require('./security');
const { getSettings } = require('./settings');
const { authRouter } = require('./routes/auth');
const { portalRouter } = require('./routes/portal');
const { adminRouter } = require('./routes/admin');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const SESSION_DAYS = 30;

function createApp({ pool, migrator, config, sessionSecret, faviconFetcher, rateLimits = {} }) {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', config.trustProxy);

  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'"],
          // App icons can come from any http(s) site (custom icon URLs / fallback favicons).
          imgSrc: ["'self'", 'data:', 'blob:', 'https:', 'http:'],
          connectSrc: ["'self'"],
          fontSrc: ["'self'"],
          objectSrc: ["'none'"],
          baseUri: ["'none'"],
          formAction: ["'self'"],
          frameAncestors: ["'none'"],
        },
      },
      strictTransportSecurity: config.cookieSecure ? { maxAge: 15552000 } : false,
      referrerPolicy: { policy: 'no-referrer' },
      crossOriginEmbedderPolicy: false,
    })
  );

  const store = new MySQLSessionStore(pool, { ttlSeconds: SESSION_DAYS * 24 * 3600 });
  app.locals.sessionStore = store;
  app.use(
    session({
      name: 'portal.sid',
      secret: sessionSecret,
      store,
      resave: false,
      saveUninitialized: false,
      rolling: true,
      cookie: {
        httpOnly: true,
        sameSite: 'lax',
        secure: config.cookieSecure,
        maxAge: SESSION_DAYS * 24 * 3600 * 1000,
      },
    })
  );

  // Generous global limit (defense-in-depth); tighter limits apply to login and unlock.
  app.use(
    rateLimit({
      windowMs: 60 * 1000,
      limit: rateLimits.general ?? 1200,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      message: { error: 'Too many requests. Please slow down.' },
    })
  );

  app.use(express.json({ limit: '100kb' }));
  app.use(csrfProtection);

  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: rateLimits.login ?? 20,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Too many attempts. Please wait a few minutes and try again.' },
  });
  const unlockLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: rateLimits.unlock ?? 30,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Too many attempts. Please wait a few minutes and try again.' },
  });

  // ----- HTML pages -----
  const page = (file) => (req, res) => {
    res.set('Cache-Control', 'no-cache');
    res.sendFile(path.join(PUBLIC_DIR, file));
  };

  app.get('/', async (req, res, next) => {
    const settings = await getSettings(pool);
    if (settings.requireLogin && !req.session.userId) return res.redirect('/login?next=/');
    return page('index.html')(req, res, next);
  });
  app.get('/login', page('login.html'));
  app.get('/admin', (req, res, next) => {
    if (!req.session.userId) return res.redirect('/login?next=/admin');
    return page('admin.html')(req, res, next);
  });

  app.use('/assets', express.static(path.join(PUBLIC_DIR, 'assets'), { maxAge: 0, index: false }));

  // ----- API -----
  app.use('/api/auth', authRouter({ pool, loginLimiter }));
  app.use(portalRouter({ pool, unlockLimiter }));
  app.use('/api/admin', adminRouter({ pool, migrator, faviconFetcher }));

  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof multer.MulterError) {
      const msg = err.code === 'LIMIT_FILE_SIZE' ? 'Icon must be 1 MB or smaller.' : err.message;
      return res.status(400).json({ error: msg });
    }
    if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large') {
      return res.status(400).json({ error: 'Invalid request body.' });
    }
    console.error(err);
    return res.status(500).json({ error: 'Internal server error.' });
  });

  return app;
}

module.exports = { createApp };
