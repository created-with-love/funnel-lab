'use client';

import type { Plan } from '@funnel-lab/contracts';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import { preload } from 'react-dom';
import { readAnswers, saveAnswer, track, utmProps, type Answers } from '@/lib/funnel-client';
import type { StepProps } from '@/lib/public-api';
import styles from './funnel.module.css';

const price = (plan: Plan) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: plan.currency }).format(plan.priceCents / 100);

/** One step of a public funnel. Rendered on the server; this island only adds the interaction. */
export function FunnelStep({ funnel, step, isFirst, progress, next, prefetch, answerLabels }: StepProps) {
  const router = useRouter();
  const viewed = useRef(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [email, setEmail] = useState('');
  const [plan, setPlan] = useState(() => (step.type === 'paywall' ? (step.plans.find((p) => p.highlighted) ?? step.plans[0])!.id : ''));
  const [answers, setAnswers] = useState<Answers | null>(null);
  const [checkoutNote, setCheckoutNote] = useState(false);

  useEffect(() => {
    if (viewed.current) return; // React strict mode runs effects twice in development
    viewed.current = true;
    track(funnel, 'step_view', step.id, isFirst ? utmProps() : undefined);
    // While the visitor reads this step, fetch every step it can lead to, and their images.
    // 'full': the step's data too, not only the route tree (the default for pages that are not prerendered at build).
    prefetch.urls.forEach((url) => router.prefetch(url, { kind: 'full' }));
    prefetch.images.forEach((src) => preload(src, { as: 'image' }));
    if (step.type === 'paywall') setAnswers(readAnswers(funnel));
  }, [funnel, step, isFirst, prefetch, router]);

  function complete(answer: string[], props?: Record<string, string>) {
    saveAnswer(funnel, step.id, answer);
    track(funnel, 'step_complete', step.id, props);
    const to = next.byOption.find((r) => answer.includes(r.optionId))?.to ?? next.fallback;
    if (to) router.push(`/${funnel.workspace}/${funnel.slug}/v/${funnel.version}/${to}`);
  }

  const theme = { '--primary': funnel.theme.primary, '--radius': `${funnel.theme.radius}px` } as CSSProperties;

  return (
    <main className={styles.page} style={theme}>
      <div className={styles.progress} role="progressbar" aria-label="Progress" aria-valuenow={Math.round(progress * 100)} aria-valuemin={0} aria-valuemax={100}>
        <span style={{ width: `${progress * 100}%` }} />
      </div>
      {!isFirst && (
        <button type="button" className={styles.back} onClick={() => router.back()}>
          ← Back
        </button>
      )}
      <h1 className={styles.title}>{step.title}</h1>

      {step.type === 'single' && (
        <div className={styles.options} role="group" aria-label={step.title}>
          {step.options.map((o) => (
            <button key={o.id} type="button" className={styles.option} onClick={() => complete([o.id], { answer: o.id })}>
              {o.label}
            </button>
          ))}
        </div>
      )}

      {step.type === 'multi' && (
        <form
          className={styles.stack}
          onSubmit={(e) => {
            e.preventDefault();
            complete(selected, { answer: selected.join(',') });
          }}
        >
          <p className={styles.hint}>{step.max ? `Choose up to ${step.max}` : 'Choose all that apply'}</p>
          <div className={styles.options}>
            {step.options.map((o) => {
              const checked = selected.includes(o.id);
              const full = step.max !== undefined && selected.length >= step.max && !checked;
              return (
                <label key={o.id} className={styles.option} data-checked={checked || undefined} data-disabled={full || undefined}>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={full}
                    onChange={() => setSelected((s) => (checked ? s.filter((id) => id !== o.id) : [...s, o.id]))}
                  />
                  {o.label}
                </label>
              );
            })}
          </div>
          <button className={styles.cta} disabled={selected.length === 0}>Continue</button>
        </form>
      )}

      {step.type === 'info' && (
        <div className={styles.stack}>
          {step.image && <img className={styles.image} src={step.image} alt="" width={640} height={360} fetchPriority="high" />}
          <p className={styles.body}>{step.body}</p>
          <button type="button" className={styles.cta} onClick={() => complete([])}>Continue</button>
        </div>
      )}

      {step.type === 'email' && (
        <form
          className={styles.stack}
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            // The address stays in this tab until checkout (week 3); events never carry it.
            complete([email.trim()]);
          }}
        >
          <label className={styles.field}>
            Email
            <input type="email" required autoComplete="email" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          {step.consentText && <p className={styles.hint}>{step.consentText}</p>}
          <button className={styles.cta}>Continue</button>
        </form>
      )}

      {step.type === 'paywall' && (
        <div className={styles.stack}>
          {step.copy['headline'] && <p className={styles.body}>{step.copy['headline']}</p>}
          {/* Fixed height: the answers appear after hydration without moving anything below (CLS = 0). */}
          <p className={styles.summary} aria-live="polite">
            {answers &&
              Object.entries(answerLabels)
                .flatMap(([stepId, labels]) => (answers[stepId] ?? []).map((id) => labels[id]).filter(Boolean))
                .join(' · ')}
          </p>
          <fieldset className={styles.plans}>
            <legend className={styles.hint}>Choose your plan</legend>
            {step.plans.map((p) => (
              <label key={p.id} className={styles.plan} data-checked={plan === p.id || undefined}>
                <input type="radio" name="plan" value={p.id} checked={plan === p.id} onChange={() => setPlan(p.id)} />
                <span className={styles.planTitle}>
                  {p.title}
                  {p.highlighted && <span className={styles.badge}>Most popular</span>}
                </span>
                <span className={styles.planPrice}>
                  {price(p)} / {p.interval}
                  {p.trialDays > 0 && <small> · {p.trialDays}-day free trial</small>}
                </span>
              </label>
            ))}
          </fieldset>
          <button
            type="button"
            className={styles.cta}
            onClick={() => {
              track(funnel, 'checkout_start', step.id, { plan });
              setCheckoutNote(true);
            }}
          >
            {step.copy['cta'] ?? 'Continue'}
          </button>
          <p className={styles.hint} role="status">
            {checkoutNote && 'Checkout is coming in the next release. Nothing was charged.'}
          </p>
        </div>
      )}
    </main>
  );
}
