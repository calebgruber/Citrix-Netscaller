'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeHttpUrl, sniffImageMime } = require('../src/security');
const { extractIconLinks, fetchFavicon } = require('../src/favicon');
const { loadMigrationFiles } = require('../src/migrator');
const { loadConfig } = require('../src/config');

test('normalizeHttpUrl only accepts absolute http(s) URLs', () => {
  assert.equal(normalizeHttpUrl('https://example.com'), 'https://example.com/');
  assert.equal(normalizeHttpUrl('  http://10.0.0.1:8080/x  '), 'http://10.0.0.1:8080/x');
  for (const bad of ['javascript:alert(1)', 'data:text/html,hi', 'ftp://x', '/relative', '', null, 42, 'http://']) {
    assert.equal(normalizeHttpUrl(bad), null, String(bad));
  }
  assert.equal(normalizeHttpUrl('https://a.com/' + 'x'.repeat(2100)), null);
});

test('sniffImageMime detects images by magic bytes', () => {
  assert.equal(sniffImageMime(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])), 'image/png');
  assert.equal(sniffImageMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
  assert.equal(sniffImageMime(Buffer.from('GIF89a')), 'image/gif');
  assert.equal(sniffImageMime(Buffer.from('RIFF\0\0\0\0WEBPVP8 ')), 'image/webp');
  assert.equal(sniffImageMime(Buffer.from([0, 0, 1, 0, 1, 0])), 'image/x-icon');
  assert.equal(sniffImageMime(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), 'image/svg+xml');
  assert.equal(sniffImageMime(Buffer.from('<html><script>alert(1)</script>')), null);
  assert.equal(sniffImageMime(Buffer.from('ab')), null);
});

test('extractIconLinks resolves and prefers the largest icon', () => {
  const html = `<head>
    <link rel="icon" href="/favicon-16.png" sizes="16x16">
    <link rel="stylesheet" href="/style.css">
    <link href="icons/big.png" rel="icon" sizes="192x192">
    <link rel="apple-touch-icon" href="https://cdn.example.com/touch.png">
  </head>`;
  assert.deepEqual(extractIconLinks(html, 'https://example.com/app/'), [
    'https://example.com/app/icons/big.png',
    'https://cdn.example.com/touch.png',
    'https://example.com/favicon-16.png',
  ]);
});

test('fetchFavicon uses page icons and falls back to /favicon.ico', async () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url === 'https://example.com/') {
      return new Response('<link rel="icon" href="/missing.png">', { headers: { 'content-type': 'text/html' } });
    }
    if (url === 'https://example.com/favicon.ico') return new Response(png, { headers: { 'content-type': 'image/png' } });
    return new Response('nope', { status: 404 });
  };
  const icon = await fetchFavicon('https://example.com/', { fetchImpl });
  assert.equal(icon.mime, 'image/png');
  assert.deepEqual(Buffer.from(icon.data), png);
  assert.ok(calls.includes('https://example.com/missing.png'));
  assert.equal(await fetchFavicon('javascript:alert(1)', { fetchImpl }), null);
});

test('migration files are discovered in version order', () => {
  const files = loadMigrationFiles();
  assert.ok(files.length >= 2);
  assert.deepEqual(
    files.map((f) => f.version),
    [...files.map((f) => f.version)].sort((a, b) => Number(a) - Number(b))
  );
  for (const f of files) assert.match(f.checksum, /^[0-9a-f]{64}$/);
});

test('loadConfig parses environment values', () => {
  const c = loadConfig({ PORT: '9000', COOKIE_SECURE: 'true', TRUST_PROXY: '1', AUTO_MIGRATE: '0', DB_NAME: 'x' });
  assert.equal(c.port, 9000);
  assert.equal(c.cookieSecure, true);
  assert.equal(c.trustProxy, 1);
  assert.equal(c.autoMigrate, false);
  assert.equal(c.db.database, 'x');
  assert.equal(c.db.allowPublicKeyRetrieval, false);
});
