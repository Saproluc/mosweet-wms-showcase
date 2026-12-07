import type { PoolClient } from 'pg';
import { ensureAdmin, type AuthUser } from './auth.js';
import { pool, withTx } from './db.js';
import { adjustStock, moveStock } from './inventory.js';

type BinKey = 'b1' | 'b2' | 'b3' | 'h1' | 'h2' | 'pack' | 'clear' | 'obscure';

async function addLocation(
  client: PoolClient,
  parentId: number | null,
  kind: string,
  code: string,
  name: string,
  barcode: string,
): Promise<number> {
  const { rows } = await client.query<{ id: number }>(
    `INSERT INTO locations (parent_id, kind, code, name, barcode)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [parentId, kind, code, name, barcode],
  );
  return rows[0].id;
}

async function addProduct(
  client: PoolClient,
  input: {
    sku: string;
    name: string;
    description: string;
    category: string;
    barcode?: string;
    reorderPoint: number;
    reorderQty?: number;
  },
): Promise<number> {
  const found = await client.query<{ id: number }>(
    `SELECT id FROM categories WHERE lower(name) = lower($1)`,
    [input.category],
  );
  let categoryId = found.rows[0]?.id;
  if (!categoryId) {
    const inserted = await client.query<{ id: number }>(
      `INSERT INTO categories (name) VALUES ($1) RETURNING id`,
      [input.category],
    );
    categoryId = inserted.rows[0].id;
  }
  const { rows } = await client.query<{ id: number }>(
    `INSERT INTO products (sku, name, description, category_id, barcode, unit, reorder_point, reorder_qty)
     VALUES ($1,$2,$3,$4,$5,'ea',$6,$7) RETURNING id`,
    [
      input.sku,
      input.name,
      input.description,
      categoryId,
      input.barcode || input.sku,
      input.reorderPoint,
      input.reorderQty ?? null,
    ],
  );
  return rows[0].id;
}

function daysAgo(days: number, hours = 10): Date {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000 - hours * 60 * 60 * 1000);
}

export async function bootstrap(): Promise<void> {
  const admin = await ensureAdmin();
  if ((process.env.SEED_DEMO || 'true') === 'true') {
    const { rows } = await pool.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM products`);
    if ((rows[0]?.n ?? 0) === 0) {
      await seedDemo(admin);
      await pool.query(
        `INSERT INTO app_meta (key, value) VALUES ('demo_seeded', 'true')
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      );
      console.log('Loaded fictional sample parts so you can try the app.');
    }
  }
  if (process.env.SEED_OPS === 'true') {
    const { seedOperations } = await import('./seed-ops.js');
    await seedOperations(admin);
  }
  await applyDemoPrices();
}

// Round sample list prices in cents. Not a live price book.
const DEMO_PRICES: Record<string, number> = {
  'AC-GUIDE-100': 1000,
  'AC-GUIDE-175': 1500,
  'AC-ROLLER-100': 1200,
  'AC-ROLLER-200': 1800,
  'AC-STOP': 800,
  'AC-PULL-6': 2500,
  'AC-PULL-8': 2800,
  'AC-TOWEL-24': 3200,
  'AC-KNOB': 1600,
  'AC-PIVOT': 2200,
  'AC-HINGE': 2000,
  'AC-SWEEP-36': 900,
  'AC-SWEEP-48': 1100,
  'AC-BULB': 700,
  'AC-GLASS-2436': 4500,
  'AC-GLASS-3060': 7500,
  'AC-GLASS-OBS': 4800,
  'AC-BRACKET': 600,
};

async function applyDemoPrices(): Promise<void> {
  const flag = await pool.query<{ value: string }>(`SELECT value FROM app_meta WHERE key = 'demo_prices'`);
  if (flag.rows[0]?.value === 'true') return;
  const demo = await pool.query<{ value: string }>(`SELECT value FROM app_meta WHERE key = 'demo_seeded'`);
  if (demo.rows[0]?.value !== 'true') return;
  for (const [sku, cents] of Object.entries(DEMO_PRICES)) {
    await pool.query(
      `UPDATE products SET value_cents = $2 WHERE lower(sku) = lower($1) AND value_cents = 0`,
      [sku, cents],
    );
  }
  await pool.query(
    `INSERT INTO app_meta (key, value) VALUES ('demo_prices', 'true')
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
  );
}

async function seedDemo(admin: AuthUser): Promise<void> {
  await withTx(async (client) => {
    const warehouse = await addLocation(client, null, 'warehouse', 'MAIN', 'Main warehouse', 'LOC-MAIN');
    const hardware = await addLocation(client, warehouse, 'aisle', 'A', 'Hardware', 'LOC-MAIN-A');
    const glass = await addLocation(client, warehouse, 'aisle', 'B', 'Glass racks', 'LOC-MAIN-B');
    const small = await addLocation(client, hardware, 'shelf', '01', 'Small parts', 'LOC-MAIN-A-01');
    const handles = await addLocation(client, hardware, 'shelf', '02', 'Handles and hinges', 'LOC-MAIN-A-02');
    const panels = await addLocation(client, glass, 'shelf', '01', 'Panels', 'LOC-MAIN-B-01');
    const bins: Record<BinKey, number> = {
      b1: await addLocation(client, small, 'bin', 'B1', 'Guide blocks', 'LOC-MAIN-A-01-B1'),
      b2: await addLocation(client, small, 'bin', 'B2', 'Rollers', 'LOC-MAIN-A-01-B2'),
      b3: await addLocation(client, small, 'bin', 'B3', 'Seals and sweeps', 'LOC-MAIN-A-01-B3'),
      h1: await addLocation(client, handles, 'bin', 'B1', 'Pulls and knobs', 'LOC-MAIN-A-02-B1'),
      h2: await addLocation(client, handles, 'bin', 'B2', 'Hinges', 'LOC-MAIN-A-02-B2'),
      pack: await addLocation(client, handles, 'bin', 'B3', 'Packing table', 'LOC-MAIN-A-02-B3'),
      clear: await addLocation(client, panels, 'bin', 'B1', 'Clear glass', 'LOC-MAIN-B-01-B1'),
      obscure: await addLocation(client, panels, 'bin', 'B2', 'Obscure glass', 'LOC-MAIN-B-01-B2'),
    };

    const part = async (
      sku: string,
      name: string,
      description: string,
      category: string,
      reorderPoint: number,
      reorderQty?: number,
      barcode?: string,
    ) => addProduct(client, { sku, name, description, category, reorderPoint, reorderQty, barcode });

    const ids = {
      gb100: await part('AC-GUIDE-100', 'Guide block, standard', 'Bottom guide for a typical framed sliding door.', 'Guide blocks', 12, 24),
      gb175: await part('AC-GUIDE-175', 'Guide block, heavy door', 'Wider block for a heavier glass panel.', 'Guide blocks', 8, 12),
      rl100: await part('AC-ROLLER-100', 'Roller, nylon 1 in', 'Nylon roller for the top track.', 'Rollers', 12, 24),
      rl200: await part('AC-ROLLER-200', 'Roller, ball bearing', 'Ball-bearing roller for a smoother slide.', 'Rollers', 8, 12),
      rsStop: await part('AC-STOP', 'Roller stop', 'Keeps the panel from leaving the track.', 'Rollers', 12, 24),
      hd6: await part('AC-PULL-6', 'Pull handle, 6 in stainless', 'Back-to-back pull, brushed stainless.', 'Handles', 4, 8),
      hd8: await part('AC-PULL-8', 'Pull handle, 8 in bronze', 'Oil-rubbed bronze pull, 8 inch.', 'Handles', 4, 6),
      towel: await part('AC-TOWEL-24', 'Towel bar, 24 in', 'Through-glass towel bar.', 'Handles', 2, 4),
      knob: await part('AC-KNOB', 'Square knob set', 'Square back-to-back knob.', 'Handles', 4, 8),
      pivot: await part('AC-PIVOT', 'Pivot hinge set', 'Top and bottom pivot for a swing panel.', 'Hinges', 4, 4),
      wall: await part('AC-HINGE', 'Wall mount hinge', 'Wall-to-glass hinge for a frameless panel.', 'Hinges', 6, 6),
      sw36: await part('AC-SWEEP-36', 'Vinyl sweep, 36 in', 'Bottom sweep for a 36 inch panel.', 'Seals & sweeps', 8, 20),
      sw48: await part('AC-SWEEP-48', 'Vinyl sweep, 48 in', 'Bottom sweep for a 48 inch panel.', 'Seals & sweeps', 6, 12),
      bulb: await part('AC-BULB', 'Bulb seal, 98 in', 'Bulb seal for the strike side.', 'Seals & sweeps', 4, 8),
      gl2436: await part('AC-GLASS-2436', 'Clear panel, 24 x 36', 'Clear tempered panel. Confirm thickness before you pull it.', 'Glass panels', 2, 2),
      gl3060: await part('AC-GLASS-3060', 'Clear panel, 30 x 60', 'Clear tempered panel, 30 by 60 inches.', 'Glass panels', 1, 1),
      glObs: await part('AC-GLASS-OBS', 'Obscure panel, 24 x 36', 'Obscure tempered panel for a privacy door.', 'Glass panels', 2, 2),
      bracket: await part('AC-BRACKET', 'Header bracket', 'Bracket for the header track.', 'Brackets', 6, 12),
    };

    const actor = { userId: admin.id, userName: admin.display_name };
    const add = (productId: number, locationId: number, qty: number, when: Date, reason: string) => adjustStock({
      productId,
      locationId,
      direction: 'in',
      qty,
      reason,
      userId: actor.userId,
      userName: actor.userName,
      createdAt: when,
    }, client);
    const remove = (productId: number, locationId: number, qty: number, when: Date, reason: string) => adjustStock({
      productId,
      locationId,
      direction: 'out',
      qty,
      reason,
      userId: actor.userId,
      userName: actor.userName,
      createdAt: when,
    }, client);
    const opening = daysAgo(14);

    await add(ids.gb100, bins.b1, 24, opening, 'Opening count');
    await moveStock({
      productId: ids.gb100,
      fromLocationId: bins.b1,
      toLocationId: bins.pack,
      qty: 6,
      reason: 'Staged for a job',
      userId: actor.userId,
      userName: actor.userName,
      createdAt: daysAgo(2),
    }, client);

    await add(ids.gb175, bins.b1, 8, opening, 'Opening count');
    await remove(ids.gb175, bins.b1, 4, daysAgo(1), 'Damaged — chipped in the bin');

    await add(ids.rl100, bins.b2, 36, opening, 'Opening count');
    await add(ids.rl200, bins.b2, 14, opening, 'Opening count');
    await add(ids.rsStop, bins.b2, 12, opening, 'Opening count');
    await remove(ids.rsStop, bins.b2, 10, daysAgo(3), 'Used on installs');

    await add(ids.hd6, bins.h1, 12, opening, 'Opening count');
    await moveStock({
      productId: ids.hd6,
      fromLocationId: bins.h1,
      toLocationId: bins.pack,
      qty: 3,
      reason: 'Pulled for an order',
      userId: actor.userId,
      userName: actor.userName,
      createdAt: daysAgo(1, 4),
    }, client);

    await add(ids.hd8, bins.h1, 5, opening, 'Opening count');
    await add(ids.towel, bins.h1, 3, opening, 'Opening count');
    await add(ids.knob, bins.h1, 8, opening, 'Opening count');
    await add(ids.pivot, bins.h2, 7, opening, 'Opening count');
    await add(ids.wall, bins.h2, 6, opening, 'Opening count');
    await remove(ids.wall, bins.h2, 4, daysAgo(4), 'Used on a frameless install');
    await add(ids.sw36, bins.b3, 10, opening, 'Opening count');
    await remove(ids.sw36, bins.b3, 7, daysAgo(2, 2), 'Shop installs this week');
    await add(ids.sw48, bins.b3, 10, opening, 'Opening count');
    await add(ids.bulb, bins.b3, 6, opening, 'Opening count');
    await add(ids.gl2436, bins.clear, 5, opening, 'Opening count');
    await add(ids.gl3060, bins.clear, 2, opening, 'Opening count');
    await add(ids.glObs, bins.obscure, 4, opening, 'Opening count');
    await add(ids.bracket, bins.b1, 11, opening, 'Opening count');
  });
}
