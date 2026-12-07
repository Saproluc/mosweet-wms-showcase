import fs from 'node:fs';
import pg from 'pg';
import { HttpError } from './util.js';

function resolveDatabaseUrl(): string {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const file = process.env.DB_PASSWORD_FILE;
  if (file && fs.existsSync(file)) {
    const password = fs.readFileSync(file, 'utf8').trim();
    const user = process.env.POSTGRES_USER || 'acme';
    const host = process.env.POSTGRES_HOST || 'db';
    const database = process.env.POSTGRES_DB || 'acme';
    return `postgres://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:5432/${encodeURIComponent(database)}`;
  }
  console.error('DATABASE_URL is not set. Start the app with docker compose so the database address is filled in.');
  process.exit(1);
}

export const pool = new pg.Pool({
  connectionString: resolveDatabaseUrl(),
  max: 10,
  connectionTimeoutMillis: 5000,
});

export type Db = pg.Pool | pg.PoolClient;

export async function waitForDb(): Promise<void> {
  for (let attempt = 1; attempt <= 30; attempt += 1) {
    try {
      await pool.query('SELECT 1');
      return;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.log(`Waiting for the database (${attempt}/30): ${message}`);
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
  throw new Error('The database did not become ready. Check `docker compose logs db`.');
}

export async function migrate(): Promise<void> {
  const sql = fs.readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
  await pool.query(sql);
}

export async function withTx<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      /* The connection may already be closed. */
    }
    throw err;
  } finally {
    client.release();
  }
}

export function rethrow(err: unknown, uniqueMessage: string): never {
  if (typeof err === 'object' && err !== null && 'code' in err && (err as { code?: string }).code === '23505') {
    throw new HttpError(409, uniqueMessage);
  }
  throw err;
}
