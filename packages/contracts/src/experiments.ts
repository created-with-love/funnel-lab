import { z } from 'zod';
import { safeString } from './strings';

/**
 * A/B tests between funnels (ADR-005, revised). A test belongs to an entry funnel, where the traffic lands; its
 * group A is that funnel itself. After the entry funnel's first step, a visitor who matches the conditions and falls
 * into the test's traffic share is assigned a group by weight; group B–D visitors continue in their group's funnel
 * from its second step. That is why every funnel of a test must start with the same first step.
 */
export const ExperimentVariant = z.object({
  key: z.string().regex(/^[A-D]$/, 'Groups are named A–D'),
  funnelId: z.uuid(),
  weight: z.number().int().min(1, 'At least 1 %').max(99, 'At most 99 %'),
});
export type ExperimentVariant = z.infer<typeof ExperimentVariant>;

const optionId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);

/** Who may enter the test. All conditions must hold (AND); no conditions means everyone. */
export const ExperimentCondition = z.discriminatedUnion('type', [
  /** A UTM tag of the landing URL, compared without regard to case. */
  z.object({
    type: z.literal('utm'),
    param: z.string().regex(/^utm_[a-z]{1,20}$/, 'A tag like utm_source'),
    value: safeString(100).min(1, 'Enter a value'),
  }),
  /** The visitor's country (ISO 3166-1 alpha-2, from the hosting platform's geo lookup). Unknown country: no match. */
  z.object({ type: z.literal('country'), countries: z.array(z.string().regex(/^[A-Z]{2}$/, 'Two-letter country codes')).min(1).max(50) }),
  /** The answer to the entry funnel's first step contains any of these options. */
  z.object({ type: z.literal('answer'), optionIds: z.array(optionId).min(1).max(12) }),
]);
export type ExperimentCondition = z.infer<typeof ExperimentCondition>;

/**
 * What decides the test: `subscribed` (completed checkouts, trials included), `paid` (charged: plans without a trial,
 * or a trial that turned active) or `revenue` (first payment at the plan's price, per visitor). Chosen before the
 * start: switching to whichever metric looks best afterwards inflates false positives.
 */
export const ExperimentMetric = z.enum(['subscribed', 'paid', 'revenue']);
export type ExperimentMetric = z.infer<typeof ExperimentMetric>;

export const ExperimentSettings = z
  .object({
    name: safeString(80).min(1, 'Enter a name'),
    /** Share of matching visitors who take part, 1–100 %. The rest stay in the entry funnel and are not counted. */
    traffic: z.number().int().min(1).max(100),
    variants: z.array(ExperimentVariant).min(2).max(4),
    conditions: z.array(ExperimentCondition).max(5).default([]),
    /** Planned to detect this relative lift (0.2 = +20 %); sets the sample size shown before anyone may call it. */
    mde: z.number().min(0.01).max(2).default(0.2),
    metric: ExperimentMetric.default('subscribed'),
  })
  .superRefine((e, ctx) => {
    if (e.variants.reduce((s, v) => s + v.weight, 0) !== 100) ctx.addIssue({ code: 'custom', path: ['variants'], message: 'Group shares must add up to 100 %' });
    if (e.variants.some((v, i) => v.key !== 'ABCD'[i])) ctx.addIssue({ code: 'custom', path: ['variants'], message: 'Groups must be A, B, C, D in order' });
    if (new Set(e.variants.map((v) => v.funnelId)).size !== e.variants.length) ctx.addIssue({ code: 'custom', path: ['variants'], message: 'Each group needs its own funnel' });
    const types = e.conditions.map((c) => c.type);
    if (types.filter((t) => t === 'country').length > 1 || types.filter((t) => t === 'answer').length > 1) {
      ctx.addIssue({ code: 'custom', path: ['conditions'], message: 'One country and one answer condition at most' });
    }
  });
/** Create and edit send the whole settings. Group A's funnel is the entry funnel. */
export const CreateExperimentRequest = ExperimentSettings;
export type CreateExperimentRequest = z.infer<typeof CreateExperimentRequest>;
export const UpdateExperimentRequest = ExperimentSettings;
export type UpdateExperimentRequest = z.infer<typeof UpdateExperimentRequest>;

/**
 * draft → running ⇄ paused → ended. New groups or shares after a start begin a new run (back to draft; the earlier
 * run's results are kept). An ended test may send all traffic to its winner (`winner`).
 */
export const ExperimentStatus = z.enum(['draft', 'running', 'paused', 'ended']);
export type ExperimentStatus = z.infer<typeof ExperimentStatus>;

const FunnelRef = z.object({ id: z.uuid(), name: z.string(), slug: z.string(), publishedVersion: z.number().int().nullable() });

export const ExperimentSummary = z.object({
  id: z.uuid(),
  name: z.string(),
  status: ExperimentStatus,
  traffic: z.number().int(),
  variants: z.array(ExperimentVariant.extend({ funnel: FunnelRef.nullable() })),
  conditions: z.array(ExperimentCondition),
  mde: z.number(),
  metric: ExperimentMetric,
  participants: z.number().int(),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  /** Current run, from 1. Participants and results are of this run. */
  run: z.number().int(),
  /** Ended tests: the group (B–D) all traffic goes to after the first step; null: the entry funnel goes on. */
  winner: z.string().nullable(),
  endedAt: z.string().nullable(),
  /** The entry funnel's first step, for answer conditions (from the live version, else the draft). */
  entryStep: z.object({ id: z.string(), title: z.string(), options: z.array(z.object({ id: z.string(), label: z.string() })) }).nullable(),
});
export type ExperimentSummary = z.infer<typeof ExperimentSummary>;

export const VariantResult = z.object({
  key: z.string(),
  weight: z.number(),
  /** Visitors assigned to this group. */
  visitors: z.number().int(),
  checkoutStarts: z.number().int(),
  /** Completed checkouts (subscribed), trials included. */
  purchases: z.number().int(),
  /** Of the purchases, plans with a trial. */
  trials: z.number().int(),
  /** Charged: plans without a trial, or a trial that turned active. */
  paid: z.number().int(),
  /** First payments at the plan's price, in minor units of `Results.currency`; null when plans mix currencies. */
  revenue: z.number().int().nullable(),
  /**
   * Against the control (A), on the test's metric: absolute difference (rate, or minor units per visitor for revenue),
   * its 95 % interval and the p-value. Null for A.
   */
  vsControl: z.object({ diff: z.number(), ci: z.tuple([z.number(), z.number()]), pValue: z.number() }).nullable(),
});

export const Results = z.object({
  variants: z.array(VariantResult),
  /** The revenue's currency; null with no revenue yet or with plans in several currencies. */
  currency: z.string().nullable(),
  /** Sample ratio mismatch check: p < 0.001 means the split is broken and the results cannot be trusted. */
  srmPValue: z.number(),
  /** Visitors each group needs for the planned MDE on the test's metric, from A so far; null until A has a sale. */
  neededPerVariant: z.number().int().nullable(),
});
export type Results = z.infer<typeof Results>;

export const Experiment = ExperimentSummary.extend({
  results: Results,
  /** Earlier runs (newest first), with the settings and results they had. */
  history: z.array(
    z.object({
      run: z.number().int(),
      startedAt: z.string(),
      endedAt: z.string(),
      traffic: z.number().int(),
      variants: z.array(ExperimentVariant.extend({ funnel: FunnelRef.nullable() })),
      results: Results,
    }),
  ),
});
export type Experiment = z.infer<typeof Experiment>;

/** Asked by the entry funnel when its first step is answered. Country comes from the platform, not from the body. */
export const AssignRequest = z.object({
  funnelId: z.uuid(),
  visitorId: z.uuid(),
  answer: z.array(z.string().max(320)).max(12).default([]),
  utm: z.record(z.string().regex(/^utm_[a-z]{1,20}$/), z.string().max(200)).default({}),
  /**
   * False for a visitor who did not allow analytics (visitorId is then a throwaway): never counted in a test, but still
   * sent on to the winner of an ended test that ships it.
   */
  participate: z.boolean().default(true),
});
export type AssignRequest = z.infer<typeof AssignRequest>;
export const Assignment = z.object({
  experiment: z
    .object({
      id: z.uuid(),
      variant: z.string(),
      /** Where a B–D visitor continues: their group's funnel, the step after the shared first step. Null for A. */
      next: z.object({ funnelId: z.uuid(), workspace: z.string(), slug: z.string(), version: z.number().int(), stepId: z.string() }).nullable(),
    })
    .nullable(),
});
export type Assignment = z.infer<typeof Assignment>;

/** End a test. `winner`: "A" keeps the entry funnel; B–D sends everyone to that group's funnel after the first step. */
export const EndExperimentRequest = z.object({ winner: z.string().regex(/^[A-D]$/) });
export type EndExperimentRequest = z.infer<typeof EndExperimentRequest>;

/** One day of the funnel for the trend chart, from the rollup table (not raw events). */
export const DailyStats = z.array(
  z.object({ day: z.string(), visitors: z.number().int(), paywallViews: z.number().int(), purchases: z.number().int() }),
);
export type DailyStats = z.infer<typeof DailyStats>;
