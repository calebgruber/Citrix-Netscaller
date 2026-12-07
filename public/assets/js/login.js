'use strict';

(function () {
  const { api, icon, getCsrfToken } = window.Portal;
  const form = document.getElementById('login-form');
  const $error = document.getElementById('error');
  const $submit = document.getElementById('submit');
  const $confirmField = document.getElementById('confirm-field');
  document.getElementById('brand-mark').append(icon('apps'));

  const params = new URLSearchParams(window.location.search);
  // Only allow redirects to known local pages (prevents open redirects).
  const next = ['/', '/admin'].includes(params.get('next')) ? params.get('next') : '/admin';
  let setupMode = false;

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
      $submit.textContent = 'Create account';
    }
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
    $submit.disabled = true;
    try {
      await api('POST', setupMode ? '/api/auth/setup' : '/api/auth/login', { username, password });
      window.location.replace(setupMode ? '/admin' : next);
    } catch (err) {
      $error.textContent = err.message;
      form.password.select();
    } finally {
      $submit.disabled = false;
    }
  });
})();
