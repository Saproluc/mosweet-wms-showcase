import type { AuthUser } from './auth.js';
import { pool } from './db.js';
import { can } from './permissions.js';
import { shopSettings } from './settings.js';
import { loadLocations } from './locations.js';
import { asInt } from './util.js';

type DayCount = { day: string; n: number };

function dayKey(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

function series(rows: { day: unknown; n: number }[]): number[] {
  return rows.map((row) => asInt(row.n));
}

function weekDelta(points: number[]): number {
  const last = points.slice(-7).reduce((sum, n) => sum + n, 0);
  const prev = points.slice(0, Math.max(0, points.length - 7)).reduce((sum, n) => sum + n, 0);
  return last - prev;
}

async function recentMovements() {
  const { rows } = await pool.query<{
    id: number; product_id: number; sku: string; product_name: string; qty: number;
    movement_type: string; from_location_id: number | null; to_location_id: number | null;
    reason: string; note: string; user_name: string; created_at: Date;
  }>(
    `SELECT m.id, m.product_id, p.sku, p.name AS product_name, m.qty, m.movement_type,
            m.from_location_id, m.to_location_id, m.reason, m.note, m.user_name, m.created_at
     FROM movements m
     JOIN products p ON p.id = m.product_id
     ORDER BY m.created_at DESC, m.id DESC
     LIMIT 6`,
  );
  const locs = await loadLocations();
  return rows.map((row) => {
    const from = row.from_location_id ? locs.find((loc) => loc.id === row.from_location_id) : undefined;
    const to = row.to_location_id ? locs.find((loc) => loc.id === row.to_location_id) : undefined;
    return {
      id: row.id,
      product_id: row.product_id,
      sku: row.sku,
      product_name: row.product_name,
      qty: asInt(row.qty),
      movement_type: row.movement_type,
      from_path: from?.code_path || null,
      to_path: to?.code_path || null,
      reason: row.reason,
      note: row.note,
      who: row.user_name,
      created_at: row.created_at,
    };
  });
}

function photoUrl(path: string | null): string | null {
  if (!path || path.includes('..') || path.includes('/') || path.includes('\\')) return null;
  return `/uploads/${path}`;
}

async function dayCounts(sql: string): Promise<DayCount[]> {
  const { rows } = await pool.query<{ day: Date; n: number }>(sql);
  return rows.map((row) => ({ day: dayKey(row.day), n: asInt(row.n) }));
}

export async function buildDashboard(user: AuthUser) {
  const seeShipping = can(user, 'shipping', 'view');
  const seeReceiving = can(user, 'receiving', 'view');
  const seeReorder = can(user, 'reorder', 'view');
  const seeFinance = can(user, 'finance', 'view');
  const seeInventory = can(user, 'inventory', 'view');
  const seeCatalog = can(user, 'catalog', 'view');

  const counts = await pool.query<{ skus: number; units: number; bins: number }>(
    `SELECT
       (SELECT COUNT(*)::int FROM products WHERE active) AS skus,
       (SELECT COALESCE(SUM(qty), 0)::int FROM inventory) AS units,
       (SELECT COUNT(*)::int FROM locations WHERE kind = 'bin' AND active) AS bins`,
  );
  const low = seeReorder
    ? await pool.query<{
      id: number; sku: string; name: string; reorder_point: number; on_hand: number; photo_path: string | null;
    }>(
      `SELECT p.id, p.sku, p.name, p.reorder_point, p.photo_path,
              COALESCE(SUM(i.qty), 0)::int AS on_hand
       FROM products p
       LEFT JOIN inventory i ON i.product_id = p.id
       WHERE p.active AND p.reorder_point IS NOT NULL
       GROUP BY p.id
       HAVING COALESCE(SUM(i.qty), 0) <= p.reorder_point
       ORDER BY (p.reorder_point - COALESCE(SUM(i.qty), 0)) DESC, p.sku
       LIMIT 6`,
    )
    : { rows: [] };
  const lowCount = seeReorder
    ? await pool.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM (
         SELECT p.id
         FROM products p
         LEFT JOIN inventory i ON i.product_id = p.id
         WHERE p.active AND p.reorder_point IS NOT NULL
         GROUP BY p.id, p.reorder_point
         HAVING COALESCE(SUM(i.qty), 0) <= p.reorder_point
       ) t`,
    )
    : { rows: [{ n: 0 }] };

  const ordersCreated = seeShipping
    ? await dayCounts(
      `WITH days AS (
         SELECT generate_series(current_date - 13, current_date, interval '1 day')::date AS day
       )
       SELECT d.day, COUNT(o.id)::int AS n
       FROM days d
       LEFT JOIN outbound_orders o ON o.created_at::date = d.day AND o.status <> 'voided'
       GROUP BY d.day ORDER BY d.day`,
    )
    : [];
  const submitted = seeShipping
    ? await dayCounts(
      `WITH days AS (
         SELECT generate_series(current_date - 13, current_date, interval '1 day')::date AS day
       )
       SELECT d.day, COUNT(o.id)::int AS n
       FROM days d
       LEFT JOIN outbound_orders o ON o.submitted_at::date = d.day AND o.status <> 'voided'
       GROUP BY d.day ORDER BY d.day`,
    )
    : [];
  const shipped = seeShipping
    ? await dayCounts(
      `WITH days AS (
         SELECT generate_series(current_date - 13, current_date, interval '1 day')::date AS day
       )
       SELECT d.day, COUNT(o.id)::int AS n
       FROM days d
       LEFT JOIN outbound_orders o ON o.shipped_at::date = d.day
       GROUP BY d.day ORDER BY d.day`,
    )
    : [];
  const inboundDays = seeReceiving
    ? await dayCounts(
      `WITH days AS (
         SELECT generate_series(current_date - 13, current_date, interval '1 day')::date AS day
       )
       SELECT d.day, COUNT(a.id)::int AS n
       FROM days d
       LEFT JOIN inbound_asns a
         ON COALESCE(a.submitted_at, a.created_at)::date = d.day AND a.status <> 'voided'
       GROUP BY d.day ORDER BY d.day`,
    )
    : [];

  const openOrders = seeShipping
    ? asInt((await pool.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM outbound_orders WHERE status NOT IN ('shipped', 'voided', 'voiding')`,
    )).rows[0]?.n)
    : null;
  const toPick = seeShipping
    ? asInt((await pool.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM outbound_orders WHERE status IN ('submitted', 'picking')`,
    )).rows[0]?.n)
    : null;
  const toShipToday = seeShipping
    ? asInt((await pool.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM outbound_orders
       WHERE status IN ('ready', 'need_label')
          OR (status IN ('submitted', 'picking') AND submitted_at::date = current_date)`,
    )).rows[0]?.n)
    : null;
  const inboundWeek = seeReceiving
    ? asInt((await pool.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM inbound_asns
       WHERE status <> 'voided'
         AND COALESCE(submitted_at, created_at) >= date_trunc('week', now())`,
    )).rows[0]?.n)
    : null;

  let stockValue: number | null = null;
  let valueSpark: number[] = [];
  let valueDelta: number | null = null;
  if (seeFinance) {
    const total = await pool.query<{ cents: string }>(
      `SELECT COALESCE(SUM(i.qty::bigint * p.value_cents), 0)::bigint AS cents
       FROM inventory i JOIN products p ON p.id = i.product_id`,
    );
    stockValue = asInt(total.rows[0]?.cents);
    const moves = await pool.query<{ day: Date; delta: string }>(
      `WITH days AS (
         SELECT generate_series(current_date - 13, current_date, interval '1 day')::date AS day
       )
       SELECT d.day,
              COALESCE(SUM(
                CASE
                  WHEN m.to_location_id IS NOT NULL AND m.from_location_id IS NULL THEN m.qty
                  WHEN m.from_location_id IS NOT NULL AND m.to_location_id IS NULL THEN -m.qty
                  ELSE 0
                END * p.value_cents
              ), 0)::bigint AS delta
       FROM days d
       LEFT JOIN movements m ON m.created_at::date = d.day
       LEFT JOIN products p ON p.id = m.product_id
       GROUP BY d.day ORDER BY d.day`,
    );
    const deltas = moves.rows.map((row) => asInt(row.delta));
    let level = stockValue - deltas.reduce((sum, n) => sum + n, 0);
    valueSpark = deltas.map((delta) => {
      level += delta;
      return level;
    });
    valueDelta = deltas.slice(-7).reduce((sum, n) => sum + n, 0) - deltas.slice(0, 7).reduce((sum, n) => sum + n, 0);
  }

  const topParts = seeInventory
    ? (await pool.query<{ sku: string; name: string; qty: number; photo_path: string | null }>(
      `SELECT p.sku, p.name, p.photo_path, SUM(m.qty)::int AS qty
       FROM movements m
       JOIN products p ON p.id = m.product_id
       WHERE m.created_at >= now() - interval '30 days'
         AND m.reason NOT ILIKE 'opening%'
       GROUP BY p.id
       ORDER BY qty DESC, p.sku
       LIMIT 5`,
    )).rows.map((row) => ({
      sku: row.sku,
      name: row.name,
      qty: asInt(row.qty),
      photo_url: photoUrl(row.photo_path),
    }))
    : [];

  const categories = (seeCatalog || seeInventory)
    ? (await pool.query<{ name: string; units: number }>(
      `SELECT COALESCE(c.name, 'Uncategorized') AS name, COALESCE(SUM(i.qty), 0)::int AS units
       FROM products p
       LEFT JOIN categories c ON c.id = p.category_id
       LEFT JOIN inventory i ON i.product_id = p.id
       WHERE p.active
       GROUP BY c.name
       HAVING COALESCE(SUM(i.qty), 0) > 0
       ORDER BY units DESC, name
       LIMIT 8`,
    )).rows.map((row) => ({ name: row.name, units: asInt(row.units) }))
    : [];

  const tasks = seeShipping
    ? (await pool.query<{ status: string; n: number }>(
      `SELECT status, COUNT(*)::int AS n FROM outbound_orders GROUP BY status ORDER BY n DESC`,
    )).rows.map((row) => ({ status: row.status, n: asInt(row.n) }))
    : [];

  const countries = seeShipping
    ? (await pool.query<{ country: string; n: number }>(
      `SELECT COALESCE(NULLIF(ship_country, ''), '—') AS country, COUNT(*)::int AS n
       FROM outbound_orders
       WHERE status <> 'voided'
       GROUP BY 1
       ORDER BY n DESC, country
       LIMIT 8`,
    )).rows.map((row) => ({ country: row.country, n: asInt(row.n) }))
    : [];

  const recent = seeInventory ? await recentMovements() : [];
  const shop = shopSettings();
  const row = counts.rows[0];
  const createdPoints = series(ordersCreated);
  const pickPoints = series(submitted);
  const shipPoints = series(shipped);
  const inboundPoints = series(inboundDays);

  return {
    sku_count: asInt(row?.skus),
    units: asInt(row?.units),
    bin_count: asInt(row?.bins),
    low_stock_count: seeReorder ? asInt(lowCount.rows[0]?.n) : 0,
    low_stock: low.rows.map((item) => ({
      id: item.id,
      sku: item.sku,
      name: item.name,
      on_hand: asInt(item.on_hand),
      reorder_point: asInt(item.reorder_point),
      photo_url: photoUrl(item.photo_path),
    })),
    recent,
    company_name: shop.company_name,
    logo_url: shop.logo_url,
    kpis: {
      open_orders: openOrders,
      to_pick: toPick,
      to_ship_today: toShipToday,
      low_stock: seeReorder ? asInt(lowCount.rows[0]?.n) : null,
      stock_value_cents: stockValue,
      inbound_week: inboundWeek,
    },
    trends: {
      open_orders: seeShipping ? weekDelta(createdPoints) : null,
      to_pick: seeShipping ? weekDelta(pickPoints) : null,
      to_ship_today: seeShipping ? weekDelta(shipPoints) : null,
      low_stock: null,
      stock_value_cents: valueDelta,
      inbound_week: seeReceiving ? weekDelta(inboundPoints) : null,
    },
    sparklines: {
      open_orders: createdPoints.slice(-7),
      to_pick: pickPoints.slice(-7),
      to_ship_today: shipPoints.slice(-7),
      low_stock: [],
      stock_value_cents: valueSpark.slice(-7),
      inbound_week: inboundPoints.slice(-7),
    },
    orders_by_day: ordersCreated,
    top_parts: topParts,
    categories,
    tasks,
    countries,
  };
}
