import { expect, test } from '@playwright/test';
import { WEB_URL } from '../env';
import { createFunnel, signIn, uniqueEmail } from './helpers';

test.describe('access and security', () => {
  test('the shared demo workspace stays read-only: the API refuses writes from its viewer session', async ({ page }) => {
    // Visitors are taken to their own copy (sandbox.spec.ts); the shared one must still be safe from hand-made requests.
    const origin = { Origin: WEB_URL };
    expect((await page.request.post('/api/auth/demo', { headers: origin })).status()).toBe(204);
    expect((await page.request.get('/api/workspaces/demo/funnels')).status()).toBe(200);
    const res = await page.request.post('/api/workspaces/demo/funnels', { data: { name: 'Hack', slug: 'hack' }, headers: origin });
    expect(res.status()).toBe(403);
    const [test] = await (await page.request.get('/api/workspaces/demo/experiments')).json();
    expect((await page.request.post(`/api/workspaces/demo/experiments/${test.id}/start`, { headers: origin })).status()).toBe(403);
  });

  test("another user's workspace and funnel look like they do not exist", async ({ page, browser }) => {
    const ws = await signIn(page, uniqueEmail('owner'));
    const funnelId = await createFunnel(page, 'Private');

    const other = await browser.newContext();
    const intruder = await other.newPage();
    await signIn(intruder, uniqueEmail('intruder'));
    await intruder.goto(`/admin/${ws}/funnels/${funnelId}`);
    await expect(intruder.getByText('Workspace not found')).toBeVisible();
    const api = await intruder.request.get(`/api/workspaces/${ws}/funnels/${funnelId}`);
    expect(api.status()).toBe(404);
    await other.close();
  });

  test('state-changing requests from another origin are rejected (CSRF)', async ({ page }) => {
    const ws = await signIn(page);
    const res = await page.request.post(`/api/workspaces/${ws}/funnels`, {
      data: { name: 'Forged', slug: 'forged' },
      headers: { Origin: 'https://evil.example' },
    });
    expect(res.status()).toBe(403);
  });

  test('over the per-address limit no new link is sent, but nothing tells an attacker (or scares the owner)', async ({ page }) => {
    const email = uniqueEmail('victim');
    for (let i = 0; i < 5; i++) {
      const res = await page.request.post('/api/auth/magic-link', { data: { email }, headers: { Origin: WEB_URL } });
      expect(res.status()).toBe(202);
      expect((await res.json()).devLink).toBeTruthy();
    }
    await page.goto('/admin/login');
    await page.getByRole('button', { name: 'Email me a sign-in link instead' }).click();
    await page.getByLabel('Email').fill(email);
    await page.getByRole('button', { name: 'Send me a link' }).click();
    await expect(page.getByText(`We sent a sign-in link to ${email}`)).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open the sign-in link' })).toHaveCount(0); // dropped: no new token
  });

  test('API responses carry security and cache headers', async ({ page }) => {
    const res = await page.request.get('/api/public/funnels/demo/fitness-quiz');
    expect(res.status()).toBe(200);
    expect(res.headers()['x-content-type-options']).toBe('nosniff');
    expect(res.headers()['etag']).toBeTruthy();
    expect(res.headers()['cache-control']).toContain('s-maxage=60');

    // Admin data is per user: never stored by a shared cache.
    const me = await page.request.get('/api/me');
    expect(me.headers()['cache-control']).toBe('no-store');
  });

  test('a forged session cookie is just "not signed in", not a server error', async ({ page }) => {
    const res = await page.request.get('/api/me', { headers: { Cookie: 'fl_session=j%3A%7B%22a%22%3A1%7D' } });
    expect(res.status()).toBe(401);
  });
});
