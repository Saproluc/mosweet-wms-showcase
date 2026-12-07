import type { Express, Request, Response } from 'express';
import bwipjs from 'bwip-js';
import { businessName, requirePermission } from './auth.js';
import { pool } from './db.js';
import { loadLocations, publicLoc, requireLoc } from './locations.js';
import { HttpError, htmlEscape, parseId } from './util.js';

function signedOutPage(): string {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sign in · ${htmlEscape(businessName())}</title>
<link rel="stylesheet" href="/styles.css"></head>
<body class="label-page"><main class="label-wrap">
<h1>Sign in first</h1>
<p>Open the app, sign in, and set your own password if it asks. Then print the label again.</p>
<p><a href="/">Back to ${htmlEscape(businessName())}</a></p>
</main></body></html>`;
}

async function requirePageUser(req: Request, res: Response): Promise<boolean> {
  try {
    await requirePermission(req, 'labels', 'edit');
    return true;
  } catch (err) {
    if (err instanceof HttpError && (err.status === 401 || err.status === 403)) {
      res.status(err.status).type('html').send(signedOutPage());
      return false;
    }
    throw err;
  }
}

function page(title: string, inner: string): string {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${htmlEscape(title)}</title>
<link rel="stylesheet" href="/styles.css"></head>
<body class="label-page">
<div class="no-print label-toolbar">
  <a href="/">Back to the app</a>
  <button id="print-btn" type="button">Print</button>
  <p>In the print dialog, turn off headers and footers if you see a date or web address.</p>
</div>
<main class="label-wrap">${inner}</main>
<script src="/print.js"></script>
</body></html>`;
}

function copiesOf(raw: unknown): number {
  const n = Number(raw ?? 1);
  if (!Number.isFinite(n)) return 1;
  return Math.min(50, Math.max(1, Math.trunc(n)));
}

function productLabel(input: {
  sku: string;
  name: string;
  category: string | null;
  barcode: string;
}): string {
  const code = encodeURIComponent(input.barcode);
  const extra = input.barcode !== input.sku
    ? `<p class="label-meta">Barcode ${htmlEscape(input.barcode)}</p>`
    : '';
  return `<article class="label">
    <div class="label-top">
      <div>
        <p class="label-brand">${htmlEscape(businessName())}</p>
        <p class="label-sku">${htmlEscape(input.sku)}</p>
        <p class="label-name">${htmlEscape(input.name)}</p>
        <p class="label-meta">${htmlEscape(input.category || '')}</p>
        ${extra}
      </div>
      <img class="label-qr" alt="QR code for ${htmlEscape(input.barcode)}" src="/api/barcode.png?kind=qr&text=${code}">
    </div>
    <img class="label-bars" alt="Barcode for ${htmlEscape(input.barcode)}" src="/api/barcode.png?kind=code128&text=${code}">
  </article>`;
}

function locationLabel(input: { kind: string; codePath: string; namePath: string; barcode: string }): string {
  const code = encodeURIComponent(input.barcode);
  return `<article class="label">
    <div class="label-top">
      <div>
        <p class="label-brand">${htmlEscape(businessName())}</p>
        <p class="label-kicker">${htmlEscape(input.kind.toUpperCase())}</p>
        <p class="label-sku">${htmlEscape(input.codePath)}</p>
        <p class="label-name">${htmlEscape(input.namePath)}</p>
      </div>
      <img class="label-qr" alt="QR code for ${htmlEscape(input.barcode)}" src="/api/barcode.png?kind=qr&text=${code}">
    </div>
    <img class="label-bars" alt="Barcode for ${htmlEscape(input.barcode)}" src="/api/barcode.png?kind=code128&text=${code}">
  </article>`;
}

export function registerLabels(app: Express): void {
  app.get('/api/barcode.png', async (req, res, next) => {
    try {
      await requirePermission(req, 'labels', 'view');
      const kind = req.query.kind === 'qr' ? 'qrcode' : 'code128';
      const text = String(req.query.text || '').trim();
      if (!text || text.length > (kind === 'qrcode' ? 500 : 80)) {
        throw new HttpError(400, 'That barcode text is empty or too long.');
      }
      const png = await bwipjs.toBuffer({
        bcid: kind,
        text,
        scale: kind === 'qrcode' ? 4 : 3,
        ...(kind === 'code128' ? { height: 12, includetext: true, textxalign: 'center' as const } : {}),
        backgroundcolor: 'FFFFFF',
        paddingwidth: 4,
        paddingheight: 4,
      });
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'private, max-age=86400');
      res.send(png);
    } catch (err) {
      if (err instanceof HttpError) next(err);
      else next(new HttpError(400, 'Could not draw that barcode.'));
    }
  });

  app.get('/labels/product/:id', async (req, res, next) => {
    try {
      if (!await requirePageUser(req, res)) return;
      const id = parseId(req.params.id, 'That part');
      const { rows } = await pool.query<{ sku: string; name: string; category: string | null; barcode: string }>(
        `SELECT p.sku, p.name, c.name AS category, p.barcode
         FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE p.id = $1`,
        [id],
      );
      const product = rows[0];
      if (!product) throw new HttpError(404, 'That part was not found.');
      const n = copiesOf(req.query.copies);
      const one = productLabel(product);
      res.type('html').send(page(`Label ${product.sku}`, Array.from({ length: n }, () => one).join('')));
    } catch (err) {
      next(err);
    }
  });

  app.get('/labels/location/:id', async (req, res, next) => {
    try {
      if (!await requirePageUser(req, res)) return;
      const loc = await requireLoc(parseId(req.params.id, 'That location'));
      const n = copiesOf(req.query.copies);
      const one = locationLabel({
        kind: loc.kind,
        codePath: loc.code_path,
        namePath: loc.name_path,
        barcode: loc.barcode,
      });
      res.type('html').send(page(`Label ${loc.code_path}`, Array.from({ length: n }, () => one).join('')));
    } catch (err) {
      next(err);
    }
  });

  app.get('/labels/locations/:id/bins', async (req, res, next) => {
    try {
      if (!await requirePageUser(req, res)) return;
      const root = await requireLoc(parseId(req.params.id, 'That location'));
      const locs = await loadLocations(true);
      const ids = new Set<number>();
      const queue = [root.id];
      while (queue.length) {
        const current = queue.shift();
        if (current == null || ids.has(current)) continue;
        ids.add(current);
        for (const loc of locs) if (loc.parent_id === current) queue.push(loc.id);
      }
      const bins = locs.filter((loc) => loc.kind === 'bin' && loc.active && ids.has(loc.id));
      if (!bins.length) throw new HttpError(404, 'There are no bins under that location yet.');
      const html = bins.map((loc) => locationLabel({
        kind: loc.kind,
        codePath: loc.code_path,
        namePath: loc.name_path,
        barcode: loc.barcode,
      })).join('');
      res.type('html').send(page(`Bin labels · ${root.code_path}`, html));
    } catch (err) {
      next(err);
    }
  });
}

void publicLoc;
