'use client';

import { removeStep, type FunnelDraft, type Plan, type Route, type Step } from '@funnel-lab/contracts';
import { useState } from 'react';
import { NumberInput } from '@/components/number-input';
import styles from './funnel-editor.module.css';

type StepType = Step['type'];
const TYPE_LABEL: Record<StepType, string> = { single: 'Single choice', multi: 'Multiple choice', info: 'Info', email: 'Email', paywall: 'Paywall' };

/** Lowercase id from a label ("Lose weight!" → "lose-weight"), unique among `taken`. */
function idFrom(label: string, taken: string[], fallback: string) {
  const base = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || fallback;
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  return id;
}

function newStep(type: StepType, taken: string[]): Step {
  const id = idFrom(type === 'single' || type === 'multi' ? 'question' : type, taken, 'step');
  if (type === 'single' || type === 'multi') {
    return { id, type, title: 'New question', options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] } as Step;
  }
  if (type === 'info') return { id, type, title: 'Good to know', body: 'Tell the visitor something useful.' };
  if (type === 'email') return { id, type, title: 'Where should we send your plan?' };
  return {
    id,
    type,
    title: 'Your plan is ready',
    plans: [{ id: 'monthly', title: '1 month', priceCents: 1999, currency: 'USD', interval: 'month', trialDays: 7, highlighted: true }],
    copy: { headline: 'Start today', cta: 'Start my plan' },
  };
}

/**
 * Field-by-field editor of the same draft the JSON shows: pick a step, edit its fields, its answers and where each
 * leads. Every change is written back as JSON, so both views always agree and the same checks run.
 */
export function StepForm({
  draft,
  onChange,
  readOnly,
  badSteps,
  selected,
  onSelect: setSelected,
}: {
  draft: FunnelDraft;
  onChange: (draft: FunnelDraft) => void;
  readOnly: boolean;
  /** Indexes of steps with problems (marked in the list). */
  badSteps: Set<number>;
  /** Kept by the page: the form unmounts while the JSON is broken, and should come back on the same step. */
  selected: number;
  onSelect: (index: number) => void;
}) {
  const steps = draft.steps ?? [];
  const routes = draft.routes ?? [];
  const index = Math.min(selected, Math.max(0, steps.length - 1));
  const step = steps[index];
  const ids = steps.map((s) => s.id);

  const update = (patch: Partial<FunnelDraft>) => onChange({ ...draft, ...patch });
  const setStep = (next: Step) => update({ steps: steps.map((s, i) => (i === index ? next : s)) });
  const patchStep = (patch: Record<string, unknown>) => setStep({ ...step, ...patch } as Step);

  /** Renaming a step keeps the graph: routes from and to it follow. Committed on blur, and only to a free, valid id. */
  function renameStep(id: string): string | null {
    const old = step!.id;
    if (id === old) return null;
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(id)) return 'Use lowercase letters, digits and dashes';
    if (ids.includes(id)) return `Another step already uses "${id}"`;
    update({
      steps: steps.map((s, i) => (i === index ? ({ ...s, id } as Step) : s)),
      routes: routes.map((r) => ({ ...r, from: r.from === old ? id : r.from, to: r.to === old ? id : r.to })),
    });
    return null;
  }
  const defaultNext = (from: string) => routes.find((r) => r.from === from && !r.when)?.to ?? '';
  const optionNext = (from: string, optionId: string) => routes.find((r) => r.from === from && r.when?.optionId === optionId)?.to ?? '';
  /** Sets (or clears, with '') the edge from a step, optionally for one answer. */
  function setNext(from: string, to: string, optionId?: string) {
    const kept = routes.filter((r) => !(r.from === from && (optionId ? r.when?.optionId === optionId : !r.when)));
    const added: Route[] = to ? [{ from, to, ...(optionId ? { when: { optionId } } : {}) }] : [];
    update({ routes: [...kept, ...added] });
  }
  function move(by: -1 | 1) {
    const to = index + by;
    if (to < 0 || to >= steps.length) return;
    // Visitors start at the first step of the list: swapping with it changes where the funnel begins.
    if ((to === 0 || index === 0) && !confirm(`"${steps[to === 0 ? index : to]!.title}" becomes the first step: visitors will start there. Continue?`)) return;
    const next = [...steps];
    [next[index], next[to]] = [next[to]!, next[index]!];
    update({ steps: next });
    setSelected(to);
  }
  function remove() {
    if (!confirm(`Delete step "${step!.title}"? Steps that led to it will lead to its next step instead.`)) return;
    update(removeStep({ ...draft, steps, routes }, step!.id));
    setSelected(Math.max(0, index - 1));
  }
  function add(type: StepType) {
    const created = newStep(type, ids);
    const at = steps.findIndex((s) => s.type === 'paywall'); // before the paywall, which ends the funnel
    const next = [...steps];
    next.splice(at === -1 ? next.length : at, 0, created);
    update({ steps: next });
    setSelected(at === -1 ? next.length - 1 : at);
  }

  const targets = (from: string) => steps.filter((s) => s.id !== from);
  // A plain function, not a component: defined in render, a component would remount on every keystroke.
  const nextSelect = (label: string, value: string, onSelect: (to: string) => void) => (
    <select className={`input ${styles.next}`} aria-label={label} value={value} onChange={(e) => onSelect(e.target.value)}>
      <option value="">— no next step —</option>
      {targets(step!.id).map((s) => (
        <option key={s.id} value={s.id}>→ {s.title || s.id}</option>
      ))}
    </select>
  );

  return (
    <div className={styles.fields}>
      {/* Outside the fieldset: picking a step to look at works for read-only viewers too. */}
      <section className={styles.group} aria-label="Steps">
        <p className={styles.groupTitle}>Steps</p>
        <ol className={styles.steps}>
          {steps.map((s, i) => (
            <li key={`${s.id}-${i}`}>
              <button type="button" className={styles.stepButton} aria-current={i === index} onClick={() => setSelected(i)}>
                <span className={styles.stepIndex}>{i + 1}</span>
                <span className={styles.stepTitle}>{s.title || s.id}</span>
                {badSteps.has(i) && <span className={styles.stepBad} title="This step has problems">!</span>}
                <span className="badge">{TYPE_LABEL[s.type] ?? s.type}</span>
              </button>
            </li>
          ))}
        </ol>
        <p className="muted small" style={{ margin: 0 }}>
          Visitors start at step 1 and then go where each step&apos;s &ldquo;Next step&rdquo; points; the order of this list is only for editing.
        </p>
        {!readOnly && (
          <select className="input" aria-label="Add a step" value="" onChange={(e) => e.target.value && add(e.target.value as StepType)}>
            <option value="">+ Add step…</option>
            {(['single', 'multi', 'info', 'email'] as const).map((t) => (
              <option key={t} value={t}>{TYPE_LABEL[t]}</option>
            ))}
            {!steps.some((s) => s.type === 'paywall') && <option value="paywall">Paywall</option>}
          </select>
        )}
      </section>
      <fieldset disabled={readOnly} className={styles.fields} style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }}>

      {step && (
        <section className={styles.group} aria-label={`Step ${index + 1}`}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <p className={styles.groupTitle}>
              Step {index + 1} · {TYPE_LABEL[step.type]}
            </p>
            {!readOnly && (
              <div className="row" style={{ gap: 4 }}>
                <button type="button" className={styles.iconBtn} aria-label="Move step up" disabled={index === 0} onClick={() => move(-1)}>↑</button>
                <button type="button" className={styles.iconBtn} aria-label="Move step down" disabled={index === steps.length - 1} onClick={() => move(1)}>↓</button>
                <button type="button" className={styles.iconBtn} aria-label="Delete step" onClick={remove}>✕</button>
              </div>
            )}
          </div>
          <label>
            Title
            <input className="input" value={step.title ?? ''} onChange={(e) => patchStep({ title: e.target.value })} />
          </label>
          <StepIdField key={`${index}-${step.id}`} id={step.id} onCommit={renameStep} />

          {(step.type === 'single' || step.type === 'multi') && (
            <div className="stack" style={{ gap: 6 }}>
              <span className="small" style={{ fontWeight: 500 }}>Answers and where each leads</span>
              {step.options.map((o, oi) => (
                <div key={oi} className={styles.line}>
                  <input
                    className="input"
                    aria-label={`Answer ${oi + 1}`}
                    value={o.label}
                    onChange={(e) => patchStep({ options: step.options.map((x, j) => (j === oi ? { ...x, label: e.target.value } : x)) })}
                    style={{ flex: 1 }}
                  />
                  {nextSelect(`Answer ${oi + 1} leads to`, optionNext(step.id, o.id), (to) => setNext(step.id, to, o.id))}
                  <button
                    type="button"
                    className={styles.iconBtn}
                    aria-label={`Remove answer ${oi + 1}`}
                    disabled={step.options.length <= 2}
                    onClick={() =>
                      update({
                        steps: steps.map((s, i) => (i === index ? ({ ...step, options: step.options.filter((_, j) => j !== oi) } as Step) : s)),
                        routes: routes.filter((r) => !(r.from === step.id && r.when?.optionId === o.id)),
                      })
                    }
                  >
                    ✕
                  </button>
                </div>
              ))}
              {!readOnly && step.options.length < (step.type === 'single' ? 8 : 12) && (
                <button
                  type="button"
                  className="btn btn-small"
                  style={{ justifySelf: 'start' }}
                  onClick={() => patchStep({ options: [...step.options, { id: idFrom(`answer ${step.options.length + 1}`, step.options.map((o) => o.id), 'answer'), label: `Answer ${step.options.length + 1}` }] })}
                >
                  + Add answer
                </button>
              )}
              {step.type === 'multi' && (
                <label>
                  Max answers <span className="muted small">(empty: any)</span>
                  <NumberInput className="input" min={1} max={12} optional value={step.max} onChange={(max) => patchStep({ max })} style={{ width: 100 }} />
                </label>
              )}
            </div>
          )}

          {step.type === 'info' && (
            <>
              <label>
                Text
                <textarea className="input" rows={4} value={step.body ?? ''} onChange={(e) => patchStep({ body: e.target.value })} />
              </label>
              <label>
                Image URL <span className="muted small">(https, optional)</span>
                <input className="input" type="url" value={step.image ?? ''} onChange={(e) => patchStep({ image: e.target.value || undefined })} />
              </label>
            </>
          )}

          {step.type === 'email' && (
            <label>
              Consent text <span className="muted small">(optional)</span>
              <input className="input" value={step.consentText ?? ''} onChange={(e) => patchStep({ consentText: e.target.value || undefined })} />
            </label>
          )}

          {step.type === 'paywall' && <PaywallFields step={step} onChange={setStep} readOnly={readOnly} />}

          {step.type !== 'paywall' && (
            <div className={`${styles.line} ${styles.wrap}`}>
              <span className="small" style={{ fontWeight: 500 }}>
                {step.type === 'single' || step.type === 'multi' ? 'Any other answer leads to' : 'Next step'}
              </span>
              {nextSelect('Next step', defaultNext(step.id), (to) => setNext(step.id, to))}
            </div>
          )}
        </section>
      )}

      <section className={styles.group} aria-label="Theme">
        <p className={styles.groupTitle}>Theme</p>
        <div className={`${styles.line} ${styles.wrap}`}>
          <label className={styles.line} style={{ flex: 1 }}>
            Colour
            <input type="color" aria-label="Theme colour" value={draft.theme?.primary ?? '#4f46e5'} onChange={(e) => update({ theme: { ...draft.theme, primary: e.target.value } })} />
            <code className="small">{draft.theme?.primary}</code>
          </label>
          <label className={styles.line}>
            Corners
            <NumberInput className="input" min={0} max={24} aria-label="Corner radius" value={draft.theme?.radius ?? 12} onChange={(radius) => radius !== undefined && update({ theme: { ...draft.theme, radius } })} style={{ width: 80 }} />
            px
          </label>
        </div>
      </section>
      </fieldset>
    </div>
  );
}

/** The step id, edited locally and committed on blur or Enter: renaming on every keystroke would pass through ids of other steps. */
function StepIdField({ id, onCommit }: { id: string; onCommit: (id: string) => string | null }) {
  const [value, setValue] = useState(id);
  const [error, setError] = useState<string | null>(null);
  const commit = () => {
    const problem = onCommit(value.trim());
    setError(problem);
  };
  return (
    <label>
      Step id <span className="muted small">(used in URLs and stats; routes follow it)</span>
      <input
        className="input"
        value={value}
        aria-invalid={!!error}
        onChange={(e) => setValue(e.target.value.toLowerCase())}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), commit())}
      />
      {error && <span className="error small">{error}</span>}
    </label>
  );
}

function PaywallFields({ step, onChange, readOnly }: { step: Extract<Step, { type: 'paywall' }>; onChange: (s: Step) => void; readOnly: boolean }) {
  const copy = step.copy ?? {};
  const setPlan = (i: number, patch: Partial<Plan>) => onChange({ ...step, plans: step.plans.map((p, j) => (j === i ? { ...p, ...patch } : p)) });
  return (
    <div className="stack" style={{ gap: 10 }}>
      <label>
        Headline
        <input className="input" value={copy['headline'] ?? ''} onChange={(e) => onChange({ ...step, copy: { ...copy, headline: e.target.value } })} />
      </label>
      <label>
        Button text
        <input className="input" value={copy['cta'] ?? ''} onChange={(e) => onChange({ ...step, copy: { ...copy, cta: e.target.value } })} />
      </label>
      <span className="small" style={{ fontWeight: 500 }}>Plans</span>
      {step.plans.map((p, i) => (
        <div key={i} className="stack" style={{ gap: 6, padding: 10, borderRadius: 8, background: 'var(--bg)' }}>
          <div className={styles.line}>
            <input className="input" aria-label={`Plan ${i + 1} title`} value={p.title} onChange={(e) => setPlan(i, { title: e.target.value })} style={{ flex: 1 }} />
            <label className={styles.line} title="The plan selected by default">
              <input type="radio" name="highlighted" checked={!!p.highlighted} onChange={() => onChange({ ...step, plans: step.plans.map((x, j) => ({ ...x, highlighted: j === i })) })} />
              <span className="small">Featured</span>
            </label>
            <button type="button" className={styles.iconBtn} aria-label={`Remove plan ${i + 1}`} disabled={step.plans.length <= 1} onClick={() => onChange({ ...step, plans: step.plans.filter((_, j) => j !== i) })}>
              ✕
            </button>
          </div>
          <div className={styles.line}>
            <NumberInput
              className="input"
              min={0.01}
              step={0.01}
              aria-label={`Plan ${i + 1} price`}
              value={p.priceCents / 100}
              onChange={(price) => price !== undefined && setPlan(i, { priceCents: Math.round(price * 100) })}
              style={{ width: 100 }}
            />
            <select className="input" aria-label={`Plan ${i + 1} currency`} value={p.currency} onChange={(e) => setPlan(i, { currency: e.target.value as Plan['currency'] })} style={{ width: 80 }}>
              <option>USD</option>
              <option>EUR</option>
            </select>
            <span className="small muted">per</span>
            <select className="input" aria-label={`Plan ${i + 1} interval`} value={p.interval} onChange={(e) => setPlan(i, { interval: e.target.value as Plan['interval'] })} style={{ width: 90 }}>
              <option>week</option>
              <option>month</option>
              <option>year</option>
            </select>
            <NumberInput className="input" min={0} max={30} aria-label={`Plan ${i + 1} free trial days`} value={p.trialDays ?? 0} onChange={(trialDays) => trialDays !== undefined && setPlan(i, { trialDays })} style={{ width: 64 }} />
            <span className="small muted">trial days</span>
          </div>
        </div>
      ))}
      {!readOnly && step.plans.length < 4 && (
        <button
          type="button"
          className="btn btn-small"
          style={{ justifySelf: 'start' }}
          onClick={() =>
            onChange({
              ...step,
              plans: [...step.plans, { id: idFrom(`plan ${step.plans.length + 1}`, step.plans.map((x) => x.id), 'plan'), title: 'New plan', priceCents: 999, currency: 'USD', interval: 'month', trialDays: 0, highlighted: false }],
            })
          }
        >
          + Add plan
        </button>
      )}
    </div>
  );
}
