import { config } from 'dotenv';
import { resolve } from 'node:path';

// Reuse the API's local .env (CI provides the same variables directly). Loaded into a separate object, not
// process.env: values such as NODE_ENV=development must not leak into the servers Playwright starts.
const local: Record<string, string> = {};
config({ path: resolve(__dirname, '../apps/api/.env'), quiet: true, processEnv: local });

// Overridable for when another local project already holds a port.
export const WEB_PORT = Number(process.env['E2E_WEB_PORT'] ?? 3100);
export const API_PORT = Number(process.env['E2E_API_PORT'] ?? 4100);
export const WEB_URL = `http://localhost:${WEB_PORT}`;

const required = (name: string) => {
  const value = process.env[name] ?? local[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};

/** E2E runs against the test database and its own Redis database (2), never the dev data. */
export const DATABASE_URL = process.env['E2E_DATABASE_URL'] ?? local['E2E_DATABASE_URL'] ?? required('TEST_DATABASE_URL');
/** Shared by the API worker and the web app: publish → revalidateTag, exactly as in production. */
export const REVALIDATE_SECRET = 'e2e-revalidate-secret-0123456789';

export const REDIS_URL = process.env['E2E_REDIS_URL'] ?? local['E2E_REDIS_URL'] ?? required('TEST_REDIS_URL').replace(/\/\d+$/, '') + '/2';
