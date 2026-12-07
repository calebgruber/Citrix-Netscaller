'use strict';

(function () {
  const { api, icon, getCsrfToken } = window.Portal;
  const form = document.getElementById('login-form');
  const $error = document.getElementById('error');
  const $submit = document.getElementById('submit');
  const $confirmField = document.getElementById('confirm-field');
  const $setupKeyField = document.getElementById('setup-key-field');
  document.getElementById('brand-mark').append(icon('apps'));

  const params = new URLSearchParams(window.location.search);
  // Only allow redirects to known local pages (prevents open redirects).
  const next = params.get('next') === 'index.html' ? 'index.html' : 'admin.html';
  let setupMode = false;

  $submit.disabled = true;
  getCsrfToken(true).then((status) => {
    window.Portal.applyTheme({ accentColor: status.accentColor });
    document.getElementById('brand-title').textContent = status.portalTitle;
    document.title = `${status.portalTitle} — Log On`;
    if (status.authenticated) {
      window.location.replace(next);
      return;
    }
    if (status.setupRequired) {
      setupMode = true;
      document.getElementById('heading').textContent = 'Create your admin account';
      document.getElementById('subheading').textContent = 'First-time setup: this account manages your portal.';
      document.getElementById('password').setAttribute('autocomplete', 'new-password');
      $confirmField.hidden = false;
      $setupKeyField.hidden = false;
      $submit.textContent = 'Create account';
    }
    $submit.disabled = false;
  }).catch((err) => {
    $error.textContent = `Unable to load setup or login status. Check the server configuration and try again. ${err.message}`;
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    $error.textContent = '';
    const username = form.username.value.trim();
    const password = form.password.value;
    if (!username || !password) {
      $error.textContent = 'Enter your user name and password.';
      return;
    }
    if (setupMode && password !== form.confirm.value) {
      $error.textContent = 'Passwords do not match.';
      return;
    }
    if (setupMode && form.setupKey.value.length < 32) {
      $error.textContent = 'Enter a setup key of at least 32 characters.';
      return;
    }
    $submit.disabled = true;
    try {
      const body = { username, password };
      if (setupMode) body.setupKey = form.setupKey.value;
      await api('POST', setupMode ? '/api/auth/setup' : '/api/auth/login', body);
      window.location.replace(setupMode ? 'admin.html' : next);
    } catch (err) {
      $error.textContent = err.message;
      form.password.select();
    } finally {
      $submit.disabled = false;
    }
  });
})();
