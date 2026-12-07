import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Express } from 'express';
import { recordAudit } from './audit.js';
import { permit, requireUser } from './auth.js';
import { toCsv } from './csv.js';
import { pool, withTx, type Db } from './db.js';
import { uploadDir } from './paths.js';
import { blankPermissions, FEATURES, FEATURE_LABELS, parsePermissions } from './permissions.js';
import { HttpError, parseId, requireText } from './util.js';

function text(raw: unknown, max = 200): string {
  return String(raw ?? '').trim().slice(0, max);
}

function flag(raw: unknown): boolean {
  return raw === true || raw === 'true' || raw === '1' || raw === 'on';
}

function cents(raw: unknown): number {
  const n = Math.round(Number(raw) * 100);
  if (!Number.isFinite(n)) throw new HttpError(400, 'Enter an amount.');
  return n;
}

async function nextNo(db: Db, prefix: string): Promise<string> {
  const { rows } = await db.query<{ n: number }>(
    `INSERT INTO doc_counters (name, n) VALUES ($1, 1)
     ON CONFLICT (name) DO UPDATE SET n = doc_counters.n + 1 RETURNING n`,
    [prefix],
  );
  return `${prefix}-${String(rows[0].n).padStart(4, '0')}`;
}

async function postAccount(db: Db, accountId: number, amount: number, docType: string, feeName: string, reference: string, note = ''): Promise<void> {
  const { rows } = await db.query<{ available_cents: number; currency: string }>(
    `UPDATE finance_accounts SET available_cents = available_cents + $1 WHERE id = $2 RETURNING available_cents, currency`,
    [amount, accountId],
  );
  if (!rows[0]) throw new HttpError(404, 'That account was not found.');
  await db.query(
    `INSERT INTO finance_ledger (account_id, amount_cents, balance_cents, doc_type, fee_name, reference_no, note)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [accountId, amount, rows[0].available_cents, docType, feeName, reference, note],
  );
  await db.query(
    `INSERT INTO billing_lines (doc_type, doc_no, currency, amount_cents, note) VALUES ($1,$2,$3,$4,$5)`,
    [docType, reference, rows[0].currency, amount, note || feeName],
  );
}

export function registerCommerce(app: Express): void {
  app.get('/api/products/:id/profile', permit('catalog', 'view', async (req, res) => {
    const id = parseId(req.params.id, 'That part');
    const { rows } = await pool.query(`SELECT * FROM products WHERE id = $1`, [id]);
    if (!rows[0]) throw new HttpError(404, 'That part was not found.');
    const barcodes = await pool.query(`SELECT id, barcode, kind, created_at FROM product_barcodes WHERE product_id = $1 ORDER BY id`, [id]);
    res.json({ profile: rows[0], barcodes: barcodes.rows });
  }));

  app.patch('/api/products/:id/profile', permit('catalog', 'edit', async (req, res, user) => {
    const id = parseId(req.params.id, 'That part');
    await pool.query(
      `UPDATE products SET customer_code=$1, product_url=$2, catalog_status=$3, sn_managed=$4, lot_managed=$5, single_label=$6,
         magnetic=$7, battery=$8, pressurized=$9, liquid=$10, dangerous=$11, value_cents=$12,
         length_mm=$13, width_mm=$14, height_mm=$15, weight_g=$16, updated_at=now()
       WHERE id=$17`,
      [
        text(req.body?.customer_code, 80), text(req.body?.product_url, 300),
        ['draft', 'submitted', 'active', 'inactive', 'rejected'].includes(req.body?.catalog_status) ? req.body.catalog_status : 'active',
        flag(req.body?.sn_managed), flag(req.body?.lot_managed), flag(req.body?.single_label),
        flag(req.body?.magnetic), flag(req.body?.battery), flag(req.body?.pressurized), flag(req.body?.liquid), flag(req.body?.dangerous),
        Math.max(0, Number(req.body?.value_cents) || 0),
        Math.max(0, Number(req.body?.length_mm) || 0), Math.max(0, Number(req.body?.width_mm) || 0), Math.max(0, Number(req.body?.height_mm) || 0), Math.max(0, Number(req.body?.weight_g) || 0),
        id,
      ],
    );
    await recordAudit({ userId: user.id, userName: user.display_name, action: 'product_profile', targetType: 'product', targetId: id, detail: 'Updated shipping details' });
    res.json({ ok: true });
  }));

  app.get('/api/serials', permit('catalog', 'view', async (req, res) => {
    const shipped = req.query.status === 'shipped';
    const q = text(req.query.q, 80);
    const { rows } = await pool.query(
      `SELECT s.*, p.sku, p.customer_code FROM product_serials s JOIN products p ON p.id = s.product_id
       WHERE ($1 = '' OR s.sn ILIKE $2 OR p.sku ILIKE $2) AND (($3 AND s.shipped_at IS NOT NULL) OR (NOT $3 AND s.shipped_at IS NULL))
       ORDER BY s.id DESC LIMIT 80`,
      [q, `%${q}%`, shipped],
    );
    res.json({ rows });
  }));

  app.post('/api/serials', permit('catalog', 'edit', async (req, res) => {
    const product = await pool.query<{ id: number }>(`SELECT id FROM products WHERE lower(sku)=lower($1)`, [requireText(req.body?.sku, 'part number', 80)]);
    if (!product.rows[0]) throw new HttpError(404, 'That part was not found.');
    const { rows } = await pool.query(
      `INSERT INTO product_serials (product_id, sn, received_at) VALUES ($1,$2, now()) RETURNING *`,
      [product.rows[0].id, requireText(req.body?.sn, 'serial number', 80)],
    );
    res.status(201).json({ serial: rows[0] });
  }));

  app.get('/api/barcodes', permit('catalog', 'view', async (req, res) => {
    const q = text(req.query.q, 80);
    const { rows } = await pool.query(
      `SELECT b.*, p.sku, p.customer_code FROM product_barcodes b JOIN products p ON p.id = b.product_id
       WHERE ($1 = '' OR p.sku ILIKE $2 OR b.barcode ILIKE $2) ORDER BY b.id DESC LIMIT 80`,
      [q, `%${q}%`],
    );
    res.json({ rows });
  }));

  app.post('/api/barcodes', permit('catalog', 'edit', async (req, res) => {
    const product = await pool.query<{ id: number }>(`SELECT id FROM products WHERE lower(sku)=lower($1)`, [requireText(req.body?.sku, 'part number', 80)]);
    if (!product.rows[0]) throw new HttpError(404, 'That part was not found.');
    const { rows } = await pool.query(
      `INSERT INTO product_barcodes (product_id, barcode, kind) VALUES ($1,$2,$3) RETURNING *`,
      [product.rows[0].id, requireText(req.body?.barcode, 'barcode', 80), req.body?.kind === 'external' ? 'external' : 'extra'],
    );
    res.status(201).json({ barcode: rows[0] });
  }));

  app.get('/api/materials', permit('catalog', 'view', async (_req, res) => {
    const { rows } = await pool.query(`SELECT * FROM materials ORDER BY code`);
    res.json({ rows });
  }));

  app.post('/api/materials', permit('catalog', 'edit', async (req, res) => {
    const { rows } = await pool.query(
      `INSERT INTO materials (code, name, kind, length_mm, width_mm, height_mm, weight_g, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [requireText(req.body?.code, 'code', 40), requireText(req.body?.name, 'name', 80), text(req.body?.kind, 40) || 'box', Number(req.body?.length_mm) || 0, Number(req.body?.width_mm) || 0, Number(req.body?.height_mm) || 0, Number(req.body?.weight_g) || 0, text(req.body?.note, 200)],
    );
    res.status(201).json({ material: rows[0] });
  }));

  app.get('/api/stores', permit('catalog', 'view', async (_req, res) => {
    const { rows } = await pool.query(`SELECT * FROM platform_accounts ORDER BY store_name`);
    res.json({ rows });
  }));

  app.post('/api/stores', permit('catalog', 'edit', async (req, res, user) => {
    const { rows } = await pool.query(
      `INSERT INTO platform_accounts (platform, store_name, created_by) VALUES ($1,$2,$3) RETURNING *`,
      [text(req.body?.platform, 40) || 'Shop', requireText(req.body?.store_name, 'store name', 80), user.display_name],
    );
    res.status(201).json({ store: rows[0] });
  }));

  app.get('/api/sku-maps', permit('catalog', 'view', async (_req, res) => {
    const { rows } = await pool.query(
      `SELECT m.*, p.sku, p.customer_code, a.store_name, a.platform FROM sku_maps m
       JOIN products p ON p.id = m.product_id LEFT JOIN platform_accounts a ON a.id = m.account_id ORDER BY m.id DESC`,
    );
    res.json({ rows });
  }));

  app.post('/api/sku-maps', permit('catalog', 'edit', async (req, res, user) => {
    const product = await pool.query<{ id: number }>(`SELECT id FROM products WHERE lower(sku)=lower($1)`, [requireText(req.body?.sku, 'part number', 80)]);
    if (!product.rows[0]) throw new HttpError(404, 'That part was not found.');
    const { rows } = await pool.query(
      `INSERT INTO sku_maps (product_id, account_id, platform_sku, created_by) VALUES ($1,$2,$3,$4) RETURNING *`,
      [product.rows[0].id, Number(req.body?.account_id) || null, requireText(req.body?.platform_sku, 'platform SKU', 80), user.display_name],
    );
    res.status(201).json({ map: rows[0] });
  }));

  app.get('/api/carriers', permit('shipping', 'view', async (_req, res) => {
    const carriers = await pool.query(`SELECT * FROM carriers ORDER BY code`);
    const rates = await pool.query(`SELECT r.*, c.code AS carrier_code FROM carrier_rates r JOIN carriers c ON c.id = r.carrier_id ORDER BY c.code, r.max_weight_g`);
    res.json({ carriers: carriers.rows, rates: rates.rows });
  }));

  app.post('/api/carriers', permit('shipping', 'edit', async (req, res) => {
    const { rows } = await pool.query(`INSERT INTO carriers (code, name, note) VALUES ($1,$2,$3) RETURNING *`, [requireText(req.body?.code, 'code', 20), requireText(req.body?.name, 'name', 80), text(req.body?.note, 200)]);
    res.status(201).json({ carrier: rows[0] });
  }));

  app.post('/api/carrier-rates', permit('shipping', 'edit', async (req, res) => {
    const { rows } = await pool.query(
      `INSERT INTO carrier_rates (carrier_id, service_code, country, max_weight_g, price_cents, residential_cents, signature_cents)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [parseId(req.body?.carrier_id, 'That carrier'), text(req.body?.service_code, 40) || 'ground', text(req.body?.country, 8) || 'US', Math.max(1, Number(req.body?.max_weight_g) || 1000), Math.max(0, Number(req.body?.price_cents) || 0), Math.max(0, Number(req.body?.residential_cents) || 0), Math.max(0, Number(req.body?.signature_cents) || 0)],
    );
    res.status(201).json({ rate: rows[0] });
  }));

  app.post('/api/rates/quote', permit('shipping', 'view', async (req, res) => {
    const weight = Math.max(1, Number(req.body?.weight_g) || 0);
    const country = text(req.body?.country, 8) || 'US';
    const residential = flag(req.body?.residential);
    const signature = flag(req.body?.signature);
    const { rows } = await pool.query(
      `SELECT r.*, c.name, c.code FROM carrier_rates r JOIN carriers c ON c.id = r.carrier_id
       WHERE c.active AND r.country = $1 AND r.max_weight_g >= $2
       ORDER BY r.price_cents + CASE WHEN $3 THEN r.residential_cents ELSE 0 END + CASE WHEN $4 THEN r.signature_cents ELSE 0 END`,
      [country, weight, residential, signature],
    );
    const quotes = rows.map((row) => ({
      carrier: row.name,
      code: row.code,
      service: row.service_code,
      cents: Number(row.price_cents) + (residential ? Number(row.residential_cents) : 0) + (signature ? Number(row.signature_cents) : 0),
    }));
    res.json({ quotes });
  }));

  app.get('/api/addresses', permit('shipping', 'view', async (req, res) => {
    const kind = text(req.query.kind, 20);
    const { rows } = await pool.query(`SELECT * FROM saved_addresses WHERE ($1 = '' OR kind = $1) ORDER BY label`, [kind]);
    res.json({ rows });
  }));

  app.post('/api/addresses', permit('shipping', 'edit', async (req, res) => {
    const kind = ['common', 'receiving', 'fba'].includes(req.body?.kind) ? req.body.kind : 'common';
    const { rows } = await pool.query(
      `INSERT INTO saved_addresses (kind, label, name, company, phone, country, state, city, postal, street, street2, email)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
      [kind, requireText(req.body?.label, 'name', 80), text(req.body?.name, 80), text(req.body?.company, 80), text(req.body?.phone, 40), text(req.body?.country, 8) || 'US', text(req.body?.state, 40), text(req.body?.city, 80), text(req.body?.postal, 20), text(req.body?.street, 160), text(req.body?.street2, 160), text(req.body?.email, 120)],
    );
    res.status(201).json({ address: rows[0] });
  }));

  app.delete('/api/addresses/:id', permit('shipping', 'edit', async (req, res) => {
    await pool.query(`DELETE FROM saved_addresses WHERE id = $1`, [parseId(req.params.id, 'That address')]);
    res.json({ ok: true });
  }));

  app.get('/api/shipments', permit('shipping', 'view', async (req, res) => {
    const status = text(req.query.status, 40);
    const { rows } = await pool.query(`SELECT * FROM shipments WHERE ($1 = '' OR status = $1) ORDER BY id DESC LIMIT 50`, [status]);
    res.json({ rows });
  }));

  app.post('/api/shipments', permit('shipping', 'edit', async (req, res) => {
    const row = await withTx(async (db) => {
      const docNo = await nextNo(db, 'SH');
      const status = req.body?.submit ? 'submitted' : 'draft';
      const { rows } = await db.query(
        `INSERT INTO shipments (doc_no, customer_ref, status, country, service_code, currency, insured, signature, note, to_name, to_phone, to_state, to_city, to_postal, to_street, to_company, weight_g, length_mm, width_mm, height_mm)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) RETURNING *`,
        [docNo, requireText(req.body?.customer_ref, 'customer number', 80), status, text(req.body?.country, 8) || 'US', text(req.body?.service_code, 40), text(req.body?.currency, 8) || 'USD', flag(req.body?.insured), flag(req.body?.signature), text(req.body?.note, 300), requireText(req.body?.to_name, 'recipient', 80), text(req.body?.to_phone, 40), text(req.body?.to_state, 40), text(req.body?.to_city, 80), text(req.body?.to_postal, 20), text(req.body?.to_street, 160), text(req.body?.to_company, 80), Number(req.body?.weight_g) || 0, Number(req.body?.length_mm) || 0, Number(req.body?.width_mm) || 0, Number(req.body?.height_mm) || 0],
      );
      return rows[0];
    });
    res.status(201).json({ shipment: row });
  }));

  app.get('/api/fba', permit('shipping', 'view', async (req, res) => {
    const status = text(req.query.status, 40);
    const { rows } = await pool.query(`SELECT * FROM fba_orders WHERE ($1 = '' OR status = $1) ORDER BY id DESC LIMIT 50`, [status]);
    res.json({ rows });
  }));

  app.post('/api/fba', permit('shipping', 'edit', async (req, res, user) => {
    const row = await withTx(async (db) => {
      const docNo = await nextNo(db, 'FB');
      const status = req.body?.submit ? 'submitted' : 'draft';
      const { rows } = await db.query(
        `INSERT INTO fba_orders (doc_no, customer_ref, status, warehouse_id, delivery, shipment_id, shipment_track, fba_address, dest_label, ship_name, ship_phone, ship_country, ship_state, ship_city, ship_postal, ship_street, note, carton_count, pallet_count, submitted_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19, CASE WHEN $3='draft' THEN NULL ELSE now() END) RETURNING *`,
        [docNo, requireText(req.body?.customer_ref, 'customer number', 80), status, Number(req.body?.warehouse_id) || null, text(req.body?.delivery, 40) || 'truck', text(req.body?.shipment_id, 40), text(req.body?.shipment_track, 40), flag(req.body?.fba_address), text(req.body?.dest_label, 80), text(req.body?.ship_name, 80), text(req.body?.ship_phone, 40), text(req.body?.ship_country, 8) || 'US', text(req.body?.ship_state, 40), text(req.body?.ship_city, 80), text(req.body?.ship_postal, 20), text(req.body?.ship_street, 160), text(req.body?.note, 300), Number(req.body?.carton_count) || 1, Number(req.body?.pallet_count) || 0],
      );
      if (req.body?.sku) {
        const product = await db.query<{ id: number }>(`SELECT id FROM products WHERE lower(sku)=lower($1)`, [String(req.body.sku)]);
        if (product.rows[0]) {
          await db.query(`INSERT INTO fba_lines (fba_id, product_id, qty_per_carton, cartons, lot_code) VALUES ($1,$2,$3,$4,$5)`, [rows[0].id, product.rows[0].id, Number(req.body.qty_per_carton) || 1, Number(req.body.cartons) || 1, text(req.body?.lot_code, 40)]);
        }
      }
      return rows[0];
    });
    await recordAudit({ userId: user.id, userName: user.display_name, action: 'fba_create', targetType: 'fba', targetId: row.id, detail: row.doc_no });
    res.status(201).json({ fba: row });
  }));

  app.get('/api/finance/accounts', permit('finance', 'view', async (_req, res) => {
    const { rows } = await pool.query(`SELECT *, (available_cents + credit_cents) AS total_cents FROM finance_accounts ORDER BY currency`);
    res.json({ rows });
  }));

  app.post('/api/finance/accounts', permit('finance', 'edit', async (req, res) => {
    const { rows } = await pool.query(
      `INSERT INTO finance_accounts (currency, alert_cents) VALUES ($1,$2) RETURNING *`,
      [text(req.body?.currency, 8).toUpperCase() || 'USD', Math.max(0, Number(req.body?.alert_cents) || 0)],
    );
    res.status(201).json({ account: rows[0] });
  }));

  app.get('/api/finance/billing', permit('finance', 'view', async (req, res) => {
    const kind = text(req.query.kind, 40);
    const { rows } = await pool.query(`SELECT * FROM billing_lines WHERE ($1 = '' OR doc_type = $1) ORDER BY id DESC LIMIT 80`, [kind]);
    res.json({ rows });
  }));

  app.get('/api/finance/ledger', permit('finance', 'view', async (_req, res) => {
    const { rows } = await pool.query(
      `SELECT l.*, a.currency FROM finance_ledger l JOIN finance_accounts a ON a.id = l.account_id ORDER BY l.id DESC LIMIT 80`,
    );
    res.json({ rows });
  }));

  app.get('/api/finance/storage', permit('finance', 'view', async (_req, res) => {
    const { rows } = await pool.query(`SELECT s.*, w.code AS warehouse_code FROM storage_statements s LEFT JOIN locations w ON w.id = s.warehouse_id ORDER BY s.id DESC LIMIT 40`);
    const meta = await pool.query<{ key: string; value: string }>(`SELECT key, value FROM app_meta WHERE key IN ('storage_cents', 'storage_basis')`);
    const map = Object.fromEntries(meta.rows.map((row) => [row.key, row.value]));
    res.json({ rows, rate_cents: Number(map.storage_cents || 2), basis: map.storage_basis || 'unit' });
  }));

  app.post('/api/finance/storage/run', permit('finance', 'edit', async (req, res, user) => {
    const rate = Math.max(0, Number(req.body?.rate_cents ?? 2));
    const basis = req.body?.basis === 'volume' ? 'volume' : 'unit';
    await pool.query(
      `INSERT INTO app_meta (key, value) VALUES ('storage_cents', $1), ('storage_basis', $2)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [String(rate), basis],
    );
    const statement = await withTx(async (db) => {
      const stock = await db.query<{ qty: number; length_mm: number; width_mm: number; height_mm: number; sku: string }>(
        `SELECT p.sku, p.length_mm, p.width_mm, p.height_mm, COALESCE(SUM(i.qty),0)::int AS qty
         FROM products p JOIN inventory i ON i.product_id = p.id GROUP BY p.id HAVING COALESCE(SUM(i.qty),0) > 0`,
      );
      let units = 0;
      let volume = 0;
      let amount = 0;
      for (const row of stock.rows) {
        units += row.qty;
        const m3 = (row.length_mm * row.width_mm * row.height_mm) / 1e9 * row.qty;
        volume += m3;
        amount += basis === 'volume' ? Math.round(m3 * rate) : row.qty * rate;
      }
      const docNo = await nextNo(db, 'ST');
      const { rows } = await db.query(
        `INSERT INTO storage_statements (doc_no, sku_count, unit_count, volume_m3, amount_cents, note) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [docNo, stock.rows.length, units, volume.toFixed(4), amount, basis === 'volume' ? 'Charged by volume' : 'Charged by piece'],
      );
      const account = await db.query<{ id: number }>(`SELECT id FROM finance_accounts WHERE currency = 'USD' AND status = 'normal' ORDER BY id LIMIT 1`);
      if (account.rows[0] && amount > 0) await postAccount(db, account.rows[0].id, -amount, 'storage', 'Storage', docNo, 'Daily storage');
      return rows[0];
    });
    await recordAudit({ userId: user.id, userName: user.display_name, action: 'storage_run', detail: statement.doc_no });
    res.status(201).json({ statement });
  }));

  app.get('/api/finance/requests', permit('finance', 'view', async (req, res) => {
    const kind = text(req.query.kind, 20);
    const { rows } = await pool.query(`SELECT * FROM money_requests WHERE ($1 = '' OR kind = $1) ORDER BY id DESC LIMIT 50`, [kind]);
    res.json({ rows });
  }));

  app.post('/api/finance/requests', permit('finance', 'edit', async (req, res, user) => {
    const kind = req.body?.kind === 'withdrawal' ? 'withdrawal' : 'topup';
    const amount = Math.abs(cents(req.body?.amount));
    const row = await withTx(async (db) => {
      const docNo = await nextNo(db, kind === 'topup' ? 'TU' : 'WD');
      const account = await db.query<{ id: number }>(`SELECT id FROM finance_accounts WHERE currency = $1 ORDER BY id LIMIT 1`, [text(req.body?.currency, 8).toUpperCase() || 'USD']);
      if (kind === 'withdrawal' && account.rows[0]) {
        await db.query(`UPDATE finance_accounts SET locked_cents = locked_cents + $1, available_cents = available_cents - $1 WHERE id = $2 AND available_cents >= $1`, [amount, account.rows[0].id]);
      }
      const { rows } = await db.query(
        `INSERT INTO money_requests (doc_no, kind, account_id, currency, amount_cents, request_currency, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [docNo, kind, account.rows[0]?.id ?? null, text(req.body?.currency, 8).toUpperCase() || 'USD', amount, text(req.body?.request_currency, 8).toUpperCase() || 'USD', text(req.body?.note, 300), user.display_name],
      );
      return rows[0];
    });
    res.status(201).json({ request: row });
  }));

  app.post('/api/finance/requests/:id/decide', permit('finance', 'edit', async (req, res, user) => {
    const id = parseId(req.params.id, 'That request');
    const approve = req.body?.decision === 'approve';
    await withTx(async (db) => {
      const { rows } = await db.query<{ id: number; kind: string; status: string; account_id: number | null; amount_cents: number; doc_no: string }>(`SELECT * FROM money_requests WHERE id = $1`, [id]);
      const item = rows[0];
      if (!item || item.status !== 'pending') throw new HttpError(400, 'That request is already decided.');
      if (!item.account_id) throw new HttpError(400, 'Open a currency account first.');
      if (approve && item.kind === 'topup') await postAccount(db, item.account_id, item.amount_cents, 'topup', 'Top-up', item.doc_no);
      if (!approve && item.kind === 'withdrawal') {
        await db.query(`UPDATE finance_accounts SET locked_cents = GREATEST(0, locked_cents - $1), available_cents = available_cents + $1 WHERE id = $2`, [item.amount_cents, item.account_id]);
      }
      if (approve && item.kind === 'withdrawal') {
        await db.query(`UPDATE finance_accounts SET locked_cents = GREATEST(0, locked_cents - $1) WHERE id = $2`, [item.amount_cents, item.account_id]);
        await postAccount(db, item.account_id, 0, 'withdrawal', 'Withdrawal', item.doc_no, 'Funds already locked');
      }
      await db.query(`UPDATE money_requests SET status = $1, decided_at = now(), arrived_cents = $2 WHERE id = $3`, [approve ? 'posted' : 'rejected', approve ? item.amount_cents : 0, id]);
    });
    await recordAudit({ userId: user.id, userName: user.display_name, action: 'money_decide', targetId: id, detail: approve ? 'Approved' : 'Rejected' });
    res.json({ ok: true });
  }));

  app.get('/api/finance/rates', permit('finance', 'view', async (_req, res) => {
    const { rows } = await pool.query(`SELECT * FROM exchange_rates ORDER BY base_currency, quote_currency`);
    res.json({ rows });
  }));

  app.post('/api/finance/rates', permit('finance', 'edit', async (req, res) => {
    const { rows } = await pool.query(
      `INSERT INTO exchange_rates (base_currency, quote_currency, rate, note) VALUES ($1,$2,$3,$4) RETURNING *`,
      [text(req.body?.base_currency, 8).toUpperCase(), text(req.body?.quote_currency, 8).toUpperCase(), Number(req.body?.rate) || 1, text(req.body?.note, 120)],
    );
    res.status(201).json({ rate: rows[0] });
  }));

  app.get('/api/groups', permit('users', 'view', async (_req, res) => {
    const { rows } = await pool.query(`SELECT id, name, description, permissions, created_by, created_at, updated_at FROM user_groups ORDER BY name`);
    res.json({ rows, features: FEATURES.map((id) => ({ id, label: FEATURE_LABELS[id] })) });
  }));

  app.post('/api/groups', permit('users', 'edit', async (req, res, user) => {
    const permissions = parsePermissions(req.body?.permissions || blankPermissions());
    const { rows } = await pool.query(
      `INSERT INTO user_groups (name, description, permissions, created_by, updated_by) VALUES ($1,$2,$3::jsonb,$4,$4) RETURNING *`,
      [requireText(req.body?.name, 'group name', 80), text(req.body?.description, 200), JSON.stringify(permissions), user.display_name],
    );
    const members = Array.isArray(req.body?.user_ids) ? req.body.user_ids : [];
    for (const member of members) {
      const userId = Number(member);
      if (userId) await pool.query(`INSERT INTO user_group_members (group_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [rows[0].id, userId]);
    }
    res.status(201).json({ group: rows[0] });
  }));

  app.delete('/api/groups/:id', permit('users', 'edit', async (req, res) => {
    await pool.query(`DELETE FROM user_groups WHERE id = $1`, [parseId(req.params.id, 'That group')]);
    res.json({ ok: true });
  }));

  app.get('/api/messages', permit('inventory', 'view', async (req, res, user) => {
    const { rows } = await pool.query(
      `SELECT * FROM messages WHERE user_id IS NULL OR user_id = $1 ORDER BY id DESC LIMIT 40`,
      [user.id],
    );
    res.json({ rows });
  }));

  app.post('/api/messages/:id/read', permit('inventory', 'view', async (req, res) => {
    await pool.query(`UPDATE messages SET read_at = now() WHERE id = $1`, [parseId(req.params.id, 'That message')]);
    res.json({ ok: true });
  }));

  app.patch('/api/me/timezone', async (req, res, next) => {
    try {
      const session = await requireUser(req);
      const zone = text(req.body?.timezone, 64) || 'America/New_York';
      if (!/^[A-Za-z_]+\/[A-Za-z_]+$/.test(zone) && zone !== 'UTC') throw new HttpError(400, 'Choose a timezone like America/New_York.');
      await pool.query(`UPDATE users SET timezone = $1 WHERE id = $2`, [zone, session.id]);
      res.json({ timezone: zone });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/api-keys', permit('settings', 'view', async (req, res, user) => {
    const { rows } = await pool.query(`SELECT id, name, prefix, created_at, revoked_at FROM api_keys WHERE user_id = $1 ORDER BY id DESC`, [user.id]);
    res.json({ rows, docs: '/api/v1/docs' });
  }));

  app.post('/api/api-keys', permit('settings', 'edit', async (req, res, user) => {
    const token = `acme_${crypto.randomBytes(24).toString('hex')}`;
    const hash = crypto.createHash('sha256').update(token).digest('hex');
    const { rows } = await pool.query(
      `INSERT INTO api_keys (user_id, name, token_hash, prefix) VALUES ($1,$2,$3,$4) RETURNING id, name, prefix, created_at`,
      [user.id, requireText(req.body?.name, 'name', 80), hash, token.slice(0, 8)],
    );
    res.status(201).json({ key: rows[0], token });
  }));

  app.delete('/api/api-keys/:id', permit('settings', 'edit', async (req, res, user) => {
    await pool.query(`UPDATE api_keys SET revoked_at = now() WHERE id = $1 AND user_id = $2`, [parseId(req.params.id, 'That key'), user.id]);
    res.json({ ok: true });
  }));

  app.get('/api/v1/docs', (_req, res) => {
    res.type('text').send(`Acme WMS API
Send Authorization: Bearer acme_... on every call. Keys are created in Admin, API keys.
GET /api/v1/products
GET /api/v1/inventory
GET /api/v1/orders
The same permission rules as the website apply.
`);
  });

  app.get('/api/v1/products', permit('catalog', 'view', async (_req, res) => {
    const { rows } = await pool.query(`SELECT sku, name, barcode, customer_code, unit, reorder_point FROM products WHERE active ORDER BY sku LIMIT 200`);
    res.json({ products: rows });
  }));

  app.get('/api/v1/inventory', permit('inventory', 'view', async (_req, res) => {
    const { rows } = await pool.query(
      `SELECT p.sku, l.barcode AS bin, i.qty FROM inventory i JOIN products p ON p.id = i.product_id JOIN locations l ON l.id = i.location_id WHERE i.qty > 0 ORDER BY p.sku`,
    );
    res.json({ inventory: rows });
  }));

  app.get('/api/v1/orders', permit('shipping', 'view', async (_req, res) => {
    const { rows } = await pool.query(`SELECT doc_no, customer_ref, status, tracking_no, ship_name, ship_country FROM outbound_orders ORDER BY id DESC LIMIT 100`);
    res.json({ orders: rows });
  }));

  app.get('/api/exports', permit('reports', 'view', async (_req, res) => {
    const { rows } = await pool.query(`SELECT id, batch_no, status, kind, source, total_count, success_count, fail_count, error, created_by, created_at, started_at, finished_at FROM export_jobs ORDER BY id DESC LIMIT 40`);
    res.json({ rows });
  }));

  app.post('/api/exports', permit('reports', 'view', async (req, res, user) => {
    const kind = text(req.body?.kind, 40);
    const allowed = ['products', 'orders', 'inbound', 'stock', 'ledger', 'billing'];
    if (!allowed.includes(kind)) throw new HttpError(400, 'Choose a list to export.');
    const batch = `EX-${Date.now().toString(36)}`;
    const { rows } = await pool.query(
      `INSERT INTO export_jobs (batch_no, kind, created_by, status) VALUES ($1,$2,$3,'waiting') RETURNING *`,
      [batch, kind, user.display_name],
    );
    const job = rows[0];
    setTimeout(() => {
      void finishExport(job.id, kind).catch((err) => {
        console.error(err);
      });
    }, 30);
    res.status(202).json({ job });
  }));

  app.get('/api/exports/:id/file', permit('reports', 'view', async (req, res) => {
    const id = parseId(req.params.id, 'That download');
    const { rows } = await pool.query<{ file_path: string; kind: string; status: string }>(`SELECT file_path, kind, status FROM export_jobs WHERE id = $1`, [id]);
    if (!rows[0] || rows[0].status !== 'done' || !rows[0].file_path.startsWith('export-')) throw new HttpError(404, 'That file is not ready.');
    const full = path.join(uploadDir, rows[0].file_path);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.download(full, `${rows[0].kind}.csv`);
  }));
}

async function finishExport(id: number, kind: string): Promise<void> {
  await pool.query(`UPDATE export_jobs SET status = 'processing', started_at = now() WHERE id = $1`, [id]);
  try {
    const table: Record<string, string> = {
      products: `SELECT sku, name, barcode, customer_code FROM products ORDER BY sku`,
      orders: `SELECT doc_no, customer_ref, status, tracking_no, ship_name FROM outbound_orders ORDER BY id DESC`,
      inbound: `SELECT doc_no, customer_ref, status, tracking_no FROM inbound_asns ORDER BY id DESC`,
      stock: `SELECT p.sku, COALESCE(SUM(i.qty),0)::int AS on_hand FROM products p LEFT JOIN inventory i ON i.product_id = p.id GROUP BY p.id ORDER BY p.sku`,
      ledger: `SELECT id, movement_type, qty, reason, note, created_at FROM movements ORDER BY id DESC LIMIT 500`,
      billing: `SELECT doc_type, doc_no, currency, amount_cents, fee_date, note FROM billing_lines ORDER BY id DESC`,
    };
    const { rows } = await pool.query(table[kind]);
    const header = rows[0] ? Object.keys(rows[0]) : ['empty'];
    const csv = toCsv([header, ...rows.map((row) => header.map((key) => (row as Record<string, unknown>)[key] as string))]);
    fs.mkdirSync(uploadDir, { recursive: true });
    const name = `export-${id}-${kind}.csv`;
    fs.writeFileSync(path.join(uploadDir, name), csv);
    await pool.query(`UPDATE export_jobs SET status='done', total_count=$2, success_count=$2, file_path=$3, finished_at=now() WHERE id=$1`, [id, rows.length, name]);
  } catch (err) {
    await pool.query(`UPDATE export_jobs SET status='failed', fail_count=1, error=$2, finished_at=now() WHERE id=$1`, [id, err instanceof Error ? err.message.slice(0, 200) : 'failed']);
  }
}
