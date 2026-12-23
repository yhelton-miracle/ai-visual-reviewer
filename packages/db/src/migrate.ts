import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDb } from './client.ts';

export const MIGRATIONS_DIR = fileURLToPath(new URL('../drizzle', import.meta.url));

export async function runMigrations(databaseUrl: string): Promise<void> {
  const h = createDb(databaseUrl, { max: 1 });
  try {
    await migrate(h.db, { migrationsFolder: MIGRATIONS_DIR });
  } finally {
    await h.close();
  }
}

if (import.meta.main) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL is required');
    process.exit(1);
  }
  await runMigrations(url);
  console.log('✓ migrations applied');
}
