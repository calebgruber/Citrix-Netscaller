'use strict';

const crypto = require('crypto');
const { loadConfig } = require('./src/config');
const { ensureDatabase, createPool } = require('./src/db');
const { Migrator } = require('./src/migrator');
const { getOrCreateInternalSetting } = require('./src/settings');
const { fetchFavicon } = require('./src/favicon');
const { createApp } = require('./src/app');

async function main() {
  const config = loadConfig();
  await ensureDatabase(config.db);
  const migrator = new Migrator(config.db);

  if (config.autoMigrate) {
    const applied = await migrator.migrate();
    if (applied.length) console.log(`Applied migrations: ${applied.join(', ')}`);
  } else {
    const pending = (await migrator.status()).filter((m) => m.status === 'pending');
    if (pending.length) console.warn(`${pending.length} pending migration(s). Run them from Admin > Database.`);
  }

  const pool = createPool(config.db);
  const sessionSecret =
    config.sessionSecret ||
    (await getOrCreateInternalSetting(pool, 'internal_session_secret', () => crypto.randomBytes(48).toString('hex')));

  const app = createApp({ pool, migrator, config, sessionSecret, faviconFetcher: (url) => fetchFavicon(url) });
  app.listen(config.port, config.host, () => {
    console.log(`Apps portal listening on http://${config.host}:${config.port}`);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
