import { expect, test } from '@playwright/test';
import { createFunnel, publish, signIn } from './helpers';

test.describe('test lifecycle', () => {
  test('variant from a funnel, run, end and ship the winner; blank funnels start small', async ({ page, browser }) => {
    const ws = await signIn(page);
    await createFunnel(page, 'Base quiz');
    await publish(page, 1);

    // "Create A/B variant": a copy opens for editing, with a draft test "Base quiz vs variant".
    await page.getByRole('button', { name: 'Create A/B variant' }).click();
    await expect(page.getByText('/base-quiz-variant-b')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Base quiz vs variant' })).toBeVisible();
    await publish(page, 1);

    await page.getByRole('link', { name: 'Base quiz vs variant' }).click();
    // Decided on revenue per visitor, chosen before the start.
    await page.getByLabel('Primary metric').selectOption('revenue');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await expect(page.getByRole('main').getByRole('status')).toHaveText('Saved');
    await page.getByRole('button', { name: '▶ Start test' }).click();
    await expect(page.getByText(/Compared on revenue per visitor/)).toBeVisible();
    await expect(page.getByText('Running', { exact: true })).toBeVisible();

    // End it and ship the variant: every visitor now continues in the copy after the first step.
    await page.getByRole('button', { name: '■ End test…' }).click();
    await page.getByRole('radio', { name: /Ship Base quiz \(variant B\)/ }).check();
    await page.getByRole('button', { name: 'End test', exact: true }).click();
    await expect(page.getByText('Ended · ships B')).toBeVisible();
    for (let i = 0; i < 3; i++) {
      const context = await browser.newContext();
      const visitor = await context.newPage();
      await visitor.goto(`/${ws}/base-quiz`);
      await visitor.getByRole('button', { name: 'Allow' }).click();
      await visitor.getByRole('button', { name: 'Build muscle' }).click();
      await visitor.waitForURL(new RegExp(`/${ws}/base-quiz-variant-b/v/1/`));
      await context.close();
    }
    await page.getByRole('button', { name: 'Stop shipping' }).click();
    await expect(page.getByText('The entry funnel goes on as before.')).toBeVisible();

    // A blank funnel: question → email → paywall, publishable as it is.
    await page.goto(`/admin/${ws}`);
    await page.getByLabel('New funnel').fill('Meditation');
    await page.getByLabel('Start from').selectOption('blank');
    await page.getByRole('button', { name: 'Create funnel' }).click();
    await page.waitForURL(/\/funnels\/[0-9a-f-]{36}$/);
    await expect(page.getByTestId('json-status')).toHaveText(/Valid: ready to publish/);
    await publish(page, 1);
  });
});
