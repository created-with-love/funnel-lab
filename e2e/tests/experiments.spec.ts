import { expect, test } from '@playwright/test';
import { WEB_URL } from '../env';
import { createFunnel, publish, signIn } from './helpers';

test.describe('A/B tests', () => {
  test('an owner starts a paywall test; a visitor sees their variant and is counted in it', async ({ page, browser }) => {
    const ws = await signIn(page);
    await createFunnel(page, 'AB quiz');
    await publish(page, 1);

    const card = page.locator('.card', { has: page.getByRole('heading', { name: /A\/B tests/ }) });
    await card.getByLabel('Test key').fill('paywall-headline');
    await card.getByLabel('Variant B headline').fill('Thousands started this week. Your turn.');
    await card.getByLabel('Variant B button text').fill('Get my plan');
    await card.getByRole('button', { name: 'Create draft' }).click();
    const row = card.getByTestId('experiment-paywall-headline');
    await row.getByRole('button', { name: 'Start' }).click();
    await expect(row.getByText('running')).toBeVisible();

    // A visitor who allowed analytics reaches the paywall.
    const visitor = await browser.newPage();
    await visitor.goto(`/${ws}/ab-quiz`);
    await visitor.getByRole('button', { name: 'Allow' }).click();
    const assigned = visitor.waitForResponse((r) => r.url().endsWith('/api/public/assign') && r.ok());
    await visitor.goto(`/${ws}/ab-quiz/v/1/paywall`);
    await assigned;
    // The exposure goes out with the next batch, about a second later (a beacon: its body is not visible here).
    const exposureSent = visitor.waitForRequest((r) => r.url().endsWith('/e'));
    const visitorId = (await visitor.context().cookies()).find((c) => c.name === 'fl_vid')!.value;
    const funnelId = page.url().split('/').pop()!;
    const { experiment } = await (await visitor.request.post('/api/public/assign', { data: { funnelId, visitorId }, headers: { Origin: WEB_URL } })).json();

    // The page shows exactly the variant the server assigns to this visitor.
    const [headline, cta] = experiment.variant === 'B' ? ['Thousands started this week. Your turn.', 'Get my plan'] : ['Get your plan and start today', 'Start my plan'];
    await expect(visitor.getByText(headline)).toBeVisible();
    await expect(visitor.getByRole('button', { name: cta })).toBeVisible();
    await exposureSent;
    await visitor.close();

    // The admin counts one exposed visitor, in that arm.
    const results = `/api/workspaces/${ws}/funnels/${funnelId}/experiments`;
    await expect
      .poll(async () => (await (await page.request.get(results)).json())[0].results.variants.find((v: { key: string }) => v.key === experiment.variant).visitors)
      .toBe(1);
    await page.reload();
    await expect(row.locator('tbody tr', { hasText: new RegExp(`^${experiment.variant}`) }).locator('td').nth(1)).toHaveText('1');
    await expect(row.getByText(/Sample size: waiting|Do not call it yet/)).toBeVisible();

    await row.getByRole('button', { name: 'Stop' }).click();
    await expect(row.getByText('stopped')).toBeVisible();
  });
});
