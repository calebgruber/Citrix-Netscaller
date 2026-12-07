'use strict';

const express = require('express');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const { requireAdmin, normalizeHttpUrl, sniffImageMime } = require('../security');
const { getSettings, updateSettings } = require('../settings');
const { validatePassword, BCRYPT_ROUNDS } = require('./auth');
const { serializeApp, APP_COLUMNS } = require('./portal');

const MAX_ICON_BYTES = 1024 * 1024;
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_ICON_BYTES, files: 1, fields: 20 },
});

const PIN_RE = /^\d{4,12}$/;

function badRequest(res, error) {
  return res.status(400).json({ error });
}

function parseId(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function truthy(v) {
  return v === true || v === 'true' || v === '1' || v === 1 || v === 'on';
}

function cleanText(value, max) {
  if (value === undefined || value === null) return '';
  return String(value).trim().slice(0, max);
}

function validateSecret(lockType, secret) {
  if (lockType === 'pin' && !PIN_RE.test(secret)) return 'PIN must be 4-12 digits.';
  if (lockType === 'passcode' && (secret.length < 4 || secret.length > 128)) {
    return 'Passcode must be 4-128 characters.';
  }
  return null;
}

function adminRouter({ pool, migrator, faviconFetcher }) {
  const router = express.Router();
  router.use(requireAdmin);

  async function refreshFavicon(id, url) {
    if (!faviconFetcher) return false;
    const icon = await faviconFetcher(url).catch(() => null);
    await pool.query(
      'UPDATE apps SET favicon_data = ?, favicon_mime = ?, favicon_fetched_at = NOW() WHERE id = ? AND url = ?',
      [icon ? icon.data : null, icon ? icon.mime : null, id, url]
    );
    return Boolean(icon);
  }

  async function loadApp(id) {
    const [[row]] = await pool.query(`SELECT ${APP_COLUMNS} FROM apps WHERE id = ?`, [id]);
    return row ? serializeApp(row) : null;
  }

  // ----- Groups & apps overview -----
  router.get('/groups', async (req, res) => {
    const [groups] = await pool.query(
      'SELECT id, name, sort_order, is_locked, lock_type, pin_hash IS NOT NULL AS has_pin FROM app_groups ORDER BY sort_order, id'
    );
    const [apps] = await pool.query(`SELECT ${APP_COLUMNS} FROM apps ORDER BY sort_order, name, id`);
    const byGroup = new Map(groups.map((g) => [g.id, []]));
    for (const a of apps) if (byGroup.has(a.group_id)) byGroup.get(a.group_id).push(serializeApp(a));
    res.json({
      groups: groups.map((g) => ({
        id: g.id,
        name: g.name,
        locked: Boolean(g.is_locked),
        lockType: g.lock_type,
        hasPin: Boolean(g.has_pin),
        apps: byGroup.get(g.id),
      })),
    });
  });

  async function groupPayload(req, existing) {
    const body = req.body || {};
    const name = cleanText(body.name ?? (existing && existing.name), 100);
    if (!name) return { error: 'Group name is required.' };
    const locked = body.locked === undefined ? Boolean(existing && existing.is_locked) : truthy(body.locked);
    const lockType = body.lockType ?? (existing ? existing.lock_type : 'pin');
    if (!['pin', 'passcode'].includes(lockType)) return { error: 'Lock type must be "pin" or "passcode".' };
    let pinHash = existing ? existing.pin_hash : null;
    if (!locked) pinHash = null;
    else {
      const secret = typeof body.secret === 'string' ? body.secret : '';
      const lockTypeChanged = existing && existing.lock_type !== lockType;
      if (secret) {
        const err = validateSecret(lockType, secret);
        if (err) return { error: err };
        pinHash = await bcrypt.hash(secret, BCRYPT_ROUNDS);
      } else if (!pinHash || lockTypeChanged) {
        return { error: lockType === 'pin' ? 'A PIN is required for a locked group.' : 'A passcode is required for a locked group.' };
      }
    }
    return { name, locked, lockType, pinHash };
  }

  router.post('/groups', async (req, res) => {
    const p = await groupPayload(req, null);
    if (p.error) return badRequest(res, p.error);
    const [[{ next_order: nextOrder }]] = await pool.query('SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_order FROM app_groups');
    const [result] = await pool.query(
      'INSERT INTO app_groups (name, sort_order, is_locked, lock_type, pin_hash) VALUES (?, ?, ?, ?, ?)',
      [p.name, nextOrder, p.locked ? 1 : 0, p.lockType, p.pinHash]
    );
    res.status(201).json({ id: result.insertId });
  });

  router.put('/groups/:id', async (req, res) => {
    const id = parseId(req.params.id);
    const [[existing]] = await pool.query('SELECT * FROM app_groups WHERE id = ?', [id]);
    if (!existing) return res.status(404).json({ error: 'Group not found.' });
    const p = await groupPayload(req, existing);
    if (p.error) return badRequest(res, p.error);
    await pool.query(
      'UPDATE app_groups SET name = ?, is_locked = ?, lock_type = ?, pin_hash = ?, failed_attempts = 0, locked_until = NULL WHERE id = ?',
      [p.name, p.locked ? 1 : 0, p.lockType, p.pinHash, id]
    );
    res.json({ ok: true });
  });

  router.delete('/groups/:id', async (req, res) => {
    const [result] = await pool.query('DELETE FROM app_groups WHERE id = ?', [parseId(req.params.id)]);
    if (!result.affectedRows) return res.status(404).json({ error: 'Group not found.' });
    res.json({ ok: true });
  });

  router.post('/groups/reorder', async (req, res) => {
    const ids = req.body && req.body.ids;
    if (!Array.isArray(ids) || ids.length > 1000 || !ids.every((i) => parseId(i))) return badRequest(res, 'ids must be an array of group ids.');
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      for (let i = 0; i < ids.length; i += 1) {
        await conn.query('UPDATE app_groups SET sort_order = ? WHERE id = ?', [i, ids[i]]);
      }
      await conn.commit();
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
    res.json({ ok: true });
  });

  // ----- Apps -----
  async function appPayload(req, existing) {
    const body = req.body || {};
    const name = cleanText(body.name ?? (existing && existing.name), 100);
    if (!name) return { error: 'App name is required.' };
    const url = normalizeHttpUrl(body.url ?? (existing && existing.url));
    if (!url) return { error: 'URL must be a valid http:// or https:// address.' };
    const groupId = parseId(body.groupId ?? (existing && existing.group_id));
    if (!groupId) return { error: 'A group is required.' };
    const [[group]] = await pool.query('SELECT id FROM app_groups WHERE id = ?', [groupId]);
    if (!group) return { error: 'Group not found.' };
    const description = cleanText(body.description ?? (existing && existing.description), 255);
    const requiresInternal =
      body.requiresInternal === undefined ? Boolean(existing && existing.requires_internal) : truthy(body.requiresInternal);

    let iconUrl = existing ? existing.icon_url : null;
    if (body.iconUrl !== undefined) {
      if (String(body.iconUrl).trim() === '') iconUrl = null;
      else {
        iconUrl = normalizeHttpUrl(body.iconUrl);
        if (!iconUrl) return { error: 'Icon URL must be a valid http:// or https:// address.' };
      }
    }

    let iconData = existing ? existing.icon_data : null;
    let iconMime = existing ? existing.icon_mime : null;
    if (truthy(body.removeIcon)) {
      iconData = null;
      iconMime = null;
    }
    if (req.file) {
      const mime = sniffImageMime(req.file.buffer);
      if (!mime) return { error: 'Icon must be a PNG, JPEG, GIF, WebP, ICO or SVG image.' };
      iconData = req.file.buffer;
      iconMime = mime;
    }
    return { name, url, groupId, description, requiresInternal, iconUrl, iconData, iconMime };
  }

  router.post('/apps', upload.single('icon'), async (req, res) => {
    const p = await appPayload(req, null);
    if (p.error) return badRequest(res, p.error);
    const [[{ next_order: nextOrder }]] = await pool.query('SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_order FROM apps WHERE group_id = ?', [p.groupId]);
    const [result] = await pool.query(
      'INSERT INTO apps (group_id, name, url, description, requires_internal, sort_order, icon_url, icon_data, icon_mime) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [p.groupId, p.name, p.url, p.description, p.requiresInternal ? 1 : 0, nextOrder, p.iconUrl, p.iconData, p.iconMime]
    );
    refreshFavicon(result.insertId, p.url).catch(() => {});
    res.status(201).json({ app: await loadApp(result.insertId) });
  });

  router.put('/apps/:id', upload.single('icon'), async (req, res) => {
    const id = parseId(req.params.id);
    const [[existing]] = await pool.query('SELECT * FROM apps WHERE id = ?', [id]);
    if (!existing) return res.status(404).json({ error: 'App not found.' });
    const p = await appPayload(req, existing);
    if (p.error) return badRequest(res, p.error);
    const urlChanged = p.url !== existing.url;
    let sortOrder = existing.sort_order;
    if (p.groupId !== existing.group_id) {
      const [[{ next_order: nextOrder }]] = await pool.query('SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_order FROM apps WHERE group_id = ?', [p.groupId]);
      sortOrder = nextOrder;
    }
    await pool.query(
      'UPDATE apps SET group_id = ?, name = ?, url = ?, description = ?, requires_internal = ?, sort_order = ?, ' +
        'icon_url = ?, icon_data = ?, icon_mime = ?' +
        (urlChanged ? ', favicon_data = NULL, favicon_mime = NULL, favicon_fetched_at = NULL' : '') +
        ' WHERE id = ?',
      [p.groupId, p.name, p.url, p.description, p.requiresInternal ? 1 : 0, sortOrder, p.iconUrl, p.iconData, p.iconMime, id]
    );
    if (urlChanged) refreshFavicon(id, p.url).catch(() => {});
    res.json({ app: await loadApp(id) });
  });

  router.delete('/apps/:id', async (req, res) => {
    const [result] = await pool.query('DELETE FROM apps WHERE id = ?', [parseId(req.params.id)]);
    if (!result.affectedRows) return res.status(404).json({ error: 'App not found.' });
    res.json({ ok: true });
  });

  router.post('/apps/:id/favicon', async (req, res) => {
    const id = parseId(req.params.id);
    const [[existing]] = await pool.query('SELECT id, url FROM apps WHERE id = ?', [id]);
    if (!existing) return res.status(404).json({ error: 'App not found.' });
    const found = await refreshFavicon(id, existing.url);
    res.json({ found, app: await loadApp(id) });
  });

  router.post('/apps/reorder', async (req, res) => {
    const { groupId, ids } = req.body || {};
    const gid = parseId(groupId);
    if (!gid || !Array.isArray(ids) || ids.length > 5000 || !ids.every((i) => parseId(i))) {
      return badRequest(res, 'groupId and ids are required.');
    }
    const [[group]] = await pool.query('SELECT id FROM app_groups WHERE id = ?', [gid]);
    if (!group) return res.status(404).json({ error: 'Group not found.' });
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      for (let i = 0; i < ids.length; i += 1) {
        await conn.query('UPDATE apps SET group_id = ?, sort_order = ? WHERE id = ?', [gid, i, ids[i]]);
      }
      await conn.commit();
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
    res.json({ ok: true });
  });

  // ----- Settings -----
  router.get('/settings', async (req, res) => {
    res.json({ settings: await getSettings(pool) });
  });

  router.put('/settings', async (req, res) => {
    const { errors } = await updateSettings(pool, req.body || {});
    if (errors.length) return badRequest(res, errors.join(' '));
    res.json({ settings: await getSettings(pool) });
  });

  // ----- Account -----
  router.post('/account/password', async (req, res) => {
    const { currentPassword, newPassword } = req.body || {};
    const pwError = validatePassword(newPassword);
    if (pwError) return badRequest(res, pwError);
    const [[user]] = await pool.query('SELECT id, password_hash FROM users WHERE id = ?', [req.session.userId]);
    if (!user || typeof currentPassword !== 'string' || !(await bcrypt.compare(currentPassword, user.password_hash))) {
      return res.status(401).json({ error: 'Current password is incorrect.' });
    }
    await pool.query('UPDATE users SET password_hash = ? WHERE id = ?', [await bcrypt.hash(newPassword, BCRYPT_ROUNDS), user.id]);
    // Sign out every other session for this account.
    await pool.query(
      "DELETE FROM sessions WHERE session_id <> ? AND JSON_EXTRACT(data, '$.userId') = ?",
      [req.sessionID, user.id]
    );
    res.json({ ok: true });
  });

  // ----- Database migrations -----
  router.get('/migrations', async (req, res) => {
    const migrations = await migrator.status();
    res.json({ migrations, pending: migrations.filter((m) => m.status === 'pending').length });
  });

  router.get('/migrations/:version', async (req, res) => {
    const m = migrator.getMigration(String(req.params.version));
    if (!m) return res.status(404).json({ error: 'Migration not found.' });
    res.json({ version: m.version, name: m.name, file: m.file, sql: m.sql });
  });

  router.post('/migrations/run', async (req, res) => {
    try {
      const applied = await migrator.migrate();
      const migrations = await migrator.status();
      res.json({ applied, migrations, pending: migrations.filter((m) => m.status === 'pending').length });
    } catch (err) {
      res.status(500).json({ error: err.message, applied: err.applied || [] });
    }
  });

  return router;
}

module.exports = { adminRouter };
