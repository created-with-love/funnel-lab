import { expect, test, type Browser } from '@playwright/test';
import { createFunnel, publish, signIn } from './helpers';

/** A new visitor (own cookies) who allows analytics and answers the first step of the entry funnel. */
async function visit(browser: Browser, path: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(path);
  await page.getByRole('button', { name: 'Allow' }).click();
  await page.getByRole('button', { name: 'Build muscle' }).click();
  await page.waitForURL(/\/v\/1\/(focus|weight-info)$/);
  const url = new URL(page.url()).pathname;
  await context.close();
  return url;
}

test.describe('A/B tests', () => {
  test('an owner splits matching visitors between two funnels, reads the results, pauses and deletes the test', async ({ page, browser }) => {
    const ws = await signIn(page);
    await createFunnel(page, 'AB entry');
    await publish(page, 1);
    await page.goto(`/admin/${ws}`);
    await createFunnel(page, 'AB challenger');
    await publish(page, 1);

    // List page → new test (A = entry funnel, B = challenger, 50/50) → its page.
    await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'A/B tests' }).click();
    await expect(page.getByText('No tests yet.')).toBeVisible();
    await page.getByLabel('Name').fill('Entry vs challenger');
    await page.getByLabel('Entry funnel (group A)').selectOption({ label: 'AB entry' });
    await page.getByLabel('Challenger (group B)').selectOption({ label: 'AB challenger' });
    await page.getByRole('button', { name: '+ Create test' }).click();
    await expect(page.getByRole('heading', { name: 'Entry vs challenger' })).toBeVisible();

    // Only visitors who came with utm_source=e2e take part.
    await page.getByRole('checkbox', { name: 'UTM tag' }).check();
    await page.getByLabel('UTM value').fill('e2e');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
    await page.getByRole('button', { name: '▶ Start test' }).click();
    await expect(page.getByText('Running', { exact: true })).toBeVisible();
    await expect(page.getByText('Pause the test to edit it')).toBeVisible();

    // Without the tag: not in the test, the entry funnel goes on.
    expect(await visit(browser, `/${ws}/ab-entry`)).toMatch(new RegExp(`^/${ws}/ab-entry/`));
    // With the tag: half go on in the challenger, from its second step. New visitors until both groups showed up.
    const seen = new Set<string>();
    let participants = 0;
    while (seen.size < 2 && participants < 20) {
      const path = await visit(browser, `/${ws}/ab-entry?utm_source=e2e`);
      seen.add(path.startsWith(`/${ws}/ab-challenger/`) ? 'B' : 'A');
      participants++;
    }
    expect([...seen].sort()).toEqual(['A', 'B']);

    await page.reload();
    await expect(page.getByText(`${participants} participants`)).toBeVisible();
    const rows = page.getByRole('table').locator('tbody tr');
    await expect(rows).toHaveCount(2);
    await expect(page.getByText(/Sample size: waiting|Do not call it yet/)).toBeVisible();

    // The list shows it running, and pauses / resumes it in place.
    await page.getByRole('link', { name: '← A/B tests' }).click();
    const row = page.getByTestId('test-Entry vs challenger');
    await expect(row.getByText('Running')).toBeVisible();
    await expect(row.getByText(`${participants}`, { exact: true })).toBeVisible();
    await row.getByRole('button', { name: 'Pause Entry vs challenger' }).click();
    await expect(row.getByText('Paused')).toBeVisible();
    await row.getByRole('button', { name: 'Resume Entry vs challenger' }).click();
    await expect(row.getByText('Running')).toBeVisible();
    await row.getByRole('button', { name: 'Pause Entry vs challenger' }).click();
    await expect(row.getByText('Paused')).toBeVisible();

    // Paused: everything can change (new groups would start it over); then delete.
    await row.getByRole('link', { name: 'Entry vs challenger' }).click();
    await expect(page.getByText('Paused', { exact: true })).toBeVisible();
    await expect(page.getByLabel('Group B share, percent')).toBeEnabled();
    await expect(page.getByLabel('Name')).toBeEnabled();
    page.once('dialog', (d) => void d.accept());
    await page.getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByText('No tests yet.')).toBeVisible();
  });
});
