import type { FunnelDraft } from '@funnel-lab/contracts';

const TYPE_LABEL = { single: 'Single choice', multi: 'Multiple choice', info: 'Info', email: 'Email', paywall: 'Paywall' } as const;

/** Read-only overview of the graph: steps in order with where each answer leads. */
export function FunnelOutline({ draft }: { draft: FunnelDraft }) {
  return (
    <ol className="stack" style={{ paddingLeft: 20, margin: 0 }}>
      {draft.steps.map((step) => {
        const routes = draft.routes.filter((r) => r.from === step.id);
        return (
          <li key={step.id}>
            <div className="row" style={{ gap: 8 }}>
              <b>{step.title}</b>
              <span className="badge">{TYPE_LABEL[step.type]}</span>
            </div>
            <div className="muted small">
              {step.type === 'paywall'
                ? step.plans.map((p) => `${p.title} ${(p.priceCents / 100).toFixed(2)} ${p.currency}`).join(' · ')
                : routes.map((r) => (r.when ? `${r.when.optionId} → ${r.to}` : `→ ${r.to}`)).join(', ') || 'no next step'}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
