import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { businessName, registerAuth, requirePermission } from './auth.js';
import { registerCatalog } from './catalog.js';
import { pool, migrate, waitForDb } from './db.js';
import { registerInventory } from './inventory.js';
import { registerCommerce } from './commerce.js';
import { registerOps } from './ops.js';
import { registerLabels } from './labels.js';
import { registerLocations } from './locations.js';
import { ensureCerts } from './makecert.js';
import { publicDir, uploadDir } from './paths.js';
import { bootstrap } from './seed.js';
import { loadSettings } from './settings.js';
import { registerTeam } from './team.js';
import { HttpError, htmlEscape } from './util.js';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', false);
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Permissions-Policy', 'camera=(self), geolocation=(), microphone=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; style-src 'self'; script-src 'self'; connect-src 'self'; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  );
  const forwarded = req.get('x-forwarded-proto');
  const peer = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  const fromProxy = peer !== '127.0.0.1' && peer !== '::1' && !peer.endsWith('.0.1');
  if (req.secure || (fromProxy && forwarded === 'https')) {
    res.setHeader('Strict-Transport-Security', 'max-age=15552000');
  }
  if (req.path.startsWith('/api')) res.setHeader('Cache-Control', 'no-store');
  next();
});
app.use(express.json({ limit: '1mb' }));

app.get('/api/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ ok: true });
  } catch {
    res.status(503).json({ ok: false });
  }
});

app.get('/api/brand', (_req, res) => {
  res.json({ name: businessName() });
});

registerAuth(app);
registerTeam(app);
registerCatalog(app);
registerLocations(app);
registerInventory(app);
registerLabels(app);
registerOps(app);
registerCommerce(app);

const uploadTypes: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

app.get('/uploads/:file', (req, res, next) => {
  void (async () => {
    await requirePermission(req, 'catalog', 'view');
    const name = path.basename(req.params.file);
    if (!/^up-\d+-[a-f0-9]+\.(jpg|jpeg|png|gif|webp)$/i.test(name)) {
      throw new HttpError(404, 'That photo was not found.');
    }
    const type = uploadTypes[path.extname(name).toLowerCase()];
    if (!type || !fs.existsSync(path.join(uploadDir, name))) {
      throw new HttpError(404, 'That photo was not found.');
    }
    res.setHeader('Content-Type', type);
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.sendFile(name, { root: uploadDir, dotfiles: 'deny' });
  })().catch(next);
});

app.get('/', (_req, res) => {
  const file = path.join(publicDir, 'index.html');
  const html = fs.readFileSync(file, 'utf8').replaceAll('__BUSINESS_NAME__', htmlEscape(businessName()));
  res.setHeader('Cache-Control', 'no-cache');
  res.type('html').send(html);
});

app.use(express.static(publicDir, {
  index: false,
  setHeaders(res, filePath) {
    if (/\.(js|css|html|webmanifest)$/.test(filePath)) res.setHeader('Cache-Control', 'no-cache');
  },
}));

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'That address is not part of the app.' });
});

app.use((err: unknown, req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const status = err instanceof HttpError ? err.status : 500;
  const message = err instanceof HttpError ? err.message : 'Something went wrong on the server.';
  if (!(err instanceof HttpError)) console.error(err);
  if (req.path.startsWith('/api') || req.headers.accept?.includes('application/json')) {
    res.status(status).json({ error: message });
    return;
  }
  res.status(status).type('html').send(
    `<!DOCTYPE html><meta charset="utf-8"><title>${htmlEscape(businessName())}</title><p>${htmlEscape(message)}</p><p><a href="/">Back</a></p>`,
  );
});

async function main(): Promise<void> {
  fs.mkdirSync(uploadDir, { recursive: true });
  await waitForDb();
  await migrate();
  await bootstrap();
  await loadSettings();
  try {
    ensureCerts();
  } catch (err) {
    console.error('Certificate setup failed. The app still works over http.', err);
  }
  const port = Number(process.env.PORT || 3000);
  const server = app.listen(port, '0.0.0.0', () => {
    const publicPort = process.env.PUBLIC_HTTP_PORT || String(port);
    console.log('Acme WMS is ready.');
    console.log(`Open http://localhost:${publicPort}`);
  });

  const shutdown = async () => {
    server.close();
    await pool.end();
    process.exit(0);
  };
  process.on('SIGTERM', () => { void shutdown(); });
  process.on('SIGINT', () => { void shutdown(); });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
