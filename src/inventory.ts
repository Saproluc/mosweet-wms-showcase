import type { Express } from 'express';
import { permit, permitAny, type AuthUser } from './auth.js';
import { buildDashboard } from './dashboard.js';
import { recordAudit } from './audit.js';
import { pool, withTx, type Db } from './db.js';
import { invalidateLocations, loadLocations, publicLoc, requireLoc, stockInLocation } from './locations.js';
import {
  asInt,
  cleanCode,
  HttpError,
  likeContains,
  likePrefix,
  optionalText,
  parseQty,
  requireText,
} from './util.js';

type Actor = { userId: number; userName: string };

type AdjustInput = {
  productId: number;
  locationId: number;
  direction: 'in' | 'out';
  qty: number;
  reason: string;
  note?: string;
  createdAt?: Date | null;
  movementType?: 'adjustment' | 'receipt' | 'shipment';
};

type MoveInput = {
  productId: number;
  fromLocationId: number;
  toLocationId: number;
  qty: number;
  reason: string;
  note?: string;
  createdAt?: Date | null;
};

async function assertBin(client: Db, locationId: number): Promise<void> {
  const { rows } = await client.query<{ id: number; kind: string; active: boolean }>(
    `SELECT id, kind, active FROM locations WHERE id = $1`,
    [locationId],
  );
  const row = rows[0];
  if (!row) throw new HttpError(400, 'That bin does not exist.');
  if (row.kind !== 'bin') throw new HttpError(400, 'Stock is stored in bins. Choose a bin, not an aisle or shelf.');
  if (!row.active) throw new HttpError(400, 'That bin is inactive.');
}

async function assertProduct(client: Db, productId: number): Promise<{ sku: string; name: string }> {
  const { rows } = await client.query<{ sku: string; name: string }>(
    `SELECT sku, name FROM products WHERE id = $1`,
    [productId],
  );
  if (!rows[0]) throw new HttpError(404, 'That part was not found.');
  return rows[0];
}

async function lockQty(client: Db, productId: number, locationId: number): Promise<number> {
  await client.query(
    `INSERT INTO inventory (product_id, location_id, qty)
     VALUES ($1, $2, 0)
     ON CONFLICT (product_id, location_id) DO NOTHING`,
    [productId, locationId],
  );
  const { rows } = await client.query<{ qty: number }>(
    `SELECT qty FROM inventory WHERE product_id = $1 AND location_id = $2 FOR UPDATE`,
    [productId, locationId],
  );
  return asInt(rows[0]?.qty);
}

async function setQty(client: Db, productId: number, locationId: number, qty: number): Promise<void> {
  if (qty === 0) {
    await client.query(`DELETE FROM inventory WHERE product_id = $1 AND location_id = $2`, [productId, locationId]);
    return;
  }
  await client.query(
    `UPDATE inventory SET qty = $3, updated_at = now() WHERE product_id = $1 AND location_id = $2`,
    [productId, locationId, qty],
  );
}

async function insertMovement(
  client: Db,
  input: {
    productId: number;
    qty: number;
    movementType: string;
    fromLocationId: number | null;
    toLocationId: number | null;
    reason: string;
    note: string;
    userId: number;
    userName: string;
    createdAt?: Date | null;
  },
): Promise<number> {
  const { rows } = await client.query<{ id: number }>(
    `INSERT INTO movements (
       product_id, qty, movement_type, from_location_id, to_location_id,
       reason, note, user_id, user_name, created_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, COALESCE($10::timestamptz, now()))
     RETURNING id`,
    [
      input.productId,
      input.qty,
      input.movementType,
      input.fromLocationId,
      input.toLocationId,
      input.reason,
      input.note,
      input.userId,
      input.userName,
      input.createdAt ?? null,
    ],
  );
  return rows[0].id;
}

async function applyAdjust(client: Db, input: AdjustInput, actor: Actor): Promise<{ movement_id: number; bin_qty: number }> {
  await client.query(`SELECT pg_advisory_xact_lock(42101, $1)`, [input.productId]);
  await assertProduct(client, input.productId);
  await assertBin(client, input.locationId);
  const reason = requireText(input.reason, 'reason', 200);
  const note = optionalText(input.note ?? '', 500);
  const have = await lockQty(client, input.productId, input.locationId);
  const next = input.direction === 'in' ? have + input.qty : have - input.qty;
  if (next < 0) throw new HttpError(400, `Only ${have} on hand in that bin.`);
  await setQty(client, input.productId, input.locationId, next);
  const movementId = await insertMovement(client, {
    productId: input.productId,
    qty: input.qty,
    movementType: input.movementType || 'adjustment',
    fromLocationId: input.direction === 'out' ? input.locationId : null,
    toLocationId: input.direction === 'in' ? input.locationId : null,
    reason,
    note,
    userId: actor.userId,
    userName: actor.userName,
    createdAt: input.createdAt,
  });
  return { movement_id: movementId, bin_qty: next };
}

async function applyMove(client: Db, input: MoveInput, actor: Actor): Promise<{ movement_id: number; from_qty: number; to_qty: number }> {
  if (input.fromLocationId === input.toLocationId) {
    throw new HttpError(400, 'Choose a different bin to move into.');
  }
  await client.query(`SELECT pg_advisory_xact_lock(42101, $1)`, [input.productId]);
  await assertProduct(client, input.productId);
  await assertBin(client, input.fromLocationId);
  await assertBin(client, input.toLocationId);
  const reason = requireText(input.reason, 'reason', 200);
  const note = optionalText(input.note ?? '', 500);
  const fromQty = await lockQty(client, input.productId, input.fromLocationId);
  if (fromQty < input.qty) throw new HttpError(400, `Only ${fromQty} on hand in that bin.`);
  const toQty = await lockQty(client, input.productId, input.toLocationId);
  await setQty(client, input.productId, input.fromLocationId, fromQty - input.qty);
  await setQty(client, input.productId, input.toLocationId, toQty + input.qty);
  const movementId = await insertMovement(client, {
    productId: input.productId,
    qty: input.qty,
    movementType: 'move',
    fromLocationId: input.fromLocationId,
    toLocationId: input.toLocationId,
    reason,
    note,
    userId: actor.userId,
    userName: actor.userName,
    createdAt: input.createdAt,
  });
  return { movement_id: movementId, from_qty: fromQty - input.qty, to_qty: toQty + input.qty };
}

export async function adjustStock(input: AdjustInput & Actor, client?: Db): Promise<{ movement_id: number; bin_qty: number; on_hand: number }> {
  const run = async (db: Db) => {
    const result = await applyAdjust(db, input, { userId: input.userId, userName: input.userName });
    const total = await db.query<{ n: number }>(
      `SELECT COALESCE(SUM(qty), 0)::int AS n FROM inventory WHERE product_id = $1`,
      [input.productId],
    );
    return { ...result, on_hand: asInt(total.rows[0]?.n) };
  };
  const result = client ? await run(client) : await withTx(run);
  invalidateLocations();
  return result;
}

export async function moveStock(input: MoveInput & Actor, client?: Db): Promise<{ movement_id: number; from_qty: number; to_qty: number }> {
  const run = (db: Db) => applyMove(db, input, { userId: input.userId, userName: input.userName });
  const result = client ? await run(client) : await withTx(run);
  invalidateLocations();
  return result;
}

type MovementRow = {
  id: number;
  product_id: number;
  sku: string;
  product_name: string;
  qty: number;
  movement_type: string;
  from_location_id: number | null;
  to_location_id: number | null;
  reason: string;
  note: string;
  user_name: string;
  created_at: Date;
};

async function movementDto(row: MovementRow) {
  const locs = await loadLocations();
  const from = row.from_location_id ? locs.find((loc) => loc.id === row.from_location_id) : undefined;
  const to = row.to_location_id ? locs.find((loc) => loc.id === row.to_location_id) : undefined;
  return {
    id: row.id,
    product_id: row.product_id,
    sku: row.sku,
    product_name: row.product_name,
    qty: asInt(row.qty),
    movement_type: row.movement_type,
    from_location_id: row.from_location_id,
    to_location_id: row.to_location_id,
    from_path: from?.code_path || null,
    to_path: to?.code_path || null,
    reason: row.reason,
    note: row.note,
    who: row.user_name,
    created_at: row.created_at,
  };
}

export async function listMovements(options: { q?: string; limit?: number; offset?: number; productId?: number }) {
  const q = (options.q || '').trim();
  const limit = Math.min(200, Math.max(1, options.limit ?? 50));
  const offset = Math.max(0, options.offset ?? 0);
  const like = likeContains(q);
  const params = [q, like, options.productId ?? null, limit, offset];
  const where = `
    WHERE ($3::int IS NULL OR m.product_id = $3)
      AND (
        $1 = ''
        OR p.sku ILIKE $2 ESCAPE '\\'
        OR p.name ILIKE $2 ESCAPE '\\'
        OR m.reason ILIKE $2 ESCAPE '\\'
        OR m.note ILIKE $2 ESCAPE '\\'
        OR m.user_name ILIKE $2 ESCAPE '\\'
      )`;
  const { rows } = await pool.query<MovementRow>(
    `SELECT m.id, m.product_id, p.sku, p.name AS product_name, m.qty, m.movement_type,
            m.from_location_id, m.to_location_id, m.reason, m.note, m.user_name, m.created_at
     FROM movements m
     JOIN products p ON p.id = m.product_id
     ${where}
     ORDER BY m.created_at DESC, m.id DESC
     LIMIT $4 OFFSET $5`,
    params,
  );
  const total = await pool.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n
     FROM movements m
     JOIN products p ON p.id = m.product_id
     ${where}`,
    params.slice(0, 3),
  );
  const movements = [];
  for (const row of rows) movements.push(await movementDto(row));
  return { movements, total: asInt(total.rows[0]?.n) };
}

async function productStock(productId: number) {
  const locs = await loadLocations();
  const byId = new Map(locs.map((loc) => [loc.id, loc]));
  const { rows } = await pool.query<{ location_id: number; qty: number }>(
    `SELECT location_id, qty FROM inventory WHERE product_id = $1 AND qty > 0 ORDER BY location_id`,
    [productId],
  );
  return rows.map((row) => {
    const loc = byId.get(row.location_id);
    return {
      location_id: row.location_id,
      qty: asInt(row.qty),
      code_path: loc?.code_path || '',
      name_path: loc?.name_path || '',
      barcode: loc?.barcode || '',
    };
  });
}

export async function onHand(productId: number): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    `SELECT COALESCE(SUM(qty), 0)::int AS n FROM inventory WHERE product_id = $1`,
    [productId],
  );
  return asInt(rows[0]?.n);
}

type ProductHit = { id: number; sku: string; name: string; barcode: string; on_hand: number; category: string | null };

async function searchProducts(q: string, limit: number): Promise<ProductHit[]> {
  const { rows } = await pool.query<ProductHit>(
    `SELECT p.id, p.sku, p.name, p.barcode, c.name AS category, COALESCE(SUM(i.qty), 0)::int AS on_hand
     FROM products p
     LEFT JOIN categories c ON c.id = p.category_id
     LEFT JOIN inventory i ON i.product_id = p.id
     WHERE p.active
       AND (
         lower(p.sku) LIKE $1 ESCAPE '\\'
         OR lower(p.name) LIKE $1 ESCAPE '\\'
         OR lower(p.barcode) LIKE $1 ESCAPE '\\'
       )
     GROUP BY p.id, c.name
     ORDER BY
       CASE WHEN lower(p.sku) = lower($3::text) THEN 0
            WHEN lower(p.sku) LIKE $2::text ESCAPE '\\' THEN 1
            ELSE 2 END,
       p.sku
     LIMIT $4`,
    [likeContains(q.toLowerCase()), likePrefix(q.toLowerCase()), q, limit],
  );
  return rows.map((row) => ({ ...row, on_hand: asInt(row.on_hand) }));
}

export function registerInventory(app: Express): void {
  app.get('/api/dashboard', permitAny([{ feature: 'catalog', level: 'view' }, { feature: 'inventory', level: 'view' }], async (_req, res, user) => {
    res.json(await buildDashboard(user));
  }));

  app.get('/api/suggest', permitAny([{ feature: 'catalog', level: 'view' }, { feature: 'locations', level: 'view' }, { feature: 'inventory', level: 'view' }], async (req, res) => {
    const q = cleanCode(req.query.q).slice(0, 80);
    if (q.length < 1) {
      res.json({ products: [], locations: [] });
      return;
    }
    const products = await searchProducts(q, 8);
    const needle = q.toLowerCase();
    const locations = (await loadLocations())
      .filter((loc) => loc.active && (
        loc.barcode.toLowerCase().includes(needle)
        || loc.code_path.toLowerCase().includes(needle)
        || loc.name_path.toLowerCase().includes(needle)
      ))
      .slice(0, 6)
      .map(publicLoc);
    res.json({ products, locations });
  }));

  app.get('/api/resolve', permitAny([{ feature: 'catalog', level: 'view' }, { feature: 'locations', level: 'view' }, { feature: 'inventory', level: 'view' }], async (req, res) => {
    const query = cleanCode(req.query.code).slice(0, 80);
    if (!query) throw new HttpError(400, 'Enter a part number or bin code.');
    const needle = query.toLowerCase();
    const locs = await loadLocations();
    const exactLocs = locs.filter((loc) => loc.active && (
      loc.barcode.toLowerCase() === needle || loc.code_path.toLowerCase() === needle
    ));
    const { rows: exactProducts } = await pool.query<{ id: number }>(
      `SELECT id FROM products
       WHERE active AND (lower(sku) = lower($1) OR lower(barcode) = lower($1))
       ORDER BY sku LIMIT 5`,
      [query],
    );

    const sendProduct = async (id: number) => {
      const { rows } = await pool.query(
        `SELECT p.id, p.sku, p.name, p.barcode, c.name AS category
         FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE p.id = $1`,
        [id],
      );
      const product = rows[0];
      res.json({
        match: 'product',
        query,
        product: { ...product, on_hand: await onHand(id) },
        stock: await productStock(id),
      });
    };

    if (exactLocs.length === 1 && exactProducts.length === 0) {
      const location = exactLocs[0];
      res.json({
        match: 'location',
        query,
        location: publicLoc(location),
        stock: await stockInLocation(location.id),
      });
      return;
    }
    if (exactProducts.length === 1 && exactLocs.length === 0) {
      await sendProduct(exactProducts[0].id);
      return;
    }
    if (exactProducts.length + exactLocs.length > 1) {
      const products = [];
      for (const row of exactProducts) {
        const found = await searchProducts(query, 5);
        products.push(...found.filter((item) => item.id === row.id));
      }
      res.json({
        match: 'many',
        query,
        products,
        locations: exactLocs.map(publicLoc),
      });
      return;
    }

    const partialLocs = locs.filter((loc) => loc.active && (
      loc.code_path.toLowerCase().includes(needle)
      || loc.barcode.toLowerCase().includes(needle)
      || loc.name.toLowerCase().includes(needle)
    )).slice(0, 12);
    const partialProducts = query.length >= 2 ? await searchProducts(query, 20) : [];
    if (query.length >= 2 && partialProducts.length === 1 && partialLocs.length === 0) {
      await sendProduct(partialProducts[0].id);
      return;
    }
    if (query.length >= 2 && partialLocs.length === 1 && partialProducts.length === 0) {
      res.json({
        match: 'location',
        query,
        location: publicLoc(partialLocs[0]),
        stock: await stockInLocation(partialLocs[0].id),
      });
      return;
    }
    if (partialProducts.length || partialLocs.length) {
      res.json({ match: 'many', query, products: partialProducts, locations: partialLocs.map(publicLoc) });
      return;
    }
    res.json({ match: 'none', query, products: [], locations: [] });
  }));

  app.get('/api/movements', permit('inventory', 'view', async (req, res) => {
    const productId = req.query.product_id ? Number(req.query.product_id) : undefined;
    const result = await listMovements({
      q: String(req.query.q || ''),
      limit: Number(req.query.limit || 50),
      offset: Number(req.query.offset || 0),
      productId: productId && Number.isInteger(productId) ? productId : undefined,
    });
    res.json(result);
  }));

  app.post('/api/inventory/adjust', permit('adjust', 'edit', async (req, res, user) => {
    const direction = req.body?.direction === 'out' ? 'out' : req.body?.direction === 'in' ? 'in' : null;
    if (!direction) throw new HttpError(400, 'Choose whether to add or remove stock.');
    const result = await adjustStock({
      productId: Number(req.body?.product_id),
      locationId: Number(req.body?.location_id),
      direction,
      qty: parseQty(req.body?.qty),
      reason: req.body?.reason,
      note: req.body?.note || '',
      userId: user.id,
      userName: user.display_name,
      movementType: 'adjustment',
    });
    await recordAudit({
      userId: user.id,
      userName: user.display_name,
      action: 'stock_adjust',
      targetType: 'product',
      targetId: req.body?.product_id,
      detail: `${direction} ${req.body?.qty}`,
    });
    res.json(result);
  }));

  app.post('/api/inventory/move', permit('move', 'edit', async (req, res, user) => {
    const result = await moveStock({
      productId: Number(req.body?.product_id),
      fromLocationId: Number(req.body?.from_location_id),
      toLocationId: Number(req.body?.to_location_id),
      qty: parseQty(req.body?.qty),
      reason: req.body?.reason,
      note: req.body?.note || '',
      userId: user.id,
      userName: user.display_name,
    });
    await recordAudit({
      userId: user.id,
      userName: user.display_name,
      action: 'stock_move',
      targetType: 'product',
      targetId: req.body?.product_id,
      detail: `Moved ${req.body?.qty}`,
    });
    res.json(result);
  }));
}

export async function productStockLines(productId: number) {
  return productStock(productId);
}

void requireLoc;
