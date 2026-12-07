import type { Express, Request, Response } from 'express';
import { permit, type AuthUser } from './auth.js';
import { recordAudit } from './audit.js';
import { pool, rethrow, withTx, type Db } from './db.js';
import { asInt, HttpError, normalizeCode, optionalText, parseBool, parseId } from './util.js';

export type LocationKind = 'warehouse' | 'aisle' | 'shelf' | 'bin';

export type Loc = {
  id: number;
  parent_id: number | null;
  kind: LocationKind;
  code: string;
  name: string;
  barcode: string;
  active: boolean;
  code_path: string;
  name_path: string;
  units: number;
  sku_count: number;
  direct_units: number;
  direct_skus: number;
};

type LocRow = {
  id: number;
  parent_id: number | null;
  kind: LocationKind;
  code: string;
  name: string;
  barcode: string;
  active: boolean;
};

let cache: { at: number; locs: Loc[] } | null = null;

export function invalidateLocations(): void {
  cache = null;
}

function decorate(rows: LocRow[], stock: Map<number, { units: number; skus: number }>): Loc[] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const locs: Loc[] = rows.map((row) => {
    const codes: string[] = [];
    const names: string[] = [];
    const seen = new Set<number>();
    let cur: LocRow | undefined = row;
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      codes.push(cur.code);
      names.push(cur.name || cur.code);
      cur = cur.parent_id ? byId.get(cur.parent_id) : undefined;
    }
    const direct = stock.get(row.id) || { units: 0, skus: 0 };
    return {
      ...row,
      code_path: codes.reverse().join('-'),
      name_path: names.reverse().join(' / '),
      direct_units: direct.units,
      direct_skus: direct.skus,
      units: 0,
      sku_count: 0,
    };
  });

  const children = new Map<number, Loc[]>();
  for (const loc of locs) {
    if (loc.parent_id == null) continue;
    const list = children.get(loc.parent_id) || [];
    list.push(loc);
    children.set(loc.parent_id, list);
  }

  const walk = (loc: Loc): void => {
    let units = loc.direct_units;
    let skus = loc.direct_skus;
    for (const child of children.get(loc.id) || []) {
      walk(child);
      units += child.units;
      skus += child.sku_count;
    }
    loc.units = units;
    loc.sku_count = skus;
  };
  for (const loc of locs) {
    if (loc.parent_id == null) walk(loc);
  }
  locs.sort((a, b) => a.code_path.localeCompare(b.code_path, undefined, { numeric: true }));
  return locs;
}

async function loadUncached(): Promise<Loc[]> {
  const { rows } = await pool.query<LocRow>(
    `SELECT id, parent_id, kind, code, name, barcode, active FROM locations`,
  );
  const stock = await pool.query<{ location_id: number; units: number; skus: number }>(
    `SELECT location_id, COALESCE(SUM(qty), 0)::int AS units, COUNT(*)::int AS skus
     FROM inventory WHERE qty > 0 GROUP BY location_id`,
  );
  const map = new Map(stock.rows.map((row) => [row.location_id, { units: asInt(row.units), skus: asInt(row.skus) }]));
  return decorate(rows, map);
}

export async function loadLocations(force = false): Promise<Loc[]> {
  if (!force && cache && Date.now() - cache.at < 1500) return cache.locs;
  const locs = await loadUncached();
  cache = { at: Date.now(), locs };
  return locs;
}

export function publicLoc(loc: Loc) {
  return {
    id: loc.id,
    parent_id: loc.parent_id,
    kind: loc.kind,
    code: loc.code,
    name: loc.name,
    barcode: loc.barcode,
    active: loc.active,
    code_path: loc.code_path,
    name_path: loc.name_path,
    units: loc.units,
    sku_count: loc.sku_count,
  };
}

export async function requireLoc(id: number): Promise<Loc> {
  const locs = await loadLocations(true);
  const loc = locs.find((item) => item.id === id);
  if (!loc) throw new HttpError(404, 'That location was not found.');
  return loc;
}

const childKind: Record<string, LocationKind> = {
  warehouse: 'aisle',
  aisle: 'shelf',
  shelf: 'bin',
};

async function insertLocation(
  client: Db,
  parentId: number | null,
  kind: LocationKind,
  code: string,
  name: string,
  barcode: string,
): Promise<number> {
  try {
    const { rows } = await client.query<{ id: number }>(
      `INSERT INTO locations (parent_id, kind, code, name, barcode)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [parentId, kind, code, name, barcode],
    );
    return rows[0].id;
  } catch (err) {
    rethrow(err, 'That code or barcode is already used.');
  }
}

async function findChild(client: Db, parentId: number | null, code: string): Promise<{ id: number; name: string } | null> {
  const { rows } = await client.query<{ id: number; name: string }>(
    `SELECT id, name FROM locations WHERE parent_id IS NOT DISTINCT FROM $1 AND lower(code) = lower($2)`,
    [parentId, code],
  );
  return rows[0] || null;
}

export async function ensureBin(input: {
  aisleCode: string;
  aisleName: string;
  shelfCode: string;
  shelfName: string;
  binCode: string;
  binName: string;
  warehouseCode?: string;
  warehouseName?: string;
}): Promise<Loc> {
  const warehouseCode = normalizeCode(input.warehouseCode || 'MAIN', 'Warehouse code');
  const aisleCode = normalizeCode(input.aisleCode, 'Aisle');
  const shelfCode = normalizeCode(input.shelfCode, 'Shelf');
  const binCode = normalizeCode(input.binCode, 'Bin');
  const id = await withTx(async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock(42102)`);
    let warehouse = await findChild(client, null, warehouseCode);
    if (!warehouse) {
      const wid = await insertLocation(
        client,
        null,
        'warehouse',
        warehouseCode,
        optionalText(input.warehouseName, 80) || 'Main warehouse',
        `LOC-${warehouseCode}`,
      );
      warehouse = { id: wid, name: input.warehouseName || 'Main warehouse' };
    }
    let aisle = await findChild(client, warehouse.id, aisleCode);
    if (!aisle) {
      const aid = await insertLocation(
        client,
        warehouse.id,
        'aisle',
        aisleCode,
        optionalText(input.aisleName, 80),
        `LOC-${warehouseCode}-${aisleCode}`,
      );
      aisle = { id: aid, name: input.aisleName };
    } else if (!aisle.name && input.aisleName) {
      await client.query(`UPDATE locations SET name = $1 WHERE id = $2`, [optionalText(input.aisleName, 80), aisle.id]);
    }
    let shelf = await findChild(client, aisle.id, shelfCode);
    if (!shelf) {
      const sid = await insertLocation(
        client,
        aisle.id,
        'shelf',
        shelfCode,
        optionalText(input.shelfName, 80),
        `LOC-${warehouseCode}-${aisleCode}-${shelfCode}`,
      );
      shelf = { id: sid, name: input.shelfName };
    } else if (!shelf.name && input.shelfName) {
      await client.query(`UPDATE locations SET name = $1 WHERE id = $2`, [optionalText(input.shelfName, 80), shelf.id]);
    }
    const existingBin = await findChild(client, shelf.id, binCode);
    if (existingBin) return existingBin.id;
    return insertLocation(
      client,
      shelf.id,
      'bin',
      binCode,
      optionalText(input.binName, 80),
      `LOC-${warehouseCode}-${aisleCode}-${shelfCode}-${binCode}`,
    );
  });
  invalidateLocations();
  return requireLoc(id);
}

async function descendantIds(rootId: number): Promise<number[]> {
  const locs = await loadLocations();
  const ids: number[] = [];
  const queue = [rootId];
  const seen = new Set<number>();
  while (queue.length) {
    const current = queue.shift();
    if (current == null || seen.has(current)) continue;
    seen.add(current);
    ids.push(current);
    for (const loc of locs) {
      if (loc.parent_id === current) queue.push(loc.id);
    }
  }
  return ids;
}

export async function stockInLocation(locationId: number): Promise<{
  product_id: number;
  sku: string;
  name: string;
  qty: number;
  location_id: number;
  code_path: string;
  name_path: string;
  barcode: string;
}[]> {
  const ids = await descendantIds(locationId);
  const locs = await loadLocations();
  const byId = new Map(locs.map((loc) => [loc.id, loc]));
  const { rows } = await pool.query<{
    product_id: number;
    sku: string;
    name: string;
    qty: number;
    location_id: number;
  }>(
    `SELECT i.product_id, p.sku, p.name, i.qty, i.location_id
     FROM inventory i
     JOIN products p ON p.id = i.product_id
     WHERE i.location_id = ANY($1::int[]) AND i.qty > 0
     ORDER BY p.sku, i.location_id`,
    [ids],
  );
  return rows.map((row) => {
    const loc = byId.get(row.location_id);
    return {
      ...row,
      qty: asInt(row.qty),
      code_path: loc?.code_path || '',
      name_path: loc?.name_path || '',
      barcode: loc?.barcode || '',
    };
  });
}

async function handleBinCreate(req: Request, res: Response, _user: AuthUser): Promise<void> {
  const loc = await ensureBin({
    aisleCode: req.body?.aisle_code,
    aisleName: req.body?.aisle_name || '',
    shelfCode: req.body?.shelf_code,
    shelfName: req.body?.shelf_name || '',
    binCode: req.body?.bin_code,
    binName: req.body?.bin_name || '',
    warehouseCode: req.body?.warehouse_code || 'MAIN',
    warehouseName: req.body?.warehouse_name || 'Main warehouse',
  });
  res.status(201).json({ location: publicLoc(loc) });
}

export function registerLocations(app: Express): void {
  app.get('/api/locations', permit('locations', 'view', async (_req, res) => {
    const locs = await loadLocations();
    res.json({ locations: locs.map(publicLoc) });
  }));

  app.get('/api/locations/:id', permit('locations', 'view', async (req, res) => {
    const id = parseId(req.params.id, 'That location');
    const loc = await requireLoc(id);
    const locs = await loadLocations();
    const children = locs.filter((item) => item.parent_id === id && item.active).map(publicLoc);
    const stock = await stockInLocation(id);
    res.json({ location: publicLoc(loc), children, stock });
  }));

  app.post('/api/locations/bins', permit('locations', 'edit', async (req, res, user) => {
    await handleBinCreate(req, res, user);
    await recordAudit({
      userId: user.id,
      userName: user.display_name,
      action: 'location_create',
      detail: `${req.body?.aisle_code || ''}-${req.body?.shelf_code || ''}-${req.body?.bin_code || ''}`,
    });
  }));

  app.patch('/api/locations/:id', permit('locations', 'edit', async (req, res, user) => {
    const id = parseId(req.params.id, 'That location');
    const loc = await requireLoc(id);
    const name = req.body?.name === undefined ? loc.name : optionalText(req.body.name, 80);
    const barcodeValue = String(req.body?.barcode ?? loc.barcode).trim().toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9._-]{1,60}$/.test(barcodeValue)) {
      throw new HttpError(400, 'Barcode should be letters, numbers, and dashes, like LOC-MAIN-A-01-B1.');
    }
    const active = parseBool(req.body?.active, loc.active);
    if (!active) {
      const locs = await loadLocations(true);
      if (locs.some((item) => item.parent_id === id && item.active)) {
        throw new HttpError(400, 'Deactivate the bins inside this location first.');
      }
      if (loc.units > 0) throw new HttpError(400, 'This location still has stock. Move it out first.');
    }
    try {
      await pool.query(
        `UPDATE locations SET name = $1, barcode = $2, active = $3 WHERE id = $4`,
        [name, barcodeValue, active, id],
      );
    } catch (err) {
      rethrow(err, 'That barcode is already used.');
    }
    invalidateLocations();
    await recordAudit({
      userId: user.id,
      userName: user.display_name,
      action: 'location_update',
      targetType: 'location',
      targetId: id,
      detail: barcodeValue,
    });
    res.json({ location: publicLoc(await requireLoc(id)) });
  }));

  app.delete('/api/locations/:id', permit('locations', 'edit', async (req, res, user) => {
    const id = parseId(req.params.id, 'That location');
    await requireLoc(id);
    const locs = await loadLocations(true);
    if (locs.some((item) => item.parent_id === id)) {
      throw new HttpError(400, 'Remove the locations inside this one first.');
    }
    const stock = await pool.query<{ n: number }>(
      `SELECT COALESCE(SUM(qty), 0)::int AS n FROM inventory WHERE location_id = $1`,
      [id],
    );
    if (asInt(stock.rows[0]?.n) > 0) throw new HttpError(400, 'This bin still has stock. Move it out first.');
    const history = await pool.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM movements WHERE from_location_id = $1 OR to_location_id = $1`,
      [id],
    );
    if (asInt(history.rows[0]?.n) > 0) {
      throw new HttpError(400, 'This bin has history, so it stays in the records. Rename it, or mark it inactive.');
    }
    await pool.query(`DELETE FROM locations WHERE id = $1`, [id]);
    invalidateLocations();
    await recordAudit({
      userId: user.id,
      userName: user.display_name,
      action: 'location_delete',
      targetType: 'location',
      targetId: id,
      detail: 'Deleted a location',
    });
    res.json({ ok: true });
  }));
}

export function parentKindFor(kind: LocationKind): LocationKind | null {
  if (kind === 'aisle') return 'warehouse';
  if (kind === 'shelf') return 'aisle';
  if (kind === 'bin') return 'shelf';
  return null;
}

void childKind;
