import { z } from 'zod';
import { safeString } from './strings';

/**
 * Funnel config: the single source of truth for what a funnel looks like.
 *
 * Two levels of strictness:
 * - `FunnelDraft` checks only the shape. Drafts are saved while the author is still editing,
 *   so a half-finished graph (orphan step, missing paywall) must still be storable.
 * - `FunnelConfig` adds graph rules (see `validateFunnelGraph`). Only configs that pass it can be published.
 */

const id = z
  .string()
  .min(1)
  .max(40)
  .regex(/^[a-z0-9][a-z0-9-]*$/, 'Use lowercase letters, digits and dashes');

export const Option = z.object({
  id,
  label: safeString(80).min(1),
});
export type Option = z.infer<typeof Option>;

export const Plan = z.object({
  id,
  title: safeString(60).min(1),
  /** Price in minor units (cents) to avoid floating point money. Capped well below 2^53 and any real price. */
  priceCents: z.number().int().positive().max(100_000_00),
  currency: z.enum(['USD', 'EUR']),
  interval: z.enum(['week', 'month', 'year']),
  trialDays: z.number().int().min(0).max(30).default(0),
  highlighted: z.boolean().default(false),
});
export type Plan = z.infer<typeof Plan>;

const base = { id, title: safeString(120).min(1) };

export const SingleChoiceStep = z.object({ ...base, type: z.literal('single'), options: z.array(Option).min(2).max(8) });
export const MultiChoiceStep = z.object({
  ...base,
  type: z.literal('multi'),
  options: z.array(Option).min(2).max(12),
  max: z.number().int().min(1).max(12).optional(),
});
export const InfoStep = z.object({
  ...base,
  type: z.literal('info'),
  body: safeString(600),
  /** https only: `javascript:` or `data:` URLs must never reach the funnel renderer. */
  image: z.url({ protocol: /^https$/ }).max(2048).optional(),
});
export const EmailStep = z.object({ ...base, type: z.literal('email'), consentText: safeString(300).optional() });
export const PaywallStep = z.object({
  ...base,
  type: z.literal('paywall'),
  plans: z.array(Plan).min(1).max(4),
  /** Named copy blocks (headline, cta, …): the paywall's text, separate from the graph. */
  copy: z.record(id, safeString(300)).default({}),
});

export const Step = z.discriminatedUnion('type', [SingleChoiceStep, MultiChoiceStep, InfoStep, EmailStep, PaywallStep]);
export type Step = z.infer<typeof Step>;
export type StepType = Step['type'];

/** Edge of the funnel graph. Without `when` it is the default edge of `from`. */
export const Route = z.object({
  from: id,
  to: id,
  when: z.object({ optionId: id }).optional(),
});
export type Route = z.infer<typeof Route>;

export const Theme = z.object({
  primary: z.string().regex(/^#[0-9a-f]{6}$/i, 'Hex colour like #4f46e5'),
  radius: z.number().int().min(0).max(24).default(12),
});

/**
 * The page after a confirmed payment. Optional: without it the page shows the default copy (`DEFAULT_THANK_YOU`).
 * Plain text only, like every visitor-facing string.
 */
const visible = (max: number) => safeString(max).regex(/\S/, 'Enter some text');
export const ThankYou = z.object({
  title: visible(80),
  steps: z.array(z.object({ title: visible(60), text: safeString(200) })).min(1).max(3),
});
export type ThankYou = z.infer<typeof ThankYou>;
export const DEFAULT_THANK_YOU: ThankYou = {
  title: "You're in!",
  steps: [
    { title: 'Check your inbox', text: 'Your receipt and a sign-in link are on their way to the email you used at checkout.' },
    { title: 'Open the app', text: 'Install it on iOS or Android and sign in with the same email: no password needed.' },
    { title: 'Start day 1 of your plan', text: 'It is built from your quiz answers. Ten minutes a day is enough.' },
  ],
};

export const FunnelDraft = z.object({
  theme: Theme,
  thankYou: ThankYou.optional(),
  steps: z.array(Step).min(1).max(40),
  routes: z.array(Route).max(200),
});
export type FunnelDraft = z.infer<typeof FunnelDraft>;

export interface GraphIssue {
  /** Path inside the config, e.g. ["routes", 3, "to"]. */
  path: (string | number)[];
  message: string;
}

/**
 * Graph rules for publishing:
 * 1. step ids are unique, routes point to existing steps and options;
 * 2. every non-paywall step has a default (unconditional) next step;
 * 3. exactly one paywall, and it is terminal;
 * 4. every step is reachable from the first one (no orphans);
 * 5. no cycles (a user can always reach the paywall).
 */
export function validateFunnelGraph(config: FunnelDraft): GraphIssue[] {
  const issues: GraphIssue[] = [];
  const byId = new Map<string, Step>();

  config.steps.forEach((step, i) => {
    if (byId.has(step.id)) issues.push({ path: ['steps', i, 'id'], message: `Duplicate step id "${step.id}"` });
    byId.set(step.id, step);
    // Answers, analytics and checkout key on option and plan ids: two with one id cannot be told apart.
    const ids = step.type === 'single' || step.type === 'multi' ? step.options.map((o) => o.id) : step.type === 'paywall' ? step.plans.map((p) => p.id) : [];
    const dup = ids.find((id, j) => ids.indexOf(id) !== j);
    if (dup) issues.push({ path: ['steps', i], message: `Step "${step.id}" has duplicate ${step.type === 'paywall' ? 'plan' : 'option'} id "${dup}"` });
  });

  const outgoing = new Map<string, Route[]>();
  const conditional = new Set<string>();
  config.routes.forEach((route, i) => {
    if (route.when) {
      // The first matching route wins, so a second one for the same answer would silently never fire.
      const key = `${route.from}:${route.when.optionId}`;
      if (conditional.has(key)) issues.push({ path: ['routes', i], message: `Two routes for option "${route.when.optionId}" of step "${route.from}"` });
      conditional.add(key);
    }
    const from = byId.get(route.from);
    if (!from) issues.push({ path: ['routes', i, 'from'], message: `Unknown step "${route.from}"` });
    if (!byId.has(route.to)) issues.push({ path: ['routes', i, 'to'], message: `Unknown step "${route.to}"` });
    if (from && route.when) {
      const options = from.type === 'single' || from.type === 'multi' ? from.options : [];
      if (!options.some((o) => o.id === route.when!.optionId)) {
        issues.push({ path: ['routes', i, 'when', 'optionId'], message: `Step "${from.id}" has no option "${route.when.optionId}"` });
      }
    }
    if (from?.type === 'paywall') issues.push({ path: ['routes', i, 'from'], message: 'Paywall must be the last step' });
    outgoing.set(route.from, [...(outgoing.get(route.from) ?? []), route]);
  });

  const paywalls = config.steps.filter((s) => s.type === 'paywall');
  if (paywalls.length !== 1) issues.push({ path: ['steps'], message: `Funnel needs exactly one paywall, found ${paywalls.length}` });

  config.steps.forEach((step, i) => {
    if (step.type === 'paywall') return;
    const routes = outgoing.get(step.id) ?? [];
    const defaults = routes.filter((r) => !r.when);
    if (defaults.length === 0) issues.push({ path: ['steps', i], message: `Step "${step.id}" has no default next step` });
    if (defaults.length > 1) issues.push({ path: ['steps', i], message: `Step "${step.id}" has ${defaults.length} default routes` });
  });

  const first = config.steps[0];
  if (first) {
    // DFS with colours: grey = on the current path (a back edge means a cycle), black = done.
    const colour = new Map<string, 'grey' | 'black'>();
    const cycles = new Set<string>();
    const visit = (stepId: string) => {
      colour.set(stepId, 'grey');
      for (const route of outgoing.get(stepId) ?? []) {
        if (!byId.has(route.to)) continue;
        const c = colour.get(route.to);
        if (c === 'grey') cycles.add(`${stepId} → ${route.to}`);
        else if (!c) visit(route.to);
      }
      colour.set(stepId, 'black');
    };
    visit(first.id);
    for (const edge of cycles) issues.push({ path: ['routes'], message: `Cycle: ${edge}` });
    config.steps.forEach((step, i) => {
      if (!colour.has(step.id)) issues.push({ path: ['steps', i], message: `Step "${step.id}" is unreachable from the first step` });
    });
  }

  return issues;
}

/** Publishable config: shape + graph rules. */
export const FunnelConfig = FunnelDraft.superRefine((config, ctx) => {
  for (const issue of validateFunnelGraph(config)) ctx.addIssue({ code: 'custom', path: issue.path, message: issue.message });
});
export type FunnelConfig = z.infer<typeof FunnelConfig>;

/**
 * Next step for an answer. Conditional routes win over the default one;
 * for multi-choice the first matching option (in route order) wins.
 */
export function nextStepId(config: Pick<FunnelDraft, 'routes'>, fromId: string, answer: string[] = []): string | null {
  const routes = config.routes.filter((r) => r.from === fromId);
  const conditional = routes.find((r) => r.when && answer.includes(r.when.optionId));
  return (conditional ?? routes.find((r) => !r.when))?.to ?? null;
}

/**
 * What makes two first steps "the same" for an A/B test between funnels: a visitor answers it in one funnel and
 * continues in another, so the id, the type and the option ids must match. Only what the split depends on: the title,
 * the labels and the order of the answers are wording, and a typo fix must publish while a test runs.
 */
export function firstStepSignature(config: Pick<FunnelDraft, 'steps'>): string | null {
  const step = config.steps[0];
  if (!step) return null;
  return JSON.stringify([step.id, step.type, 'options' in step ? step.options.map((o) => o.id).sort() : []]);
}

/**
 * Progress (0–1] of each step as the visitor sees it, from the graph rather than the list order: the list order is
 * for editing, visitors follow the routes. For a step, `depth` is the longest path from the first step to it and
 * `remaining` the longest path from it to the end; progress = (depth + 1) / (depth + 1 + remaining). Along any route
 * depth grows and remaining shrinks, so the bar never goes back. O(steps + routes); tolerates a draft's broken graph
 * (unknown targets are ignored, a cycle is cut where it closes) and gives unreachable steps a depth of 0.
 */
export function stepProgress(config: Pick<FunnelDraft, 'steps' | 'routes'>): Map<string, number> {
  const ids = new Set(config.steps.map((s) => s.id));
  const out = new Map<string, string[]>();
  for (const r of config.routes) {
    if (ids.has(r.from) && ids.has(r.to) && r.from !== r.to) out.set(r.from, [...(out.get(r.from) ?? []), r.to]);
  }

  const remaining = new Map<string, number>();
  const onPath = new Set<string>();
  const rest = (id: string): number => {
    const known = remaining.get(id);
    if (known !== undefined) return known;
    if (onPath.has(id)) return 0; // a cycle (drafts only): stop here
    onPath.add(id);
    const value = Math.max(0, ...(out.get(id) ?? []).map((to) => 1 + rest(to)));
    onPath.delete(id);
    remaining.set(id, value);
    return value;
  };

  // Longest path from the first step: relax edges in reverse post-order (a topological order of what is reachable).
  const depth = new Map<string, number>();
  const order: string[] = [];
  const seen = new Set<string>();
  const visit = (id: string) => {
    seen.add(id);
    for (const to of out.get(id) ?? []) if (!seen.has(to)) visit(to);
    order.push(id);
  };
  const first = config.steps[0];
  if (first) visit(first.id);
  order.reverse();
  const position = new Map(order.map((id, i) => [id, i]));
  for (const id of order) {
    const d = depth.get(id) ?? 0;
    for (const to of out.get(id) ?? []) {
      // Only forward edges: a back edge (cycle) would grow depths forever.
      if (position.get(to)! > position.get(id)!) depth.set(to, Math.max(depth.get(to) ?? 0, d + 1));
    }
  }

  return new Map(
    config.steps.map((s) => {
      const d = depth.get(s.id) ?? 0;
      return [s.id, (d + 1) / (d + 1 + rest(s.id))];
    }),
  );
}

/**
 * Deletes a step without breaking the flow through it: routes that led to it now lead where its default route went
 * (A → deleted → C becomes A → C). Without a default next step they are removed, like its own outgoing routes.
 */
export function removeStep(config: FunnelDraft, stepId: string): FunnelDraft {
  const next = config.routes.find((r) => r.from === stepId && !r.when && r.to !== stepId)?.to;
  const routes = config.routes.flatMap((r) => {
    if (r.from === stepId) return [];
    if (r.to !== stepId) return [r];
    // Bridging a step's route to itself would create a loop: drop it instead.
    return next && next !== r.from ? [{ ...r, to: next }] : [];
  });
  let steps = config.steps.filter((s) => s.id !== stepId);
  // The first step is where visitors start: when it goes, the step it led to starts the funnel, not whichever step
  // happens to be second in the list.
  if (config.steps[0]?.id === stepId && next) steps = [...steps.filter((s) => s.id === next), ...steps.filter((s) => s.id !== next)];
  return { ...config, steps, routes };
}
