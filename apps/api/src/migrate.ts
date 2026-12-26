/**
 * Applies the committed migrations and exits. Bundled into the production image, which
 * has no drizzle-kit; `docker-compose.yml` runs it before starting the API.
 */
import { fileURLToPath } from 'node:url';

import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';

import { logger } from './lib/logger';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  logger.fatal('DATABASE_URL environment variable is required');
  process.exit(1);
}

const client = postgres(databaseUrl, { max: 1, onnotice: () => {} });

try {
  await migrate(drizzle(client), {
    migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)),
  });
  logger.info('Database migrations applied');
} catch (err) {
  logger.fatal({ err }, 'Database migration failed');
  process.exitCode = 1;
} finally {
  await client.end({ timeout: 5 });
}
