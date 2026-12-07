import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Express } from 'express';
import multer from 'multer';
import bcrypt from 'bcryptjs';
import { recordAudit } from './audit.js';
import { permit, requirePermission, requireUser, type AuthUser } from './auth.js';
import { pool } from './db.js';
import { uploadDir } from './paths.js';
import {
  FEATURE_LABELS,
  FEATURES,
  TEMPLATES,
  can,
  exceeds,
  parsePermissions,
  permissionsFromBody,
  type Permissions,
} from './permissions.js';
import { logoPath, saveSetting, shopSettings } from './settings.js';
import { HttpError, parseBool, parseId, requireText } from './util.js';

const BCRYPT_ROUNDS = 12;

type PersonRow = {
  id: number;
  username: string;
  display_name: string;
  role: string;
  active: boolean;
  must_change_password: boolean;
  is_owner: boolean;
  manager_id: number | null;
  template: string;
  permissions: Permissions;
  last_login_at: Date | null;
  manager_name: string | null;
};

function personJson(row: PersonRow) {
  return {
    id: row.id,
    username: row.username,
    display_name: row.display_name,
    role: row.role,
    active: row.active,
    must_change_password: row.must_change_password,
    is_owner: row.is_owner,
    manager_id: row.manager_id,
    manager_name: row.manager_name,
    template: row.template,
    permissions: parsePermissions(row.permissions),
    last_login_at: row.last_login_at,
  };
}

async function teamIds(actor: AuthUser): Promise<number[] | null> {
  if (actor.is_owner) return null;
  return descendants(actor.id);
}

async function descendants(rootId: number): Promise<number[]> {
  const { rows } = await pool.query<{ id: number; manager_id: number | null }>(`SELECT id, manager_id FROM users`);
  const children = new Map<number, number[]>();
  for (const row of rows) {
    if (row.manager_id == null) continue;
    const list = children.get(row.manager_id) || [];
    list.push(row.id);
    children.set(row.manager_id, list);
  }
  const ids: number[] = [];
  const queue = [...(children.get(rootId) || [])];
  const seen = new Set<number>();
  while (queue.length) {
    const id = queue.pop();
    if (id == null || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
    for (const child of children.get(id) || []) queue.push(child);
  }
  return ids;
}

async function loadPerson(id: number): Promise<PersonRow | null> {
  const { rows } = await pool.query<PersonRow>(
    `SELECT u.id, u.username, u.display_name, u.role, u.active, u.must_change_password,
            u.is_owner, u.manager_id, u.template, u.permissions, u.last_login_at,
            m.display_name AS manager_name
     FROM users u
     LEFT JOIN users m ON m.id = u.manager_id
     WHERE u.id = $1`,
    [id],
  );
  return rows[0] || null;
}

function assertGrant(actor: AuthUser, permissions: Permissions): void {
  if (actor.is_owner) return;
  const over = exceeds(permissions, actor.permissions);
  if (over) {
    throw new HttpError(403, `You cannot grant ${FEATURE_LABELS[over]} access you do not have.`);
  }
}

function roleFor(permissions: Permissions): 'admin' | 'staff' {
  return permissions.users === 'edit' ? 'admin' : 'staff';
}

const logoUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      fs.mkdirSync(uploadDir, { recursive: true });
      cb(null, uploadDir);
    },
    filename: (_req, _file, cb) => cb(null, `logo-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`),
  }),
  limits: { fileSize: 2 * 1024 * 1024 },
});

export function registerTeam(app: Express): void {
  app.get('/api/team', permit('users', 'view', async (_req, res, actor) => {
    const ids = await teamIds(actor);
    const { rows } = await pool.query<PersonRow>(
      `SELECT u.id, u.username, u.display_name, u.role, u.active, u.must_change_password,
              u.is_owner, u.manager_id, u.template, u.permissions, u.last_login_at,
              m.display_name AS manager_name
       FROM users u
       LEFT JOIN users m ON m.id = u.manager_id
       WHERE ($1::boolean OR u.id = ANY($2::int[]))
       ORDER BY u.active DESC, u.display_name`,
      [ids === null, ids ?? []],
    );
    res.json({
      users: rows.map(personJson),
      templates: TEMPLATES,
      features: FEATURES.map((id) => ({ id, label: FEATURE_LABELS[id] })),
      actor: {
        id: actor.id,
        is_owner: actor.is_owner,
        permissions: actor.permissions,
      },
    });
  }));

  app.post('/api/users', permit('users', 'edit', async (req, res, actor) => {
    const username = String(req.body?.username ?? '').trim().toLowerCase();
    if (!/^[a-z][a-z0-9._-]{2,31}$/.test(username)) {
      throw new HttpError(400, 'Usernames start with a letter and use 3–32 letters, numbers, dots, or dashes.');
    }
    const displayName = requireText(req.body?.display_name, 'name', 80);
    const password = String(req.body?.password ?? '');
    if (password.length < 8 || password.length > 200) throw new HttpError(400, 'Temporary passwords need at least 8 characters.');
    const chosen = permissionsFromBody(req.body || {});
    assertGrant(actor, chosen.permissions);
    const hash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    try {
      const { rows } = await pool.query<{ id: number }>(
        `INSERT INTO users (
           username, password_hash, display_name, role, must_change_password,
           manager_id, is_owner, template, permissions
         ) VALUES ($1,$2,$3,$4,TRUE,$5,FALSE,$6,$7::jsonb)
         RETURNING id`,
        [username, hash, displayName, roleFor(chosen.permissions), actor.id, chosen.template, JSON.stringify(chosen.permissions)],
      );
      await recordAudit({
        userId: actor.id,
        userName: actor.display_name,
        action: 'user_create',
        targetType: 'user',
        targetId: rows[0].id,
        detail: `Created ${displayName} (${username})`,
      });
      const person = await loadPerson(rows[0].id);
      res.status(201).json({ user: personJson(person!) });
    } catch (err) {
      if (typeof err === 'object' && err !== null && 'code' in err && (err as { code?: string }).code === '23505') {
        throw new HttpError(409, 'That username is already in use.');
      }
      throw err;
    }
  }));

  app.patch('/api/users/:id', permit('users', 'edit', async (req, res, actor) => {
    const id = parseId(req.params.id, 'That person');
    const current = await loadPerson(id);
    if (!current) throw new HttpError(404, 'That person was not found.');
    if (current.is_owner) throw new HttpError(400, 'The owner account is not changed from the team list.');
    if (current.id === actor.id) throw new HttpError(400, 'Change your own password from Account.');
    const ids = await teamIds(actor);
    if (ids && !ids.includes(current.id)) throw new HttpError(403, 'That person is not on your team.');

    const displayName = req.body?.display_name === undefined ? current.display_name : requireText(req.body.display_name, 'name', 80);
    const active = parseBool(req.body?.active, current.active);
    let permissions = current.permissions;
    let template = current.template;
    if (req.body?.template !== undefined || req.body?.permissions !== undefined) {
      const chosen = permissionsFromBody({
        template: req.body?.template ?? current.template,
        permissions: req.body?.permissions ?? current.permissions,
      });
      assertGrant(actor, chosen.permissions);
      permissions = chosen.permissions;
      template = chosen.template;
    }
    let passwordHash: string | null = null;
    if (req.body?.password) {
      const password = String(req.body.password);
      if (password.length < 8 || password.length > 200) throw new HttpError(400, 'Temporary passwords need at least 8 characters.');
      passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    }
    if (actor.id === id && !active) throw new HttpError(400, 'You cannot deactivate your own account.');
    await pool.query(
      `UPDATE users
       SET display_name = $1, active = $2, template = $3, permissions = $4::jsonb, role = $5,
           must_change_password = CASE WHEN $6::text IS NULL THEN must_change_password ELSE TRUE END,
           password_hash = COALESCE($6, password_hash)
       WHERE id = $7`,
      [displayName, active, template, JSON.stringify(permissions), roleFor(permissions), passwordHash, id],
    );
    if (!active || passwordHash) await pool.query(`DELETE FROM sessions WHERE user_id = $1`, [id]);
    const statusChanged = current.active !== active;
    await recordAudit({
      userId: actor.id,
      userName: actor.display_name,
      action: passwordHash ? 'user_password_reset' : statusChanged ? (active ? 'user_reactivate' : 'user_deactivate') : 'user_update',
      targetType: 'user',
      targetId: id,
      detail: `${displayName}${passwordHash ? ' — temporary password set' : ''}${statusChanged ? (active ? ' — reactivated' : ' — deactivated') : ''}`,
    });
    const person = await loadPerson(id);
    res.json({ user: personJson(person!) });
  }));

  app.get('/api/audit', permit('users', 'view', async (req, res, actor) => {
    const ids = await teamIds(actor);
    const userId = req.query.user_id ? parseId(req.query.user_id, 'That person') : null;
    if (userId && ids && !ids.includes(userId) && userId !== actor.id) {
      throw new HttpError(403, 'That person is not on your team.');
    }
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 40) || 40));
    const offset = Math.max(0, Number(req.query.offset || 0) || 0);
    const { rows } = await pool.query(
      `SELECT id, user_id, user_name, action, target_type, target_id, detail, created_at
       FROM audit_log
       WHERE ($1::boolean OR user_id = ANY($2::int[]) OR user_id = $3)
         AND ($4::int IS NULL OR user_id = $4)
       ORDER BY created_at DESC, id DESC
       LIMIT $5 OFFSET $6`,
      [ids === null, ids ?? [], actor.id, userId, limit, offset],
    );
    res.json({ events: rows });
  }));

  app.get('/api/settings', permit('settings', 'view', async (_req, res) => {
    const settings = shopSettings();
    let warehouse = null;
    if (settings.default_warehouse_id) {
      const found = await pool.query<{ id: number; code: string; name: string }>(
        `SELECT id, code, name FROM locations WHERE id = $1 AND kind = 'warehouse'`,
        [settings.default_warehouse_id],
      );
      warehouse = found.rows[0] || null;
    }
    const warehouses = await pool.query<{ id: number; code: string; name: string }>(
      `SELECT id, code, name FROM locations WHERE kind = 'warehouse' AND active ORDER BY code`,
    );
    res.json({ settings: { ...settings, default_warehouse: warehouse }, warehouses: warehouses.rows });
  }));

  app.patch('/api/settings', permit('settings', 'edit', async (req, res, actor) => {
    if (req.body?.company_name !== undefined) {
      const name = requireText(req.body.company_name, 'company name', 80);
      await saveSetting('company_name', name);
    }
    if (req.body?.default_unit !== undefined) {
      const unit = String(req.body.default_unit || 'ea').trim().toLowerCase();
      if (!/^[a-z0-9]{1,12}$/.test(unit)) throw new HttpError(400, 'Unit should be a short word like ea.');
      await saveSetting('default_unit', unit);
    }
    if (req.body?.default_warehouse_id !== undefined) {
      const raw = req.body.default_warehouse_id;
      if (raw === null || raw === '') await saveSetting('default_warehouse_id', '');
      else {
        const id = parseId(raw, 'That warehouse');
        const found = await pool.query(`SELECT id FROM locations WHERE id = $1 AND kind = 'warehouse'`, [id]);
        if (!found.rows[0]) throw new HttpError(400, 'Choose a warehouse.');
        await saveSetting('default_warehouse_id', String(id));
      }
    }
    await recordAudit({
      userId: actor.id,
      userName: actor.display_name,
      action: 'settings_update',
      detail: 'Updated company settings',
    });
    res.json({ settings: shopSettings() });
  }));

  app.post('/api/settings/logo', (req, res, next) => {
    void requirePermission(req, 'settings', 'edit').then((actor) => {
      logoUpload.single('logo')(req, res, (err: unknown) => {
        if (err) {
          next(err instanceof HttpError ? err : new HttpError(400, 'That logo could not be saved. Use a picture under 2 MB.'));
          return;
        }
        void (async () => {
          if (!req.file) throw new HttpError(400, 'Choose a logo image.');
          const stored = path.join(uploadDir, req.file.filename);
          const buf = fs.readFileSync(stored);
          const webp = buf.length > 12 && buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP';
          const ext = buf[0] === 0x89 && buf[1] === 0x50 ? '.png' : buf[0] === 0xff && buf[1] === 0xd8 ? '.jpg' : webp ? '.webp' : null;
          if (!ext) {
            fs.rmSync(stored, { force: true });
            throw new HttpError(400, 'Use a PNG, JPEG, or WEBP logo.');
          }
          const finalName = `${req.file.filename}${ext}`;
          fs.renameSync(stored, path.join(uploadDir, finalName));
          const previous = await pool.query<{ value: string }>(`SELECT value FROM app_meta WHERE key = 'logo_path'`);
          if (previous.rows[0]?.value) fs.rmSync(path.join(uploadDir, path.basename(previous.rows[0].value)), { force: true });
          await saveSetting('logo_path', finalName);
          await recordAudit({ userId: actor.id, userName: actor.display_name, action: 'settings_update', detail: 'Updated the company logo' });
          res.json({ settings: shopSettings() });
        })().catch(next);
      });
    }).catch(next);
  });

  app.get('/api/logo', (req, res, next) => {
    void (async () => {
      await requireUser(req);
      const file = await logoPath();
      if (!file) throw new HttpError(404, 'No logo has been set.');
      const ext = path.extname(file).toLowerCase();
      const types: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
      res.setHeader('Content-Type', types[ext] || 'application/octet-stream');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.sendFile(file);
    })().catch(next);
  });

  app.get('/api/receiving', permit('receiving', 'view', async (_req, res) => {
    res.json({ items: [], note: 'Receiving is not in this version yet. Permission is ready for it.' });
  }));

  app.get('/api/shipping', permit('shipping', 'view', async (_req, res) => {
    res.json({ items: [], note: 'Picking, packing, and shipping are not in this version yet. Permission is ready for them.' });
  }));

  app.get('/api/backups', permit('backups', 'view', async (_req, res) => {
    res.json({
      note: 'Stop the app, then copy the data folder. That folder holds stock, photos, the database password, and the HTTPS keys. Do not share it publicly.',
    });
  }));
}
