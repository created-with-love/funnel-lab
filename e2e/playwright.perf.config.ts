import { defineConfig, devices } from '@playwright/test';
import { API_PORT, DATABASE_URL, REDIS_URL, REVALIDATE_SECRET, WEB_PORT, WEB_URL } from './env';

/**
 * Performance budgets (pnpm perf): same stack as the e2e suite, but the web app is a production build.
 *
 * Full stack, no mocks: Next.js → NestJS (with the embedded worker) → Postgres + Redis.
 * The API runs with NODE_ENV=test: sign-in links come back in the response (no email provider) and the
 * global per-IP limit is off, because every test signs in from the same IP. Per-email limits stay on.
 * TRUST_PROXY_HOPS stays 0: the browser talks to Next.js directly, and the Next.js rewrite passes
 * X-Forwarded-For through unchanged, so any value in it would come from the client.
 */
export default defineConfig({
  testDir: './perf',
  globalSetup: './global-setup.ts',
  fullyParallel: false,
  workers: 1, // one database for the whole run
  retries: process.env['CI'] ? 1 : 0,
  reporter: process.env['CI'] ? [['list'], ['html', { open: 'never' }]] : 'list',
  timeout: 120_000,
  expect: { timeout: 7_000 },
  use: {
    baseURL: WEB_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: 'node ../apps/api/dist/main.js',
      url: `http://localhost:${API_PORT}/healthz`,
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        NODE_ENV: 'test',
        PORT: String(API_PORT),
        APP_URL: WEB_URL,
        DATABASE_URL,
        REDIS_URL,
        EMBEDDED_WORKER: 'true',
        OUTBOX_POLL_MS: '200',
        REVALIDATE_SECRET,
        // Payment webhooks arrive twice and out of order, like on a provider's bad day: the flow must still work.
        FAKE_PROVIDER_CHAOS: 'true',
      },
    },
    {
      // Production build: budgets on a dev server would measure the dev overlay and unminified code.
      command: `pnpm --filter @funnel-lab/web exec next build && pnpm --filter @funnel-lab/web exec next start -p ${WEB_PORT}`,
      url: WEB_URL,
      reuseExistingServer: false,
      timeout: 300_000,
      env: { API_URL: `http://localhost:${API_PORT}`, REVALIDATE_SECRET },
    },
  ],
});
