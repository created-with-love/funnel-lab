'use client';

import { DEFAULT_THANK_YOU, type FunnelDraft, type ThankYou } from '@funnel-lab/contracts';

/** The JSON may hold anything while it is being edited: only a shape the form can render is used. */
function readable(value: unknown): value is ThankYou {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v['title'] === 'string' && Array.isArray(v['steps']) && v['steps'].length >= 1 && v['steps'].length <= 3
    && v['steps'].every((s) => typeof s === 'object' && s !== null && typeof (s as Record<string, unknown>)['title'] === 'string' && typeof (s as Record<string, unknown>)['text'] === 'string');
}

/**
 * The page after a confirmed payment: a heading and up to three next steps. Off: the default copy. Kept in the
 * draft like the steps, so it is published (and versioned) with them.
 */
export function ThankYouForm({ draft, readOnly, onChange }: { draft: FunnelDraft; readOnly: boolean; onChange: (draft: FunnelDraft) => void }) {
  const raw = (draft as { thankYou?: unknown }).thankYou;
  if (raw !== undefined && !readable(raw)) {
    return <p className="muted small" style={{ margin: 0 }}>Fix <code>thankYou</code> in the JSON to edit it here.</p>;
  }
  const copy = raw;
  const set = (next: ThankYou | undefined) => {
    const { thankYou: _old, ...rest } = draft;
    onChange(next ? { ...rest, thankYou: next } : (rest as FunnelDraft));
  };
  const setStep = (i: number, patch: Partial<ThankYou['steps'][number]>) => copy && set({ ...copy, steps: copy.steps.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  return (
    <fieldset disabled={readOnly} className="stack" style={{ border: 0, margin: 0, padding: 0, gap: 10 }}>
      <label className="row" style={{ gap: 8, fontWeight: 400 }}>
        <input type="checkbox" checked={!!copy} onChange={(e) => set(e.target.checked ? DEFAULT_THANK_YOU : undefined)} />
        Custom text (off: the default shown below)
      </label>
      {(() => {
        const shown = copy ?? DEFAULT_THANK_YOU;
        const locked = !copy;
        return (
          <>
            <label>
              Thank-you heading
              <input className="input" value={shown.title} readOnly={locked} maxLength={80} onChange={(e) => copy && set({ ...copy, title: e.target.value })} />
            </label>
            {shown.steps.map((s, i) => (
              <div key={i} className="stack" style={{ gap: 4 }}>
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <strong className="small">Next step {i + 1}</strong>
                  {!locked && shown.steps.length > 1 && (
                    <button type="button" className="btn btn-small" onClick={() => set({ ...copy!, steps: copy!.steps.filter((_, j) => j !== i) })} aria-label={`Remove next step ${i + 1}`}>
                      Remove
                    </button>
                  )}
                </div>
                <input className="input" aria-label={`Thank-you step ${i + 1}`} value={s.title} readOnly={locked} maxLength={60} onChange={(e) => setStep(i, { title: e.target.value })} />
                <textarea className="input" aria-label={`Thank-you step ${i + 1} description`} value={s.text} readOnly={locked} maxLength={200} rows={2} onChange={(e) => setStep(i, { text: e.target.value })} />
              </div>
            ))}
            {!locked && shown.steps.length < 3 && (
              <button type="button" className="btn btn-small" style={{ alignSelf: 'start' }} onClick={() => set({ ...copy!, steps: [...copy!.steps, { title: 'Next step', text: '' }] })}>
                + Add a next step
              </button>
            )}
          </>
        );
      })()}
    </fieldset>
  );
}
