import { expect, test } from '@playwright/test';
import { signIn, uniqueEmail } from './helpers';

test.describe('sign-in', () => {
  test('the admin is closed without a session and returns you where you wanted to go', async ({ page }) => {
    await page.goto('/admin/some-workspace');
    await expect(page).toHaveURL(/\/admin\/login\?next=%2Fadmin%2Fsome-workspace/);
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  });

  test('Continue with Google goes to Google with state and PKCE; a failed or cancelled return says why', async ({ page }) => {
    await page.route('https://accounts.google.com/**', (route) => route.fulfill({ contentType: 'text/html', body: '<h1>Google stub</h1>' }));
    await page.goto('/admin/login?next=/admin/some-workspace');
    await page.getByRole('button', { name: 'Continue with Google' }).click();
    await expect(page.getByRole('heading', { name: 'Google stub' })).toBeVisible();
    const url = new URL(page.url());
    expect(url.searchParams.get('redirect_uri')).toMatch(/\/api\/auth\/google\/callback$/);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');

    // Google sends the browser back with a state this browser did not start: refused, and the page says so.
    await page.goto('/api/auth/google/callback?code=x&state=forged');
    await expect(page).toHaveURL(/\/admin\/login\?error=google-failed/);
    await expect(page.locator('.error[role="alert"]')).toHaveText('Google sign-in did not finish. Try again.');
    await page.goto('/admin/login?error=google-cancelled');
    await expect(page.locator('.error[role="alert"]')).toContainText('cancelled');
  });

  test('a sleeping server is explained while it wakes up, and the click still goes through', async ({ page }) => {
    // The free host's cold start, shortened: the liveness check answers only after a few seconds.
    await page.route('**/api/healthz', async (route) => {
      await new Promise((r) => setTimeout(r, 3_000));
      await route.continue();
    });
    await page.goto('/admin/login');
    await expect(page.getByRole('status')).toContainText('Waking up the server');
    await expect(page.getByRole('status')).toContainText('free hosting');
    await page.getByRole('button', { name: 'Try the demo without an account' }).click();
    await page.waitForURL(/\/admin\/try-[a-f0-9]+$/);
    await expect(page.getByText('Waking up the server')).toHaveCount(0);
  });

  test('register with email and password: a kept workspace with the samples, then sign out and back in with the password', async ({ page }) => {
    const email = uniqueEmail('reg');
    await page.goto('/admin/login');
    await page.getByRole('link', { name: 'Create one' }).click();
    await expect(page.getByRole('heading', { name: 'Create an account' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Create account' })).toBeEnabled();
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password', { exact: true }).fill('short');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.locator('.error[role="alert"]')).toHaveText('Password: use at least 8 characters');
    await page.getByLabel('Password', { exact: true }).fill('correct horse');
    await page.getByRole('button', { name: 'Create account' }).click();

    await page.waitForURL(/\/admin\/ws-[a-f0-9]+$/);
    await expect(page.getByText(email)).toBeVisible();
    await expect(page.getByText('Fitness quiz — yearly plan first')).toBeVisible();
    await expect(page.getByText('deleted after')).toHaveCount(0); // a real workspace, not a 24-hour sandbox

    // Same address again: one account per email.
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.waitForURL(/\/admin\/login/);
    await page.goto('/admin/register');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password', { exact: true }).fill('another one');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.locator('.error[role="alert"]')).toContainText('already exists');

    await page.getByRole('link', { name: 'Sign in' }).click();
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible(); // not the register page's fields while it leaves
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password', { exact: true }).fill('wrong horse');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.locator('.error[role="alert"]')).toHaveText('Wrong email or password');
    await page.getByRole('button', { name: 'Show password' }).click();
    await expect(page.getByLabel('Password', { exact: true })).toHaveAttribute('type', 'text');
    await page.getByLabel('Password', { exact: true }).fill('correct horse');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.waitForURL(/\/admin\/ws-[a-f0-9]+$/);
    await expect(page.getByText('Fitness quiz — yearly plan first')).toBeVisible();
  });

  test('validates the email in the browser before calling the API', async ({ page }) => {
    await page.goto('/admin/login');
    await page.getByRole('button', { name: 'Email me a sign-in link instead' }).click();
    await page.getByLabel('Email').fill('not-an-email');
    await page.getByRole('button', { name: 'Send me a link' }).click();
    await expect(page.locator('.error[role="alert"]')).toHaveText('Enter a valid email');
  });

  test('magic link signs in, creates a personal workspace, and works only once', async ({ page, context }) => {
    const email = uniqueEmail('ann');
    await page.goto('/admin/login');
    await page.getByRole('button', { name: 'Email me a sign-in link instead' }).click();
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
    await page.getByRole('button', { name: 'Email me a sign-in link instead' }).click();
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
