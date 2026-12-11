import { execSync } from 'node:child_process';
import { resolve } from 'node:path';
import { Redis } from 'ioredis';
import { Client } from 'pg';
import { DATABASE_URL, REDIS_URL } from './env';

/** Fresh state for every run: migrations, empty tables, the seeded demo workspace, empty Redis db. */
export default async function globalSetup() {
  const api = resolve(__dirname, '../apps/api');
  const env = { ...process.env, DATABASE_URL };
  execSync('npx prisma migrate deploy', { cwd: api, env, stdio: 'pipe' });

  const pg = new Client({ connectionString: DATABASE_URL });
  await pg.connect();
  await pg.query('TRUNCATE "OutboxMessage", "FunnelVersion", "Funnel", "Membership", "Workspace", "Session", "MagicLinkToken", "User" CASCADE');
  await pg.end();

  execSync('npx tsx prisma/seed.ts', { cwd: api, env, stdio: 'pipe' });

  const redis = new Redis(REDIS_URL);
  await redis.flushdb();
  await redis.quit();
}
