import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import type { Request, RequestHandler, Response } from 'express';
import { pool } from './db.js';
import { recordAudit } from './audit.js';
import { can, mergePermissions, OWNER_PERMISSIONS, TEMPLATES, type Feature, type Level, type Permissions, parsePermissions } from './permissions.js';
import { companyName } from './settings.js';
import { HttpError } from './util.js';

export type Role = 'admin' | 'staff';

export type AuthUser = {
  id: number;
  username: string;
  display_name: string;
  role: Role;
  must_change_password: boolean;
  is_owner: boolean;
  manager_id: number | null;
  template: string;
  permissions: Permissions;
};

type ActiveSession = AuthUser & { csrf: string; apiKey?: boolean };

type UserRow = AuthUser & { password_hash: string; active: boolean };

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

const BCRYPT_ROUNDS = 12;
const SESSION_MS = 7 * 24 * 60 * 60 * 1000;
const IDLE_MS = 12 * 60 * 60 * 1000;
const dummyHashPromise = bcrypt.hash('acme-dummy-password', BCRYPT_ROUNDS);

type Attempt = { count: number; reset: number };
const attempts = new Map<string, Attempt>();

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function tokensMatch(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length === 0 || left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function clientAddress(req: Request): string {
  return (req.socket.remoteAddress || 'local').replace(/^::ffff:/, '');
}

function trustForwardedProto(req: Request): boolean {
  const ip = clientAddress(req);
  // Traffic that arrives through the published host port comes from the
  // Docker gateway (.1). Do not trust forwarded headers on that path.
  // Caddy is a different container and is not the gateway.
  if (ip === '127.0.0.1' || ip === '::1' || ip.endsWith('.0.1')) return false;
  return true;
}

function cookieSecure(req: Request): boolean {
  if (req.secure) return true;
  if (!trustForwardedProto(req)) return false;
  const forwarded = req.headers['x-forwarded-proto'];
  const proto = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  return proto === 'https';
}

export function readCookie(req: Request, name: string): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim();
    if (key !== name) continue;
    try {
      return decodeURIComponent(part.slice(eq + 1).trim());
    } catch {
      return null;
    }
  }
  return null;
}

export function sessionCookie(req: Request, token: string, maxAgeSeconds = SESSION_MS / 1000): string {
  const secure = cookieSecure(req) ? '; Secure' : '';
  return `sid=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Strict; Max-Age=${maxAgeSeconds}${secure}`;
}

export function clearSessionCookie(req: Request): string {
  return sessionCookie(req, '', 0);
}

function publicUser(row: UserRow | AuthUser): AuthUser {
  return {
    id: row.id,
    username: row.username,
    display_name: row.display_name,
    role: row.role,
    must_change_password: row.must_change_password,
    is_owner: row.is_owner,
    manager_id: row.manager_id,
    template: row.template || 'custom',
    permissions: parsePermissions(row.permissions),
  };
}

function pruneAttempts(): void {
  const now = Date.now();
  if (attempts.size < 4000) {
    for (const [key, entry] of attempts) {
      if (entry.reset < now) attempts.delete(key);
    }
    return;
  }
  attempts.clear();
}

function bumpAttempt(key: string): void {
  const now = Date.now();
  const entry = attempts.get(key);
  if (!entry || entry.reset < now) {
    attempts.set(key, { count: 1, reset: now + 15 * 60 * 1000 });
    return;
  }
  entry.count += 1;
}

function checkRate(username: string, address: string): void {
  pruneAttempts();
  const user = attempts.get(`u:${username}`);
  const addr = attempts.get(`a:${address}`);
  const now = Date.now();
  if ((user && user.reset > now && user.count >= 8) || (addr && addr.reset > now && addr.count >= 40)) {
    throw new HttpError(429, 'Too many tries. Wait a few minutes and try again.');
  }
}

function markFailure(username: string, address: string): void {
  bumpAttempt(`u:${username}`);
  bumpAttempt(`a:${address}`);
}

function clearFailure(username: string): void {
  attempts.delete(`u:${username}`);
}

function isDefaultPassword(password: string): boolean {
  return password.trim().toLowerCase() === 'changeme';
}

function normalizePassword(raw: unknown): string {
  const password = String(raw ?? '');
  if (password.length < 8 || password.length > 200) {
    throw new HttpError(400, 'Passwords need at least 8 characters.');
  }
  return password;
}

function assertChosenPassword(raw: unknown): string {
  const password = normalizePassword(raw);
  if (isDefaultPassword(password)) {
    throw new HttpError(400, 'Choose a password that is not the starting password.');
  }
  return password;
}

async function createSession(userId: number): Promise<{ token: string; csrf: string }> {
  const token = crypto.randomBytes(32).toString('hex');
  const csrf = crypto.randomBytes(32).toString('hex');
  await pool.query(
    `INSERT INTO sessions (token, user_id, expires_at, csrf_token, last_seen_at)
     VALUES ($1, $2, $3, $4, now())`,
    [hashToken(token), userId, new Date(Date.now() + SESSION_MS), csrf],
  );
  return { token, csrf };
}

export async function userForToken(token: string): Promise<ActiveSession | null> {
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  const hashed = hashToken(token);
  const { rows } = await pool.query<UserRow & { csrf_token: string; last_seen_at: Date }>(
    `SELECT u.id, u.username, u.display_name, u.role, u.active, u.must_change_password, u.password_hash,
            u.is_owner, u.manager_id, u.template, u.permissions,
            s.csrf_token, s.last_seen_at
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token = $1 AND s.expires_at > now() AND u.active`,
    [hashed],
  );
  const row = rows[0];
  if (!row || !row.csrf_token) return null;
  const seen = new Date(row.last_seen_at).getTime();
  if (Number.isFinite(seen) && Date.now() - seen > IDLE_MS) {
    await pool.query(`DELETE FROM sessions WHERE token = $1`, [hashed]);
    return null;
  }
  await pool.query(
    `UPDATE sessions SET last_seen_at = now()
     WHERE token = $1 AND last_seen_at < now() - interval '5 minutes'`,
    [hashed],
  );
  const session = { ...publicUser(row), csrf: row.csrf_token };
  session.permissions = await withGroupPermissions(row.id, session.permissions);
  return session;
}

export async function withGroupPermissions(userId: number, permissions: Permissions): Promise<Permissions> {
  try {
    const { rows } = await pool.query<{ permissions: Permissions }>(
      `SELECT g.permissions
       FROM user_groups g
       JOIN user_group_members m ON m.group_id = g.id
       WHERE m.user_id = $1`,
      [userId],
    );
    let merged = permissions;
    for (const row of rows) merged = mergePermissions(merged, parsePermissions(row.permissions));
    return merged;
  } catch (err) {
    const code = typeof err === 'object' && err && 'code' in err ? String((err as { code?: string }).code) : '';
    if (code === '42P01') return permissions;
    throw err;
  }
}

export async function userForApiKey(token: string): Promise<ActiveSession | null> {
  if (!/^acme_[a-f0-9]{48}$/.test(token)) return null;
  const hashed = hashToken(token);
  try {
    const { rows } = await pool.query<UserRow>(
      `SELECT u.id, u.username, u.display_name, u.role, u.active, u.must_change_password, u.password_hash,
              u.is_owner, u.manager_id, u.template, u.permissions
       FROM api_keys k
       JOIN users u ON u.id = k.user_id
       WHERE k.token_hash = $1 AND k.revoked_at IS NULL AND u.active`,
      [hashed],
    );
    const row = rows[0];
    if (!row) return null;
    const user = publicUser(row);
    user.permissions = await withGroupPermissions(row.id, user.permissions);
    return { ...user, csrf: '', apiKey: true };
  } catch (err) {
    const code = typeof err === 'object' && err && 'code' in err ? String((err as { code?: string }).code) : '';
    if (code === '42P01') return null;
    throw err;
  }
}

export async function currentUser(req: Request): Promise<ActiveSession | null> {
  const header = req.get('authorization') || '';
  if (header.toLowerCase().startsWith('bearer ')) return userForApiKey(header.slice(7).trim());
  const token = readCookie(req, 'sid');
  if (!token) return null;
  return userForToken(token);
}

function isMutating(method: string): boolean {
  return method === 'POST' || method === 'PATCH' || method === 'PUT' || method === 'DELETE';
}

function assertCsrf(req: Request, session: ActiveSession): void {
  if (session.apiKey) return;
  const header = req.get('x-csrf-token') || '';
  if (!tokensMatch(header, session.csrf)) {
    throw new HttpError(403, 'This page is out of date. Refresh it and try again.');
  }
}

const PASSWORD_CHANGE_OK = new Set(['GET /api/me', 'POST /api/me/password', 'POST /api/logout']);

export async function requireUser(req: Request): Promise<ActiveSession> {
  const session = await currentUser(req);
  if (!session) throw new HttpError(401, 'Please sign in.');
  const key = `${req.method} ${req.path}`;
  if (session.must_change_password && !PASSWORD_CHANGE_OK.has(key)) {
    throw new HttpError(403, 'Choose a new password before using the warehouse.');
  }
  if (isMutating(req.method)) assertCsrf(req, session);
  return session;
}

export async function requirePermission(req: Request, feature: Feature, level: Level): Promise<ActiveSession> {
  const session = await requireUser(req);
  if (!can(session, feature, level)) throw new HttpError(403, 'You do not have access to that.');
  return session;
}

export function authed(fn: (req: Request, res: Response, user: AuthUser) => Promise<void>): RequestHandler {
  return (req, res, next) => {
    requireUser(req).then((session) => {
      req.user = session;
      return fn(req, res, session);
    }).catch(next);
  };
}

export function permit(
  feature: Feature,
  level: Level,
  fn: (req: Request, res: Response, user: AuthUser) => Promise<void>,
): RequestHandler {
  return authed(async (req, res, user) => {
    if (!can(user, feature, level)) throw new HttpError(403, 'You do not have access to that.');
    await fn(req, res, user);
  });
}

export function permitAny(
  checks: { feature: Feature; level: Level }[],
  fn: (req: Request, res: Response, user: AuthUser) => Promise<void>,
): RequestHandler {
  return authed(async (req, res, user) => {
    if (!checks.some((check) => can(user, check.feature, check.level))) {
      throw new HttpError(403, 'You do not have access to that.');
    }
    await fn(req, res, user);
  });
}

export function businessName(): string {
  return companyName();
}

export async function sessionPayload(session: ActiveSession): Promise<{
  user: AuthUser;
  csrf_token: string;
  demo: boolean;
  business_name: string;
  version: string;
}> {
  const meta = await pool.query<{ value: string }>(`SELECT value FROM app_meta WHERE key = 'demo_seeded'`);
  return {
    user: publicUser(session),
    csrf_token: session.csrf,
    demo: meta.rows[0]?.value === 'true',
    business_name: businessName(),
    version: '1.0.0',
  };
}

export async function ensureAdmin(): Promise<AuthUser> {
  await pool.query(`DELETE FROM sessions WHERE csrf_token = '' OR expires_at < now()`);
  const username = (process.env.ADMIN_USERNAME || 'admin').trim().toLowerCase();
  if (!/^[a-z][a-z0-9._-]{2,31}$/.test(username)) {
    throw new Error('ADMIN_USERNAME must be 3–32 characters and start with a letter.');
  }
  const displayName = (process.env.ADMIN_DISPLAY_NAME || 'Acme Admin').trim().slice(0, 80) || 'Acme Admin';
  const existing = await pool.query<UserRow>(
    `SELECT id, username, display_name, role, active, must_change_password, password_hash,
            is_owner, manager_id, template, permissions
     FROM users WHERE lower(username) = lower($1)`,
    [username],
  );

  if (process.env.RESET_ADMIN_PASSWORD === 'true') {
    const password = normalizePassword(process.env.ADMIN_PASSWORD || '');
    const hash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    if (!existing.rows[0]) {
      throw new Error(`RESET_ADMIN_PASSWORD is set, but there is no user named ${username}.`);
    }
    await pool.query(
      `UPDATE users SET password_hash = $1, must_change_password = $2, active = TRUE WHERE id = $3`,
      [hash, isDefaultPassword(password), existing.rows[0].id],
    );
    await pool.query(`DELETE FROM sessions WHERE user_id = $1`, [existing.rows[0].id]);
    console.warn(`Reset the password for ${username}. Remove RESET_ADMIN_PASSWORD from .env and restart.`);
  }

  if (existing.rows[0]) {
    await backfillAccess();
    const refreshed = await pool.query<UserRow>(
      `SELECT id, username, display_name, role, active, must_change_password, password_hash,
              is_owner, manager_id, template, permissions
       FROM users WHERE id = $1`,
      [existing.rows[0].id],
    );
    return publicUser(refreshed.rows[0]);
  }

  const password = process.env.ADMIN_PASSWORD || '';
  if (password.length < 8) {
    throw new Error('Set ADMIN_PASSWORD in .env to at least 8 characters before the first start.');
  }
  const hash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  await pool.query(
    `INSERT INTO users (username, password_hash, display_name, role, must_change_password, is_owner, template, permissions)
     VALUES ($1, $2, $3, 'admin', $4, TRUE, 'owner', $5::jsonb)`,
    [username, hash, displayName, isDefaultPassword(password), JSON.stringify(OWNER_PERMISSIONS)],
  );
  console.log(`Created the admin account "${username}". Sign in with the password from ADMIN_PASSWORD.`);
  await backfillAccess();
  const created = await pool.query<UserRow>(
    `SELECT id, username, display_name, role, active, must_change_password, password_hash,
            is_owner, manager_id, template, permissions
     FROM users WHERE lower(username) = lower($1)`,
    [username],
  );
  return publicUser(created.rows[0]);
}

async function backfillAccess(): Promise<void> {
  await pool.query(
    `UPDATE users
     SET is_owner = TRUE, role = 'admin', template = 'owner', permissions = $1::jsonb
     WHERE id = (SELECT MIN(id) FROM users WHERE role = 'admin')
       AND NOT EXISTS (SELECT 1 FROM users WHERE is_owner)`,
    [JSON.stringify(OWNER_PERMISSIONS)],
  );
  await pool.query(
    `UPDATE users
     SET template = 'staff', permissions = $1::jsonb
     WHERE NOT is_owner AND permissions = '{}'::jsonb`,
    [JSON.stringify(TEMPLATES.staff)],
  );
  for (const name of ['manager', 'staff', 'readonly'] as const) {
    await pool.query(
      `UPDATE users SET permissions = $1::jsonb WHERE template = $2 AND NOT is_owner`,
      [JSON.stringify(TEMPLATES[name]), name],
    );
  }
}

export function registerAuth(app: import('express').Express): void {
  app.post('/api/login', (req, res, next) => {
    void (async () => {
      const username = String(req.body?.username ?? '').trim().toLowerCase().slice(0, 80);
      const password = String(req.body?.password ?? '').slice(0, 200);
      const address = clientAddress(req);
      checkRate(username || 'blank', address);
      const { rows } = await pool.query<UserRow>(
        `SELECT id, username, password_hash, display_name, role, active, must_change_password,
                is_owner, manager_id, template, permissions
         FROM users WHERE lower(username) = lower($1)`,
        [username],
      );
      const row = rows[0];
      const hash = row?.password_hash || await dummyHashPromise;
      const match = await bcrypt.compare(password, hash);
      if (!row || !row.active || !match) {
        markFailure(username || 'blank', address);
        throw new HttpError(401, 'Wrong username or password.');
      }
      clearFailure(username);
      await pool.query(`UPDATE users SET last_login_at = now() WHERE id = $1`, [row.id]);
      await pool.query(`DELETE FROM sessions WHERE expires_at < now() OR csrf_token = ''`);
      const created = await createSession(row.id);
      await recordAudit({
        userId: row.id,
        userName: row.display_name,
        action: 'login',
        detail: 'Signed in',
      });
      const session: ActiveSession = { ...publicUser(row), csrf: created.csrf };
      session.permissions = await withGroupPermissions(row.id, session.permissions);
      res.setHeader('Set-Cookie', sessionCookie(req, created.token));
      res.json(await sessionPayload(session));
    })().catch(next);
  });

  app.post('/api/logout', (req, res, next) => {
    void (async () => {
      const session = await requireUser(req);
      const token = readCookie(req, 'sid');
      if (token) await pool.query(`DELETE FROM sessions WHERE token = $1`, [hashToken(token)]);
      await recordAudit({ userId: session.id, userName: session.display_name, action: 'logout', detail: 'Signed out' });
      res.setHeader('Set-Cookie', clearSessionCookie(req));
      res.json({ ok: true });
    })().catch(next);
  });

  app.get('/api/me', authed(async (req, res) => {
    const session = await currentUser(req);
    if (!session) throw new HttpError(401, 'Please sign in.');
    res.json(await sessionPayload(session));
  }));

  app.post('/api/me/password', authed(async (req, res, user) => {
    const current = String(req.body?.current_password ?? '');
    const nextPassword = assertChosenPassword(req.body?.new_password);
    const { rows } = await pool.query<{ password_hash: string }>(
      `SELECT password_hash FROM users WHERE id = $1`,
      [user.id],
    );
    const ok = rows[0] ? await bcrypt.compare(current, rows[0].password_hash) : false;
    if (!ok) throw new HttpError(400, 'The current password is not right.');
    const hash = await bcrypt.hash(nextPassword, BCRYPT_ROUNDS);
    const mustChange = isDefaultPassword(nextPassword);
    await pool.query(
      `UPDATE users SET password_hash = $1, must_change_password = $2 WHERE id = $3`,
      [hash, mustChange, user.id],
    );
    await pool.query(`DELETE FROM sessions WHERE user_id = $1`, [user.id]);
    const created = await createSession(user.id);
    const session: ActiveSession = {
      ...user,
      must_change_password: mustChange,
      csrf: created.csrf,
    };
    res.setHeader('Set-Cookie', sessionCookie(req, created.token));
    await recordAudit({
      userId: user.id,
      userName: user.display_name,
      action: 'password_change',
      detail: 'Changed their own password',
    });
    res.json(await sessionPayload(session));
  }));
}
