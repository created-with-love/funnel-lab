import { expect, test } from '@playwright/test';
import { config, createFunnel, editConfig, signIn } from './helpers';

const draft = async (page: import('@playwright/test').Page) => JSON.parse(await config(page).inputValue());

test.describe('funnel editor', () => {
  test('number fields can be cleared and retyped (no "6.99 → 79" appending)', async ({ page }) => {
    await signIn(page);
    await createFunnel(page, 'Numbers');
    await page.getByRole('button', { name: /Your personal plan is ready/ }).click();

    const price = page.getByLabel('Plan 1 price');
    await expect(price).toHaveValue('6.99');
    await price.fill('');
    await expect(price).toHaveValue(''); // stays empty while editing instead of snapping back
    await price.pressSequentially('7.99');
    expect((await draft(page)).steps[5].plans[0].priceCents).toBe(799);

    const trial = page.getByLabel('Plan 1 free trial days');
    await trial.fill('');
    await trial.pressSequentially('3');
    expect((await draft(page)).steps[5].plans[0].trialDays).toBe(3);
    // Left empty: the last number stays committed and comes back on blur.
    await trial.fill('');
    await trial.blur();
    await expect(trial).toHaveValue('3');
  });

  test('leaving with unsaved changes asks first', async ({ page }) => {
    await signIn(page);
    await createFunnel(page, 'Unsaved');
    await page.getByLabel('Name').fill('Unsaved, renamed');

    page.once('dialog', (d) => {
      expect(d.message()).toContain('unsaved changes');
      void d.dismiss();
    });
    await page.getByRole('link', { name: '← Funnels' }).click();
    await expect(page.getByLabel('Name')).toHaveValue('Unsaved, renamed'); // still here, edits intact

    page.once('dialog', (d) => void d.accept());
    await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'A/B tests' }).click();
    await page.waitForURL(/\/experiments$/);
  });

  test('long step titles do not push the fields under the preview, nor off a phone screen', async ({ page }) => {
    await signIn(page);
    await createFunnel(page, 'Long titles');
    const long = 'A very long step title that goes on and on, the way marketers sometimes write them, to the full limit allowed!!'.padEnd(120, '!');
    await editConfig(page, (d) => (d.steps[1].title = long));
    await page.getByRole('button', { name: /What is your main goal/ }).click();

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.screenshot({ path: test.info().outputPath('editor-1440.png'), fullPage: true });
    const fields = (await page.getByRole('heading', { name: 'Fields' }).locator('..').boundingBox())!;
    const preview = (await page.getByRole('heading', { name: /^Preview/ }).locator('..').boundingBox())!;
    expect(fields.x + fields.width).toBeLessThanOrEqual(preview.x);
    // The controls at the right edge of the fields are clickable, not covered by the preview.
    await page.getByLabel('Remove answer 3').click({ trial: true });
    await page.getByLabel('Answer 3 leads to').click({ trial: true });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: test.info().outputPath('editor-390.png'), fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });

  test('a mangled id in the URL shows "not found" with a way back', async ({ page }) => {
    const ws = await signIn(page);
    await page.goto(`/admin/${ws}/funnels/not-a-real-id`);
    await expect(page.getByText('Not found: this funnel does not exist')).toBeVisible();
    await expect(page.getByRole('link', { name: '← Funnels' })).toBeVisible();
    await page.goto(`/admin/${ws}/experiments/not-a-real-id`);
    await expect(page.getByText('Not found: this test does not exist.')).toBeVisible();
    await expect(page.getByText(/uuid is expected/)).toHaveCount(0);
  });
});
