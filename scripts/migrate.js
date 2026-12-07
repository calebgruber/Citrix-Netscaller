'use strict';

// CLI equivalent of Admin > Database: `npm run migrate` (apply pending) or `npm run migrate -- --status`.
const { loadConfig } = require('../src/config');
const { ensureDatabase } = require('../src/db');
const { Migrator } = require('../src/migrator');

async function main() {
  const config = loadConfig();
  await ensureDatabase(config.db);
  const migrator = new Migrator(config.db);
  if (process.argv.includes('--status')) {
    for (const m of await migrator.status()) {
      console.log(`${m.version}  ${m.status.padEnd(8)}  ${m.name}${m.checksumMismatch ? '  (modified after apply)' : ''}`);
    }
    return;
  }
  const applied = await migrator.migrate();
  console.log(applied.length ? `Applied: ${applied.join(', ')}` : 'Database is up to date.');
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
