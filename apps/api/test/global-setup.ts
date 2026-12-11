import 'dotenv/config';
import { execSync } from 'node:child_process';

/** Applies migrations to the test database once per run. Tests talk to a real Postgres, not mocks. */
export default function setup() {
  const url = process.env['TEST_DATABASE_URL'];
  if (!url) throw new Error('TEST_DATABASE_URL is not set');
  if (!process.env['TEST_REDIS_URL']) throw new Error('TEST_REDIS_URL is not set');
  execSync('npx prisma migrate deploy', { env: { ...process.env, DATABASE_URL: url }, stdio: 'inherit' });
}
