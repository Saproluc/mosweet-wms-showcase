import fs from 'node:fs';
import path from 'node:path';
import { pool } from './db.js';
import { uploadDir } from './paths.js';

export type ShopSettings = {
  company_name: string;
  logo_url: string | null;
  default_unit: string;
  default_warehouse_id: number | null;
};

let cache: ShopSettings = {
  company_name: (process.env.BUSINESS_NAME || 'Acme Shower Doors').trim().slice(0, 80) || 'Acme Shower Doors',
  logo_url: null,
  default_unit: 'ea',
  default_warehouse_id: null,
};

export function shopSettings(): ShopSettings {
  return cache;
}

export function companyName(): string {
  return cache.company_name;
}

export async function loadSettings(): Promise<ShopSettings> {
  const { rows } = await pool.query<{ key: string; value: string }>(
    `SELECT key, value FROM app_meta WHERE key IN ('company_name', 'logo_path', 'default_unit', 'default_warehouse_id')`,
  );
  const map = new Map(rows.map((row) => [row.key, row.value]));
  const envName = (process.env.BUSINESS_NAME || 'Acme Shower Doors').trim().slice(0, 80) || 'Acme Shower Doors';
  const warehouse = map.get('default_warehouse_id');
  const warehouseId = warehouse && /^[1-9]\d*$/.test(warehouse) ? Number(warehouse) : null;
  cache = {
    company_name: (map.get('company_name') || envName).slice(0, 80),
    logo_url: map.get('logo_path') ? `/api/logo` : null,
    default_unit: (map.get('default_unit') || 'ea').slice(0, 12),
    default_warehouse_id: warehouseId,
  };
  return cache;
}

export async function saveSetting(key: string, value: string): Promise<void> {
  await pool.query(
    `INSERT INTO app_meta (key, value) VALUES ($1, $2)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [key, value],
  );
  await loadSettings();
}

export async function logoPath(): Promise<string | null> {
  const { rows } = await pool.query<{ value: string }>(`SELECT value FROM app_meta WHERE key = 'logo_path'`);
  const name = rows[0]?.value;
  if (!name || !/^logo-[a-z0-9.-]+$/i.test(name)) return null;
  const full = path.resolve(uploadDir, name);
  if (!full.startsWith(path.resolve(uploadDir) + path.sep) || !fs.existsSync(full)) return null;
  return full;
}
