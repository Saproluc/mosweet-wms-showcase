import type { AuthUser } from './auth.js';
import { pool } from './db.js';

export async function seedOperations(admin: AuthUser): Promise<void> {
  const flag = await pool.query<{ value: string }>(`SELECT value FROM app_meta WHERE key = 'ops_seeded'`);
  if (flag.rows[0]?.value === 'true') return;
  const product = await pool.query<{ id: number; sku: string }>(`SELECT id, sku FROM products ORDER BY id LIMIT 1`);
  const bin = await pool.query<{ id: number }>(`SELECT id FROM locations WHERE kind = 'bin' AND active ORDER BY id LIMIT 1`);
  const warehouse = await pool.query<{ id: number }>(`SELECT id FROM locations WHERE kind = 'warehouse' ORDER BY id LIMIT 1`);
  if (!product.rows[0] || !warehouse.rows[0]) {
    console.log('Skipped the sample orders because there are no parts yet.');
    return;
  }
  await pool.query(
    `INSERT INTO carriers (code, name, note)
     SELECT 'DEMO', 'Demo Freight', 'Fictional rate table. Not a carrier account.'
     WHERE NOT EXISTS (SELECT 1 FROM carriers WHERE lower(code) = 'demo')`,
  );
  const carrier = await pool.query<{ id: number }>(`SELECT id FROM carriers WHERE code = 'DEMO'`);
  if (carrier.rows[0]) {
    await pool.query(
      `INSERT INTO carrier_rates (carrier_id, service_code, country, max_weight_g, price_cents, residential_cents, signature_cents)
       SELECT $1, 'ground', 'US', 5000, 1450, 350, 250
       WHERE NOT EXISTS (SELECT 1 FROM carrier_rates WHERE carrier_id = $1)`,
      [carrier.rows[0].id],
    );
  }
  await pool.query(
    `INSERT INTO finance_accounts (currency, available_cents, alert_cents) VALUES ('USD', 250000, 50000)
     ON CONFLICT DO NOTHING`,
  );
  await pool.query(
    `INSERT INTO exchange_rates (base_currency, quote_currency, rate, note)
     SELECT 'USD', 'CAD', 1.360000, 'Sample rate'
     WHERE NOT EXISTS (SELECT 1 FROM exchange_rates WHERE base_currency = 'USD' AND quote_currency = 'CAD')`,
  );
  await pool.query(
    `INSERT INTO saved_addresses (kind, label, name, city, state, postal, street, country)
     SELECT 'fba', 'Northwind FC', 'Northwind Fulfillment', 'Example City', 'EX', '00000', '500 Warehouse Way', 'US'
     WHERE NOT EXISTS (SELECT 1 FROM saved_addresses WHERE label = 'Northwind FC')`,
  );
  await pool.query(
    `INSERT INTO materials (code, name, kind, length_mm, width_mm, height_mm, weight_g, note)
     SELECT 'BOX-SHOWER', 'Shower door carton', 'box', 2100, 200, 80, 800, 'Sample packaging'
     WHERE NOT EXISTS (SELECT 1 FROM materials WHERE code = 'BOX-SHOWER')`,
  );
  const asn = await pool.query(
    `INSERT INTO inbound_asns (doc_no, customer_ref, status, warehouse_id, transport, tracking_no, note, submitted_at)
     VALUES ('IN-DEMO', 'PO-GLASS-14', 'to_deliver', $1, 'truck', 'TRUCK-441', 'Replacement rollers and a glass crate', now())
     ON CONFLICT (doc_no) DO NOTHING RETURNING id`,
    [warehouse.rows[0].id],
  );
  if (asn.rows[0]) {
    await pool.query(
      `INSERT INTO inbound_lines (asn_id, product_id, cartons, qty_per_carton, expected_qty, lot_code) VALUES ($1,$2,2,6,12,$3)`,
      [asn.rows[0].id, product.rows[0].id, 'LOT-DEMO'],
    );
  }
  const order = await pool.query(
    `INSERT INTO outbound_orders (doc_no, customer_ref, status, warehouse_id, ship_type, carrier, ship_name, ship_city, ship_state, ship_postal, ship_street, ship_country, pick_type, submitted_at)
     VALUES ('SO-DEMO', 'WEB-1008', 'submitted', $1, 'channel', 'DEMO', 'Jordan Hale', 'Example City', 'EX', '00000', '100 Demo Lane', 'US', 'single_one', now())
     ON CONFLICT (doc_no) DO NOTHING RETURNING id`,
    [warehouse.rows[0].id],
  );
  if (order.rows[0]) {
    await pool.query(`INSERT INTO outbound_lines (order_id, product_id, qty, bin_id) VALUES ($1,$2,1,$3)`, [order.rows[0].id, product.rows[0].id, bin.rows[0]?.id ?? null]);
    await pool.query(`INSERT INTO stock_reservations (product_id, qty, order_kind, order_id) VALUES ($1,1,'order',$2)`, [product.rows[0].id, order.rows[0].id]);
  }
  await pool.query(
    `INSERT INTO messages (title, body) SELECT 'Sample order', 'WEB-1008 is waiting to be picked.'
     WHERE NOT EXISTS (SELECT 1 FROM messages WHERE title = 'Sample order')`,
  );
  await pool.query(
    `INSERT INTO app_meta (key, value) VALUES ('ops_seeded', 'true')
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
  );
  console.log(`Loaded sample receiving and order data. Signed in as ${admin.username}.`);
}
