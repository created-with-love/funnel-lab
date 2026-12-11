'use client';

import type { CheckoutState } from '@funnel-lab/contracts';
import { useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import styles from '@/components/funnel/funnel.module.css';

const POLL_MS = 1000;
/** After this, say so, but keep checking (every 5 s): the webhook may still arrive, e.g. after a worker restart. */
const SLOW_AFTER_MS = 30_000;

/**
 * The browser coming back is not proof of payment (anyone can open this URL). Access is shown only when the
 * provider's webhook has been processed: until then the page polls the checkout's state.
 */
export function ThankYou() {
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
  let title = 'Confirming your payment…';
  let body = 'This usually takes a few seconds.';
  if (!checkoutId || missing) {
    title = 'We could not find this order';
    body = 'If you were charged, you will get an email receipt from the payment provider.';
  } else if (sub?.access) {
    title = "You're in!";
    body =
      sub.status === 'trialing'
        ? `Your free trial is active until ${new Date(sub.currentPeriodEnd).toLocaleDateString('en-US', { dateStyle: 'long' })}.`
        : `Your plan is active until ${new Date(sub.currentPeriodEnd).toLocaleDateString('en-US', { dateStyle: 'long' })}.`;
  } else if (sub) {
    title = 'Your subscription is not active';
    body = `Status: ${sub.status.replace('_', ' ')}.`;
  } else if (slow) {
    title = 'Still confirming…';
    body = 'The payment provider has not confirmed yet. This page keeps checking; you can also leave it: your receipt will arrive by email.';
  }

  return (
    <main className={styles.page}>
      <h1 className={styles.title} aria-live="polite">
        {title}
      </h1>
      <p className={styles.body} role="status">
        {body}
      </p>
    </main>
  );
}
