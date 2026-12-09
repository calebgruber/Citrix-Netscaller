'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const publicDir = path.join(__dirname, '..', 'public');
const loginScript = fs.readFileSync(path.join(publicDir, 'assets/js/login.js'), 'utf8');

async function loginRedirect(query, status, submit = false) {
  const redirects = [];
  const elements = new Map();
  function element(id) {
    if (!elements.has(id)) elements.set(id, {
      append() {}, setAttribute() {},
      addEventListener(type, handler) { this[type] = handler; },
    });
    return elements.get(id);
  }
  const form = element('login-form');
  Object.assign(form, {
    username: { value: 'admin' }, password: { value: 'secret', select() {} },
    confirm: { value: 'secret' }, setupKey: { value: 'x'.repeat(32) },
  });
  const window = {
    location: { search: query, replace: value => redirects.push(value) },
    Portal: {
      api: async () => ({}), icon: () => ({}), applyTheme() {},
      getCsrfToken: async () => ({ portalTitle: 'Portal', ...status }),
    },
  };
  vm.runInNewContext(loginScript, {
    window, URLSearchParams, document: { getElementById: element },
  });
  await new Promise(resolve => setImmediate(resolve));
  if (submit) await form.submit({ preventDefault() {} });
  return redirects;
}

test('login redirects only to approved local clean URLs', async () => {
  for (const [query, expected] of [
    ['?next=portal', './'], ['?next=index.html', './'], ['?next=admin', 'admin'],
    ['?next=https%3A%2F%2Fevil.example', 'admin'],
    ['?next=%2F%2Fevil.example', 'admin'], ['?next=..%2Fadmin', 'admin'],
  ]) {
    assert.deepEqual(await loginRedirect(query, { authenticated: true }), [expected]);
    assert.deepEqual(await loginRedirect(query, {}, true), [expected]);
  }
  assert.deepEqual(await loginRedirect('?next=portal', { setupRequired: true }, true), ['admin']);
});

test('relative assets, API and links resolve within root and subdirectory deployments', () => {
  for (const base of ['https://example.test/', 'https://example.test/nested/']) {
    for (const page of ['', 'admin', 'login']) {
      const location = new URL(page, base);
      for (const relative of ['assets/css/app.css', 'assets/js/common.js', 'api.php?route=%2Fapi%2Fportal', 'admin', 'login']) {
        assert.equal(new URL(relative, location).href, new URL(relative, base).href);
      }
      assert.equal(new URL('./', location).href, base);
    }
  }
  for (const name of ['index.html', 'admin.html', 'login.html']) {
    const html = fs.readFileSync(path.join(publicDir, name), 'utf8');
    assert.doesNotMatch(html, /(?:href|src)="(?:index|admin|login)\.html/);
  }
});
