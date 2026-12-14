import { fitnessQuizTemplate, shortFitnessQuizTemplate, type FunnelDraft } from '@funnel-lab/contracts';
import { randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient } from '../generated/prisma/client';

/** Throwaway users of demo sandboxes: never real addresses, so nothing is ever emailed to them. */
export const SANDBOX_EMAIL_DOMAIN = '@sandbox.funnel-lab.dev';
/** A sandbox lives this long, then the hourly cleanup deletes it with everything in it. */
export const SANDBOX_TTL_MS = 24 * 3600_000;
/** Upper bound on sandboxes alive at once: each is a handful of rows, but a script could ask for thousands. */
export const MAX_SANDBOXES = 500;
/** Per IP per day, on top of the per-minute throttle: one client cannot use up the shared cap. */
export const SANDBOXES_PER_IP_PER_DAY = 5;

type Db = PrismaClient | Prisma.TransactionClient;

/**
 * The demo's content: the fitness quiz (two published versions, custom thank-you copy), its short challenger and a
 * running A/B test between them; a "yearly first" variant with an ended test that has sample results (two runs,
 * revenue per visitor); and 30 days of sample traffic in the rollup for the drop-off report. Used by the seed (the
 * shared read-only demo, on every API start) and by every personal sandbox. Idempotent: what exists is kept.
 */
export async function createDemoContent(db: Db, workspaceId: string) {
  const funnel = async (slug: string, name: string, config: FunnelDraft) =>
    (await db.funnel.findUnique({ where: { workspaceId_slug: { workspaceId, slug } } })) ??
    db.funnel.create({
      data: {
        workspaceId,
        name,
        slug,
        draft: config,
        publishedVersion: 1,
        publishedRevision: 0,
        versions: { create: { version: 1, config } },
      },
    });
  const full = await funnel('fitness-quiz', 'Fitness quiz', fitnessQuizTemplate);
  const short = await funnel('fitness-quiz-short', 'Fitness quiz — short', shortFitnessQuizTemplate);
  // Half of the visitors get the short quiz after the first step.
  if ((await db.experiment.count({ where: { funnelId: full.id } })) === 0) {
    await db.experiment.create({
      data: {
        funnelId: full.id,
        name: 'Short quiz vs full quiz',
        status: 'running',
        startedAt: new Date(),
        traffic: 100,
        variants: [
          { key: 'A', funnelId: full.id, weight: 50 },
          { key: 'B', funnelId: short.id, weight: 50 },
        ],
        conditions: [],
        mde: 0.2,
      },
    });
  }
  // After the running test: its "no test on this funnel yet" check must not see the sample one.
  await secondVersion(db, full.id);
  const yearly = await funnel('fitness-quiz-yearly', 'Fitness quiz — yearly plan first', yearlyFirst);
  await sampleEndedTest(db, full.id, yearly.id);
  await sampleTraffic(db, full.id);
}

const DAY_MS = 24 * 3600_000;
/** The address of every sample buyer: tells sample checkouts apart from real ones. */
const SAMPLE_EMAIL = `sample${SANDBOX_EMAIL_DOMAIN}`;

/** Same numbers in every sandbox (mulberry32). */
function rng(seed: number) {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/** The fitness paywall with the yearly plan highlighted instead of the monthly one: the variant of the ended test. */
const yearlyFirst: FunnelDraft = {
  ...fitnessQuizTemplate,
  steps: fitnessQuizTemplate.steps.map((s) => (s.type === 'paywall' ? { ...s, plans: s.plans.map((p) => ({ ...p, highlighted: p.id === 'yearly' })) } : s)),
};

/** Version 2 of the quiz: custom thank-you copy, so the version history and the thank-you editor have something to show. */
async function secondVersion(db: Db, funnelId: string) {
  const v2 = await db.funnelVersion.findUnique({ where: { funnelId_version: { funnelId, version: 2 } } });
  // History in order: v1 well before v2. Also repairs a demo seeded before this rule (v1 dated after v2).
  const v1 = await db.funnelVersion.findUniqueOrThrow({ where: { funnelId_version: { funnelId, version: 1 } } });
  const v2At = v2?.publishedAt.getTime() ?? Date.now() - 20 * DAY_MS;
  if (v1.publishedAt.getTime() >= v2At - DAY_MS) {
    await db.funnelVersion.update({ where: { funnelId_version: { funnelId, version: 1 } }, data: { publishedAt: new Date(v2At - 30 * DAY_MS) } });
  }
  if (v2) return;
  const config: FunnelDraft = {
    ...fitnessQuizTemplate,
    thankYou: {
      title: 'Welcome to your plan!',
      steps: [
        { title: 'Check your inbox', text: 'Your receipt and a sign-in link are on their way.' },
        { title: 'Do day 1 today', text: 'Ten minutes is enough: the first workout is the easiest one.' },
      ],
    },
  };
  const funnel = await db.funnel.findUniqueOrThrow({ where: { id: funnelId } });
  await db.funnelVersion.create({ data: { funnelId, version: 2, config, publishedAt: new Date(v2At) } });
  await db.funnel.update({ where: { id: funnelId }, data: { draft: config, publishedVersion: 2, publishedRevision: funnel.revision } });
}

/**
 * An ended test with sample results, labelled as such: "monthly first" (A) vs "yearly first" (B) on revenue per
 * visitor. Run 1 had a 70/30 split and was replaced by a 50/50 run 2, then the test ended keeping A. Buyers are
 * generated with checkouts and subscriptions like real ones (trial plans convert at about 60 %).
 */
async function sampleEndedTest(db: Db, entryId: string, variantId: string) {
  const name = 'Yearly plan first (sample data)';
  if (await db.experiment.findFirst({ where: { funnelId: entryId, name } })) return;
  const now = Date.now();
  const runs = [
    { run: 1, start: now - 46 * DAY_MS, end: now - 40 * DAY_MS, sizes: { A: 210, B: 90 }, weights: [70, 30] },
    { run: 2, start: now - 40 * DAY_MS, end: now - 12 * DAY_MS, sizes: { A: 640, B: 630 }, weights: [50, 50] },
  ];
  const variants = (weights: number[]) => [
    { key: 'A', funnelId: entryId, weight: weights[0]! },
    { key: 'B', funnelId: variantId, weight: weights[1]! },
  ];
  const experiment = await db.experiment.create({
    data: {
      funnelId: entryId,
      name,
      status: 'ended',
      metric: 'revenue',
      traffic: 100,
      variants: variants([50, 50]),
      conditions: [],
      mde: 0.2,
      run: 2,
      startedAt: new Date(runs[1]!.start),
      endedAt: new Date(runs[1]!.end),
      winner: null,
    },
  });
  await db.experimentRun.create({
    data: { experimentId: experiment.id, run: 1, variants: variants([70, 30]), traffic: 100, conditions: [], startedAt: new Date(runs[0]!.start), endedAt: new Date(runs[0]!.end) },
  });
  // One shared customer for every sample subscription: sandboxes come and go, customers are not per workspace.
  await db.customer.createMany({ data: [{ provider: 'demo', providerRef: 'sample-customer', email: SAMPLE_EMAIL }], skipDuplicates: true });
  const customer = await db.customer.findUniqueOrThrow({ where: { provider_providerRef: { provider: 'demo', providerRef: 'sample-customer' } } });

  const random = rng(42);
  // Plan mix per group: the yearly-first paywall sells more yearly plans, a bit fewer subscriptions overall.
  const mix = { A: { buy: 0.06, plans: [['weekly', 0.3], ['monthly', 0.55], ['yearly', 0.15]] }, B: { buy: 0.055, plans: [['weekly', 0.2], ['monthly', 0.3], ['yearly', 0.5]] } } as const;
  const assignments: Prisma.AssignmentCreateManyInput[] = [];
  const checkouts: Prisma.CheckoutCreateManyInput[] = [];
  const subscriptions: Prisma.SubscriptionCreateManyInput[] = [];
  for (const r of runs) {
    for (const key of ['A', 'B'] as const) {
      for (let i = 0; i < r.sizes[key]; i++) {
        const visitorId = randomUUID();
        const assignedAt = new Date(r.start + random() * (r.end - r.start) * 0.9);
        assignments.push({ experimentId: experiment.id, run: r.run, visitorId, variant: key, assignedAt });
        if (random() >= mix[key].buy) continue;
        let pick = random();
        const planId = mix[key].plans.find(([, share]) => (pick -= share) < 0)?.[0] ?? 'monthly';
        const createdAt = new Date(assignedAt.getTime() + (5 + random() * 30) * 60_000);
        const checkoutId = randomUUID();
        checkouts.push({
          id: checkoutId, funnelId: key === 'A' ? entryId : variantId, version: 1, planId, email: SAMPLE_EMAIL, visitorId,
          provider: 'demo', providerRef: randomUUID(), url: 'https://example.invalid/checkout', status: 'completed', createdAt, completedAt: createdAt,
        });
        const trial = planId !== 'weekly';
        const converted = !trial || random() < 0.6;
        subscriptions.push({
          provider: 'demo', providerRef: randomUUID(), customerId: customer.id, checkoutId, planId,
          status: converted ? (random() < 0.8 ? 'active' : 'canceled') : 'canceled',
          currentPeriodEnd: new Date(now + 20 * DAY_MS), providerUpdatedAt: createdAt,
          firstChargedAt: converted ? new Date(createdAt.getTime() + (trial ? 7 * DAY_MS : 0)) : null,
        });
      }
    }
  }
  await db.assignment.createMany({ data: assignments });
  await db.checkout.createMany({ data: checkouts });
  await db.subscription.createMany({ data: subscriptions });
}

/**
 * Sample visits per step in the rollup for the last 50 days (yesterday back; the sample test ran 46–12 days ago),
 * and about that many checkouts opened and confirmed on those days, so the drop-off report has a shape to show in
 * any preset. Days already counted (real visits) are kept; missing days are topped up on every seed, so the shared
 * demo does not age out of the default ranges.
 */
async function sampleTraffic(db: Db, funnelId: string) {
  const random = rng(7);
  const today = new Date(new Date().toISOString().slice(0, 10)).getTime();
  const rows: Prisma.DailyFunnelStatCreateManyInput[] = [];
  const checkoutDays = new Set(
    (
      await db.checkout.findMany({
        // Sample rows only (their own address): a real checkout that day must not stop the top-up.
        where: { funnelId, provider: 'demo', email: SAMPLE_EMAIL, visitorId: null, createdAt: { gte: new Date(today - 50 * DAY_MS) } },
        select: { createdAt: true },
      })
    ).map((c) => c.createdAt.toISOString().slice(0, 10)),
  );
  const checkouts: Prisma.CheckoutCreateManyInput[] = [];
  for (let d = 1; d <= 50; d++) {
    const day = new Date(today - d * DAY_MS);
    const weekend = [0, 6].includes(day.getUTCDay()) ? 0.75 : 1;
    const goal = Math.round((80 + random() * 40) * weekend);
    const focus = Math.round(goal * (0.86 + random() * 0.05));
    const time = Math.round(focus * (0.8 + random() * 0.06));
    const email = Math.round(time * (0.66 + random() * 0.08));
    const steps = { '*': Math.round(goal * 1.03), goal, 'weight-info': Math.round(goal * 0.38), focus, time, email, paywall: Math.round(email * 0.86) };
    for (const [stepId, views] of Object.entries(steps)) rows.push({ funnelId, day, stepId, views });
    // Checkouts opened by about a fifth of the paywall's visitors, two thirds of them paid (no visitor: not in a test).
    if (checkoutDays.has(day.toISOString().slice(0, 10))) continue;
    const opened = Math.round(steps.paywall * (0.17 + random() * 0.06));
    for (let i = 0; i < opened; i++) {
      const createdAt = new Date(day.getTime() + (8 + random() * 14) * 3600_000);
      checkouts.push({
        id: randomUUID(), funnelId, version: 1, planId: ['weekly', 'monthly', 'yearly'][Math.floor(random() * 3)]!, email: SAMPLE_EMAIL,
        provider: 'demo', providerRef: randomUUID(), url: 'https://example.invalid/checkout',
        ...(random() < 0.66 ? { status: 'completed' as const, completedAt: createdAt } : { status: 'open' as const }),
        createdAt,
      });
    }
  }
  await db.dailyFunnelStat.createMany({ data: rows, skipDuplicates: true });
  await db.checkout.createMany({ data: checkouts });
}
