'use client';

import { stepProgress, type FunnelDraft, type Plan } from '@funnel-lab/contracts';
import type { CSSProperties } from 'react';
import visitor from '@/components/funnel/funnel.module.css';
import styles from './funnel-editor.module.css';

const price = (p: Plan) => {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: p.currency }).format(p.priceCents / 100);
  } catch {
    return String(p.priceCents / 100); // a currency the JSON got wrong
  }
};

/**
 * What a visitor sees on the step open in the form, with the visitor's own styles and theme. Static and inert: no
 * events, no navigation. Uses the draft as it is now, unsaved changes included.
 */
export function StepPreview({ draft, index }: { draft: FunnelDraft; index: number }) {
  const step = draft.steps[Math.min(index, draft.steps.length - 1)];
  if (!step) return null;
  const position = draft.steps.indexOf(step);
  const theme = { '--primary': draft.theme.primary, '--radius': `${draft.theme.radius ?? 12}px` } as CSSProperties;
  return (
    <div className={styles.phone} aria-label={`Preview of step ${position + 1}`} role="img">
      <div inert className={styles.screen}>
        {/* A div: the admin page already has its <main>. */}
        <div className={visitor.page} style={theme}>
          <div className={visitor.progress}>
            <span style={{ width: `${(stepProgress(draft).get(step.id) ?? 1) * 100}%` }} />
          </div>
          {position > 0 && <span className={visitor.back}>← Back</span>}
          <h1 className={visitor.title}>{step.title}</h1>
          {(step.type === 'single' || step.type === 'multi') && (
            <div className={visitor.stack}>
              {step.type === 'multi' && <p className={visitor.hint}>{step.max ? `Choose up to ${step.max}` : 'Choose all that apply'}</p>}
              <div className={visitor.options}>
                {step.options.map((o, i) => (
                  <button key={i} type="button" className={visitor.option}>
                    {step.type === 'multi' && <input type="checkbox" readOnly checked={false} />}
                    {o.label}
                  </button>
                ))}
              </div>
              {step.type === 'multi' && <button type="button" className={visitor.cta}>Continue</button>}
            </div>
          )}
          {step.type === 'info' && (
            <div className={visitor.stack}>
              {step.image && <img className={visitor.image} src={step.image} alt="" width={640} height={360} />}
              <p className={visitor.body}>{step.body}</p>
              <button type="button" className={visitor.cta}>Continue</button>
            </div>
          )}
          {step.type === 'email' && (
            <div className={visitor.stack}>
              <label className={visitor.field}>
                Email
                <input type="email" readOnly />
              </label>
              {step.consentText && <p className={visitor.hint}>{step.consentText}</p>}
              <button type="button" className={visitor.cta}>Continue</button>
            </div>
          )}
          {step.type === 'paywall' && (
            <div className={visitor.stack}>
              {step.copy?.['headline'] && <p className={visitor.body}>{step.copy['headline']}</p>}
              <div className={visitor.plans}>
                {step.plans.map((p, i) => (
                  <label key={i} className={visitor.plan} data-checked={p.highlighted || undefined}>
                    <input type="radio" readOnly checked={!!p.highlighted} />
                    <span className={visitor.planTitle}>
                      {p.title}
                      {p.highlighted && <span className={visitor.badge}>Most popular</span>}
                    </span>
                    <span className={visitor.planPrice}>
                      {price(p)} / {p.interval}
                      {p.trialDays > 0 && <small> · {p.trialDays}-day free trial</small>}
                    </span>
                  </label>
                ))}
              </div>
              <button type="button" className={visitor.cta}>{step.copy?.['cta'] ?? 'Continue'}</button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
