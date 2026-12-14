import { expect, test } from '@playwright/test';
import { createFunnel, publish, saveDraft, signIn } from './helpers';

test.describe('funnel page extras', () => {
  test('custom thank-you copy reaches the buyer; an old version loads back into the editor; drop-off shows', async ({ page, browser }) => {
    const ws = await signIn(page);
    await createFunnel(page, 'Thanks quiz');
    await publish(page, 1);
    await expect(page.getByRole('heading', { name: 'Drop-off' })).toBeVisible();
    await expect(page.getByText('No visits yet.')).toBeVisible();

    // Custom copy: saved with the draft, live with the next publish.
    await page.getByRole('checkbox', { name: /Custom text/ }).check();
    await page.getByLabel('Thank-you heading').fill('Welcome to the club');
    await page.getByLabel('Thank-you step 1', { exact: true }).fill('Grab your mat');
    await saveDraft(page);
    await publish(page, 2);

    const context = await browser.newContext();
    const buyer = await context.newPage();
    await buyer.goto(`/${ws}/thanks-quiz/v/2/paywall`);
    await buyer.getByRole('button', { name: 'No, thanks' }).click();
    await buyer.getByLabel('Email for your receipt').fill(`buyer-${Date.now()}@example.com`);
    await buyer.getByRole('radio', { name: /1 week/ }).check();
    await buyer.getByRole('button', { name: 'Start my plan' }).click();
    await buyer.getByRole('button', { name: /Pay with test card/ }).click();
    await buyer.waitForURL(/\/thanks\?/);
    // The thank-you page's theme and copy come from the cached live funnel, refreshed by the worker after a publish.
    await expect(async () => {
      await buyer.reload();
      await expect(buyer.getByRole('heading', { name: 'Welcome to the club' })).toBeVisible({ timeout: 3000 });
    }).toPass({ timeout: 20_000 });
    await expect(buyer.getByText('Grab your mat')).toBeVisible();
    await context.close();

    // Version 1 (no custom copy) back into the editor: unsaved until "Save draft".
    await page.getByRole('button', { name: 'Load version 1 into the editor' }).click();
    await expect(page.getByText(/Version 1 loaded into the editor/)).toBeVisible();
    await expect(page.getByRole('checkbox', { name: /Custom text/ })).not.toBeChecked();
    await saveDraft(page);
  });
});
