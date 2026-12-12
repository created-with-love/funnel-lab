'use client';

import type { CheckoutState } from '@funnel-lab/contracts';
import { useSearchParams } from 'next/navigation';
import { type CSSProperties, useEffect, useState } from 'react';
import styles from './thanks.module.css';

export type ThanksFunnel = { theme: { primary: string; radius: number; onPrimary: string } | null; plans: Record<string, string> };
export const NO_FUNNEL: ThanksFunnel = { theme: null, plans: {} };

const POLL_MS = 1000;
/** After this, say so, but keep checking (every 5 s): the webhook may still arrive, e.g. after a worker restart. */
const SLOW_AFTER_MS = 30_000;

/**
 * The browser coming back is not proof of payment (anyone can open this URL). Access is shown only when the
 * provider's webhook has been processed: until then the page polls the checkout's state.
 */
export function ThankYou({ funnel }: { funnel: ThanksFunnel }) {
  const checkoutId = useSearchParams().get('checkout');
  const [state, setState] = useState<CheckoutState | null>(null);
  const [slow, setSlow] = useState(false);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    if (!checkoutId) return;
    let stopped = false;
    const started = Date.now();
    async function poll() {
      const res = await fetch(`/api/public/checkouts/${encodeURIComponent(checkoutId!)}`).catch(() => null);
      if (stopped) return;
      if (res?.status === 404 || res?.status === 400) return setMissing(true);
      const next = res?.ok ? ((await res.json()) as CheckoutState) : null;
      if (next) setState(next);
      if (next?.subscription) return;
      const isSlow = Date.now() - started > SLOW_AFTER_MS;
      if (isSlow) setSlow(true);
      setTimeout(poll, isSlow ? 5 * POLL_MS : POLL_MS);
    }
    void poll();
    return () => {
      stopped = true;
    };
  }, [checkoutId]);

  const sub = state?.subscription;
  const until = sub ? new Date(sub.currentPeriodEnd).toLocaleDateString('en-US', { dateStyle: 'long' }) : '';
  const theme = (
    funnel.theme ? { '--primary': funnel.theme.primary, '--radius': `${funnel.theme.radius}px`, '--on-primary': funnel.theme.onPrimary } : {}
  ) as CSSProperties;
  const planTitle = state ? funnel.plans[state.planId] : undefined;

  let view: 'confirming' | 'success' | 'problem' = 'confirming';
  let title = 'Confirming your payment…';
  let body = 'This usually takes a few seconds.';
  if (!checkoutId || missing) {
    view = 'problem';
    title = 'We could not find this order';
    body = 'If you were charged, you will get an email receipt from the payment provider.';
  } else if (sub?.access) {
    view = 'success';
    title = "You're in!";
    body = sub.status === 'trialing' ? `Your free trial is active until ${until}.` : `Your plan is active until ${until}.`;
  } else if (sub) {
    view = 'problem';
    title = 'Your subscription is not active';
    body = `Status: ${sub.status.replace('_', ' ')}.`;
  } else if (slow) {
    title = 'Still confirming…';
    body = 'The payment provider has not confirmed yet. This page keeps checking; you can also leave it: your receipt will arrive by email.';
  }

  return (
    <main className={styles.page} style={theme} data-view={view}>
      {/* One live region for the heading and the text: they change together and should be read once. */}
      <section className={styles.hero} role="status">
        {view === 'success' && <Confetti />}
        <div className={styles.badge} aria-hidden="true">
          {view === 'success' ? <Check /> : view === 'problem' ? <span className={styles.bang}>!</span> : <span className={styles.ring} />}
        </div>
        <h1 className={styles.title}>{title}</h1>
        <p className={styles.lead}>{body}</p>
      </section>

      {view === 'confirming' && (
        <ol className={styles.progress} aria-label="Payment progress">
          <li data-state="done">
            <span className={styles.dot} />
            Payment submitted
          </li>
          <li data-state="active">
            <span className={styles.dot} />
            Waiting for the provider&apos;s confirmation
          </li>
          <li data-state="pending">
            <span className={styles.dot} />
            Activating your access
          </li>
        </ol>
      )}

      {view === 'success' && sub && state && (
        <>
          <dl className={styles.summary}>
            {planTitle && (
              <div>
                <dt>Plan</dt>
                <dd>{planTitle}</dd>
              </div>
            )}
            <div>
              <dt>Status</dt>
              <dd>
                <span className={styles.chip}>{sub.status === 'trialing' ? 'Free trial' : 'Active'}</span>
              </dd>
            </div>
            <div>
              <dt>{sub.status === 'trialing' ? 'First payment' : 'Renews'}</dt>
              <dd>{until}</dd>
            </div>
          </dl>

          <section className={styles.steps} aria-labelledby="next-steps">
            <h2 id="next-steps">Get started in 3 steps</h2>
            <ol>
              <li>
                <span className={styles.num}>1</span>
                <div>
                  <strong>Check your inbox</strong>
                  <p>Your receipt and a sign-in link are on their way to the email you used at checkout.</p>
                </div>
              </li>
              <li>
                <span className={styles.num}>2</span>
                <div>
                  <strong>Open the app</strong>
                  <p>Install it on iOS or Android and sign in with the same email: no password needed.</p>
                </div>
              </li>
              <li>
                <span className={styles.num}>3</span>
                <div>
                  <strong>Start day 1 of your plan</strong>
                  <p>It is built from your quiz answers. Ten minutes a day is enough.</p>
                </div>
              </li>
            </ol>
          </section>
          <p className={styles.note}>Demo funnel: no real app or email is behind these steps.</p>
        </>
      )}
    </main>
  );
}

function Check() {
  return (
    <svg className={styles.check} viewBox="0 0 52 52" width="52" height="52">
      <circle cx="26" cy="26" r="24" />
      <path d="M15 27l7 7 15-15" />
    </svg>
  );
}

/** Decorative burst: a dozen pieces, each flying out at its own angle (set in CSS by position). */
function Confetti() {
  return (
    <div className={styles.confetti} aria-hidden="true">
      {Array.from({ length: 14 }, (_, i) => (
        <span key={i} style={{ '--a': `${(i * 360) / 14}deg`, '--d': `${70 + (i % 3) * 22}px` } as CSSProperties} />
      ))}
    </div>
  );
}
