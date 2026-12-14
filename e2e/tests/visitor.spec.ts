import { expect, test, type APIRequestContext, type Page, type Request } from '@playwright/test';
import { Client } from 'pg';
import { DATABASE_URL, WEB_URL } from '../env';
import { config, createFunnel, editConfig, publish, saveDraft, signIn } from './helpers';

const DEMO = '/demo/fitness-quiz';

/** Stats of the demo funnel, read as the read-only demo viewer (the same numbers the admin shows). */
async function demoStats(request: APIRequestContext) {
  await request.post('/api/auth/demo', { headers: { Origin: WEB_URL } });
  const funnels = await (await request.get('/api/workspaces/demo/funnels')).json();
  const id = funnels.find((f: { slug: string }) => f.slug === 'fitness-quiz').id as string;
  return (await (await request.get(`/api/workspaces/demo/funnels/${id}/stats`)).json()) as {
    visitors: number;
    checkoutStarts: number;
    purchases: number;
    steps: { stepId: string; views: number; completes: number }[];
  };
}

const beacons = (page: Page) => {
  const sent: Request[] = [];
  page.on('request', (r) => r.url().endsWith('/e') && r.method() === 'POST' && sent.push(r));
  return sent;
};

test.describe('public funnel', () => {
  test('a visitor goes from the ad to the paywall, and the admin sees them', async ({ page, browser }) => {
    const admin = await browser.newContext({ baseURL: WEB_URL });
    const before = await demoStats(admin.request);

    await page.goto(`${DEMO}?utm_source=e2e&utm_campaign=week2`);
    await page.getByRole('button', { name: 'Allow' }).click();
    await expect(page.getByRole('region', { name: 'Analytics consent' })).toHaveCount(0);

    // Branching: "Lose weight" leads to an extra info step.
    await expect(page.getByRole('heading', { name: 'What is your main goal?' })).toBeVisible();
    await page.getByRole('button', { name: 'Lose weight' }).click();
    await expect(page).toHaveURL(/\/demo\/fitness-quiz\/v\/\d+\/weight-info$/);
    await page.getByRole('button', { name: 'Continue' }).click();

    // Multi choice with a maximum of 3.
    await expect(page.getByRole('heading', { name: 'Which areas do you want to focus on?' })).toBeVisible();
    const continueButton = page.getByRole('button', { name: 'Continue' });
    await expect(continueButton).toBeDisabled();
    for (const area of ['Arms', 'Core', 'Legs']) await page.getByLabel(area).check();
    await expect(page.getByLabel('Back', { exact: true })).toBeDisabled();
    await continueButton.click();

    await page.getByRole('button', { name: '20–30 minutes' }).click();

    // The email step does not accept an invalid address.
    const email = page.getByLabel('Email');
    await email.fill('not-an-email');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page).toHaveURL(/\/email$/);
    await email.fill('visitor@example.com');
    await page.getByRole('button', { name: 'Continue' }).click();

    // The paywall repeats the answers and pre-selects the highlighted plan.
    await expect(page.getByRole('heading', { name: 'Your personal plan is ready' })).toBeVisible();
    await expect(page.getByText('Lose weight · Arms · Core · Legs · 20–30 minutes')).toBeVisible();
    await expect(page.getByRole('radio', { name: /1 month/ })).toBeChecked();
    await page.getByRole('radio', { name: /12 months/ }).check();
    await page.getByRole('button', { name: 'Start my plan' }).click();

    // The provider's checkout page, then back to the funnel once the webhook confirmed the payment.
    await expect(page.getByRole('heading', { name: '12 months' })).toBeVisible();
    await expect(page.getByText('Receipt to visitor@example.com')).toBeVisible();
    await page.getByRole('button', { name: /Pay with test card/ }).click();
    await expect(page).toHaveURL(/\/demo\/fitness-quiz\/thanks\?checkout=/);
    await expect(page.getByRole('heading', { name: 'Welcome to your plan!' })).toBeVisible(); // the demo quiz's own thank-you copy (version 2)
    await expect(page.getByText(/Your free trial is active until/)).toBeVisible();

    // Events arrive in batches; the admin's numbers move by exactly one visitor and one purchase.
    await expect
      .poll(async () => {
        const after = await demoStats(admin.request);
        return {
          visitors: after.visitors - before.visitors,
          checkout: after.checkoutStarts - before.checkoutStarts,
          paid: after.purchases - before.purchases,
        };
      })
      .toEqual({ visitors: 1, checkout: 1, paid: 1 });
    const after = await demoStats(admin.request);
    const views = (s: typeof after, id: string) => s.steps.find((x) => x.stepId === id)!.views;
    expect(views(after, 'weight-info') - views(before, 'weight-info')).toBe(1);
    expect(views(after, 'paywall') - views(before, 'paywall')).toBe(1);
    await admin.close();
  });

  test('declining analytics sends nothing and sets no visitor cookie', async ({ page, context }) => {
    const sent = beacons(page);
    await page.goto(DEMO);
    await page.getByRole('button', { name: 'No, thanks' }).click();
    await page.getByRole('button', { name: 'Build muscle' }).click();
    await page.getByLabel('Core').check();
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByRole('heading', { name: 'How much time can you spend per workout?' })).toBeVisible();
    await page.waitForTimeout(1500); // longer than the batching delay
    expect(sent).toHaveLength(0);
    expect((await context.cookies()).find((c) => c.name === 'fl_vid')).toBeUndefined();

    // The choice is remembered: no banner on the next visit.
    await page.goto(DEMO);
    await expect(page.getByRole('heading', { name: 'What is your main goal?' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Analytics consent' })).toHaveCount(0);

    // ...and can be changed at any time.
    await page.getByRole('button', { name: 'Analytics: off · change' }).click();
    await expect(page.getByRole('region', { name: 'Analytics consent' })).toBeVisible();
  });

  test('events collected before the choice are sent once the visitor allows', async ({ page, context }) => {
    const sent = beacons(page);
    await page.goto(DEMO);
    await page.getByRole('button', { name: 'Feel more energetic' }).click();
    await expect(page.getByRole('heading', { name: 'Which areas do you want to focus on?' })).toBeVisible();
    expect(sent).toHaveLength(0);

    await page.getByRole('button', { name: 'Allow' }).click();
    await expect.poll(() => sent.length).toBeGreaterThan(0);
    // Beacon bodies are not exposed to Playwright, so read what the API stored for this visitor.
    const vid = (await context.cookies()).find((c) => c.name === 'fl_vid')?.value;
    expect(vid).toBeTruthy();
    const db = new Client({ connectionString: DATABASE_URL });
    await db.connect();
    try {
      await expect
        .poll(async () => (await db.query('SELECT name, "stepId" FROM "Event" WHERE "visitorId" = $1 ORDER BY "occurredAt"', [vid])).rows.map((r) => `${r.name}:${r.stepId}`))
        .toEqual(['step_view:goal', 'step_complete:goal', 'step_view:focus']);
    } finally {
      await db.end();
    }
  });

  test('a visitor finishes on the version they started, new visitors get the new one', async ({ page, browser }) => {
    const ws = await signIn(page);
    await createFunnel(page, 'Pinned');
    await publish(page, 1);
    await expect(page.getByRole('link', { name: 'Open live funnel ↗' })).toHaveAttribute('href', `/${ws}/pinned`);
    await expect(page.getByText('No visits yet.')).toBeVisible();

    const visitorContext = await browser.newContext({ baseURL: WEB_URL });
    const visitor = await visitorContext.newPage();
    await visitor.goto(`/${ws}/pinned`);
    await visitor.getByRole('button', { name: 'No, thanks' }).click();
    await visitor.getByRole('button', { name: 'Build muscle' }).click();
    await expect(visitor).toHaveURL(new RegExp(`/${ws}/pinned/v/1/focus$`));

    await editConfig(page, (d) => (d.steps.find((s: { id: string }) => s.id === 'time').title = 'Version two: how much time?'));
    await saveDraft(page);
    await publish(page, 2);

    await visitor.getByLabel('Arms').check();
    await visitor.getByRole('button', { name: 'Continue' }).click();
    await expect(visitor.getByRole('heading', { name: 'How much time can you spend per workout?' })).toBeVisible();

    // The entry page is refreshed by the worker (outbox → revalidateTag), so it switches a moment after publishing.
    const newcomer = await visitorContext.newPage();
    await expect(async () => {
      await newcomer.goto(`/${ws}/pinned`);
      await newcomer.getByRole('button', { name: 'Build muscle' }).click();
      await expect(newcomer).toHaveURL(new RegExp(`/${ws}/pinned/v/2/focus$`), { timeout: 2000 });
    }).toPass({ timeout: 15_000 });
    await visitorContext.close();
    await expect(config(page)).toBeVisible();
  });

  test('unknown or unpublished funnels are a friendly 404, and pages carry a CSP', async ({ page }) => {
    const res = await page.goto('/demo/no-such-funnel');
    expect(res?.status()).toBe(404);
    await expect(page.getByRole('heading', { name: 'This quiz is not available' })).toBeVisible();
    expect((await page.goto('/demo/fitness-quiz/v/999/goal'))?.status()).toBe(404);
    expect((await page.goto('/demo/fitness-quiz/v/1/no-step'))?.status()).toBe(404);

    const ok = await page.goto(DEMO);
    const csp = ok?.headers()['content-security-policy'] ?? '';
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("connect-src 'self'");
  });
});
