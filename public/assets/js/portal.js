'use strict';

(function () {
  const { api, h, icon, applyTheme, appIcon } = window.Portal;
  const CACHE_KEY = 'portal.cache.v1';
  const TAB_KEY = 'portal.activeTab';

  const state = { data: null, active: null, query: '', lastKey: '', lastFetch: 0 };
  const $tabs = document.getElementById('tabs');
  const $content = document.getElementById('content');
  const $search = document.getElementById('search');

  document.getElementById('brand-mark').append(icon('apps'));
  document.getElementById('search-icon').append(icon('search'));
  document.getElementById('admin-link').append(icon('gear'));

  // ---------- data ----------
  function readCache() {
    try {
      return JSON.parse(localStorage.getItem(CACHE_KEY));
    } catch {
      return null;
    }
  }

  /** Cache for instant start-up; apps of PIN-protected groups are never written to storage. */
  function writeCache(data) {
    try {
      const safe = {
        ...data,
        groups: data.groups.map((g) => (g.locked ? { ...g, unlocked: false, apps: null } : g)),
      };
      localStorage.setItem(CACHE_KEY, JSON.stringify(safe));
    } catch {
      /* storage full or disabled */
    }
  }

  async function load() {
    try {
      const data = await api('GET', '/api/portal');
      state.data = data;
      state.lastFetch = Date.now();
      writeCache(data);
      render();
    } catch (err) {
      if (err.status === 401 && err.data && err.data.loginRequired) {
        localStorage.removeItem(CACHE_KEY);
        window.location.replace('/login?next=/');
        return;
      }
      if (!state.data) renderError(err.message);
    }
  }

  // ---------- helpers ----------
  function groups() {
    return (state.data && state.data.groups) || [];
  }

  /** Updates the group in the *current* data (the view may have been built from an older copy, e.g. the cache). */
  function setGroupState(id, unlocked, apps) {
    const g = groups().find((x) => x.id === id);
    if (!g) return;
    g.unlocked = unlocked;
    g.apps = apps;
    render();
  }

  function pickActive() {
    const gs = groups();
    const fromHash = /^#g(\d+)$/.exec(window.location.hash);
    const candidates = [fromHash && Number(fromHash[1]), state.active, Number(localStorage.getItem(TAB_KEY))];
    for (const id of candidates) if (id && gs.some((g) => g.id === id)) return id;
    return gs.length ? gs[0].id : null;
  }

  function setActive(id, focus) {
    state.active = id;
    localStorage.setItem(TAB_KEY, String(id));
    history.replaceState(null, '', `#g${id}`);
    if (state.query) {
      state.query = '';
      $search.value = '';
    }
    render();
    if (focus) {
      const btn = $tabs.querySelector(`[data-id="${id}"]`);
      if (btn) btn.focus();
    }
  }

  function openUrl(url) {
    window.open(url, '_blank', 'noopener,noreferrer');
  }

  // ---------- rendering ----------
  function renderTabs() {
    const frag = document.createDocumentFragment();
    for (const g of groups()) {
      const selected = g.id === state.active && !state.query;
      const tab = h(
        'button',
        {
          className: 'tab',
          role: 'tab',
          type: 'button',
          'aria-selected': selected ? 'true' : 'false',
          tabindex: selected || (state.query && g === groups()[0]) ? '0' : '-1',
          dataset: { id: String(g.id) },
          title: g.locked ? (g.unlocked ? 'Unlocked group' : 'Locked group — PIN/passcode required') : null,
          onclick: () => setActive(g.id),
        },
        g.locked ? icon(g.unlocked ? 'unlock' : 'lock') : null,
        g.name
      );
      frag.append(tab);
    }
    $tabs.replaceChildren(frag);
    const activeTab = $tabs.querySelector('[aria-selected="true"]');
    if (activeTab) activeTab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function tile(app, groupName) {
    const title = app.requiresInternal ? `${app.url}\nRequires the internal network` : app.url;
    return h(
      'a',
      { className: 'tile', href: app.url, target: '_blank', rel: 'noopener noreferrer', title },
      h('span', { className: 'open-hint' }, icon('external')),
      app.requiresInternal
        ? h('span', { className: 'badge-lock', 'aria-label': 'Requires internal network' }, icon('lock'))
        : null,
      appIcon(app),
      h('span', { className: 'name', text: app.name }),
      app.description ? h('span', { className: 'desc', text: app.description }) : null,
      groupName ? h('span', { className: 'group-label', text: groupName }) : null
    );
  }

  function grid(apps, withGroup) {
    return h('div', { className: 'grid' }, apps.map((a) => tile(a, withGroup ? a._group : null)));
  }

  function emptyView(title, text, withAdminLink) {
    return h(
      'div',
      { className: 'empty view' },
      h('div', { className: 'big-ico' }, icon('apps')),
      h('h2', { text: title }),
      h('p', { text }),
      withAdminLink ? h('a', { className: 'btn', href: '/admin' }, icon('plus'), 'Add apps') : null
    );
  }

  function lockView(group) {
    const isPin = group.lockType === 'pin';
    const input = h('input', {
      type: 'password',
      name: 'secret',
      autocomplete: 'off',
      inputmode: isPin ? 'numeric' : null,
      pattern: isPin ? '[0-9]*' : null,
      maxlength: isPin ? '12' : '128',
      placeholder: isPin ? '••••' : 'Passcode',
      'aria-label': isPin ? 'PIN' : 'Passcode',
      required: true,
    });
    const msg = h('div', { className: 'lock-msg', role: 'alert' });
    const button = h('button', { className: 'btn', type: 'submit' }, icon('unlock'), 'Unlock');
    const form = h(
      'form',
      {
        className: 'lock-form',
        onsubmit: async (e) => {
          e.preventDefault();
          button.disabled = true;
          msg.textContent = '';
          try {
            const res = await api('POST', `/api/portal/groups/${group.id}/unlock`, { secret: input.value });
            setGroupState(group.id, true, res.apps);
          } catch (err) {
            msg.textContent = err.message;
            form.classList.remove('shake');
            void form.offsetWidth;
            form.classList.add('shake');
            input.select();
          } finally {
            button.disabled = false;
          }
        },
      },
      input,
      button
    );
    const view = h(
      'div',
      { className: 'lock-screen view' },
      h('div', { className: 'big-ico' }, icon('lock')),
      h('h2', { text: group.name }),
      h('p', { text: `This group is locked. Enter the ${isPin ? 'PIN' : 'passcode'} to view its apps.` }),
      form,
      msg
    );
    requestAnimationFrame(() => input.focus());
    return view;
  }

  function groupView(group) {
    const head = h(
      'div',
      { className: 'section-head' },
      h('h1', null, group.name, h('span', { className: 'count', text: `${group.apps.length} app${group.apps.length === 1 ? '' : 's'}` })),
      group.locked
        ? h(
            'button',
            {
              className: 'btn secondary sm',
              type: 'button',
              onclick: async () => {
                await api('POST', `/api/portal/groups/${group.id}/lock`).catch(() => {});
                setGroupState(group.id, false, null);
              },
            },
            icon('lock'),
            'Lock'
          )
        : null
    );
    if (!group.apps.length) {
      return h('div', { className: 'view' }, head, emptyView('No apps here yet', 'Add apps to this group from the admin page.', true));
    }
    return h('div', { className: 'view' }, head, grid(group.apps));
  }

  function searchResults() {
    const q = state.query.toLowerCase();
    const results = [];
    for (const g of groups()) {
      if (!g.apps) continue;
      for (const a of g.apps) {
        const hay = `${a.name} ${a.description} ${a.url}`.toLowerCase();
        if (hay.includes(q)) results.push({ ...a, _group: g.name });
      }
    }
    return results;
  }

  function searchView() {
    const results = searchResults();
    const head = h(
      'div',
      { className: 'section-head' },
      h('h1', null, 'Search', h('span', { className: 'count', text: `${results.length} result${results.length === 1 ? '' : 's'} for “${state.query}”` }))
    );
    if (!results.length) {
      return h('div', { className: 'view' }, head, emptyView('No matching apps', 'Locked groups are only searched once unlocked.'));
    }
    return h('div', { className: 'view' }, head, grid(results, true));
  }

  function render() {
    const data = state.data;
    if (!data) return;
    applyTheme(data.settings);
    document.getElementById('portal-title').textContent = data.settings.portalTitle;
    document.title = data.settings.portalTitle;
    state.active = pickActive();
    renderTabs();

    const group = groups().find((g) => g.id === state.active);
    const key = JSON.stringify([state.query, state.query ? groups().map((g) => g.apps) : group]);
    if (key === state.lastKey) return; // nothing changed: avoid re-rendering for smoothness
    state.lastKey = key;

    let view;
    if (state.query) view = searchView();
    else if (!group) view = emptyView('Welcome!', 'You have no app groups yet. Create groups and add your apps in the admin page.', true);
    else if (group.locked && !group.unlocked) view = lockView(group);
    else view = groupView(group);
    $content.replaceChildren(view);
  }

  function renderError(message) {
    $content.replaceChildren(emptyView('Could not load your apps', message));
  }

  // ---------- events ----------
  $search.addEventListener('input', () => {
    state.query = $search.value.trim();
    render();
  });
  $search.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const first = state.query && searchResults()[0];
      if (first) openUrl(first.url);
    } else if (e.key === 'Escape') {
      $search.value = '';
      state.query = '';
      $search.blur();
      render();
    }
  });

  document.addEventListener('keydown', (e) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement && document.activeElement.tagName);
    if (e.key === '/' && !typing) {
      e.preventDefault();
      $search.focus();
    }
  });

  $tabs.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const gs = groups();
    const idx = gs.findIndex((g) => g.id === state.active);
    const next = gs[(idx + (e.key === 'ArrowRight' ? 1 : -1) + gs.length) % gs.length];
    if (next) setActive(next.id, true);
  });

  window.addEventListener('hashchange', () => {
    state.active = null;
    render();
  });

  // Refresh when the browser tab becomes visible again (e.g. new window opened later in the day).
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && Date.now() - state.lastFetch > 30000) load();
  });

  // ---------- start ----------
  const cached = readCache();
  if (cached && Array.isArray(cached.groups)) {
    state.data = cached;
    render();
  }
  load();
})();
