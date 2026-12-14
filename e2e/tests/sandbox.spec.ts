import { expect, test } from '@playwright/test';
import { config, showConfig } from './helpers';

test.describe('demo sandbox', () => {
  test('a visitor gets their own demo: start and pause tests, edit a funnel field by field or as JSON', async ({ page }) => {
    await page.goto('/admin/login');
    await page.getByRole('button', { name: 'Try the demo: your own workspace' }).click();
    await page.waitForURL(/\/admin\/try-[0-9a-f]+$/);
    await expect(page.getByText('demo sandbox')).toBeVisible();

    // A/B tests: the one button flips between pause and resume.
    await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'A/B tests' }).click();
    await expect(page.getByLabel('New A/B test')).toBeVisible();
    await page.getByRole('button', { name: 'Pause Short quiz vs full quiz' }).click();
    await page.getByRole('button', { name: 'Resume Short quiz vs full quiz' }).click();
    await expect(page.getByRole('button', { name: 'Pause Short quiz vs full quiz' })).toBeVisible();

    // Its settings can be edited once it is paused.
    await page.getByRole('button', { name: 'Pause Short quiz vs full quiz' }).click();
    await page.getByRole('link', { name: 'Short quiz vs full quiz' }).click();
    await expect(page.getByLabel('Name')).toBeEnabled();

    // The funnel page: views and the tests it is in, then the editor.
    await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'Funnels' }).click();
    await page.getByRole('link', { name: /\/fitness-quiz ·/ }).click();
    await expect(page.getByRole('heading', { name: 'A/B tests' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Short quiz vs full quiz' })).toBeVisible();

    // A field edited in the form lands in the JSON.
    await page.getByLabel('Title').fill('What brings you here?');
    await showConfig(page); // closed by default: the form is enough for most edits
    expect(JSON.parse(await config(page).inputValue()).steps[0].title).toBe('What brings you here?');
    await expect(page.getByTestId('json-status')).toHaveText(/Valid/);

    // Broken JSON is flagged and the form waits until it is fixed.
    const good = await config(page).inputValue();
    await config(page).fill(good.replace('"steps": [', '"steps": [,'));
    await expect(page.getByTestId('json-status')).toHaveText(/Not valid JSON/);
    await expect(page.getByText('Fix the JSON to edit it field by field here.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save draft' })).toBeDisabled();
    await config(page).fill(good);
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(page.getByRole('main').getByRole('status')).toHaveText('Saved');
  });

  test('the /admin/demo link opens your own copy on the same section; new groups start a test over', async ({ page }) => {
    await page.goto('/admin/demo/experiments');
    await page.waitForURL(/\/admin\/try-[0-9a-f]+\/experiments$/);
    // The same link again lands in the copy you already have.
    const copy = new URL(page.url()).pathname;
    await page.goto('/admin/demo/experiments');
    await page.waitForURL(`**${copy}`);
    await page.request.post('/api/auth/demo', { headers: { Origin: new URL(page.url()).origin } }); // a shared-demo session
    await page.goto('/admin/demo');
    await page.waitForURL(/\/admin\/try-[0-9a-f]+$/); // that session had no copy yet: a new one
    await page.goto(`${new URL(page.url()).pathname}/experiments`);

    await page.getByRole('button', { name: 'Pause Short quiz vs full quiz' }).click();
    await page.getByRole('link', { name: 'Short quiz vs full quiz' }).click();
    await page.getByLabel('Group A share, percent').fill('70');
    await page.getByLabel('Group B share, percent').fill('30');
    page.once('dialog', (d) => void d.accept());
    await page.getByRole('button', { name: 'Save settings' }).click();
    await expect(page.getByText('Draft', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start test' })).toBeEnabled();
  });

  // One sandbox for both checks: sandboxes are limited to 5 per IP per day, in tests too.
  test('a visitor keeps their A/B group when the API cannot answer; a first-step change the test would refuse is flagged before publishing', async ({ page, browser }) => {
    await page.goto('/admin/login');
    await page.getByRole('button', { name: 'Try the demo: your own workspace' }).click();
    await page.waitForURL(/\/admin\/try-[0-9a-f]+$/);
    const ws = new URL(page.url()).pathname.split('/')[2]!;

    // New visitors until one lands in group B (the short quiz, 50 %).
    let sticky = false;
    for (let attempt = 0; attempt < 20 && !sticky; attempt++) {
      const context = await browser.newContext();
      const visitor = await context.newPage();
      await visitor.goto(`/${ws}/fitness-quiz`);
      await visitor.getByRole('button', { name: 'Allow' }).click();
      await visitor.getByRole('button', { name: 'Build muscle' }).click();
      await visitor.waitForURL(/\/v\/\d+\/(focus|email)$/); // A: the quiz (live v2); B: the short one (v1)
      if (visitor.url().includes('/fitness-quiz-short/')) {
        // Next visit: the API does not answer (cold start, 429). The browser remembers the group instead of falling back to A.
        await context.route('**/api/public/experiments/**', (route) => route.fulfill({ status: 503, body: '{}' }));
        await visitor.goto(`/${ws}/fitness-quiz`);
        await visitor.getByRole('button', { name: 'Build muscle' }).click();
        await visitor.waitForURL(new RegExp(`/${ws}/fitness-quiz-short/v/1/email$`));
        sticky = true;
      }
      await context.close();
    }
    expect(sticky).toBe(true);

    await page.getByRole('link', { name: /\/fitness-quiz ·/ }).click();
    await expect(page.getByRole('link', { name: 'Short quiz vs full quiz' })).toBeVisible();

    // A typo fix in question 1 and an answer label: publishes while the test runs.
    await page.getByLabel('Title').fill('What is your main goal right now?');
    await page.getByLabel('Answer 1', { exact: true }).fill('Lose some weight');
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(page.getByRole('main').getByRole('status')).toHaveText('Saved');
    await expect(page.getByText(/Publishing is blocked/)).toHaveCount(0);
    await page.getByRole('button', { name: 'Publish' }).click();
    await expect(page.getByRole('main').getByRole('status')).toHaveText('Published version 3');

    // Removing an answer changes what the split depends on: warned right away, and Publish stays off.
    await page.getByLabel('Remove answer 3').click();
    await expect(page.getByText(/Publishing is blocked while the test Short quiz vs full quiz uses this funnel/)).toBeVisible();
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(page.getByRole('main').getByRole('status')).toHaveText('Saved');
    await expect(page.getByRole('button', { name: 'Publish' })).toBeDisabled();
    await expect(page.getByRole('alert').getByRole('link', { name: 'Short quiz vs full quiz' })).toBeVisible();
  });
});
