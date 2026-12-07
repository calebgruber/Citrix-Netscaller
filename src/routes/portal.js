'use strict';

const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const { getSettings } = require('../settings');
const { sendImage } = require('../security');

const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MINUTES = 5;

/** A short fingerprint of the PIN hash so that changing a PIN invalidates existing unlocks. */
function pinFingerprint(pinHash) {
  return crypto.createHash('sha256').update(String(pinHash)).digest('hex').slice(0, 16);
}

function isGroupUnlocked(req, group) {
  if (!group.is_locked) return true;
  const entry = req.session.unlocked && req.session.unlocked[group.id];
  return Boolean(entry && entry.exp > Date.now() && entry.fp === pinFingerprint(group.pin_hash));
}

function iconVersion(row) {
  return new Date(row.updated_at).getTime().toString(36);
}

function serializeApp(row) {
  let icon = { type: 'none', src: null };
  if (row.has_icon) icon = { type: 'custom', src: `/icons/app/${row.id}?v=${iconVersion(row)}` };
  else if (row.icon_url) icon = { type: 'url', src: row.icon_url };
  else if (row.has_favicon) icon = { type: 'favicon', src: `/icons/app/${row.id}?v=${iconVersion(row)}` };
  return {
    id: row.id,
    groupId: row.group_id,
    name: row.name,
    url: row.url,
    description: row.description,
    requiresInternal: Boolean(row.requires_internal),
    icon,
  };
}

const APP_COLUMNS =
  'id, group_id, name, url, description, requires_internal, sort_order, icon_url, updated_at, ' +
  'icon_data IS NOT NULL AS has_icon, favicon_data IS NOT NULL AS has_favicon';

async function loadAppsByGroup(pool, groupIds) {
  const byGroup = new Map(groupIds.map((id) => [id, []]));
  if (!groupIds.length) return byGroup;
  const [rows] = await pool.query(
    `SELECT ${APP_COLUMNS} FROM apps WHERE group_id IN (?) ORDER BY sort_order, name, id`,
    [groupIds]
  );
  for (const row of rows) byGroup.get(row.group_id).push(serializeApp(row));
  return byGroup;
}

function portalRouter({ pool, unlockLimiter }) {
  const router = express.Router();

  async function requirePortalAccess(req, res, next) {
    const settings = await getSettings(pool);
    if (settings.requireLogin && !req.session.userId) {
      return res.status(401).json({ error: 'Login required.', loginRequired: true });
    }
    req.portalSettings = settings;
    return next();
  }

  router.get('/api/portal', requirePortalAccess, async (req, res) => {
    const [groups] = await pool.query(
      'SELECT id, name, sort_order, is_locked, lock_type, pin_hash FROM app_groups ORDER BY sort_order, id'
    );
    const visible = groups.filter((g) => isGroupUnlocked(req, g)).map((g) => g.id);
    const apps = await loadAppsByGroup(pool, visible);
    const s = req.portalSettings;
    res.set('Cache-Control', 'no-store');
    res.json({
      settings: { portalTitle: s.portalTitle, accentColor: s.accentColor, theme: s.theme },
      user: req.session.userId ? { username: req.session.username } : null,
      groups: groups.map((g) => {
        const unlocked = isGroupUnlocked(req, g);
        return {
          id: g.id,
          name: g.name,
          locked: Boolean(g.is_locked),
          lockType: g.lock_type,
          unlocked,
          apps: unlocked ? apps.get(g.id) : null,
        };
      }),
    });
  });

  router.post('/api/portal/groups/:id/unlock', unlockLimiter, requirePortalAccess, async (req, res) => {
    const id = Number(req.params.id);
    const secret = req.body && req.body.secret;
    if (!Number.isInteger(id) || typeof secret !== 'string' || !secret || secret.length > 128) {
      return res.status(400).json({ error: 'A PIN or passcode is required.' });
    }
    const [[group]] = await pool.query('SELECT id, is_locked, pin_hash FROM app_groups WHERE id = ?', [id]);
    if (!group) return res.status(404).json({ error: 'Group not found.' });
    if (!group.is_locked) return res.json({ ok: true, apps: (await loadAppsByGroup(pool, [id])).get(id) });

    // Atomically reserve an attempt *before* the (slow) hash comparison so concurrent guesses
    // can never exceed MAX_FAILED_ATTEMPTS per lockout window.
    const [reserved] = await pool.query(
      'UPDATE app_groups SET failed_attempts = failed_attempts + 1 ' +
        'WHERE id = ? AND failed_attempts < ? AND (locked_until IS NULL OR locked_until <= NOW())',
      [id, MAX_FAILED_ATTEMPTS]
    );
    if (reserved.affectedRows !== 1) {
      // Attempts exhausted: make sure a lockout window is in place, then report it.
      await pool.query(
        'UPDATE app_groups SET failed_attempts = 0, locked_until = NOW() + INTERVAL ? MINUTE ' +
          'WHERE id = ? AND (locked_until IS NULL OR locked_until <= NOW())',
        [LOCKOUT_MINUTES, id]
      );
      const [[lock]] = await pool.query(
        'SELECT GREATEST(1, TIMESTAMPDIFF(SECOND, NOW(), locked_until)) AS seconds FROM app_groups WHERE id = ?',
        [id]
      );
      const retryAfter = Math.max(1, Number(lock && lock.seconds) || 1);
      res.set('Retry-After', String(retryAfter));
      return res.status(429).json({ error: `Too many attempts. Try again in ${Math.ceil(retryAfter / 60)} minute(s).` });
    }

    const ok = group.pin_hash ? await bcrypt.compare(secret, group.pin_hash) : false;
    if (!ok) {
      const [locked] = await pool.query(
        'UPDATE app_groups SET failed_attempts = 0, locked_until = NOW() + INTERVAL ? MINUTE ' +
          'WHERE id = ? AND failed_attempts >= ?',
        [LOCKOUT_MINUTES, id, MAX_FAILED_ATTEMPTS]
      );
      if (locked.affectedRows) {
        return res.status(429).json({ error: `Too many attempts. Group locked for ${LOCKOUT_MINUTES} minutes.` });
      }
      const [[row]] = await pool.query('SELECT failed_attempts FROM app_groups WHERE id = ?', [id]);
      const attemptsLeft = Math.max(0, MAX_FAILED_ATTEMPTS - (row ? row.failed_attempts : MAX_FAILED_ATTEMPTS));
      return res.status(401).json({ error: 'Incorrect PIN or passcode.', attemptsLeft });
    }
    await pool.query('UPDATE app_groups SET failed_attempts = 0, locked_until = NULL WHERE id = ?', [id]);
    req.session.unlocked = req.session.unlocked || {};
    req.session.unlocked[id] = {
      exp: Date.now() + req.portalSettings.unlockMinutes * 60 * 1000,
      fp: pinFingerprint(group.pin_hash),
    };
    return res.json({ ok: true, apps: (await loadAppsByGroup(pool, [id])).get(id) });
  });

  router.post('/api/portal/groups/:id/lock', (req, res) => {
    if (req.session.unlocked) delete req.session.unlocked[req.params.id];
    res.json({ ok: true });
  });

  router.get('/icons/app/:id', requirePortalAccess, async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(404).end();
    const [[row]] = await pool.query(
      'SELECT a.id, a.icon_data, a.icon_mime, a.favicon_data, a.favicon_mime, a.updated_at, ' +
        'g.id AS gid, g.is_locked, g.pin_hash FROM apps a JOIN app_groups g ON g.id = a.group_id WHERE a.id = ?',
      [id]
    );
    // Admins may preview icons of locked groups; everyone else must unlock the group first.
    if (!row || (!req.session.userId && !isGroupUnlocked(req, { id: row.gid, is_locked: row.is_locked, pin_hash: row.pin_hash }))) {
      return res.status(404).end();
    }
    const etag = `"${row.id}-${iconVersion(row)}"`;
    if (req.get('If-None-Match') === etag) return res.status(304).end();
    if (row.icon_data) return sendImage(res, row.icon_mime, row.icon_data, etag);
    if (row.favicon_data) return sendImage(res, row.favicon_mime, row.favicon_data, etag);
    return res.status(404).end();
  });

  return router;
}

module.exports = { portalRouter, serializeApp, APP_COLUMNS, pinFingerprint };
