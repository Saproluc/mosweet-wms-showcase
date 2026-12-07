import type { Express } from 'express';
import { recordAudit } from './audit.js';
import { permit, type AuthUser } from './auth.js';
import { pool, withTx, type Db } from './db.js';
import { adjustStock, moveStock } from './inventory.js';
import { HttpError, parseId, parseQty, requireText } from './util.js';

type Actor = { id: number; display_name: string };

const INBOUND_STATUSES = ['draft', 'to_publish', 'to_book', 'booking_review', 'to_deliver', 'receiving', 'putaway_done', 'exception', 'voided'] as const;
const ORDER_STATUSES = ['draft', 'submitted', 'need_label', 'ready', 'picking', 'intercepting', 'exception', 'shipped', 'problem', 'voiding', 'voided'] as const;
const RETURN_STATUSES = ['draft', 'awaiting', 'unclaimed', 'to_confirm', 'awaiting_instruction', 'qc', 'to_process', 'done', 'voided'] as const;
const WORK_STATUSES = ['draft', 'processing', 'billing_review', 'done', 'voided'] as const;
const TRACK_STATUSES = ['no_track', 'info_received', 'in_transit', 'arrived', 'out_for_delivery', 'delivery_failed', 'delivered', 'exception', 'transit_long'] as const;
const MAIL_STATUSES = ['draft', 'submitted', 'forecast_ok', 'forecast_failed', 'cancelling', 'voided'] as const;

function text(raw: unknown, max = 200): string {
  return String(raw ?? '').trim().slice(0, max);
}

function flag(raw: unknown): boolean {
  return raw === true || raw === 'true' || raw === '1' || raw === 'on';
}

async function nextNo(db: Db, prefix: string): Promise<string> {
  const { rows } = await db.query<{ n: number }>(
    `INSERT INTO doc_counters (name, n) VALUES ($1, 1)
     ON CONFLICT (name) DO UPDATE SET n = doc_counters.n + 1
     RETURNING n`,
    [prefix],
  );
  return `${prefix}-${String(rows[0].n).padStart(4, '0')}`;
}

async function notify(db: Db, title: string, body: string): Promise<void> {
  await db.query(`INSERT INTO messages (user_id, title, body) VALUES (NULL, $1, $2)`, [title.slice(0, 120), body.slice(0, 500)]);
}

async function findProduct(db: Db, code: string) {
  const { rows } = await db.query(
    `SELECT id, sku, name, barcode, customer_code, reorder_point
     FROM products p
     WHERE p.active AND (
       lower(p.sku) = lower($1) OR lower(p.barcode) = lower($1) OR lower(p.customer_code) = lower($1)
       OR EXISTS (SELECT 1 FROM product_barcodes b WHERE b.product_id = p.id AND lower(b.barcode) = lower($1))
     )
     LIMIT 1`,
    [code.trim()],
  );
  return rows[0] as { id: number; sku: string; name: string; barcode: string; customer_code: string; reorder_point: number | null } | undefined;
}

async function onHand(db: Db, productId: number): Promise<number> {
  const { rows } = await db.query<{ n: number }>(`SELECT COALESCE(SUM(qty), 0)::int AS n FROM inventory WHERE product_id = $1`, [productId]);
  return rows[0]?.n ?? 0;
}

async function reservedQty(db: Db, productId: number): Promise<number> {
  const { rows } = await db.query<{ n: number }>(`SELECT COALESCE(SUM(qty), 0)::int AS n FROM stock_reservations WHERE product_id = $1`, [productId]);
  return rows[0]?.n ?? 0;
}

async function tagMovement(db: Db, movementId: number, type: string, id: number): Promise<void> {
  await db.query(`UPDATE movements SET reference_type = $1, reference_id = $2 WHERE id = $3`, [type, id, movementId]);
}

async function maybeLow(db: Db, productId: number): Promise<void> {
  const { rows } = await db.query<{ sku: string; reorder_point: number | null }>(`SELECT sku, reorder_point FROM products WHERE id = $1`, [productId]);
  const point = rows[0]?.reorder_point;
  if (point == null) return;
  const have = await onHand(db, productId);
  if (have <= point) await notify(db, 'Low stock', `${rows[0].sku} has ${have} on hand. Reorder point is ${point}.`);
}

async function counts(table: string, allowed: readonly string[]) {
  const { rows } = await pool.query<{ status: string; n: number }>(`SELECT status, COUNT(*)::int AS n FROM ${table} GROUP BY status`);
  const map = Object.fromEntries(allowed.map((status) => [status, 0]));
  let all = 0;
  for (const row of rows) {
    all += row.n;
    if (row.status in map) map[row.status] = row.n;
  }
  return { all, ...map };
}

function page(req: { query: Record<string, unknown> }) {
  const limit = Math.min(100, Math.max(1, Number(req.query.limit || 50) || 50));
  const offset = Math.max(0, Number(req.query.offset || 0) || 0);
  return { limit, offset };
}

async function warehouses() {
  const { rows } = await pool.query(`SELECT id, code, name FROM locations WHERE kind = 'warehouse' AND active ORDER BY code`);
  return rows;
}

async function bins() {
  const { rows } = await pool.query(
    `SELECT id, code, name, barcode FROM locations WHERE kind = 'bin' AND active ORDER BY code`,
  );
  return rows;
}

function actor(user: AuthUser): Actor {
  return { id: user.id, display_name: user.display_name };
}

export function registerOps(app: Express): void {
  app.get('/api/desk', permit('inventory', 'view', async (_req, res) => {
    const orders = await pool.query<{ status: string; n: number }>(`SELECT status, COUNT(*)::int AS n FROM outbound_orders GROUP BY status`);
    const inbound = await pool.query<{ status: string; n: number }>(`SELECT status, COUNT(*)::int AS n FROM inbound_asns GROUP BY status`);
    const byCountry = await pool.query<{ country: string; n: number }>(
      `SELECT ship_country AS country, COUNT(*)::int AS n FROM outbound_orders WHERE status <> 'voided' GROUP BY ship_country ORDER BY n DESC LIMIT 12`,
    );
    const sum = (rows: { status: string; n: number }[], names: string[]) => names.reduce((total, name) => total + (rows.find((row) => row.status === name)?.n ?? 0), 0);
    const orderRows = orders.rows;
    const inRows = inbound.rows;
    res.json({
      orders: orderRows.reduce((total, row) => total + row.n, 0),
      inbound_open: sum(inRows, ['to_deliver', 'receiving', 'to_publish', 'booking_review']),
      inbound_exception: sum(inRows, ['exception']),
      pending_orders: sum(orderRows, ['submitted', 'ready', 'picking', 'need_label']),
      problem_orders: sum(orderRows, ['problem', 'exception']),
      intercepting: sum(orderRows, ['intercepting']),
      shipped: sum(orderRows, ['shipped']),
      by_country: byCountry.rows,
    });
  }));

  app.get('/api/inbound', permit('receiving', 'view', async (req, res) => {
    const { limit, offset } = page(req);
    const q = text(req.query.q, 80);
    const status = text(req.query.status, 40);
    const { rows } = await pool.query(
      `SELECT a.*, w.code AS warehouse_code,
              (SELECT COUNT(DISTINCT product_id) FROM inbound_lines l WHERE l.asn_id = a.id) AS sku_count,
              (SELECT COALESCE(SUM(expected_qty),0)::int FROM inbound_lines l WHERE l.asn_id = a.id) AS expected_qty,
              (SELECT COALESCE(SUM(received_qty),0)::int FROM inbound_lines l WHERE l.asn_id = a.id) AS received_qty,
              (SELECT COALESCE(SUM(damaged_qty),0)::int FROM inbound_lines l WHERE l.asn_id = a.id) AS damaged_qty
       FROM inbound_asns a
       LEFT JOIN locations w ON w.id = a.warehouse_id
       WHERE ($1 = '' OR a.doc_no ILIKE $2 OR a.customer_ref ILIKE $2 OR a.tracking_no ILIKE $2 OR a.container_no ILIKE $2)
         AND ($3 = '' OR a.status = $3)
       ORDER BY a.id DESC LIMIT $4 OFFSET $5`,
      [q, `%${q}%`, status, limit, offset],
    );
    res.json({ rows, tabs: await counts('inbound_asns', INBOUND_STATUSES), warehouses: await warehouses() });
  }));

  app.get('/api/inbound/:id', permit('receiving', 'view', async (req, res) => {
    const id = parseId(req.params.id, 'That receipt');
    const head = await pool.query(`SELECT * FROM inbound_asns WHERE id = $1`, [id]);
    if (!head.rows[0]) throw new HttpError(404, 'That receipt was not found.');
    const lines = await pool.query(
      `SELECT l.*, p.sku, p.name FROM inbound_lines l JOIN products p ON p.id = l.product_id WHERE l.asn_id = $1 ORDER BY l.id`,
      [id],
    );
    res.json({ asn: head.rows[0], lines: lines.rows, bins: await bins(), warehouses: await warehouses() });
  }));

  app.post('/api/inbound', permit('receiving', 'edit', async (req, res, user) => {
    const doc = await withTx(async (db) => {
      const docNo = await nextNo(db, 'IN');
      const status = req.body?.submit ? 'to_deliver' : 'draft';
      const { rows } = await db.query(
        `INSERT INTO inbound_asns (doc_no, customer_ref, status, warehouse_id, contact, phone, note, transport, eta, tracking_no, container_no, submitted_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, CASE WHEN $3 = 'draft' THEN NULL ELSE now() END) RETURNING *`,
        [
          docNo,
          text(req.body?.customer_ref) || docNo,
          status,
          Number(req.body?.warehouse_id) || null,
          text(req.body?.contact, 80),
          text(req.body?.phone, 40),
          text(req.body?.note, 500),
          ['express', 'truck', 'other'].includes(req.body?.transport) ? req.body.transport : 'express',
          req.body?.eta || null,
          text(req.body?.tracking_no, 80),
          text(req.body?.container_no, 80),
        ],
      );
      for (const line of Array.isArray(req.body?.lines) ? req.body.lines : []) {
        const product = await findProduct(db, String(line.sku || ''));
        if (!product) throw new HttpError(400, `No part matches ${line.sku || 'that line'}.`);
        const cartons = Math.max(1, Number(line.cartons) || 1);
        const each = Math.max(1, Number(line.qty_per_carton) || 1);
        await db.query(
          `INSERT INTO inbound_lines (asn_id, product_id, pack_mode, cartons, qty_per_carton, lot_code, expected_qty)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [rows[0].id, product.id, text(line.pack_mode, 40) || 'carton', cartons, each, text(line.lot_code, 40), cartons * each],
        );
      }
      if (status !== 'draft') await notify(db, 'Inbound on the way', `${docNo} was submitted.`);
      return rows[0];
    });
    await recordAudit({ userId: user.id, userName: user.display_name, action: 'inbound_create', targetType: 'inbound', targetId: doc.id, detail: doc.doc_no });
    res.status(201).json({ asn: doc });
  }));

  app.post('/api/inbound/:id/receive', permit('receiving', 'edit', async (req, res, user) => {
    const id = parseId(req.params.id, 'That receipt');
    const qty = parseQty(req.body?.qty);
    const damaged = Math.max(0, Number(req.body?.damaged) || 0);
    const code = requireText(req.body?.sku || req.body?.code, 'part number', 80);
    const binId = parseId(req.body?.location_id, 'That bin');
    const result = await withTx(async (db) => {
      const asn = await db.query<{ id: number; status: string; doc_no: string; customer_ref: string }>(`SELECT id, status, doc_no, customer_ref FROM inbound_asns WHERE id = $1`, [id]);
      if (!asn.rows[0]) throw new HttpError(404, 'That receipt was not found.');
      if (['voided', 'putaway_done'].includes(asn.rows[0].status)) throw new HttpError(400, 'This receipt is already closed.');
      const product = await findProduct(db, code);
      if (!product) throw new HttpError(404, 'No part uses that number.');
      const line = await db.query<{ id: number }>(`SELECT id FROM inbound_lines WHERE asn_id = $1 AND product_id = $2 ORDER BY id LIMIT 1`, [id, product.id]);
      if (!line.rows[0]) throw new HttpError(400, 'That part is not on this receipt.');
      const moved = await adjustStock({
        productId: product.id,
        locationId: binId,
        direction: 'in',
        qty,
        reason: 'Received',
        note: asn.rows[0].doc_no,
        userId: user.id,
        userName: user.display_name,
        movementType: 'receipt',
      }, db);
      await tagMovement(db, moved.movement_id, 'inbound', id);
      await db.query(
        `INSERT INTO inventory_lots (product_id, location_id, lot_code, qty, reference_type, reference_id, customer_ref)
         VALUES ($1,$2,$3,$4,'inbound',$5,$6)`,
        [product.id, binId, text(req.body?.lot_code, 40) || asn.rows[0].doc_no, qty, id, asn.rows[0].customer_ref],
      );
      await db.query(`UPDATE inbound_lines SET received_qty = received_qty + $1, damaged_qty = damaged_qty + $2 WHERE id = $3`, [qty, damaged, line.rows[0].id]);
      await db.query(`UPDATE inbound_asns SET status = 'receiving', arrived_at = COALESCE(arrived_at, now()) WHERE id = $1`, [id]);
      return { sku: product.sku, bin_qty: moved.bin_qty };
    });
    res.json(result);
  }));

  app.post('/api/inbound/:id/finish', permit('receiving', 'edit', async (req, res, user) => {
    const id = parseId(req.params.id, 'That receipt');
    await pool.query(`UPDATE inbound_asns SET status = 'putaway_done', putaway_at = now() WHERE id = $1 AND status <> 'voided'`, [id]);
    await recordAudit({ userId: user.id, userName: user.display_name, action: 'inbound_finish', targetType: 'inbound', targetId: id, detail: 'Putaway finished' });
    res.json({ ok: true });
  }));

  app.post('/api/inbound/:id/void', permit('receiving', 'edit', async (req, res) => {
    const id = parseId(req.params.id, 'That receipt');
    const row = await pool.query<{ received: number }>(`SELECT COALESCE(SUM(received_qty),0)::int AS received FROM inbound_lines WHERE asn_id = $1`, [id]);
    if ((row.rows[0]?.received ?? 0) > 0) throw new HttpError(400, 'Stock was already received. Finish the receipt instead of voiding it.');
    await pool.query(`UPDATE inbound_asns SET status = 'voided' WHERE id = $1`, [id]);
    res.json({ ok: true });
  }));

  app.get('/api/orders', permit('shipping', 'view', async (req, res) => {
    const { limit, offset } = page(req);
    const q = text(req.query.q, 80);
    const status = text(req.query.status, 40);
    const { rows } = await pool.query(
      `SELECT o.*, w.code AS warehouse_code,
              (SELECT COALESCE(SUM(qty),0)::int FROM outbound_lines l WHERE l.order_id = o.id) AS item_qty
       FROM outbound_orders o
       LEFT JOIN locations w ON w.id = o.warehouse_id
       WHERE ($1 = '' OR o.doc_no ILIKE $2 OR o.customer_ref ILIKE $2 OR o.tracking_no ILIKE $2 OR o.ship_name ILIKE $2)
         AND ($3 = '' OR o.status = $3)
       ORDER BY o.id DESC LIMIT $4 OFFSET $5`,
      [q, `%${q}%`, status, limit, offset],
    );
    res.json({ rows, tabs: await counts('outbound_orders', ORDER_STATUSES), warehouses: await warehouses() });
  }));

  app.get('/api/orders/:id', permit('shipping', 'view', async (req, res) => {
    const id = parseId(req.params.id, 'That order');
    const head = await pool.query(`SELECT * FROM outbound_orders WHERE id = $1`, [id]);
    if (!head.rows[0]) throw new HttpError(404, 'That order was not found.');
    const lines = await pool.query(
      `SELECT l.*, p.sku, p.name FROM outbound_lines l JOIN products p ON p.id = l.product_id WHERE l.order_id = $1 ORDER BY l.id`,
      [id],
    );
    res.json({ order: head.rows[0], lines: lines.rows, bins: await bins(), warehouses: await warehouses() });
  }));

  app.post('/api/orders', permit('shipping', 'edit', async (req, res, user) => {
    const customerRef = requireText(req.body?.customer_ref, 'customer order number', 80);
    const order = await withTx(async (db) => {
      const docNo = await nextNo(db, 'SO');
      const lines = Array.isArray(req.body?.lines) ? req.body.lines : [];
      const units = lines.reduce((sum: number, line: { qty?: number }) => sum + (Number(line.qty) || 0), 0);
      const pickType = lines.length <= 1 ? (units <= 1 ? 'single_one' : 'single_multi') : 'multi';
      const status = req.body?.submit ? 'submitted' : 'draft';
      const { rows } = await db.query(
        `INSERT INTO outbound_orders (
           doc_no, customer_ref, status, warehouse_id, currency, ship_type, carrier, service_code,
           insured, signature, resale, platform, store_phone, note, platform_note, store_note,
           ship_name, ship_company, ship_phone, ship_phone_ext, ship_country, ship_state, ship_city, ship_postal, ship_street, ship_email,
           pick_type, package_count, submitted_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28, CASE WHEN $3 = 'draft' THEN NULL ELSE now() END)
         RETURNING *`,
        [
          docNo, customerRef, status, Number(req.body?.warehouse_id) || null, text(req.body?.currency, 8) || 'USD',
          ['channel', 'pickup', 'customer_label'].includes(req.body?.ship_type) ? req.body.ship_type : 'channel',
          text(req.body?.carrier, 40), text(req.body?.service_code, 40), flag(req.body?.insured), flag(req.body?.signature), flag(req.body?.resale),
          text(req.body?.platform, 40), text(req.body?.store_phone, 40), text(req.body?.note, 500), text(req.body?.platform_note, 500), text(req.body?.store_note, 500),
          text(req.body?.ship_name, 80), text(req.body?.ship_company, 80), text(req.body?.ship_phone, 40), text(req.body?.ship_phone_ext, 20),
          text(req.body?.ship_country, 8) || 'US', text(req.body?.ship_state, 40), text(req.body?.ship_city, 80), text(req.body?.ship_postal, 20),
          text(req.body?.ship_street, 160), text(req.body?.ship_email, 120), pickType, Math.max(1, Number(req.body?.package_count) || 1),
        ],
      );
      for (const line of lines) {
        const product = await findProduct(db, String(line.sku || ''));
        if (!product) throw new HttpError(400, `No part matches ${line.sku || 'that line'}.`);
        const qty = parseQty(line.qty);
        if (status === 'submitted') {
          const free = (await onHand(db, product.id)) - (await reservedQty(db, product.id));
          if (free < qty) throw new HttpError(400, `${product.sku} only has ${free} available. Save as a draft or lower the quantity.`);
          await db.query(`INSERT INTO stock_reservations (product_id, qty, order_kind, order_id) VALUES ($1,$2,'order',$3)`, [product.id, qty, rows[0].id]);
        }
        const bin = await db.query<{ location_id: number }>(
          `SELECT location_id FROM inventory WHERE product_id = $1 AND qty > 0 ORDER BY qty DESC LIMIT 1`,
          [product.id],
        );
        await db.query(
          `INSERT INTO outbound_lines (order_id, product_id, qty, lot_code, bin_id) VALUES ($1,$2,$3,$4,$5)`,
          [rows[0].id, product.id, qty, text(line.lot_code, 40), bin.rows[0]?.location_id ?? null],
        );
      }
      if (status === 'submitted') await notify(db, 'New order', `${docNo} for ${customerRef} is ready to pick.`);
      return rows[0];
    });
    await recordAudit({ userId: user.id, userName: user.display_name, action: 'order_create', targetType: 'order', targetId: order.id, detail: order.doc_no });
    res.status(201).json({ order });
  }));

  app.post('/api/orders/:id/scan', permit('shipping', 'edit', async (req, res, user) => {
    const id = parseId(req.params.id, 'That order');
    const code = requireText(req.body?.code, 'scan', 80);
    const mode = req.body?.mode === 'pack' ? 'pack' : 'pick';
    const result = await withTx(async (db) => {
      const order = await db.query<{ status: string }>(`SELECT status FROM outbound_orders WHERE id = $1`, [id]);
      if (!order.rows[0]) throw new HttpError(404, 'That order was not found.');
      if (['shipped', 'voided', 'intercepting'].includes(order.rows[0].status)) throw new HttpError(400, 'This order cannot be scanned right now.');
      const product = await findProduct(db, code);
      if (!product) throw new HttpError(404, 'No part uses that scan.');
      const line = await db.query<{ id: number; qty: number; picked_qty: number; packed_qty: number }>(
        `SELECT id, qty, picked_qty, packed_qty FROM outbound_lines WHERE order_id = $1 AND product_id = $2`,
        [id, product.id],
      );
      if (!line.rows[0]) throw new HttpError(400, 'That part is not on this order.');
      if (mode === 'pick') {
        if (line.rows[0].picked_qty >= line.rows[0].qty) throw new HttpError(400, `${product.sku} is already fully picked.`);
        await db.query(`UPDATE outbound_lines SET picked_qty = picked_qty + 1 WHERE id = $1`, [line.rows[0].id]);
        await db.query(`UPDATE outbound_orders SET status = 'picking' WHERE id = $1`, [id]);
      } else {
        if (line.rows[0].packed_qty >= line.rows[0].picked_qty) throw new HttpError(400, `Pick ${product.sku} before packing more.`);
        await db.query(`UPDATE outbound_lines SET packed_qty = packed_qty + 1 WHERE id = $1`, [line.rows[0].id]);
      }
      return { sku: product.sku, mode };
    });
    await recordAudit({ userId: user.id, userName: user.display_name, action: mode === 'pick' ? 'order_pick' : 'order_pack', targetType: 'order', targetId: id, detail: result.sku });
    res.json(result);
  }));

  app.post('/api/orders/:id/ship', permit('shipping', 'edit', async (req, res, user) => {
    const id = parseId(req.params.id, 'That order');
    const tracking = requireText(req.body?.tracking_no, 'tracking number', 80);
    const order = await withTx(async (db) => {
      const head = await db.query<{ id: number; doc_no: string; customer_ref: string; status: string; ship_country: string; carrier: string; warehouse_id: number | null }>(
        `SELECT id, doc_no, customer_ref, status, ship_country, carrier, warehouse_id FROM outbound_orders WHERE id = $1`,
        [id],
      );
      if (!head.rows[0]) throw new HttpError(404, 'That order was not found.');
      if (head.rows[0].status === 'shipped') throw new HttpError(400, 'This order already shipped.');
      if (head.rows[0].status === 'voided' || head.rows[0].status === 'intercepting') throw new HttpError(400, 'This order is stopped.');
      const lines = await db.query<{ product_id: number; qty: number; bin_id: number | null; sku: string }>(
        `SELECT l.product_id, l.qty, l.bin_id, p.sku FROM outbound_lines l JOIN products p ON p.id = l.product_id WHERE l.order_id = $1`,
        [id],
      );
      for (const line of lines.rows) {
        let binId = line.bin_id;
        if (!binId) {
          const bin = await db.query<{ location_id: number }>(`SELECT location_id FROM inventory WHERE product_id = $1 AND qty >= $2 ORDER BY qty DESC LIMIT 1`, [line.product_id, line.qty]);
          binId = bin.rows[0]?.location_id ?? null;
        }
        if (!binId) throw new HttpError(400, `${line.sku} is not in a bin.`);
        const moved = await adjustStock({
          productId: line.product_id,
          locationId: binId,
          direction: 'out',
          qty: line.qty,
          reason: 'Shipped',
          note: head.rows[0].doc_no,
          userId: user.id,
          userName: user.display_name,
          movementType: 'shipment',
        }, db);
        await tagMovement(db, moved.movement_id, 'order', id);
        let left = line.qty;
        const lots = await db.query<{ id: number; qty: number }>(`SELECT id, qty FROM inventory_lots WHERE product_id = $1 AND qty > 0 ORDER BY received_at, id`, [line.product_id]);
        for (const lot of lots.rows) {
          if (left <= 0) break;
          const take = Math.min(lot.qty, left);
          await db.query(`UPDATE inventory_lots SET qty = qty - $1 WHERE id = $2`, [take, lot.id]);
          left -= take;
        }
        await db.query(`DELETE FROM stock_reservations WHERE order_kind = 'order' AND order_id = $1 AND product_id = $2`, [id, line.product_id]);
        await maybeLow(db, line.product_id);
      }
      await db.query(`UPDATE outbound_orders SET status = 'shipped', tracking_no = $1, carrier = COALESCE(NULLIF($2, ''), carrier), shipped_at = now() WHERE id = $3`, [tracking, text(req.body?.carrier, 40), id]);
      await db.query(
        `INSERT INTO tracking_parcels (tracking_no, customer_ref, order_id, status, carrier, warehouse_id, to_country, first_update_at, last_update_at)
         VALUES ($1,$2,$3,'info_received',$4,$5,$6, now(), now())`,
        [tracking, head.rows[0].customer_ref, id, text(req.body?.carrier, 40) || head.rows[0].carrier, head.rows[0].warehouse_id, head.rows[0].ship_country],
      );
      await notify(db, 'Order shipped', `${head.rows[0].doc_no} left with tracking ${tracking}.`);
      return head.rows[0];
    });
    await recordAudit({ userId: user.id, userName: user.display_name, action: 'order_ship', targetType: 'order', targetId: id, detail: tracking });
    res.json({ ok: true, doc_no: order.doc_no });
  }));

  app.post('/api/orders/:id/status', permit('shipping', 'edit', async (req, res) => {
    const id = parseId(req.params.id, 'That order');
    const status = text(req.body?.status, 40);
    if (!ORDER_STATUSES.includes(status as typeof ORDER_STATUSES[number])) throw new HttpError(400, 'That status is not used.');
    if (status === 'voided') {
      await pool.query(`DELETE FROM stock_reservations WHERE order_kind = 'order' AND order_id = $1`, [id]);
    }
    await pool.query(`UPDATE outbound_orders SET status = $1 WHERE id = $2`, [status, id]);
    res.json({ ok: true });
  }));

  app.get('/api/orders/:id/slip', permit('shipping', 'view', async (req, res) => {
    const id = parseId(req.params.id, 'That order');
    const head = await pool.query(`SELECT * FROM outbound_orders WHERE id = $1`, [id]);
    const lines = await pool.query(
      `SELECT l.qty, l.picked_qty, l.packed_qty, p.sku, p.name FROM outbound_lines l JOIN products p ON p.id = l.product_id WHERE l.order_id = $1`,
      [id],
    );
    if (!head.rows[0]) throw new HttpError(404, 'That order was not found.');
    const order = head.rows[0] as Record<string, string>;
    const body = lines.rows.map((line) => `<tr><td>${escapeHtml(line.sku)}</td><td>${escapeHtml(line.name)}</td><td>${line.qty}</td><td>${line.picked_qty}</td><td>${line.packed_qty}</td></tr>`).join('');
    res.type('html').send(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(order.doc_no)}</title>
      <style>body{font-family:system-ui,sans-serif;margin:24px} table{border-collapse:collapse;width:100%} td,th{border:1px solid #ccc;padding:6px;text-align:left}</style></head>
      <body><h1>${req.query.kind === 'pick' ? 'Pick list' : 'Packing slip'} ${escapeHtml(order.doc_no)}</h1>
      <p>${escapeHtml(order.customer_ref)} · ${escapeHtml(order.ship_name)} · ${escapeHtml(order.ship_street)} ${escapeHtml(order.ship_city)} ${escapeHtml(order.ship_state)} ${escapeHtml(order.ship_postal)}</p>
      <table><tr><th>Part</th><th>Name</th><th>Qty</th><th>Picked</th><th>Packed</th></tr>${body}</table>
      <script>window.print()</script></body></html>`);
  }));

  app.get('/api/returns', permit('receiving', 'view', async (req, res) => {
    const { limit, offset } = page(req);
    const q = text(req.query.q, 80);
    const status = text(req.query.status, 40);
    const { rows } = await pool.query(
      `SELECT r.*, w.code AS warehouse_code, o.doc_no AS order_no
       FROM returns r
       LEFT JOIN locations w ON w.id = r.warehouse_id
       LEFT JOIN outbound_orders o ON o.id = r.order_id
       WHERE ($1 = '' OR r.doc_no ILIKE $2 OR r.tracking_no ILIKE $2 OR o.doc_no ILIKE $2)
         AND ($3 = '' OR r.status = $3)
       ORDER BY r.id DESC LIMIT $4 OFFSET $5`,
      [q, `%${q}%`, status, limit, offset],
    );
    res.json({ rows, tabs: await counts('returns', RETURN_STATUSES), warehouses: await warehouses(), bins: await bins() });
  }));

  app.post('/api/returns', permit('receiving', 'edit', async (req, res, user) => {
    const row = await withTx(async (db) => {
      const docNo = await nextNo(db, 'RT');
      const status = req.body?.submit ? 'awaiting' : 'draft';
      const { rows } = await db.query(
        `INSERT INTO returns (doc_no, status, warehouse_id, order_id, tracking_no, carrier, note, source, abandon_on, submitted_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8, CURRENT_DATE + 30, CASE WHEN $2 = 'draft' THEN NULL ELSE now() END) RETURNING *`,
        [docNo, status, Number(req.body?.warehouse_id) || null, Number(req.body?.order_id) || null, text(req.body?.tracking_no, 80), text(req.body?.carrier, 40), text(req.body?.note, 500), req.body?.source === 'warehouse' ? 'warehouse' : 'customer'],
      );
      for (const line of Array.isArray(req.body?.lines) ? req.body.lines : []) {
        const product = await findProduct(db, String(line.sku || ''));
        if (!product) throw new HttpError(400, `No part matches ${line.sku || 'that line'}.`);
        await db.query(`INSERT INTO return_lines (return_id, product_id, qty, lot_code) VALUES ($1,$2,$3,$4)`, [rows[0].id, product.id, parseQty(line.qty), text(line.lot_code, 40)]);
      }
      return rows[0];
    });
    await recordAudit({ userId: user.id, userName: user.display_name, action: 'return_create', targetType: 'return', targetId: row.id, detail: row.doc_no });
    res.status(201).json({ return: row });
  }));

  app.post('/api/returns/:id/decide', permit('receiving', 'edit', async (req, res, user) => {
    const id = parseId(req.params.id, 'That return');
    const disposition = req.body?.disposition === 'scrap' ? 'scrap' : 'restock';
    const binId = disposition === 'restock' ? parseId(req.body?.location_id, 'That bin') : 0;
    await withTx(async (db) => {
      const lines = await db.query<{ product_id: number; qty: number; id: number }>(`SELECT id, product_id, qty FROM return_lines WHERE return_id = $1`, [id]);
      if (!lines.rows.length) throw new HttpError(400, 'Add parts to the return first.');
      for (const line of lines.rows) {
        if (disposition === 'restock') {
          const moved = await adjustStock({
            productId: line.product_id, locationId: binId, direction: 'in', qty: line.qty, reason: 'Return restock', note: `RT ${id}`,
            userId: user.id, userName: user.display_name, movementType: 'receipt',
          }, db);
          await tagMovement(db, moved.movement_id, 'return', id);
          await db.query(
            `INSERT INTO inventory_lots (product_id, location_id, lot_code, qty, reference_type, reference_id) VALUES ($1,$2,$3,$4,'return',$5)`,
            [line.product_id, binId, `RT-${id}`, line.qty, id],
          );
        }
        await db.query(`UPDATE return_lines SET disposition = $1 WHERE id = $2`, [disposition, line.id]);
      }
      await db.query(`UPDATE returns SET status = 'done', closed_at = now() WHERE id = $1`, [id]);
    });
    res.json({ ok: true });
  }));

  app.get('/api/work-orders', permit('shipping', 'view', async (req, res) => {
    const status = text(req.query.status, 40);
    const q = text(req.query.q, 80);
    const { rows } = await pool.query(
      `SELECT w.*, loc.code AS warehouse_code FROM work_orders w
       LEFT JOIN locations loc ON loc.id = w.warehouse_id
       WHERE ($1 = '' OR w.status = $1) AND ($2 = '' OR w.doc_no ILIKE $3 OR w.reference_no ILIKE $3)
       ORDER BY w.id DESC LIMIT 50`,
      [status, q, `%${q}%`],
    );
    res.json({ rows, tabs: await counts('work_orders', WORK_STATUSES), warehouses: await warehouses() });
  }));

  app.post('/api/work-orders', permit('shipping', 'edit', async (req, res, user) => {
    const row = await withTx(async (db) => {
      const docNo = await nextNo(db, 'WO');
      const from = req.body?.from_sku ? await findProduct(db, String(req.body.from_sku)) : undefined;
      const to = req.body?.to_sku ? await findProduct(db, String(req.body.to_sku)) : undefined;
      const status = req.body?.submit ? 'processing' : 'draft';
      const { rows } = await db.query(
        `INSERT INTO work_orders (doc_no, status, warehouse_id, priority, doc_type, problem_type, reference_no, due_on, note, instruction, from_product_id, to_product_id, qty, submitted_at)
         VALUES ($1,$2,$3,$4,'value_added',$5,$6,$7,$8,$9,$10,$11,$12, CASE WHEN $2 = 'draft' THEN NULL ELSE now() END) RETURNING *`,
        [
          docNo, status, Number(req.body?.warehouse_id) || null,
          ['urgent', 'important', 'normal'].includes(req.body?.priority) ? req.body.priority : 'normal',
          text(req.body?.problem_type, 40) || 'relabel', text(req.body?.reference_no, 80), req.body?.due_on || null,
          text(req.body?.note, 500), text(req.body?.instruction, 200) || 'Relabel', from?.id ?? null, to?.id ?? null, Math.max(0, Number(req.body?.qty) || 0),
        ],
      );
      return rows[0];
    });
    await recordAudit({ userId: user.id, userName: user.display_name, action: 'work_order_create', targetType: 'work_order', targetId: row.id, detail: row.doc_no });
    res.status(201).json({ work_order: row });
  }));

  app.post('/api/work-orders/:id/status', permit('shipping', 'edit', async (req, res, user) => {
    const id = parseId(req.params.id, 'That work order');
    const status = text(req.body?.status, 40);
    if (!WORK_STATUSES.includes(status as typeof WORK_STATUSES[number])) throw new HttpError(400, 'That status is not used.');
    if (status === 'done') {
      await withTx(async (db) => {
        const row = await db.query<{ problem_type: string; from_product_id: number | null; to_product_id: number | null; qty: number }>(`SELECT problem_type, from_product_id, to_product_id, qty FROM work_orders WHERE id = $1`, [id]);
        const work = row.rows[0];
        if (work?.problem_type === 'relabel' && work.from_product_id && work.to_product_id && work.qty > 0) {
          const bin = await db.query<{ location_id: number }>(`SELECT location_id FROM inventory WHERE product_id = $1 AND qty >= $2 ORDER BY qty DESC LIMIT 1`, [work.from_product_id, work.qty]);
          if (!bin.rows[0]) throw new HttpError(400, 'Not enough of the original part is in one bin.');
          await adjustStock({ productId: work.from_product_id, locationId: bin.rows[0].location_id, direction: 'out', qty: work.qty, reason: 'Relabel', note: `WO ${id}`, userId: user.id, userName: user.display_name, movementType: 'adjustment' }, db);
          await adjustStock({ productId: work.to_product_id, locationId: bin.rows[0].location_id, direction: 'in', qty: work.qty, reason: 'Relabel', note: `WO ${id}`, userId: user.id, userName: user.display_name, movementType: 'adjustment' }, db);
        }
        await db.query(`UPDATE work_orders SET status = 'done' WHERE id = $1`, [id]);
      });
    } else {
      await pool.query(`UPDATE work_orders SET status = $1 WHERE id = $2`, [status, id]);
    }
    res.json({ ok: true });
  }));

  app.get('/api/tracking', permit('shipping', 'view', async (req, res) => {
    const status = text(req.query.status, 40);
    const q = text(req.query.q, 80);
    const { rows } = await pool.query(
      `SELECT t.*, o.doc_no AS order_no FROM tracking_parcels t
       LEFT JOIN outbound_orders o ON o.id = t.order_id
       WHERE ($1 = '' OR t.status = $1)
         AND ($2 = '' OR t.tracking_no ILIKE $3 OR t.customer_ref ILIKE $3 OR o.doc_no ILIKE $3)
       ORDER BY t.id DESC LIMIT 50`,
      [status, q, `%${q}%`],
    );
    res.json({ rows, tabs: await counts('tracking_parcels', TRACK_STATUSES) });
  }));

  app.post('/api/tracking', permit('shipping', 'edit', async (req, res) => {
    const tracking = requireText(req.body?.tracking_no, 'tracking number', 80);
    const { rows } = await pool.query(
      `INSERT INTO tracking_parcels (tracking_no, customer_ref, status, carrier, service_name, to_country, from_country)
       VALUES ($1,$2,$3,$4,$5,$6,'US') RETURNING *`,
      [tracking, text(req.body?.customer_ref, 80), TRACK_STATUSES.includes(req.body?.status) ? req.body.status : 'info_received', text(req.body?.carrier, 40), text(req.body?.service_name, 80), text(req.body?.to_country, 8) || 'US'],
    );
    res.status(201).json({ parcel: rows[0] });
  }));

  app.post('/api/tracking/:id/event', permit('shipping', 'edit', async (req, res) => {
    const id = parseId(req.params.id, 'That parcel');
    const status = text(req.body?.status, 40);
    if (!TRACK_STATUSES.includes(status as typeof TRACK_STATUSES[number])) throw new HttpError(400, 'That status is not used.');
    await pool.query(`INSERT INTO tracking_events (parcel_id, status, note) VALUES ($1,$2,$3)`, [id, status, text(req.body?.note, 200)]);
    await pool.query(`UPDATE tracking_parcels SET status = $1, last_update_at = now(), first_update_at = COALESCE(first_update_at, now()) WHERE id = $2`, [status, id]);
    res.json({ ok: true });
  }));

  app.get('/api/return-mail', permit('shipping', 'view', async (req, res) => {
    const status = text(req.query.status, 40);
    const { rows } = await pool.query(
      `SELECT * FROM return_mail WHERE ($1 = '' OR status = $1) ORDER BY id DESC LIMIT 50`,
      [status],
    );
    res.json({ rows, tabs: await counts('return_mail', MAIL_STATUSES), warehouses: await warehouses() });
  }));

  app.post('/api/return-mail', permit('shipping', 'edit', async (req, res) => {
    const row = await withTx(async (db) => {
      const docNo = await nextNo(db, 'RM');
      const status = req.body?.submit ? 'submitted' : 'draft';
      const { rows } = await db.query(
        `INSERT INTO return_mail (doc_no, customer_ref, status, country, service_code, currency, insured, signature, warehouse_id, related_no, note, from_name, from_phone, from_state, from_city, from_postal, from_street, from_company, weight_g, length_mm, width_mm, height_mm)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22) RETURNING *`,
        [
          docNo, requireText(req.body?.customer_ref, 'customer number', 80), status, text(req.body?.country, 8) || 'US', text(req.body?.service_code, 40),
          text(req.body?.currency, 8) || 'USD', flag(req.body?.insured), flag(req.body?.signature), Number(req.body?.warehouse_id) || null,
          text(req.body?.related_no, 80), text(req.body?.note, 300), requireText(req.body?.from_name, 'sender name', 80), text(req.body?.from_phone, 40),
          text(req.body?.from_state, 40), text(req.body?.from_city, 80), text(req.body?.from_postal, 20), text(req.body?.from_street, 160), text(req.body?.from_company, 80),
          Math.max(0, Number(req.body?.weight_g) || 0), Math.max(0, Number(req.body?.length_mm) || 0), Math.max(0, Number(req.body?.width_mm) || 0), Math.max(0, Number(req.body?.height_mm) || 0),
        ],
      );
      return rows[0];
    });
    res.status(201).json({ mail: row });
  }));

  app.get('/api/stock-query', permit('inventory', 'view', async (req, res) => {
    const q = text(req.query.q, 80);
    const hideZero = req.query.zero === '1';
    const { rows } = await pool.query(
      `SELECT p.id, p.sku, p.name, p.customer_code, p.barcode, w.code AS warehouse_code,
              COALESCE(SUM(i.qty),0)::int AS on_hand,
              COALESCE((SELECT SUM(r.qty) FROM stock_reservations r WHERE r.product_id = p.id),0)::int AS reserved
       FROM products p
       LEFT JOIN inventory i ON i.product_id = p.id
       LEFT JOIN locations b ON b.id = i.location_id
       LEFT JOIN locations w ON w.id = (
         WITH RECURSIVE up AS (
           SELECT id, parent_id, kind, code FROM locations WHERE id = b.id
           UNION ALL
           SELECT loc.id, loc.parent_id, loc.kind, loc.code FROM locations loc JOIN up ON loc.id = up.parent_id
         ) SELECT id FROM up WHERE kind = 'warehouse' LIMIT 1
       )
       WHERE p.active AND ($1 = '' OR p.sku ILIKE $2 OR p.name ILIKE $2 OR p.barcode ILIKE $2 OR p.customer_code ILIKE $2)
       GROUP BY p.id, w.code
       HAVING (NOT $3 OR COALESCE(SUM(i.qty),0) > 0)
       ORDER BY p.sku LIMIT 100`,
      [q, `%${q}%`, hideZero],
    );
    res.json({ rows });
  }));

  app.get('/api/lots', permit('inventory', 'view', async (req, res) => {
    const q = text(req.query.q, 80);
    const { rows } = await pool.query(
      `SELECT l.*, p.sku, p.name, p.customer_code, p.barcode,
              EXTRACT(DAY FROM now() - l.received_at)::int AS age_days
       FROM inventory_lots l
       JOIN products p ON p.id = l.product_id
       WHERE l.qty > 0 AND ($1 = '' OR p.sku ILIKE $2 OR l.lot_code ILIKE $2 OR p.barcode ILIKE $2)
       ORDER BY l.received_at LIMIT 100`,
      [q, `%${q}%`],
    );
    res.json({ rows });
  }));

  app.get('/api/ledger', permit('inventory', 'view', async (req, res) => {
    const q = text(req.query.q, 80);
    const { rows } = await pool.query(
      `SELECT m.id, m.created_at, m.movement_type, m.qty, m.reason, m.note, m.reference_type, m.reference_id, m.user_name,
              p.sku, p.customer_code,
              SUM(CASE
                WHEN m.movement_type = 'shipment' THEN -m.qty
                WHEN m.movement_type = 'move' THEN 0
                WHEN m.from_location_id IS NULL THEN m.qty
                ELSE -m.qty
              END) OVER (PARTITION BY m.product_id ORDER BY m.id) AS after_qty
       FROM movements m
       JOIN products p ON p.id = m.product_id
       WHERE ($1 = '' OR p.sku ILIKE $2 OR m.note ILIKE $2 OR m.reason ILIKE $2)
       ORDER BY m.id DESC LIMIT 80`,
      [q, `%${q}%`],
    );
    res.json({ rows });
  }));

  app.get('/api/transfers', permit('move', 'view', async (_req, res) => {
    const { rows } = await pool.query(
      `SELECT t.*, p.sku, f.code AS from_code, d.code AS to_code
       FROM transfers t
       JOIN products p ON p.id = t.product_id
       JOIN locations f ON f.id = t.from_location_id
       JOIN locations d ON d.id = t.to_location_id
       ORDER BY t.id DESC LIMIT 50`,
    );
    res.json({ rows });
  }));

  app.post('/api/transfers', permit('move', 'edit', async (req, res, user) => {
    const product = await findProduct(pool, requireText(req.body?.sku, 'part number', 80));
    if (!product) throw new HttpError(404, 'No part uses that number.');
    const qty = parseQty(req.body?.qty);
    const fromId = parseId(req.body?.from_location_id, 'The source bin');
    const toId = parseId(req.body?.to_location_id, 'The destination bin');
    const row = await withTx(async (db) => {
      const docNo = await nextNo(db, 'TR');
      await moveStock({
        productId: product.id, fromLocationId: fromId, toLocationId: toId, qty, reason: 'Transfer', note: docNo,
        userId: user.id, userName: user.display_name,
      }, db);
      const { rows } = await db.query(
        `INSERT INTO transfers (doc_no, status, product_id, from_location_id, to_location_id, qty, note) VALUES ($1,'done',$2,$3,$4,$5,$6) RETURNING *`,
        [docNo, product.id, fromId, toId, qty, text(req.body?.note, 200)],
      );
      return rows[0];
    });
    res.status(201).json({ transfer: row });
  }));

  app.get('/api/reservations', permit('inventory', 'view', async (_req, res) => {
    const { rows } = await pool.query(
      `SELECT r.*, p.sku, p.name FROM stock_reservations r JOIN products p ON p.id = r.product_id ORDER BY r.id DESC LIMIT 80`,
    );
    res.json({ rows });
  }));
}

function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch] || ch));
}

void actor;
