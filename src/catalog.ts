import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Express, Request } from 'express';
import multer from 'multer';
import { permit, requirePermission } from './auth.js';
import { can } from './permissions.js';
import { recordAudit } from './audit.js';
import { PRODUCT_COLUMNS, parseCsv, toCsv } from './csv.js';
import { pool, rethrow, withTx } from './db.js';
import { productStockLines, onHand } from './inventory.js';
import { loadLocations } from './locations.js';
import { uploadDir } from './paths.js';
import {
  asInt,
  HttpError,
  likeContains,
  likePrefix,
  parseBool,
  parseId,
  normalizeBarcode,
  normalizeSku,
  normalizeUnit,
  optionalText,
  parseOptionalInt,
  requireText,
} from './util.js';

type ProductRow = {
  id: number;
  sku: string;
  name: string;
  description: string;
  category: string | null;
  barcode: string;
  photo_path: string | null;
  unit: string;
  reorder_point: number | null;
  reorder_qty: number | null;
  active: boolean;
  on_hand: number;
  updated_at: Date;
};

function productJson(row: ProductRow, stock?: Awaited<ReturnType<typeof productStockLines>>) {
  return {
    id: row.id,
    sku: row.sku,
    name: row.name,
    description: row.description,
    category: row.category,
    barcode: row.barcode,
    photo_url: row.photo_path ? `/uploads/${row.photo_path}` : null,
    unit: row.unit,
    reorder_point: row.reorder_point,
    reorder_qty: row.reorder_qty,
    active: row.active,
    on_hand: asInt(row.on_hand),
    updated_at: row.updated_at,
    ...(stock ? { stock } : {}),
  };
}

const selectProduct = `
  SELECT p.id, p.sku, p.name, p.description, c.name AS category, p.barcode, p.photo_path,
         p.unit, p.reorder_point, p.reorder_qty, p.active, p.updated_at,
         COALESCE(SUM(i.qty), 0)::int AS on_hand
  FROM products p
  LEFT JOIN categories c ON c.id = p.category_id
  LEFT JOIN inventory i ON i.product_id = p.id
`;

async function getProductRow(id: number): Promise<ProductRow | null> {
  const { rows } = await pool.query<ProductRow>(
    `${selectProduct} WHERE p.id = $1 GROUP BY p.id, c.name`,
    [id],
  );
  return rows[0] || null;
}

async function categoryId(client: { query: typeof pool.query }, name: string | null): Promise<number | null> {
  if (!name) return null;
  const found = await client.query<{ id: number }>(
    `SELECT id FROM categories WHERE lower(name) = lower($1)`,
    [name],
  );
  if (found.rows[0]) return found.rows[0].id;
  const inserted = await client.query<{ id: number }>(
    `INSERT INTO categories (name) VALUES ($1) RETURNING id`,
    [name],
  );
  return inserted.rows[0].id;
}

async function assertCodesFree(sku: string, barcode: string, exceptProductId = 0): Promise<void> {
  const clash = await pool.query<{ sku: string }>(
    `SELECT sku FROM products
     WHERE id <> $1 AND (lower(sku) = lower($2) OR lower(barcode) = lower($2) OR lower(sku) = lower($3) OR lower(barcode) = lower($3))
     LIMIT 1`,
    [exceptProductId, sku, barcode],
  );
  if (clash.rows[0]) {
    throw new HttpError(409, `That part number or barcode is already used by ${clash.rows[0].sku}.`);
  }
  const locs = await loadLocations();
  const hit = locs.find((loc) => {
    const values = [loc.barcode.toLowerCase(), loc.code_path.toLowerCase()];
    return values.includes(sku.toLowerCase()) || values.includes(barcode.toLowerCase());
  });
  if (hit) {
    throw new HttpError(409, `That code is already location ${hit.code_path}. Part numbers and bin labels need to stay different.`);
  }
}

type ProductInput = {
  sku: string;
  name: string;
  description: string;
  category: string | null;
  barcode: string;
  unit: string;
  reorderPoint: number | null;
  reorderQty: number | null;
  active: boolean;
};

function readProductInput(body: Record<string, unknown>, existing?: ProductRow): ProductInput {
  const sku = body.sku === undefined && existing ? existing.sku : normalizeSku(body.sku);
  const name = body.name === undefined && existing ? existing.name : requireText(body.name, 'name', 160);
  const description = body.description === undefined && existing
    ? existing.description
    : optionalText(body.description, 4000);
  const categoryRaw = body.category === undefined && existing
    ? existing.category
    : optionalText(body.category, 80);
  const barcode = body.barcode === undefined && existing
    ? existing.barcode
    : normalizeBarcode(body.barcode, sku);
  const unit = body.unit === undefined && existing ? existing.unit : normalizeUnit(body.unit);
  const reorderPoint = body.reorder_point === undefined && existing
    ? existing.reorder_point
    : parseOptionalInt(body.reorder_point, 'Reorder point');
  const reorderQty = body.reorder_qty === undefined && existing
    ? existing.reorder_qty
    : parseOptionalInt(body.reorder_qty, 'Reorder quantity');
  const active = parseBool(body.active, existing ? existing.active : true);
  return {
    sku,
    name,
    description,
    category: categoryRaw || null,
    barcode,
    unit,
    reorderPoint,
    reorderQty,
    active,
  };
}

async function saveProduct(input: ProductInput, existingId?: number): Promise<ProductRow> {
  await assertCodesFree(input.sku, input.barcode, existingId || 0);
  const id = await withTx(async (client) => {
    const cat = await categoryId(client, input.category);
    if (existingId) {
      await client.query(
        `UPDATE products
         SET sku = $1, name = $2, description = $3, category_id = $4, barcode = $5, unit = $6,
             reorder_point = $7, reorder_qty = $8, active = $9, updated_at = now()
         WHERE id = $10`,
        [
          input.sku, input.name, input.description, cat, input.barcode, input.unit,
          input.reorderPoint, input.reorderQty, input.active, existingId,
        ],
      );
      return existingId;
    }
    try {
      const { rows } = await client.query<{ id: number }>(
        `INSERT INTO products (sku, name, description, category_id, barcode, unit, reorder_point, reorder_qty, active)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [
          input.sku, input.name, input.description, cat, input.barcode, input.unit,
          input.reorderPoint, input.reorderQty, input.active,
        ],
      );
      return rows[0].id;
    } catch (err) {
      rethrow(err, 'That part number or barcode is already in use.');
    }
  });
  const row = await getProductRow(id);
  if (!row) throw new HttpError(500, 'The part was saved but could not be read back.');
  return row;
}

function sniffImage(buf: Buffer): string | null {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return '.jpg';
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return '.png';
  if (buf.length > 6) {
    const sig = buf.subarray(0, 6).toString('ascii');
    if (sig === 'GIF87a' || sig === 'GIF89a') return '.gif';
  }
  if (buf.length > 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return '.webp';
  }
  return null;
}

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      fs.mkdirSync(uploadDir, { recursive: true });
      cb(null, uploadDir);
    },
    filename: (_req, _file, cb) => {
      cb(null, `up-${Date.now()}-${crypto.randomBytes(6).toString('hex')}`);
    },
  }),
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.mimetype)) cb(null, true);
    else cb(new Error('Use a JPEG, PNG, WEBP, or GIF photo.'));
  },
});

function photoMiddleware(req: Request, res: import('express').Response, next: import('express').NextFunction): void {
  upload.single('photo')(req, res, (err: unknown) => {
    if (!err) {
      next();
      return;
    }
    const code = typeof err === 'object' && err && 'code' in err ? String((err as { code: string }).code) : '';
    if (code === 'LIMIT_FILE_SIZE') {
      next(new HttpError(400, 'That photo is larger than 8 MB. Use a smaller picture.'));
      return;
    }
    next(new HttpError(400, err instanceof Error ? err.message : 'Could not take that photo.'));
  });
}

async function listProducts(query: { q: string; limit: number; offset: number; onlyActive: boolean; lowStock: boolean }) {
  const like = likeContains(query.q.toLowerCase());
  const prefix = likePrefix(query.q.toLowerCase());
  const params = [query.q, like, prefix, query.onlyActive, query.lowStock, query.limit, query.offset];
  const where = `
    WHERE ($4::boolean = FALSE OR p.active)
      AND $3::text IS NOT NULL
      AND (
        $1::text = ''
        OR lower(p.sku) LIKE $2::text ESCAPE '\\'
        OR lower(p.name) LIKE $2::text ESCAPE '\\'
        OR lower(p.barcode) LIKE $2::text ESCAPE '\\'
        OR lower(COALESCE(c.name, '')) LIKE $2::text ESCAPE '\\'
      )`;
  const having = `HAVING ($5::boolean = FALSE OR (p.reorder_point IS NOT NULL AND COALESCE(SUM(i.qty), 0) <= p.reorder_point))`;
  const { rows } = await pool.query<ProductRow>(
    `${selectProduct}
     ${where}
     GROUP BY p.id, c.name
     ${having}
     ORDER BY
       CASE WHEN $1::text <> '' AND lower(p.sku) = lower($1::text) THEN 0
            WHEN $1::text <> '' AND lower(p.sku) LIKE $3::text ESCAPE '\\' THEN 1
            ELSE 2 END,
       p.sku
     LIMIT $6 OFFSET $7`,
    params,
  );
  const total = await pool.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM (
       ${selectProduct}
       ${where}
       GROUP BY p.id, c.name
       ${having}
     ) counted`,
    params.slice(0, 5),
  );
  return {
    products: rows.map((row) => productJson(row)),
    total: asInt(total.rows[0]?.n),
  };
}

function assertReorderAllowed(user: { is_owner?: boolean; permissions?: import('./permissions.js').Permissions }, body: Record<string, unknown>, existing: { reorder_point: number | null; reorder_qty: number | null } | null): void {
  const sentPoint = body.reorder_point !== undefined && body.reorder_point !== '';
  const sentQty = body.reorder_qty !== undefined && body.reorder_qty !== '';
  if (!sentPoint && !sentQty) return;
  const nextPoint = sentPoint ? Number(body.reorder_point) : existing?.reorder_point ?? null;
  const nextQty = sentQty ? Number(body.reorder_qty) : existing?.reorder_qty ?? null;
  const changed = !existing || nextPoint !== existing.reorder_point || nextQty !== existing.reorder_qty;
  if (changed && !can(user, 'reorder', 'edit')) {
    throw new HttpError(403, 'You cannot change reorder settings.');
  }
}

export function registerCatalog(app: Express): void {
  app.get('/api/categories', permit('catalog', 'view', async (_req, res) => {
    const { rows } = await pool.query<{ name: string }>(`SELECT name FROM categories ORDER BY name`);
    res.json({ categories: rows.map((row) => row.name) });
  }));

  app.get('/api/products.csv', permit('reports', 'view', async (_req, res) => {
    const { rows } = await pool.query<ProductRow>(
      `${selectProduct} GROUP BY p.id, c.name ORDER BY p.sku`,
    );
    const csv = toCsv([
      [...PRODUCT_COLUMNS],
      ...rows.map((row) => [
        row.sku,
        row.name,
        row.description,
        row.category || '',
        row.barcode,
        row.unit,
        row.reorder_point ?? '',
        row.reorder_qty ?? '',
        asInt(row.on_hand),
      ]),
    ]);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="acme-parts.csv"');
    res.send(csv);
  }));

  app.post('/api/products/import', permit('catalog', 'edit', async (req, res, user) => {
    const file = await new Promise<{ buffer?: Buffer } | undefined>((resolve, reject) => {
      const csvUpload = multer({
        storage: multer.memoryStorage(),
        limits: { fileSize: 5 * 1024 * 1024 },
      }).single('file');
      csvUpload(req, res, (err: unknown) => {
        if (err) reject(new HttpError(400, 'That file is too large or could not be read. Keep it under 5 MB.'));
        else resolve(req.file);
      });
    });
    if (!file?.buffer && !req.file) throw new HttpError(400, 'Choose a CSV file first.');
    const buffer = req.file?.buffer;
    if (!buffer) throw new HttpError(400, 'Choose a CSV file first.');
    const rows = parseCsv(buffer.toString('utf8'));
    if (rows.length < 2) throw new HttpError(400, 'The CSV needs a header row and at least one part.');
    if (rows.length > 5001) throw new HttpError(400, 'That spreadsheet has more than 5000 parts. Split it and try again.');
    const header = rows[0].map((cell) => cell.trim().toLowerCase());
    const col = (name: string) => header.indexOf(name);
    if (col('sku') === -1 || col('name') === -1) {
      throw new HttpError(400, 'The CSV needs sku and name columns. You can download the template on this page.');
    }
    let created = 0;
    let updated = 0;
    const errors: { line: number; error: string }[] = [];
    for (let i = 1; i < rows.length; i += 1) {
      const line = rows[i];
      const cell = (name: string) => {
        const index = col(name);
        return index === -1 ? '' : (line[index] ?? '').trim();
      };
      try {
        const sku = normalizeSku(cell('sku'));
        const existing = await pool.query<{ id: number }>(`SELECT id FROM products WHERE lower(sku) = lower($1)`, [sku]);
        if (existing.rows[0]) {
          const current = await getProductRow(existing.rows[0].id);
          if (!current) throw new HttpError(404, 'That part disappeared during import.');
          const body: Record<string, unknown> = { sku };
          if (cell('name')) body.name = cell('name');
          if (cell('description')) body.description = cell('description');
          if (cell('category')) body.category = cell('category');
          if (cell('barcode')) body.barcode = cell('barcode');
          if (cell('unit')) body.unit = cell('unit');
          if (cell('reorder_point')) body.reorder_point = cell('reorder_point');
          if (cell('reorder_qty')) body.reorder_qty = cell('reorder_qty');
          await saveProduct(readProductInput(body, current), current.id);
          updated += 1;
        } else {
          if (!cell('name')) throw new HttpError(400, 'Enter a name.');
          await saveProduct(readProductInput({
            sku,
            name: cell('name'),
            description: cell('description'),
            category: cell('category'),
            barcode: cell('barcode'),
            unit: cell('unit'),
            reorder_point: cell('reorder_point'),
            reorder_qty: cell('reorder_qty'),
          }));
          created += 1;
        }
      } catch (err) {
        errors.push({ line: i + 1, error: err instanceof Error ? err.message : 'Could not import that row.' });
      }
    }
    await recordAudit({
      userId: user.id,
      userName: user.display_name,
      action: 'csv_import',
      detail: `Added ${created}, updated ${updated}, ${errors.length} not imported`,
    });
    res.json({ created, updated, errors: errors.slice(0, 100) });
  }));

  app.get('/api/products', permit('catalog', 'view', async (req, res, user) => {
    if (req.query.low_stock === '1' && !can(user, 'reorder', 'view')) {
      throw new HttpError(403, 'You do not have access to that.');
    }
    const result = await listProducts({
      q: String(req.query.q || '').trim().slice(0, 80),
      limit: Math.min(200, Math.max(1, Number(req.query.limit || 48) || 48)),
      offset: Math.max(0, Number(req.query.offset || 0) || 0),
      onlyActive: req.query.inactive !== '1',
      lowStock: req.query.low_stock === '1',
    });
    res.json(result);
  }));

  app.get('/api/products/:id', permit('catalog', 'view', async (req, res) => {
    const id = parseId(req.params.id, 'That part');
    const row = await getProductRow(id);
    if (!row) throw new HttpError(404, 'That part was not found.');
    res.json({ product: productJson(row, await productStockLines(id)) });
  }));

  app.post('/api/products', permit('catalog', 'edit', async (req, res, user) => {
    assertReorderAllowed(user, req.body || {}, null);
    const row = await saveProduct(readProductInput(req.body || {}));
    await recordAudit({ userId: user.id, userName: user.display_name, action: 'product_create', targetType: 'product', targetId: row.id, detail: row.sku });
    res.status(201).json({ product: productJson(row, []) });
  }));

  app.patch('/api/products/:id', permit('catalog', 'edit', async (req, res, user) => {
    const id = parseId(req.params.id, 'That part');
    const existing = await getProductRow(id);
    if (!existing) throw new HttpError(404, 'That part was not found.');
    assertReorderAllowed(user, req.body || {}, existing);
    const row = await saveProduct(readProductInput(req.body || {}, existing), id);
    await recordAudit({ userId: user.id, userName: user.display_name, action: 'product_update', targetType: 'product', targetId: id, detail: row.sku });
    res.json({ product: productJson(row, await productStockLines(id)) });
  }));

  app.post('/api/products/:id/photo', (req, res, next) => {
    void requirePermission(req, 'catalog', 'edit').then(() => {
      photoMiddleware(req, res, (err) => {
        if (err) {
          next(err);
          return;
        }
        void (async () => {
          const id = parseId(req.params.id, 'That part');
          const row = await getProductRow(id);
          if (!row) throw new HttpError(404, 'That part was not found.');
          if (!req.file) throw new HttpError(400, 'Choose a photo first.');
          const stored = path.join(uploadDir, req.file.filename);
          const buf = fs.readFileSync(stored);
          const ext = sniffImage(buf);
          if (!ext) {
            fs.rmSync(stored, { force: true });
            throw new HttpError(400, 'That file is not a JPEG, PNG, WEBP, or GIF.');
          }
          const finalName = `${req.file.filename}${ext}`;
          fs.renameSync(stored, path.join(uploadDir, finalName));
          if (row.photo_path) fs.rmSync(path.join(uploadDir, path.basename(row.photo_path)), { force: true });
          await pool.query(`UPDATE products SET photo_path = $1, updated_at = now() WHERE id = $2`, [finalName, id]);
          const updated = await getProductRow(id);
          res.json({ product: productJson(updated!, await productStockLines(id)) });
        })().catch(next);
      });
    }).catch(next);
  });

  app.delete('/api/products/:id/photo', permit('catalog', 'edit', async (req, res) => {
    const id = parseId(req.params.id, 'That part');
    const row = await getProductRow(id);
    if (!row) throw new HttpError(404, 'That part was not found.');
    if (row.photo_path) fs.rmSync(path.join(uploadDir, path.basename(row.photo_path)), { force: true });
    await pool.query(`UPDATE products SET photo_path = NULL, updated_at = now() WHERE id = $1`, [id]);
    const updated = await getProductRow(id);
    res.json({ product: productJson(updated!, await productStockLines(id)) });
  }));
}

export async function totalOnHand(productId: number): Promise<number> {
  return onHand(productId);
}
