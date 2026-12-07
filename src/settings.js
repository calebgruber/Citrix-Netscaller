'use strict';

const DEFAULTS = {
  portal_title: 'Apps Portal',
  accent_color: '#0a7bc2',
  theme: 'light',
  require_login: '0',
  unlock_minutes: '15',
};

const VALIDATORS = {
  portal_title: (v) => {
    const s = String(v ?? '').trim();
    return s.length >= 1 && s.length <= 60 ? s : null;
  },
  accent_color: (v) => (/^#[0-9a-fA-F]{6}$/.test(String(v)) ? String(v).toLowerCase() : null),
  theme: (v) => (['light', 'dark', 'auto'].includes(v) ? v : null),
  require_login: (v) => (v === true || v === '1' || v === 1 ? '1' : v === false || v === '0' || v === 0 ? '0' : null),
  unlock_minutes: (v) => {
    const n = Number(v);
    return Number.isInteger(n) && n >= 1 && n <= 1440 ? String(n) : null;
  },
};

async function getRawSettings(pool) {
  const [rows] = await pool.query('SELECT setting_key, setting_value FROM settings');
  const out = {};
  for (const r of rows) out[r.setting_key] = r.setting_value;
  return out;
}

/** Returns the user-editable settings with proper types. Internal keys (e.g. secrets) are never included. */
async function getSettings(pool) {
  const raw = { ...DEFAULTS, ...(await getRawSettings(pool)) };
  return {
    portalTitle: raw.portal_title,
    accentColor: raw.accent_color,
    theme: raw.theme,
    requireLogin: raw.require_login === '1',
    unlockMinutes: parseInt(raw.unlock_minutes, 10) || 15,
  };
}

const API_TO_KEY = {
  portalTitle: 'portal_title',
  accentColor: 'accent_color',
  theme: 'theme',
  requireLogin: 'require_login',
  unlockMinutes: 'unlock_minutes',
};

/** Validates and saves settings. Returns { errors } when invalid. */
async function updateSettings(pool, input) {
  const updates = [];
  const errors = [];
  for (const [apiKey, key] of Object.entries(API_TO_KEY)) {
    if (input[apiKey] === undefined) continue;
    const value = VALIDATORS[key](input[apiKey]);
    if (value === null) errors.push(`Invalid value for ${apiKey}.`);
    else updates.push([key, value]);
  }
  if (errors.length) return { errors };
  for (const [key, value] of updates) {
    await pool.query(
      'INSERT INTO settings (setting_key, setting_value) VALUES (?, ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)',
      [key, value]
    );
  }
  return { errors: [] };
}

async function getOrCreateInternalSetting(pool, key, factory) {
  const [rows] = await pool.query('SELECT setting_value FROM settings WHERE setting_key = ?', [key]);
  if (rows.length) return rows[0].setting_value;
  await pool.query('INSERT IGNORE INTO settings (setting_key, setting_value) VALUES (?, ?)', [key, factory()]);
  const [again] = await pool.query('SELECT setting_value FROM settings WHERE setting_key = ?', [key]);
  return again[0].setting_value;
}

module.exports = { getSettings, updateSettings, getOrCreateInternalSetting };
