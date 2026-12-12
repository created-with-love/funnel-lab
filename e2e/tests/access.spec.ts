import { expect, test } from '@playwright/test';
import { WEB_URL } from '../env';
import { createFunnel, signIn, uniqueEmail } from './helpers';

test.describe('access and security', () => {
  test('the read-only demo lets you look but not change anything', async ({ page }) => {
    await page.goto('/admin/login');
    await page.getByRole('button', { name: 'Look around the read-only demo' }).click();
    await page.waitForURL('**/admin/demo');
    await expect(page.getByText('read-only demo')).toBeVisible();
    await expect(page.getByLabel('New funnel')).toHaveCount(0);

    await page.getByRole('link', { name: /\/fitness-quiz ·/ }).click();
    await expect(page.getByText('You can look around, but this workspace is read-only for you.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Publish' })).toBeDisabled();
    await expect(page.getByLabel('Config (JSON)')).toHaveAttribute('readonly', '');

    // Even a hand-made request is refused by the API.
    const res = await page.request.post('/api/workspaces/demo/funnels', {
      data: { name: 'Hack', slug: 'hack' },
      headers: { Origin: new URL(page.url()).origin },
    });
    expect(res.status()).toBe(403);

    // The demo's A/B test is visible with its settings, but nothing can be started, saved or deleted.
    await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'A/B tests' }).click();
    await page.getByRole('link', { name: 'Short quiz vs full quiz' }).click();
    await expect(page.getByRole('heading', { name: 'Results' })).toBeVisible();
    await expect(page.getByLabel('Name')).toBeDisabled();
    // The controls are shown but switched off; the banner offers an editable copy instead.
    for (const button of await page.getByRole('main').getByRole('button', { name: /Start|Resume|Pause|Delete|Save/ }).all()) await expect(button).toBeDisabled();
    await expect(page.getByRole('main').getByRole('button', { name: /Resume|Pause/ })).toBeVisible(); // global setup pauses it
    await expect(page.getByRole('button', { name: 'Make my editable copy' })).toBeVisible();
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
