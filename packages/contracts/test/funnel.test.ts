import { describe, expect, it } from 'vitest';
import { FunnelConfig, FunnelDraft, fitnessQuizTemplate, nextStepId, validateFunnelGraph, type FunnelDraft as Draft } from '../src';

const clone = (): Draft => structuredClone(fitnessQuizTemplate);
const messages = (config: Draft) => validateFunnelGraph(config).map((i) => i.message);

describe('funnel graph validation', () => {
  it('accepts the template', () => {
    expect(validateFunnelGraph(fitnessQuizTemplate)).toEqual([]);
    expect(FunnelConfig.safeParse(fitnessQuizTemplate).success).toBe(true);
  });

  it('rejects duplicate step ids', () => {
    const c = clone();
    c.steps[1]!.id = 'goal';
    expect(messages(c)).toContain('Duplicate step id "goal"');
  });

  it('rejects duplicate option and plan ids, and a second route for the same answer', () => {
    const c = clone();
    const goal = c.steps[0]!;
    if (goal.type === 'single') goal.options[1]!.id = 'lose-weight';
    const paywall = c.steps.find((s) => s.type === 'paywall')!;
    if (paywall.type === 'paywall') paywall.plans[1]!.id = 'weekly';
    const shadowed = c.routes.find((r) => r.when)!;
    c.routes.unshift({ ...shadowed, to: 'focus' });
    const m = messages(c);
    expect(m).toContain('Step "goal" has duplicate option id "lose-weight"');
    expect(m).toContain('Step "paywall" has duplicate plan id "weekly"');
    expect(m).toContain(`Two routes for option "${shadowed.when!.optionId}" of step "${shadowed.from}"`);
  });

  it('rejects routes to unknown steps and unknown options', () => {
    const c = clone();
    c.routes.push({ from: 'time', to: 'nowhere' });
    c.routes[0]!.when = { optionId: 'fly' };
    const m = messages(c);
    expect(m).toContain('Unknown step "nowhere"');
    expect(m).toContain('Step "goal" has no option "fly"');
  });

  it('requires a default route from every non-paywall step', () => {
    const c = clone();
    c.routes = c.routes.filter((r) => r.from !== 'time');
    expect(messages(c)).toContain('Step "time" has no default next step');
  });

  it('requires exactly one terminal paywall', () => {
    const c = clone();
    c.steps = c.steps.filter((s) => s.type !== 'paywall');
    c.routes = c.routes.filter((r) => r.to !== 'paywall');
    expect(messages(c)).toContain('Funnel needs exactly one paywall, found 0');

    const d = clone();
    d.routes.push({ from: 'paywall', to: 'goal' });
    expect(messages(d)).toContain('Paywall must be the last step');
  });

  it('finds unreachable steps', () => {
    const c = clone();
    c.routes = c.routes.filter((r) => r.to !== 'weight-info');
    expect(messages(c)).toContain('Step "weight-info" is unreachable from the first step');
  });

  it('finds cycles', () => {
    const c = clone();
    const time = c.routes.find((r) => r.from === 'time')!;
    time.to = 'focus';
    c.routes.push({ from: 'time', to: 'email', when: { optionId: 'short' } });
    expect(messages(c).some((m) => m.startsWith('Cycle: time → focus'))).toBe(true);
  });

  it('keeps drafts storable even when the graph is broken', () => {
    const c = clone();
    c.routes = [];
    expect(FunnelDraft.safeParse(c).success).toBe(true);
    expect(FunnelConfig.safeParse(c).success).toBe(false);
  });

  it('rejects bad shapes at the draft level', () => {
    const c = clone() as unknown as { steps: { id: string }[] };
    c.steps[0]!.id = 'Has Spaces';
    expect(FunnelDraft.safeParse(c).success).toBe(false);
  });
});

describe('nextStepId', () => {
  it('prefers a conditional route over the default one', () => {
    expect(nextStepId(fitnessQuizTemplate, 'goal', ['lose-weight'])).toBe('weight-info');
    expect(nextStepId(fitnessQuizTemplate, 'goal', ['build-muscle'])).toBe('focus');
  });

  it('returns null at the paywall', () => {
    expect(nextStepId(fitnessQuizTemplate, 'paywall')).toBeNull();
  });
});
