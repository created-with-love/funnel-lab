import { expect, test } from '@playwright/test';
import { signIn, uniqueEmail } from './helpers';

test.describe('sign-in', () => {
  test('the admin is closed without a session and returns you where you wanted to go', async ({ page }) => {
    await page.goto('/admin/some-workspace');
    await expect(page).toHaveURL(/\/admin\/login\?next=%2Fadmin%2Fsome-workspace/);
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  });

  test('validates the email in the browser before calling the API', async ({ page }) => {
    await page.goto('/admin/login');
    await page.getByLabel('Email').fill('not-an-email');
    await page.getByRole('button', { name: 'Send me a link' }).click();
    await expect(page.locator('.error[role="alert"]')).toHaveText('Enter a valid email');
  });

  test('magic link signs in, creates a personal workspace, and works only once', async ({ page, context }) => {
    const email = uniqueEmail('ann');
    await page.goto('/admin/login');
    await page.getByLabel('Email').fill(email);
    await page.getByRole('button', { name: 'Send me a link' }).click();
    const link = await page.getByRole('link', { name: 'Open the sign-in link' }).getAttribute('href');
    await page.getByRole('link', { name: 'Open the sign-in link' }).click();

    await page.waitForURL(/\/admin\/[a-z0-9-]+$/);
    await expect(page.getByText(email)).toBeVisible();
    await expect(page.getByText(/'s workspace/)).toBeVisible();
    await expect(page.getByText('No funnels yet.')).toBeVisible();

    // Same link again, from a fresh browser: it was already used.
    await context.clearCookies();
    await page.goto(link!);
    await expect(page.locator('.error[role="alert"]')).toContainText('invalid or expired');
    await expect(page.getByRole('link', { name: 'Request a new link' })).toBeVisible();
  });

  test('a malformed link says it is invalid, and ?next= only leads to admin pages', async ({ page }) => {
    await page.goto('/admin/verify?token=garbage');
    await expect(page.locator('.error[role="alert"]')).toHaveText('This sign-in link is invalid or expired.');

    // "/adminfoo" starts with "/admin" but is not an admin page: sign-in lands on the workspace instead.
    await page.goto('/admin/login?next=/adminfoo');
    await page.getByLabel('Email').fill(uniqueEmail('next'));
    await page.getByRole('button', { name: 'Send me a link' }).click();
    await page.getByRole('link', { name: 'Open the sign-in link' }).click();
    await page.waitForURL(/\/admin\/[a-z0-9-]+$/);
    expect(new URL(page.url()).pathname).not.toBe('/adminfoo');
    await expect(page.getByRole('heading', { name: 'Funnels' })).toBeVisible();
  });

  test('a failed sign out says so instead of failing silently', async ({ page }) => {
    await signIn(page);
    await page.route('**/api/auth/logout', (route) => route.abort());
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByText('Could not sign out. Try again.')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Funnels' })).toBeVisible();
  });

  test('sign out ends the session on the server', async ({ page }) => {
    const ws = await signIn(page);
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.waitForURL(/\/admin\/login/);
    const me = await page.request.get('/api/me');
    expect(me.status()).toBe(401);
    await page.goto(`/admin/${ws}`);
    await expect(page).toHaveURL(/\/admin\/login/);
  });
});
