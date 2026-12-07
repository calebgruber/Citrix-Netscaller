'use strict';

/* Shared helpers for the portal, login and admin pages. No inline HTML is ever built from data. */
(function () {
  let csrfToken = null;

  async function getCsrfToken(force) {
    if (!csrfToken || force) {
      return api('GET', '/api/auth/status');
    }
    return null;
  }

  function setCsrfToken(token) {
    if (token) csrfToken = token;
  }

  function apiUrl(route, methodOverride) {
    const [path, query] = route.split('?', 2);
    const params = new URLSearchParams(query || '');
    params.set('route', path);
    if (methodOverride) params.set('_method', methodOverride);
    return `api.php?${params}`;
  }

  async function api(method, route, body) {
    const opts = { method, credentials: 'same-origin', headers: { Accept: 'application/json' }, cache: 'no-store' };
    if (method !== 'GET') {
      if (!csrfToken) await getCsrfToken();
      opts.headers['X-CSRF-Token'] = csrfToken;
    }
    if (body instanceof FormData) {
      opts.body = body;
      if (method === 'PUT') opts.method = 'POST';
    }
    else if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    const res = await fetch(apiUrl(route, opts.method !== method ? method : null), opts);
    let data = {};
    try {
      data = await res.json();
    } catch {
      data = {};
    }
    if (data && data.csrfToken) csrfToken = data.csrfToken;
    if (!res.ok) {
      const err = new Error((data && data.error) || `Request failed (${res.status})`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  /** Tiny DOM builder: h('div', { className: 'x', onclick: fn }, 'text', childNode) */
  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const [key, value] of Object.entries(attrs)) {
        if (value === undefined || value === null || value === false) continue;
        if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2), value);
        else if (key === 'className') el.className = value;
        else if (key === 'dataset') Object.assign(el.dataset, value);
        else if (key === 'text') el.textContent = value;
        else if (value === true) el.setAttribute(key, '');
        else el.setAttribute(key, String(value));
      }
    }
    for (const child of children.flat()) {
      if (child === null || child === undefined || child === false) continue;
      el.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return el;
  }

  const ICONS = {
    lock: 'M12 2a5 5 0 0 0-5 5v3H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8a2 2 0 0 0-2-2h-1V7a5 5 0 0 0-5-5Zm-3 8V7a3 3 0 0 1 6 0v3H9Zm3 4a2 2 0 0 1 1 3.73V19h-2v-1.27A2 2 0 0 1 12 14Z',
    unlock: 'M12 2a5 5 0 0 0-5 5h2a3 3 0 0 1 6 0v3H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8a2 2 0 0 0-2-2h-1V7a5 5 0 0 0-5-5Zm0 12a2 2 0 0 1 1 3.73V19h-2v-1.27A2 2 0 0 1 12 14Z',
    search: 'M10 2a8 8 0 0 1 6.32 12.9l5.39 5.4-1.42 1.4-5.39-5.38A8 8 0 1 1 10 2Zm0 2a6 6 0 1 0 0 12 6 6 0 0 0 0-12Z',
    gear: 'M19.43 12.98a7.8 7.8 0 0 0 0-1.96l2.11-1.65a.5.5 0 0 0 .12-.64l-2-3.46a.5.5 0 0 0-.61-.22l-2.49 1a7.3 7.3 0 0 0-1.69-.98l-.38-2.65A.5.5 0 0 0 14 2h-4a.5.5 0 0 0-.49.42l-.38 2.65c-.61.25-1.17.58-1.69.98l-2.49-1a.5.5 0 0 0-.61.22l-2 3.46a.5.5 0 0 0 .12.64l2.11 1.65a7.9 7.9 0 0 0 0 1.96l-2.11 1.65a.5.5 0 0 0-.12.64l2 3.46c.12.22.39.3.61.22l2.49-1c.52.4 1.08.73 1.69.98l.38 2.65c.03.24.24.42.49.42h4c.25 0 .46-.18.49-.42l.38-2.65c.61-.25 1.17-.58 1.69-.98l2.49 1c.22.08.49 0 .61-.22l2-3.46a.5.5 0 0 0-.12-.64l-2.11-1.65ZM12 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7Z',
    external: 'M14 3h7v7h-2V6.41l-9.29 9.3-1.42-1.42L17.59 5H14V3ZM5 5h6v2H5v12h12v-6h2v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z',
    grip: 'M9 4a2 2 0 1 1 0 4 2 2 0 0 1 0-4Zm6 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4ZM9 10a2 2 0 1 1 0 4 2 2 0 0 1 0-4Zm6 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4Zm-6 6a2 2 0 1 1 0 4 2 2 0 0 1 0-4Zm6 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4Z',
    edit: 'M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25ZM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83Z',
    trash: 'M6 19a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7H6v12ZM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4Z',
    plus: 'M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6V5Z',
    logout: 'M10 17v-2h4v-6h-4V7l-5 5 5 5Zm9-14H12v2h7v14h-7v2h7a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2Z',
    apps: 'M4 4h4v4H4V4Zm6 0h4v4h-4V4Zm6 0h4v4h-4V4ZM4 10h4v4H4v-4Zm6 0h4v4h-4v-4Zm6 0h4v4h-4v-4ZM4 16h4v4H4v-4Zm6 0h4v4h-4v-4Zm6 0h4v4h-4v-4Z',
    db: 'M12 2C7.58 2 4 3.79 4 6v12c0 2.21 3.58 4 8 4s8-1.79 8-4V6c0-2.21-3.58-4-8-4Zm0 2c3.87 0 6 1.5 6 2s-2.13 2-6 2-6-1.5-6-2 2.13-2 6-2Zm6 14c0 .5-2.13 2-6 2s-6-1.5-6-2v-2.23C7.61 16.55 9.72 17 12 17s4.39-.45 6-1.23V18Zm0-5c0 .5-2.13 2-6 2s-6-1.5-6-2v-2.23C7.61 11.55 9.72 12 12 12s4.39-.45 6-1.23V13Z',
    user: 'M12 12a5 5 0 1 0 0-10 5 5 0 0 0 0 10Zm0 2c-3.33 0-10 1.67-10 5v3h20v-3c0-3.33-6.67-5-10-5Z',
    sliders: 'M3 17v2h6v-2H3ZM3 5v2h10V5H3Zm10 16v-2h8v-2h-8v-2h-2v6h2ZM7 9v2H3v2h4v2h2V9H7Zm14 4v-2H11v2h10Zm-6-4h2V7h4V5h-4V3h-2v6Z',
    refresh: 'M17.65 6.35A7.96 7.96 0 0 0 12 4a8 8 0 1 0 7.73 10h-2.08A6 6 0 1 1 12 6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35Z',
    close: 'M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12 19 6.41Z',
  };

  function icon(name, extraClass) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', `ico${extraClass ? ` ${extraClass}` : ''}`);
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', ICONS[name] || '');
    svg.append(path);
    return svg;
  }

  function applyTheme(settings) {
    if (!settings) return;
    const root = document.documentElement;
    if (/^#[0-9a-f]{6}$/i.test(settings.accentColor || '')) root.style.setProperty('--accent', settings.accentColor);
    if (settings.theme) root.dataset.theme = settings.theme;
  }

  let toastTimer;
  function toast(message, kind) {
    let el = document.getElementById('toast');
    if (!el) {
      el = h('div', { id: 'toast', className: 'toast', role: 'status', 'aria-live': 'polite' });
      document.body.append(el);
    }
    el.textContent = message;
    el.className = `toast show ${kind || ''}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.className = 'toast';
    }, 3200);
  }

  /** Deterministic pleasant colour for letter avatars. */
  function colorFor(text) {
    let hash = 0;
    for (const ch of String(text)) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
    return `hsl(${Math.abs(hash) % 360} 55% 45%)`;
  }

  function letterAvatar(name) {
    const letters = String(name || '?')
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0].toUpperCase())
      .join('');
    const el = h('span', { className: 'letter-icon', text: letters || '?' });
    el.style.setProperty('background', colorFor(name));
    return el;
  }

  /**
   * Builds the icon for an app. Priority: custom upload / icon URL / cached favicon (server) →
   * site's /favicon.ico loaded directly by the browser → coloured letter avatar.
   */
  function appIcon(app) {
    const wrap = h('span', { className: 'app-icon', 'aria-hidden': 'true' });
    const sources = [];
    if (app.icon && app.icon.src) {
      sources.push(/^\/icons\/app\/[^/?#]+(?:\?|$)/.test(app.icon.src) ? apiUrl(app.icon.src) : app.icon.src);
    }
    if (!app.icon || app.icon.type === 'none' || app.icon.type === 'url') {
      try {
        sources.push(new URL('/favicon.ico', app.url).toString());
      } catch {
        /* ignore */
      }
    }
    // The letter avatar shows instantly; a real image fades in over it once (and if) it loads.
    const fallback = letterAvatar(app.name);
    wrap.append(fallback);
    let i = 0;
    const tryNext = () => {
      if (i >= sources.length) return;
      const img = h('img', { alt: '', decoding: 'async', referrerpolicy: 'no-referrer', draggable: 'false' });
      img.addEventListener('load', () => {
        // Some servers return a 1x1 placeholder; treat it as missing.
        if (img.naturalWidth <= 1) {
          img.remove();
          i += 1;
          tryNext();
          return;
        }
        wrap.classList.add('has-img');
      });
      img.addEventListener('error', () => {
        img.remove();
        i += 1;
        tryNext();
      });
      img.src = sources[i];
      wrap.append(img);
    };
    tryNext();
    return wrap;
  }

  window.Portal = { api, h, icon, applyTheme, toast, appIcon, letterAvatar, getCsrfToken, setCsrfToken };
})();
