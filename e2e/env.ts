import { config } from 'dotenv';
import { resolve } from 'node:path';

// Reuse the API's local .env (CI provides the same variables directly).
config({ path: resolve(__dirname, '../apps/api/.env'), quiet: true });

export const WEB_PORT = 3100;
export const API_PORT = 4100;
export const WEB_URL = `http://localhost:${WEB_PORT}`;

const required = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};

/** E2E runs against the test database and its own Redis database (2), never the dev data. */
export const DATABASE_URL = process.env['E2E_DATABASE_URL'] ?? required('TEST_DATABASE_URL');
export const REDIS_URL = process.env['E2E_REDIS_URL'] ?? required('TEST_REDIS_URL').replace(/\/\d+$/, '') + '/2';
