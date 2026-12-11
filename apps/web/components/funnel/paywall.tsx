'use client';

import type { Assignment, CheckoutCreated, Plan } from '@funnel-lab/contracts';
import { useEffect, useState } from 'react';
import { existingVisitorId, getConsent, readAnswers, track, type Answers } from '@/lib/funnel-client';
import { newTraceparent } from '@/lib/trace';
import type { StepProps } from '@/lib/public-api';
import styles from './funnel.module.css';

type PaywallStep = Extract<StepProps['step'], { type: 'paywall' }>;
type Props = Pick<StepProps, 'funnel' | 'answerLabels' | 'emailStepId'> & { step: PaywallStep };

const price = (plan: Plan) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: plan.currency }).format(plan.priceCents / 100);

/**
 * One Idempotency-Key per purchase attempt, kept for the tab: a double click, a retry after a network error or a
 * reload sends the same key, so the API returns the same checkout instead of creating a second one.
 * Anything that changes the request body (plan, email, the visitor id appearing after consent) or coming back from a
 * declined card is a new attempt with a new key: the API refuses a key reused with a different body (422).
 */
function attemptKey(funnel: { id: string; version: number }, plan: string, email: string, vid: string | undefined): string {
  const storageKey = `fl:checkout:${funnel.id}:${funnel.version}`;
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null') as { plan: string; email: string; vid?: string; key: string } | null;
    if (saved && saved.plan === plan && saved.email === email && saved.vid === vid) return saved.key;
    const key = crypto.randomUUID();
    sessionStorage.setItem(storageKey, JSON.stringify({ plan, email, vid, key }));
    return key;
  } catch {
    return crypto.randomUUID();
  }
}
/** Ends the current attempt and returns the plan it was for, so the visitor does not have to pick it again. */
const forgetAttempt = (funnel: { id: string; version: number }): string | undefined => {
  const storageKey = `fl:checkout:${funnel.id}:${funnel.version}`;
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null') as { plan: string } | null;
    sessionStorage.removeItem(storageKey);
    return saved?.plan;
  } catch {
    return undefined;
  }
};

/** Longer than this and the visitor sees the default copy and stays out of the test (no exposure is sent). */
const ASSIGN_TIMEOUT_MS = 1500;

/**
 * The copy to show: the default, or the variant of a running A/B test (ADR-005). Only visitors who allowed analytics
 * take part: without a visitor id there is nothing stable to assign by. The copy stays invisible (its space kept)
 * until the answer arrives, so nobody sees one variant flip into another.
 */
function useVariantCopy(funnel: { id: string; version: number }, step: PaywallStep) {
  const [copy, setCopy] = useState<Record<string, string> | null>(null);
  useEffect(() => {
    const visitorId = existingVisitorId();
    if (!visitorId || getConsent() !== 'granted') return setCopy(step.copy);
    const abort = new AbortController();
    let unmounted = false;
    const timeout = setTimeout(() => abort.abort(), ASSIGN_TIMEOUT_MS);
    fetch('/api/public/assign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ funnelId: funnel.id, visitorId }),
      signal: abort.signal,
    })
      .then((res) => (res.ok ? (res.json() as Promise<Assignment>) : { experiment: null }))
      .then(({ experiment }) => {
        if (unmounted) return;
        if (!experiment) return setCopy(step.copy);
        setCopy({ ...step.copy, ...experiment.copy });
        // Shown, so counted: this event is what puts the visitor into the test.
        track(funnel, 'exposure', step.id, { experiment: experiment.id, variant: experiment.variant });
      })
      .catch(() => !unmounted && setCopy(step.copy)) // timeout or offline: the default copy, no exposure
      .finally(() => clearTimeout(timeout));
    return () => {
      unmounted = true;
      abort.abort();
    };
  }, [funnel, step]);
  return copy;
}

export function Paywall({ funnel, step, answerLabels, emailStepId }: Props) {
  const copy = useVariantCopy(funnel, step);
  const [plan, setPlan] = useState(() => (step.plans.find((p) => p.highlighted) ?? step.plans[0])!.id);
  const [answers, setAnswers] = useState<Answers | null>(null);
  const [typedEmail, setTypedEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    // Back from the provider's page via the browser's back button: the page comes from the back/forward cache with
    // the button still in "Opening checkout…". Make it usable again.
    const onShow = (e: PageTransitionEvent) => e.persisted && setBusy(false);
    addEventListener('pageshow', onShow);
    return () => removeEventListener('pageshow', onShow);
  }, []);

  useEffect(() => {
    const saved = readAnswers(funnel);
    setAnswers(saved);
    const earlier = emailStepId ? saved[emailStepId]?.[0] : undefined;
    if (earlier) setTypedEmail(earlier);
    if (new URLSearchParams(location.search).get('payment') === 'declined') {
      const previous = forgetAttempt(funnel);
      if (previous && step.plans.some((p) => p.id === previous)) setPlan(previous);
      setMessage('Your card was declined. Nothing was charged — try another card.');
    }
  }, [funnel, step.plans, emailStepId]);

  async function startCheckout() {
    const email = typedEmail.trim();
    setBusy(true);
    setMessage('');
    track(funnel, 'checkout_start', step.id, { plan });
    const vid = existingVisitorId();
    const key = attemptKey(funnel, plan, email, vid);
    const traceparent = newTraceparent(); // retries of this click stay in one trace
    const send = () =>
      fetch('/api/public/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key, traceparent },
        body: JSON.stringify({ funnelId: funnel.id, version: funnel.version, planId: plan, email, ...(vid ? { visitorId: vid } : {}) }),
      });
    try {
      let res = await send();
      // 409: the first click is still being processed; its answer will be the same, so ask again shortly.
      for (let i = 0; res.status === 409 && i < 5; i++) {
        await new Promise((r) => setTimeout(r, 500));
        res = await send();
      }
      if (res.status === 422) forgetAttempt(funnel); // a fresh key next time, whatever went wrong with this one
      if (!res.ok) throw new Error(res.status === 429 ? 'Too many attempts. Please wait a minute.' : 'Could not start the checkout. Please try again.');
      const { url } = (await res.json()) as CheckoutCreated;
      location.assign(url); // the provider's page; it sends the visitor back to /thanks or here
    } catch (err) {
      setMessage(err instanceof TypeError ? 'No connection. Please try again.' : (err as Error).message);
      setBusy(false);
    }
  }

  return (
    <form
      className={styles.stack}
      onSubmit={(e) => {
        e.preventDefault();
        void startCheckout();
      }}
    >
      {/* Rendered even when empty, so a variant that adds a headline does not push the plans down. */}
      <p className={styles.body} style={copy ? undefined : { visibility: 'hidden' }}>
        {(copy ?? step.copy)['headline'] ?? ''}
      </p>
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
      {/* Always rendered (no layout shift after hydration), pre-filled with the email from the email step. */}
      <label className={styles.field}>
        Email for your receipt
        <input type="email" required autoComplete="email" inputMode="email" value={typedEmail} onChange={(e) => setTypedEmail(e.target.value)} />
      </label>
      <button className={styles.cta} disabled={busy} aria-label={copy ? undefined : 'Continue'}>
        <span style={copy ? undefined : { visibility: 'hidden' }}>{busy ? 'Opening checkout…' : ((copy ?? step.copy)['cta'] ?? 'Continue')}</span>
      </button>
      <p className={styles.hint} role="status">
        {message}
      </p>
    </form>
  );
}
