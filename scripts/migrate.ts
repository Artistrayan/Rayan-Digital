import 'dotenv/config';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migrationsDir = path.join(root, 'drizzle', 'migrations');
const databaseUrl = process.env['SQL_DATABASE_URL']?.trim() || undefined;
const sqlHost = process.env['SQL_HOST']?.trim() || undefined;
const parsedPort = Number(process.env['SQL_PORT']);
const sqlPort = Number.isInteger(parsedPort) && parsedPort > 0 ? parsedPort : 5432;
const isUnixSocketHost = Boolean(!databaseUrl && sqlHost?.startsWith('/'));

if (!databaseUrl && (
  !sqlHost ||
  !process.env['SQL_DB_NAME'] ||
  !(process.env['SQL_ADMIN_USER'] || process.env['SQL_USER']) ||
  !(process.env['SQL_ADMIN_PASSWORD'] || process.env['SQL_PASSWORD'])
)) {
  throw new Error('Set SQL_DATABASE_URL or the complete SQL_HOST/SQL_DB_NAME/SQL_USER/SQL_PASSWORD configuration.');
}

const pool = new Pool(databaseUrl
  ? { connectionString: databaseUrl }
  : {
      host: sqlHost,
      port: sqlPort,
      user: process.env['SQL_ADMIN_USER'] || process.env['SQL_USER'],
      password: process.env['SQL_ADMIN_PASSWORD'] || process.env['SQL_PASSWORD'],
      database: process.env['SQL_DB_NAME'],
      ...(process.env['SQL_SSL'] === 'true' && !isUnixSocketHost
        ? { ssl: { rejectUnauthorized: process.env['SQL_SSL_REJECT_UNAUTHORIZED'] !== 'false' } }
        : {}),
    });

async function migrate(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(748392015)');
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id text PRIMARY KEY,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    const files = (await readdir(migrationsDir))
      .filter((name) => name.endsWith('.sql'))
      .sort();

    for (const filename of files) {
      const id = filename.replace(/\.sql$/, '');
      const sql = await readFile(path.join(migrationsDir, filename), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const existing = await client.query<{ checksum: string }>(
        'SELECT checksum FROM schema_migrations WHERE id = $1',
        [id],
      );
      if (existing.rows[0]) {
        if (existing.rows[0].checksum !== checksum) {
          throw new Error(`Applied migration ${id} was modified; create a new migration instead.`);
        }
        continue;
      }
      await client.query(sql);
      await client.query(
        'INSERT INTO schema_migrations (id, checksum) VALUES ($1, $2)',
        [id, checksum],
      );
      process.stdout.write(`Applied database migration: ${id}\n`);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

migrate()
  .catch((error: unknown) => {
    console.error('Database migration failed:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
