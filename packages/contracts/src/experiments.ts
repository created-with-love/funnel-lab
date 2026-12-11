import { z } from 'zod';
import { safeString } from './strings';

/**
 * A/B tests of the paywall copy (ADR-005). Each variant replaces some of the paywall's named copy blocks
 * (`headline`, `cta`, …); the first variant is the control. Weights are fixed once the test starts.
 */
export const ExperimentVariant = z.object({
  key: z.string().regex(/^[A-D]$/, 'Variants are named A–D'),
  weight: z.number().int().min(1).max(99),
  copy: z.record(z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/), safeString(300)).default({}),
});
export type ExperimentVariant = z.infer<typeof ExperimentVariant>;

export const CreateExperimentRequest = z
  .object({
    key: z.string().regex(/^[a-z0-9][a-z0-9-]{1,39}$/, 'Lowercase letters, digits and dashes'),
    variants: z.array(ExperimentVariant).min(2).max(4),
    /** Planned to detect this relative lift (0.2 = +20 %); sets the sample size shown before anyone may call it. */
    mde: z.number().min(0.01).max(2).default(0.2),
  })
  .superRefine((e, ctx) => {
    if (e.variants.reduce((s, v) => s + v.weight, 0) !== 100) ctx.addIssue({ code: 'custom', path: ['variants'], message: 'Weights must add up to 100' });
    if (e.variants.some((v, i) => v.key !== 'ABCD'[i])) ctx.addIssue({ code: 'custom', path: ['variants'], message: 'Variants must be A, B, C, D in order' });
  });
export type CreateExperimentRequest = z.infer<typeof CreateExperimentRequest>;

export const ExperimentStatus = z.enum(['draft', 'running', 'stopped']);
export type ExperimentStatus = z.infer<typeof ExperimentStatus>;

export const VariantResult = z.object({
  key: z.string(),
  weight: z.number(),
  /** Visitors who saw this variant (exposure on the paywall), not everyone who entered the funnel. */
  visitors: z.number().int(),
  checkoutStarts: z.number().int(),
  purchases: z.number().int(),
  /** Against the control (A): absolute difference in purchase rate, its 95 % interval and the p-value. Null for A. */
  vsControl: z.object({ diff: z.number(), ci: z.tuple([z.number(), z.number()]), pValue: z.number() }).nullable(),
});

export const Experiment = z.object({
  id: z.uuid(),
  key: z.string(),
  status: ExperimentStatus,
  variants: z.array(ExperimentVariant),
  mde: z.number(),
  startedAt: z.string().nullable(),
  stoppedAt: z.string().nullable(),
  results: z.object({
    variants: z.array(VariantResult),
    /** Sample ratio mismatch check: p < 0.001 means the split is broken and the results cannot be trusted. */
    srmPValue: z.number(),
    /** Visitors each variant needs for the planned MDE, estimated from the control's rate so far (it moves while A's
     *  rate settles); null until A has a sale. */
    neededPerVariant: z.number().int().nullable(),
  }),
});
export type Experiment = z.infer<typeof Experiment>;

/** What the paywall asks: which variant of the running test is this visitor in? */
export const AssignRequest = z.object({ funnelId: z.uuid(), visitorId: z.uuid() });
export type AssignRequest = z.infer<typeof AssignRequest>;
export const Assignment = z.object({
  experiment: z.object({ id: z.uuid(), variant: z.string(), copy: z.record(z.string(), z.string()) }).nullable(),
});
export type Assignment = z.infer<typeof Assignment>;

/** One day of the funnel for the trend chart, from the rollup table (not raw events). */
export const DailyStats = z.array(
  z.object({ day: z.string(), visitors: z.number().int(), paywallViews: z.number().int(), purchases: z.number().int() }),
);
export type DailyStats = z.infer<typeof DailyStats>;
