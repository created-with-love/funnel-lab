import { expect, test, type Page } from '@playwright/test';
import { Client } from 'pg';
import { DATABASE_URL } from '../env';

const PAYWALL = '/demo/fitness-quiz/v/1/paywall';

/** Straight to the paywall (a link from an email, say): no email step answered, so the paywall asks for it. */
async function openPaywall(page: Page) {
  await page.goto(PAYWALL);
  await page.getByRole('button', { name: 'No, thanks' }).click();
  await page.getByLabel('Email for your receipt').fill(`buyer-${Date.now()}@example.com`);
}

async function count(sql: string) {
  const db = new Client({ connectionString: DATABASE_URL });
  await db.connect();
  try {
    return Number((await db.query(sql)).rows[0].n);
  } finally {
    await db.end();
  }
}

test.describe('payments', () => {
  test('a declined card returns to the plans with a clear message, and the next card works', async ({ page }) => {
    await openPaywall(page);
    await page.getByRole('radio', { name: /1 week/ }).check();
    await page.getByRole('button', { name: 'Start my plan' }).click();
    await page.getByRole('button', { name: /declined test card/ }).click();

    await expect(page).toHaveURL(/\/paywall\?payment=declined$/);
    await expect(page.getByRole('status').filter({ hasText: 'Your card was declined' })).toBeVisible();
    await expect(page.getByRole('radio', { name: /1 week/ })).toBeChecked(); // the chosen plan is kept

    // A new attempt (new Idempotency-Key): a fresh checkout, not the declined one again.
    await page.getByLabel('Email for your receipt').fill(`buyer-${Date.now()}@example.com`);
    await page.getByRole('button', { name: 'Start my plan' }).click();
    await page.getByRole('button', { name: /Pay with test card/ }).click();
    await expect(page.getByRole('heading', { name: 'Welcome to your plan!' })).toBeVisible(); // the demo quiz's own thank-you copy (version 2)
    await expect(page.getByText(/Your plan is active until/)).toBeVisible(); // weekly: no trial
  });

  test('a double click on the paywall opens one checkout', async ({ page }) => {
    const before = await count('SELECT COUNT(*) AS n FROM "Checkout"');
    await openPaywall(page);
    const button = page.getByRole('button', { name: 'Start my plan' });
    // Two clicks before the first request has answered (the button is not yet disabled for a real fast double click).
    await button.evaluate((b: HTMLButtonElement) => {
      b.click();
      b.click();
    });
    await expect(page.getByText('Test mode · Funnel Lab payment sandbox')).toBeVisible();
    expect(await count('SELECT COUNT(*) AS n FROM "Checkout"')).toBe(before + 1);
  });

  test('coming back to the thank-you page without paying shows no access', async ({ page }) => {
    await openPaywall(page);
    await page.getByRole('button', { name: 'Start my plan' }).click();
    await expect(page.getByText('Test mode · Funnel Lab payment sandbox')).toBeVisible();
    const checkoutId = await (async () => {
      const db = new Client({ connectionString: DATABASE_URL });
      await db.connect();
      try {
        return (await db.query('SELECT id FROM "Checkout" ORDER BY "createdAt" DESC LIMIT 1')).rows[0].id as string;
      } finally {
        await db.end();
      }
    })();
    // The success URL is guessable from the flow; opening it must not grant anything.
    await page.goto(`/demo/fitness-quiz/thanks?checkout=${checkoutId}`);
    await expect(page.getByRole('heading', { name: 'Confirming your payment…' })).toBeVisible();
    await page.waitForTimeout(1500);
    await expect(page.getByRole('heading', { name: 'Welcome to your plan!' })).toHaveCount(0);

    await page.goto('/demo/fitness-quiz/thanks?checkout=00000000-0000-4000-8000-000000000000');
    await expect(page.getByRole('heading', { name: 'We could not find this order' })).toBeVisible();
  });
});
