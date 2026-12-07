'use strict';

(function () {
  const { api, h, icon, applyTheme, toast, appIcon, getCsrfToken } = window.Portal;
  const $ = (id) => document.getElementById(id);

  const state = { groups: [], selected: null, drag: null };

  function hydrateIcons(root) {
    for (const el of (root || document).querySelectorAll('[data-icon]')) {
      el.replaceWith(icon(el.dataset.icon));
    }
  }

  // ---------- navigation ----------
  function showPane(name) {
    if (!$(`pane-${name}`)) name = 'apps';
    for (const btn of document.querySelectorAll('#side-nav button')) btn.classList.toggle('active', btn.dataset.pane === name);
    for (const pane of document.querySelectorAll('.pane')) pane.classList.toggle('active', pane.id === `pane-${name}`);
    history.replaceState(null, '', name === 'apps' ? '#' : `#${name}`);
    if (name === 'database') loadMigrations();
    if (name === 'settings') loadSettings();
  }

  $('side-nav').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-pane]');
    if (btn) showPane(btn.dataset.pane);
  });

  $('logout').addEventListener('click', async () => {
    await api('POST', '/api/auth/logout').catch(() => {});
    window.location.replace('login.html');
  });

  function confirmDialog(title, text, okLabel) {
    const dlg = $('confirm-dialog');
    $('confirm-title').textContent = title;
    $('confirm-text').textContent = text;
    dlg.querySelector('button[value="ok"]').textContent = okLabel || 'Delete';
    dlg.returnValue = '';
    dlg.showModal();
    return new Promise((resolve) => {
      dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok'), { once: true });
    });
  }

  function handleAuthError(err) {
    if (err.status === 401) window.location.replace('login.html?next=admin.html');
  }

  // ---------- groups & apps ----------
  async function loadGroups() {
    try {
      const data = await api('GET', '/api/admin/groups');
      state.groups = data.groups;
      if (!state.groups.some((g) => g.id === state.selected)) state.selected = state.groups.length ? state.groups[0].id : null;
      renderGroups();
      renderApps();
    } catch (err) {
      handleAuthError(err);
      toast(err.message, 'error');
    }
  }

  function selectedGroup() {
    return state.groups.find((g) => g.id === state.selected) || null;
  }

  function actionButton(name, label, onclick, cls) {
    return h(
      'button',
      {
        type: 'button',
        title: label,
        'aria-label': label,
        className: cls,
        onclick: (e) => {
          e.stopPropagation();
          onclick();
        },
      },
      icon(name)
    );
  }

  function renderGroups() {
    const list = $('group-list');
    if (!state.groups.length) {
      list.replaceChildren(h('li', { className: 'list-empty', text: 'No groups yet. Create your first group to get started.' }));
      return;
    }
    list.replaceChildren(
      ...state.groups.map((g) =>
        h(
          'li',
          {
            className: `row${g.id === state.selected ? ' selected' : ''}`,
            draggable: 'true',
            tabindex: '0',
            dataset: { id: String(g.id), type: 'group' },
            onclick: () => {
              state.selected = g.id;
              renderGroups();
              renderApps();
            },
            onkeydown: (e) => {
              if (e.key === 'Enter') e.currentTarget.click();
            },
          },
          h('span', { className: 'grip' }, icon('grip')),
          h(
            'span',
            { className: 'main' },
            h('span', { className: 'title' }, g.locked ? icon('lock') : null, h('span', { text: g.name })),
            h('span', {
              className: 'sub',
              text: `${g.apps.length} app${g.apps.length === 1 ? '' : 's'}${g.locked ? ` · ${g.lockType === 'pin' ? 'PIN' : 'passcode'} locked` : ''}`,
            })
          ),
          h(
            'span',
            { className: 'row-actions' },
            actionButton('edit', 'Edit group', () => openGroupDialog(g)),
            actionButton('trash', 'Delete group', () => deleteGroup(g), 'del')
          )
        )
      )
    );
  }

  function renderApps() {
    const group = selectedGroup();
    const list = $('app-list');
    $('apps-title').textContent = group ? `Apps in “${group.name}”` : 'Apps';
    $('add-app').disabled = !group;
    if (!group) {
      list.replaceChildren(h('li', { className: 'list-empty', text: 'Create a group first, then add apps to it.' }));
      return;
    }
    if (!group.apps.length) {
      list.replaceChildren(h('li', { className: 'list-empty', text: 'No apps in this group yet. Click “Add app”.' }));
      return;
    }
    list.replaceChildren(
      ...group.apps.map((a) => {
        const ico = appIcon(a);
        ico.classList.add('sm');
        return h(
          'li',
          {
            className: 'row',
            draggable: 'true',
            dataset: { id: String(a.id), type: 'app' },
            ondblclick: () => openAppDialog(a),
          },
          h('span', { className: 'grip' }, icon('grip')),
          ico,
          h(
            'span',
            { className: 'main' },
            h('span', { className: 'title' }, h('span', { text: a.name }), a.requiresInternal ? icon('lock') : null),
            h('span', { className: 'sub', text: a.url })
          ),
          h(
            'span',
            { className: 'row-actions' },
            h('a', { href: a.url, target: '_blank', rel: 'noopener noreferrer', title: 'Open', 'aria-label': 'Open', className: 'open' }, icon('external')),
            actionButton('edit', 'Edit app', () => openAppDialog(a)),
            actionButton('trash', 'Delete app', () => deleteApp(a), 'del')
          )
        );
      })
    );
  }

  async function deleteGroup(g) {
    const ok = await confirmDialog(`Delete “${g.name}”?`, `This also deletes the ${g.apps.length} app(s) in this group.`);
    if (!ok) return;
    try {
      await api('DELETE', `/api/admin/groups/${g.id}`);
      toast('Group deleted', 'success');
      loadGroups();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function deleteApp(a) {
    const ok = await confirmDialog(`Delete “${a.name}”?`, 'The app will be removed from your portal.');
    if (!ok) return;
    try {
      await api('DELETE', `/api/admin/apps/${a.id}`);
      toast('App deleted', 'success');
      loadGroups();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  // ----- drag & drop ordering -----
  function setupSortable(list, type) {
    list.addEventListener('dragstart', (e) => {
      const row = e.target.closest('.row');
      if (!row) return;
      state.drag = { type: row.dataset.type, id: Number(row.dataset.id), row, list, before: orderOf(list) };
      row.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', row.dataset.id);
    });
    list.addEventListener('dragover', (e) => {
      const d = state.drag;
      if (!d) return;
      const over = e.target.closest('.row');
      if (d.type === type && d.list === list) {
        e.preventDefault();
        if (!over || over === d.row) return;
        const rect = over.getBoundingClientRect();
        const after = e.clientY > rect.top + rect.height / 2;
        list.insertBefore(d.row, after ? over.nextSibling : over);
      } else if (d.type === 'app' && type === 'group' && over && Number(over.dataset.id) !== state.selected) {
        e.preventDefault();
        for (const r of list.querySelectorAll('.drop-target')) if (r !== over) r.classList.remove('drop-target');
        over.classList.add('drop-target');
      }
    });
    list.addEventListener('dragleave', (e) => {
      const over = e.target.closest('.row');
      if (over && !over.contains(e.relatedTarget)) over.classList.remove('drop-target');
    });
    list.addEventListener('drop', async (e) => {
      const d = state.drag;
      if (!d) return;
      e.preventDefault();
      if (d.type === 'app' && type === 'group') {
        const over = e.target.closest('.row');
        if (over) over.classList.remove('drop-target');
        const target = over && state.groups.find((g) => g.id === Number(over.dataset.id));
        if (!target) return;
        // Tell dragend not to save the source list order (which still contains this app).
        d.handled = true;
        try {
          await api('POST', '/api/admin/apps/reorder', { groupId: target.id, ids: [...target.apps.map((a) => a.id), d.id] });
          toast(`Moved to “${target.name}”`, 'success');
        } catch (err) {
          toast(err.message, 'error');
        }
        loadGroups();
      }
    });
    list.addEventListener('dragend', async () => {
      const d = state.drag;
      state.drag = null;
      if (!d || d.list !== list) return;
      d.row.classList.remove('dragging');
      if (d.handled) return;
      const after = orderOf(list);
      if (after.join(',') === d.before.join(',')) return;
      try {
        if (type === 'group') await api('POST', '/api/admin/groups/reorder', { ids: after });
        else await api('POST', '/api/admin/apps/reorder', { groupId: state.selected, ids: after });
      } catch (err) {
        toast(err.message, 'error');
      }
      loadGroups();
    });
  }

  function orderOf(list) {
    return [...list.querySelectorAll('.row')].map((r) => Number(r.dataset.id));
  }

  // ----- group dialog -----
  let editingGroup = null;
  function updateLockFields() {
    const locked = $('g-locked').checked;
    $('g-lock-fields').hidden = !locked;
    const isPin = $('g-type').value === 'pin';
    const secret = $('g-secret');
    $('g-secret-label').textContent = isPin ? 'PIN' : 'Passcode';
    secret.setAttribute('inputmode', isPin ? 'numeric' : 'text');
    const keeps = editingGroup && editingGroup.hasPin && editingGroup.lockType === $('g-type').value;
    secret.placeholder = keeps ? 'Leave blank to keep current' : isPin ? '4-12 digits' : '4+ characters';
    $('g-secret-hint').textContent = isPin
      ? 'Digits only. You will be asked for it when opening this tab.'
      : 'Any text, at least 4 characters.';
  }
  $('g-locked').addEventListener('change', updateLockFields);
  $('g-type').addEventListener('change', updateLockFields);

  function openGroupDialog(group) {
    editingGroup = group || null;
    const form = $('group-form');
    form.reset();
    $('group-error').textContent = '';
    $('group-dialog-title').textContent = group ? 'Edit group' : 'New group';
    $('g-name').value = group ? group.name : '';
    $('g-locked').checked = Boolean(group && group.locked);
    $('g-type').value = group ? group.lockType : 'pin';
    updateLockFields();
    $('group-dialog').showModal();
  }

  $('group-form').addEventListener('submit', async (e) => {
    if (!e.submitter || e.submitter.value !== 'save') return;
    e.preventDefault();
    const body = {
      name: $('g-name').value.trim(),
      locked: $('g-locked').checked,
      lockType: $('g-type').value,
      secret: $('g-secret').value,
    };
    $('group-save').disabled = true;
    try {
      if (editingGroup) await api('PUT', `/api/admin/groups/${editingGroup.id}`, body);
      else {
        const res = await api('POST', '/api/admin/groups', body);
        state.selected = res.id;
      }
      $('group-dialog').close();
      toast('Group saved', 'success');
      loadGroups();
    } catch (err) {
      $('group-error').textContent = err.message;
    } finally {
      $('group-save').disabled = false;
    }
  });
  $('add-group').addEventListener('click', () => openGroupDialog(null));

  // ----- app dialog -----
  let editingApp = null;
  let removeIcon = false;
  let previewObjectUrl = null;

  function iconSourceLabel(app) {
    if (!app || !app.icon) return 'Automatic: site favicon, or a coloured letter tile.';
    return {
      custom: 'Using your uploaded icon.',
      url: 'Using your custom icon URL.',
      favicon: 'Using the site’s favicon (fetched automatically).',
      none: 'Automatic: site favicon, or a coloured letter tile.',
    }[app.icon.type];
  }

  function updatePreview() {
    const name = $('ap-name').value.trim() || 'App';
    const url = $('ap-url').value.trim() || 'https://invalid.local/';
    const file = $('ap-file').files[0];
    const iconUrl = $('ap-icon-url').value.trim();
    let preview;
    if (previewObjectUrl) {
      URL.revokeObjectURL(previewObjectUrl);
      previewObjectUrl = null;
    }
    if (file) {
      previewObjectUrl = URL.createObjectURL(file);
      preview = { name, url, icon: { type: 'custom', src: previewObjectUrl } };
      $('ap-icon-source').textContent = 'New upload (saved when you click Save).';
    } else if (iconUrl) {
      preview = { name, url, icon: { type: 'url', src: iconUrl } };
      $('ap-icon-source').textContent = 'Using your custom icon URL.';
    } else if (editingApp && !removeIcon && editingApp.icon.type === 'custom') {
      preview = { name, url, icon: editingApp.icon };
      $('ap-icon-source').textContent = iconSourceLabel(editingApp);
    } else if (editingApp && editingApp.icon.type === 'favicon' && editingApp.url === url) {
      preview = { name, url, icon: editingApp.icon };
      $('ap-icon-source').textContent = iconSourceLabel(editingApp);
    } else {
      preview = { name, url, icon: { type: 'none', src: null } };
      $('ap-icon-source').textContent = iconSourceLabel(null);
    }
    $('ap-preview').replaceChildren(appIcon(preview));
    $('ap-remove-icon').hidden = !(file || iconUrl || (editingApp && !removeIcon && editingApp.icon.type === 'custom'));
  }

  let previewTimer;
  for (const id of ['ap-name', 'ap-url', 'ap-icon-url']) {
    $(id).addEventListener('input', () => {
      clearTimeout(previewTimer);
      previewTimer = setTimeout(updatePreview, 350);
    });
  }
  $('ap-file').addEventListener('change', updatePreview);
  $('ap-remove-icon').addEventListener('click', () => {
    removeIcon = true;
    $('ap-file').value = '';
    $('ap-icon-url').value = '';
    updatePreview();
  });
  $('ap-refetch').addEventListener('click', async () => {
    if (!editingApp) return;
    const btn = $('ap-refetch');
    btn.disabled = true;
    try {
      const res = await api('POST', `/api/admin/apps/${editingApp.id}/favicon`);
      editingApp = res.app;
      toast(res.found ? 'Favicon updated' : 'No favicon found for this site', res.found ? 'success' : 'error');
      updatePreview();
      loadGroups();
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      btn.disabled = false;
    }
  });

  function openAppDialog(app) {
    editingApp = app || null;
    removeIcon = false;
    const form = $('app-form');
    form.reset();
    $('app-error').textContent = '';
    $('app-dialog-title').textContent = app ? 'Edit app' : 'Add app';
    const select = $('ap-group');
    select.replaceChildren(...state.groups.map((g) => h('option', { value: String(g.id), text: g.name })));
    select.value = String(app ? app.groupId : state.selected);
    $('ap-name').value = app ? app.name : '';
    $('ap-url').value = app ? app.url : '';
    $('ap-desc').value = app ? app.description : '';
    $('ap-internal').checked = Boolean(app && app.requiresInternal);
    $('ap-icon-url').value = app && app.icon.type === 'url' ? app.icon.src : '';
    $('ap-refetch').hidden = !app;
    updatePreview();
    $('app-dialog').showModal();
  }

  $('app-dialog').addEventListener('close', () => {
    if (previewObjectUrl) URL.revokeObjectURL(previewObjectUrl);
    previewObjectUrl = null;
  });

  $('app-form').addEventListener('submit', async (e) => {
    if (!e.submitter || e.submitter.value !== 'save') return;
    e.preventDefault();
    const fd = new FormData();
    fd.append('name', $('ap-name').value.trim());
    fd.append('url', $('ap-url').value.trim());
    fd.append('description', $('ap-desc').value.trim());
    fd.append('groupId', $('ap-group').value);
    fd.append('requiresInternal', $('ap-internal').checked ? '1' : '0');
    fd.append('iconUrl', $('ap-icon-url').value.trim());
    if (removeIcon) fd.append('removeIcon', '1');
    const file = $('ap-file').files[0];
    if (file) fd.append('icon', file);
    $('app-save').disabled = true;
    try {
      if (editingApp) await api('PUT', `/api/admin/apps/${editingApp.id}`, fd);
      else await api('POST', '/api/admin/apps', fd);
      $('app-dialog').close();
      toast('App saved', 'success');
      loadGroups();
      // The favicon is fetched in the background; refresh once more to show it.
      setTimeout(loadGroups, 4000);
    } catch (err) {
      $('app-error').textContent = err.message;
    } finally {
      $('app-save').disabled = false;
    }
  });
  $('add-app').addEventListener('click', () => openAppDialog(null));

  // ---------- settings ----------
  async function loadSettings() {
    try {
      const { settings } = await api('GET', '/api/admin/settings');
      const form = $('settings-form');
      form.portalTitle.value = settings.portalTitle;
      form.accentColor.value = settings.accentColor;
      form.theme.value = settings.theme;
      form.unlockMinutes.value = settings.unlockMinutes;
      form.requireLogin.checked = settings.requireLogin;
      applyBranding(settings);
    } catch (err) {
      handleAuthError(err);
    }
  }

  function applyBranding(settings) {
    applyTheme(settings);
    $('portal-title').textContent = settings.portalTitle;
    document.title = `Admin — ${settings.portalTitle}`;
  }

  $('settings-form').accentColor.addEventListener('input', (e) => applyTheme({ accentColor: e.target.value }));

  $('settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    $('settings-error').textContent = '';
    try {
      const { settings } = await api('PUT', '/api/admin/settings', {
        portalTitle: form.portalTitle.value.trim(),
        accentColor: form.accentColor.value,
        theme: form.theme.value,
        unlockMinutes: Number(form.unlockMinutes.value),
        requireLogin: form.requireLogin.checked,
      });
      applyBranding(settings);
      try {
        localStorage.removeItem('portal.cache.v1');
      } catch {
        /* ignore */
      }
      toast('Settings saved', 'success');
    } catch (err) {
      $('settings-error').textContent = err.message;
    }
  });

  // ---------- account ----------
  $('password-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    $('password-error').textContent = '';
    if (form.newPassword.value !== form.confirm.value) {
      $('password-error').textContent = 'New passwords do not match.';
      return;
    }
    try {
      await api('POST', '/api/admin/account/password', {
        currentPassword: form.currentPassword.value,
        newPassword: form.newPassword.value,
      });
      form.reset();
      toast('Password changed. Other sessions were signed out.', 'success');
    } catch (err) {
      $('password-error').textContent = err.message;
    }
  });

  // ---------- database migrations ----------
  function fmtDate(value) {
    return value ? new Date(value).toLocaleString() : '—';
  }

  function renderMigrations(data) {
    const pill = $('pending-pill');
    pill.hidden = !data.pending;
    pill.textContent = String(data.pending);
    const runBtn = $('run-migrations');
    runBtn.disabled = !data.pending;
    runBtn.lastChild.textContent = data.pending ? `Run ${data.pending} pending migration${data.pending === 1 ? '' : 's'}` : 'Database is up to date';
    $('migrations-body').replaceChildren(
      ...data.migrations.map((m) => {
        let status;
        if (m.status === 'applied' && m.checksumMismatch) status = h('span', { className: 'pill warn', title: 'The file changed after it was applied', text: 'Applied (modified)' });
        else if (m.status === 'applied') status = h('span', { className: 'pill ok', text: 'Applied' });
        else if (m.status === 'pending') status = h('span', { className: 'pill warn', text: 'Pending' });
        else status = h('span', { className: 'pill bad', title: 'Recorded in the database but the file is missing', text: 'Missing file' });
        return h(
          'tr',
          null,
          h('td', null, h('code', { text: m.version })),
          h('td', { text: m.name }),
          h('td', null, status),
          h('td', { text: fmtDate(m.appliedAt) }),
          h('td', { text: m.executionMs === null ? '—' : `${m.executionMs} ms` }),
          h(
            'td',
            null,
            m.file ? h('button', { className: 'btn ghost sm', type: 'button', onclick: () => viewMigration(m.version) }, 'View SQL') : null
          )
        );
      })
    );
  }

  async function loadMigrations() {
    $('migrations-error').textContent = '';
    try {
      renderMigrations(await api('GET', '/api/admin/migrations'));
    } catch (err) {
      handleAuthError(err);
      $('migrations-error').textContent = err.message;
    }
  }

  async function viewMigration(version) {
    try {
      const m = await api('GET', `/api/admin/migrations/${encodeURIComponent(version)}`);
      $('sql-title').textContent = m.file;
      $('sql-body').textContent = m.sql;
      $('sql-dialog').showModal();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  $('run-migrations').addEventListener('click', async () => {
    const ok = await confirmDialog('Run pending migrations?', 'Back up your database first. Migrations are applied in order and cannot be undone automatically.', 'Run migrations');
    if (!ok) return;
    const btn = $('run-migrations');
    btn.disabled = true;
    $('migrations-error').textContent = '';
    try {
      const res = await api('POST', '/api/admin/migrations/run');
      renderMigrations(res);
      toast(res.applied.length ? `Applied ${res.applied.length} migration(s)` : 'Nothing to apply', 'success');
    } catch (err) {
      $('migrations-error').textContent = err.message;
      loadMigrations();
    }
  });

  // ---------- start ----------
  hydrateIcons();
  $('brand-mark').append(icon('apps'));
  $('logout').append(icon('logout'));
  setupSortable($('group-list'), 'group');
  setupSortable($('app-list'), 'app');

  getCsrfToken(true).then((status) => {
    if (!status.authenticated) {
      window.location.replace('login.html?next=admin.html');
      return;
    }
    $('user-chip').textContent = status.username;
    loadGroups();
    loadSettings();
    api('GET', '/api/admin/migrations').then(renderMigrations).catch(() => {});
    showPane(window.location.hash.slice(1) || 'apps');
  }).catch((err) => {
    document.querySelector('.admin-main').replaceChildren(
      h('div', { className: 'form-error', role: 'alert', text: `Unable to load login status. Check the server configuration and try again. ${err.message}` })
    );
  });
})();
