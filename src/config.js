'use strict';

function bool(value, fallback) {
  if (value === undefined || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

function loadConfig(env = process.env) {
  return {
    port: parseInt(env.PORT || '8080', 10),
    host: env.HOST || '0.0.0.0',
    trustProxy: /^\d+$/.test(env.TRUST_PROXY || '') ? parseInt(env.TRUST_PROXY, 10) : bool(env.TRUST_PROXY, false),
    cookieSecure: bool(env.COOKIE_SECURE, false),
    autoMigrate: bool(env.AUTO_MIGRATE, true),
    sessionSecret: env.SESSION_SECRET || '',
    db: {
      host: env.DB_HOST || '127.0.0.1',
      port: parseInt(env.DB_PORT || '3306', 10),
      user: env.DB_USER || 'portal',
      password: env.DB_PASSWORD || '',
      database: env.DB_NAME || 'apps_portal',
      socketPath: env.DB_SOCKET || undefined,
      ssl: bool(env.DB_SSL, false),
      sslCa: env.DB_SSL_CA || '',
      sslRejectUnauthorized: bool(env.DB_SSL_REJECT_UNAUTHORIZED, true),
      allowPublicKeyRetrieval: bool(env.DB_ALLOW_PUBLIC_KEY_RETRIEVAL, false),
    },
  };
}

module.exports = { loadConfig, bool };
