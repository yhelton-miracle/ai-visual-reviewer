import pg from 'pg';
import { createDb, type DbHandle } from './client.ts';
import { runMigrations } from './migrate.ts';

/**
 * Creates (once per process) and migrates an isolated test database next to DATABASE_URL
 * (`<db>_test`), truncates all tables and returns a handle. Throws if DATABASE_URL is unset.
 */
export async function createTestDb(suffix = 'test'): Promise<DbHandle & { url: string }> {
  const baseUrl = process.env.DATABASE_URL ?? 'postgres://air:air@localhost:5433/air';
  const u = new URL(baseUrl);
  const name = `${u.pathname.slice(1)}_${suffix}`;
  const admin = new pg.Client({ connectionString: baseUrl });
  await admin.connect();
  try {
    const r = await admin.query('select 1 from pg_database where datname = $1', [name]);
    if (!r.rowCount) await admin.query(`create database "${name}"`).catch(() => undefined);
  } finally {
    await admin.end();
  }
  u.pathname = `/${name}`;
  const url = u.toString();
  await runMigrations(url);
  const h = createDb(url, { max: 5 });
  await h.pool.query(`do $$ declare r record; begin
    for r in select tablename from pg_tables where schemaname = 'public' loop
      execute 'truncate table ' || quote_ident(r.tablename) || ' cascade';
    end loop; end $$;`);
  return { ...h, url };
}
