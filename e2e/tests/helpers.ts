import { expect, type Page } from '@playwright/test';

let counter = 0;
/** Unique per test: per-email rate limits and workspaces never leak between tests. */
export const uniqueEmail = (prefix = 'user') => `${prefix}-${Date.now()}-${++counter}@example.com`;

/** Signs in through the real UI: login form → dev sign-in link → workspace page. Returns the workspace slug. */
export async function signIn(page: Page, email = uniqueEmail()): Promise<string> {
  await page.goto('/admin/login');
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Send me a link' }).click();
  await expect(page.getByText(`We sent a sign-in link to ${email}`)).toBeVisible();
  await page.getByRole('link', { name: 'Open the sign-in link' }).click();
  await page.waitForURL(/\/admin\/[a-z0-9-]+$/);
  await expect(page.getByRole('heading', { name: 'Funnels' })).toBeVisible();
  return new URL(page.url()).pathname.split('/')[2]!;
}

/** Creates a funnel from the template and waits for the editor. Returns its id. */
export async function createFunnel(page: Page, name: string): Promise<string> {
  await page.getByLabel('New funnel').fill(name);
  await page.getByRole('button', { name: 'Create from template' }).click();
  await page.waitForURL(/\/funnels\/[0-9a-f-]{36}$/);
  await expect(page.getByLabel('Config (JSON)')).toBeVisible();
  return page.url().split('/').pop()!;
}

export const config = (page: Page) => page.getByLabel('Config (JSON)');

/** Reads the editor JSON, applies a change, writes it back. */
export async function editConfig(page: Page, change: (draft: any) => void) {
  const draft = JSON.parse(await config(page).inputValue());
  change(draft);
  await config(page).fill(JSON.stringify(draft, null, 2));
}

export async function saveDraft(page: Page) {
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByRole('main').getByRole('status')).toHaveText('Saved');
}

export async function publish(page: Page, version: number) {
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByRole('main').getByRole('status')).toHaveText(`Published version ${version}`);
  await expect(page.getByText(`v${version} live`)).toBeVisible();
}
