'use strict';

// Integration tests. They need a MySQL server; configure it with the usual DB_* variables
// (DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_SOCKET, ...). The database named by TEST_DB_NAME
// (default "apps_portal_test") is DROPPED and recreated, so never point it at real data.
// The tests are skipped when the database cannot be reached.

const test = require('node:test');
const assert = require('node:assert/strict');
const mysql = require('mysql2/promise');
const request = require('supertest');
const { loadConfig } = require('../src/config');
const { connectionOptions, createPool } = require('../src/db');
const { Migrator } = require('../src/migrator');
const { createApp } = require('../src/app');

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

const config = loadConfig(process.env);
config.db.database = process.env.TEST_DB_NAME || 'apps_portal_test';
config.cookieSecure = false;

let pool;
let app;
let skipReason = null;

async function resetDatabase() {
  if (!/test/i.test(config.db.database)) throw new Error('TEST_DB_NAME must contain "test"; it is dropped by the tests.');
  const conn = await mysql.createConnection(connectionOptions(config.db, { withDatabase: false }));
  try {
    await conn.query(`DROP DATABASE IF EXISTS \`${config.db.database}\``);
    await conn.query(`CREATE DATABASE \`${config.db.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  } finally {
    await conn.end();
  }
}

test.before(async () => {
  try {
    await resetDatabase();
  } catch (err) {
    skipReason = `MySQL not available for integration tests: ${err.message}`;
    return;
  }
  const migrator = new Migrator(config.db);
  await migrator.migrate();
  pool = createPool(config.db);
  app = createApp({
    pool,
    migrator,
    config,
    sessionSecret: 'test-secret-'.repeat(4),
    faviconFetcher: null,
    rateLimits: { login: 1000, unlock: 1000, general: 100000 },
  });
});

test.after(async () => {
  if (pool) await pool.end();
});

/** Returns a cookie-keeping agent plus a helper that sends the CSRF header. */
async function client() {
  const agent = request.agent(app);
  const status = await agent.get('/api/auth/status').expect(200);
  const c = { agent, csrf: status.body.csrfToken, status: status.body };
  c.send = (method, url) => agent[method](url).set('X-CSRF-Token', c.csrf);
  return c;
}

async function admin() {
  const c = await client();
  const res = await c.send('post', '/api/auth/login').send({ username: 'admin', password: 'correct horse battery' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  c.csrf = res.body.csrfToken;
  return c;
}

test('portal integration', async (t) => {
  if (skipReason) {
    t.skip(skipReason);
    return;
  }

  await t.test('first-run setup creates exactly one admin', async () => {
    const c = await client();
    assert.equal(c.status.setupRequired, true);
    await c.send('post', '/api/auth/setup').send({ username: 'admin', password: 'short' }).expect(400);
    const res = await c.send('post', '/api/auth/setup').send({ username: 'admin', password: 'correct horse battery' });
    assert.equal(res.status, 201);
    const again = await client();
    assert.equal(again.status.setupRequired, false);
    await again.send('post', '/api/auth/setup').send({ username: 'evil', password: 'another password!' }).expect(409);
  });

  await t.test('state-changing requests require a CSRF token', async () => {
    const c = await client();
    await c.agent.post('/api/auth/login').send({ username: 'admin', password: 'correct horse battery' }).expect(403);
    await c.agent
      .post('/api/auth/login')
      .set('X-CSRF-Token', 'wrong')
      .send({ username: 'admin', password: 'correct horse battery' })
      .expect(403);
  });

  await t.test('login rejects bad credentials and admin API requires login', async () => {
    const c = await client();
    await c.send('post', '/api/auth/login').send({ username: 'admin', password: 'nope nope nope' }).expect(401);
    await c.send('post', '/api/auth/login').send({ username: 'ghost', password: 'nope nope nope' }).expect(401);
    await c.agent.get('/api/admin/groups').expect(401);
    const page = await c.agent.get('/admin').expect(302);
    assert.equal(page.headers.location, '/login?next=/admin');
  });

  let groupId;
  let lockedId;
  let appId;

  await t.test('admin can manage groups and apps', async () => {
    const c = await admin();
    let res = await c.send('post', '/api/admin/groups').send({ name: 'Work' }).expect(201);
    groupId = res.body.id;
    await c.send('post', '/api/admin/groups').send({ name: '' }).expect(400);
    await c.send('post', '/api/admin/groups').send({ name: 'Bad', locked: true, lockType: 'pin', secret: '12ab' }).expect(400);
    await c.send('post', '/api/admin/groups').send({ name: 'Bad', locked: true, lockType: 'pin' }).expect(400);
    res = await c
      .send('post', '/api/admin/groups')
      .send({ name: 'Private', locked: true, lockType: 'pin', secret: '2468' })
      .expect(201);
    lockedId = res.body.id;

    res = await c
      .send('post', '/api/admin/apps')
      .send({ name: 'Router', url: 'http://192.168.1.1', groupId, requiresInternal: true, description: 'LAN' })
      .expect(201);
    appId = res.body.app.id;
    assert.equal(res.body.app.url, 'http://192.168.1.1/');
    assert.equal(res.body.app.requiresInternal, true);
    assert.deepEqual(res.body.app.icon, { type: 'none', src: null });

    await c.send('post', '/api/admin/apps').send({ name: 'XSS', url: 'javascript:alert(1)', groupId }).expect(400);
    await c
      .send('post', '/api/admin/apps')
      .send({ name: 'X', url: 'https://x.com', groupId, iconUrl: 'javascript:alert(1)' })
      .expect(400);
    await c.send('post', '/api/admin/apps').send({ name: 'Orphan', url: 'https://x.com', groupId: 99999 }).expect(400);

    res = await c
      .send('post', '/api/admin/apps')
      .send({ name: 'Payroll', url: 'https://payroll.example.com', groupId: lockedId })
      .expect(201);

    res = await c
      .send('put', `/api/admin/apps/${appId}`)
      .send({ iconUrl: 'https://cdn.example.com/router.png' })
      .expect(200);
    assert.deepEqual(res.body.app.icon, { type: 'url', src: 'https://cdn.example.com/router.png' });

    res = await c.agent.get('/api/admin/groups').expect(200);
    const names = res.body.groups.map((g) => g.name);
    assert.deepEqual(names, ['Work', 'Private']);
    assert.equal(res.body.groups[1].locked, true);
    assert.equal(res.body.groups[1].apps.length, 1, 'admin sees apps of locked groups');
    assert.equal(JSON.stringify(res.body).includes('pin_hash'), false);

    await c.send('post', '/api/admin/groups/reorder').send({ ids: [lockedId, groupId] }).expect(200);
    res = await c.agent.get('/api/admin/groups').expect(200);
    assert.deepEqual(res.body.groups.map((g) => g.id), [lockedId, groupId]);
  });

  await t.test('uploaded icons override other icons and are served safely', async () => {
    const c = await admin();
    await c
      .send('put', `/api/admin/apps/${appId}`)
      .attach('icon', Buffer.from('<html><script>alert(1)</script></html>'), 'evil.png')
      .expect(400);
    let res = await c.send('put', `/api/admin/apps/${appId}`).attach('icon', PNG, 'icon.png').expect(200);
    assert.equal(res.body.app.icon.type, 'custom');
    const icon = await c.agent.get(res.body.app.icon.src).expect(200);
    assert.equal(icon.headers['content-type'], 'image/png');
    assert.equal(icon.headers['x-content-type-options'], 'nosniff');
    assert.match(icon.headers['content-security-policy'], /sandbox/);

    res = await c.send('put', `/api/admin/apps/${appId}`).field('removeIcon', '1').expect(200);
    assert.equal(res.body.app.icon.type, 'url');
  });

  await t.test('locked groups hide their apps until the PIN is entered', async () => {
    const c = await client();
    let res = await c.agent.get('/api/portal').expect(200);
    const locked = res.body.groups.find((g) => g.id === lockedId);
    assert.equal(locked.locked, true);
    assert.equal(locked.unlocked, false);
    assert.equal(locked.apps, null);
    assert.equal(JSON.stringify(res.body).includes('payroll'), false);
    const open = res.body.groups.find((g) => g.id === groupId);
    assert.equal(open.apps[0].name, 'Router');
    assert.equal(open.apps[0].requiresInternal, true);

    const [[payroll]] = await pool.query('SELECT id FROM apps WHERE group_id = ?', [lockedId]);
    await pool.query('UPDATE apps SET icon_data = ?, icon_mime = ? WHERE id = ?', [PNG, 'image/png', payroll.id]);
    await c.agent.get(`/icons/app/${payroll.id}`).expect(404);

    res = await c.send('post', `/api/portal/groups/${lockedId}/unlock`).send({ secret: '0000' }).expect(401);
    assert.equal(res.body.attemptsLeft, 4);
    await c.send('post', `/api/portal/groups/${lockedId}/unlock`).send({ secret: '2468' }).expect(200);
    res = await c.agent.get('/api/portal').expect(200);
    const unlocked = res.body.groups.find((g) => g.id === lockedId);
    assert.equal(unlocked.unlocked, true);
    assert.equal(unlocked.apps[0].name, 'Payroll');
    await c.agent.get(`/icons/app/${payroll.id}`).expect(200);

    await c.send('post', `/api/portal/groups/${lockedId}/lock`).expect(200);
    res = await c.agent.get('/api/portal').expect(200);
    assert.equal(res.body.groups.find((g) => g.id === lockedId).apps, null);

    // Changing the PIN invalidates existing unlocks.
    await c.send('post', `/api/portal/groups/${lockedId}/unlock`).send({ secret: '2468' }).expect(200);
    const a = await admin();
    await a.send('put', `/api/admin/groups/${lockedId}`).send({ secret: '1357' }).expect(200);
    res = await c.agent.get('/api/portal').expect(200);
    assert.equal(res.body.groups.find((g) => g.id === lockedId).unlocked, false);
  });

  await t.test('too many wrong PINs temporarily lock the group', async () => {
    const c = await client();
    for (let i = 0; i < 4; i++) {
      await c.send('post', `/api/portal/groups/${lockedId}/unlock`).send({ secret: '9999' }).expect(401);
    }
    await c.send('post', `/api/portal/groups/${lockedId}/unlock`).send({ secret: '9999' }).expect(429);
    await c.send('post', `/api/portal/groups/${lockedId}/unlock`).send({ secret: '1357' }).expect(429);
    await pool.query('UPDATE app_groups SET failed_attempts = 0, locked_until = NULL WHERE id = ?', [lockedId]);
    await c.send('post', `/api/portal/groups/${lockedId}/unlock`).send({ secret: '1357' }).expect(200);
  });

  await t.test('concurrent wrong PINs cannot bypass the attempt limit', async () => {
    const c = await client();
    const results = await Promise.all(
      Array.from({ length: 12 }, () =>
        c.send('post', `/api/portal/groups/${lockedId}/unlock`).send({ secret: '9999' })
      )
    );
    const statuses = results.map((r) => r.status);
    assert.ok(statuses.every((s) => s === 401 || s === 429), statuses.join(','));
    assert.ok(statuses.filter((s) => s === 401).length <= 4, statuses.join(','));
    await c.send('post', `/api/portal/groups/${lockedId}/unlock`).send({ secret: '1357' }).expect(429);
    await pool.query('UPDATE app_groups SET failed_attempts = 0, locked_until = NULL WHERE id = ?', [lockedId]);
  });

  await t.test('settings are validated and require_login gates the portal', async () => {
    const a = await admin();
    await a.send('put', '/api/admin/settings').send({ accentColor: 'red' }).expect(400);
    await a.send('put', '/api/admin/settings').send({ unlockMinutes: 0 }).expect(400);
    await a.send('put', '/api/admin/settings').send({ theme: 'neon' }).expect(400);
    let res = await a
      .send('put', '/api/admin/settings')
      .send({ portalTitle: 'My Apps', accentColor: '#FF0000', theme: 'dark', requireLogin: true })
      .expect(200);
    assert.equal(res.body.settings.accentColor, '#ff0000');
    assert.equal(res.body.settings.requireLogin, true);

    const anon = await client();
    assert.equal(anon.status.portalTitle, 'My Apps');
    await anon.agent.get('/api/portal').expect(401);
    res = await anon.agent.get('/').expect(302);
    assert.equal(res.headers.location, '/login?next=/');
    await a.agent.get('/api/portal').expect(200);

    await a.send('put', '/api/admin/settings').send({ requireLogin: false }).expect(200);
    await anon.agent.get('/api/portal').expect(200);
  });

  await t.test('migrations can be inspected and run from the admin API', async () => {
    const a = await admin();
    let res = await a.agent.get('/api/admin/migrations').expect(200);
    assert.equal(res.body.pending, 0);
    assert.ok(res.body.migrations.every((m) => m.status === 'applied'));

    res = await a.agent.get('/api/admin/migrations/001').expect(200);
    assert.match(res.body.sql, /CREATE TABLE/);
    await a.agent.get('/api/admin/migrations/999').expect(404);

    await pool.query("DELETE FROM schema_migrations WHERE version = '002'");
    res = await a.agent.get('/api/admin/migrations').expect(200);
    assert.equal(res.body.pending, 1);

    await a.agent.post('/api/admin/migrations/run').expect(403);
    res = await a.send('post', '/api/admin/migrations/run').expect(200);
    assert.deepEqual(res.body.applied, ['002']);
    assert.equal(res.body.pending, 0);
    const settings = await a.agent.get('/api/admin/settings').expect(200);
    assert.equal(settings.body.settings.portalTitle, 'My Apps', 're-running keeps existing settings');
  });

  await t.test('deleting a group removes its apps', async () => {
    const a = await admin();
    await a.send('delete', `/api/admin/groups/${groupId}`).expect(200);
    const [[{ n }]] = await pool.query('SELECT COUNT(*) AS n FROM apps WHERE group_id = ?', [groupId]);
    assert.equal(n, 0);
  });

  await t.test('changing the password signs out other sessions', async () => {
    const other = await admin();
    const a = await admin();
    await a
      .send('post', '/api/admin/account/password')
      .send({ currentPassword: 'wrong password', newPassword: 'brand new password' })
      .expect(401);
    await a
      .send('post', '/api/admin/account/password')
      .send({ currentPassword: 'correct horse battery', newPassword: 'brand new password' })
      .expect(200);
    await a.agent.get('/api/admin/groups').expect(200);
    await other.agent.get('/api/admin/groups').expect(401);
    await a.send('post', '/api/admin/account/password')
      .send({ currentPassword: 'brand new password', newPassword: 'correct horse battery' })
      .expect(200);
  });

  await t.test('security headers are set', async () => {
    const res = await request(app).get('/').expect(200);
    assert.match(res.headers['content-security-policy'], /script-src 'self'/);
    assert.match(res.headers['content-security-policy'], /frame-ancestors 'none'/);
    assert.equal(res.headers['x-powered-by'], undefined);
    assert.equal(res.headers['referrer-policy'], 'no-referrer');
  });
});
