import { execSync } from 'node:child_process';
import { rmSync } from 'node:fs';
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
  await pg.query('TRUNCATE "Assignment", "Experiment", "DailyFunnelStat", "RollupState", "Subscription", "Customer", "Checkout", "WebhookInbox", "IdempotencyKey", "FakeProviderSession", "FakeProviderSubscription", "Event", "OutboxMessage", "FunnelVersion", "Funnel", "Membership", "Workspace", "Session", "MagicLinkToken", "User" CASCADE');
  await pg.end();

  execSync('npx tsx prisma/seed.ts', { cwd: api, env, stdio: 'pipe' });
  // The seed starts a demo A/B test on the demo funnel. Other specs walk that funnel and expect its own steps, so the
  // test is paused here; experiments.spec.ts runs its own test in its own workspace.
  const seeded = new Client({ connectionString: DATABASE_URL });
  await seeded.connect();
  await seeded.query(`UPDATE "Experiment" SET status = 'paused'`);
  await seeded.end();

  // Next.js keeps fetched data on disk between runs. The database was just recreated with new ids,
  // so cached funnel pages from the previous run would point at funnels that no longer exist.
  for (const dir of ['.next/cache/fetch-cache', '.next/dev/cache/fetch-cache']) {
    rmSync(resolve(__dirname, '../apps/web', dir), { recursive: true, force: true });
  }

  const redis = new Redis(REDIS_URL);
  await redis.flushdb();
  await redis.quit();
}
