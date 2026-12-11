import { chromium, expect, test, type Browser } from '@playwright/test';
import { WEB_URL } from '../env';

/**
 * Budgets for the public funnel, measured by Lighthouse with its default mobile profile
 * (mid-tier phone, throttled network and CPU). Numbers are printed so CI logs show the trend.
 * LCP uses the Core Web Vitals "good" threshold (2.5 s): Lighthouse simulates a slow 4G phone, where ~2 s is normal.
 *
 * JS budget: React 19 + the Next.js App Router runtime alone are ~135 KB gzip; the funnel's own code is ~3–4 KB.
 * 150 KB catches a heavy dependency slipping into the funnel bundle (e.g. zod or the admin's TanStack Query).
 */
const BUDGET = { performance: 0.95, accessibility: 0.95, bestPractices: 0.95, lcpMs: 2500, cls: 0.01, tbtMs: 150, scriptKb: 150 };
const PAGES = [
  ['entry (first step, ISR)', '/demo/fitness-quiz'],
  ['multi-choice step', '/demo/fitness-quiz/v/1/focus'],
  ['paywall', '/demo/fitness-quiz/v/1/paywall'],
] as const;
const PORT = 9333;

test.describe.configure({ mode: 'serial' });
let browser: Browser;
test.beforeAll(async () => {
  browser = await chromium.launch({ args: [`--remote-debugging-port=${PORT}`] });
});
test.afterAll(async () => {
  await browser.close();
});

for (const [name, path] of PAGES) {
  test(`${name} stays within budget`, async () => {
    await fetch(WEB_URL + path); // fill the page cache first: visitors from ads hit a cached page
    const { default: lighthouse } = await import('lighthouse');
    const result = await lighthouse(WEB_URL + path, {
      port: PORT,
      output: 'json',
      logLevel: 'error',
      onlyCategories: ['performance', 'accessibility', 'best-practices'],
    });
    const lhr = result!.lhr;
    const score = (id: string) => lhr.categories[id]!.score ?? 0;
    const numeric = (id: string) => lhr.audits[id]!.numericValue ?? Infinity;
    const requests = (lhr.audits['network-requests']!.details as { items: { resourceType?: string; transferSize?: number }[] }).items;
    const scriptKb = requests.filter((r) => r.resourceType === 'Script').reduce((n, r) => n + (r.transferSize ?? 0), 0) / 1024;

    const measured = {
      performance: score('performance'),
      accessibility: score('accessibility'),
      bestPractices: score('best-practices'),
      lcpMs: Math.round(numeric('largest-contentful-paint')),
      cls: numeric('cumulative-layout-shift'),
      tbtMs: Math.round(numeric('total-blocking-time')),
      scriptKb: Math.round(scriptKb),
    };
    console.log(`${name}: ${JSON.stringify(measured)}`);

    expect(measured.performance).toBeGreaterThanOrEqual(BUDGET.performance);
    expect(measured.accessibility).toBeGreaterThanOrEqual(BUDGET.accessibility);
    expect(measured.bestPractices).toBeGreaterThanOrEqual(BUDGET.bestPractices);
    expect(measured.lcpMs).toBeLessThanOrEqual(BUDGET.lcpMs);
    expect(measured.cls).toBeLessThanOrEqual(BUDGET.cls);
    expect(measured.tbtMs).toBeLessThanOrEqual(BUDGET.tbtMs);
    expect(measured.scriptKb).toBeLessThanOrEqual(BUDGET.scriptKb);
  });
}

test('the next steps are prefetched while the visitor reads the current one', async () => {
  const page = await browser.newPage();
  const data: string[] = []; // RSC requests that carry a page's data (not just the route tree), repeats included
  page.on('request', (r) => {
    const url = new URL(r.url());
    const isRsc = r.headers()['rsc'] || url.searchParams.has('_rsc');
    if (isRsc && !r.headers()['next-router-segment-prefetch']) data.push(url.pathname);
  });
  await page.goto(`${WEB_URL}/demo/fitness-quiz`);
  // "Lose weight" leads to the info step, everything else to the focus step: both are fetched before any click.
  await expect.poll(() => [...new Set(data)].sort()).toEqual(expect.arrayContaining(['/demo/fitness-quiz/v/1/focus', '/demo/fitness-quiz/v/1/weight-info']));

  // And the click is then served from the prefetched data: no new request for that step.
  const focusRequests = () => data.filter((p) => p === '/demo/fitness-quiz/v/1/focus').length;
  expect(focusRequests()).toBe(1);
  await page.getByRole('button', { name: 'Build muscle' }).click();
  await expect(page.getByRole('heading', { name: 'Which areas do you want to focus on?' })).toBeVisible();
  expect(focusRequests()).toBe(1);
  await page.close();
});
