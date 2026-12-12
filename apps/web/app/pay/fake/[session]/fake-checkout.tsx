'use client';

import type { FakeSessionView } from '@funnel-lab/contracts';
import { useEffect, useRef, useState } from 'react';
import { newTraceparent } from '@/lib/trace';
import styles from './fake-checkout.module.css';

const money = (s: FakeSessionView) => new Intl.NumberFormat('en-US', { style: 'currency', currency: s.currency }).format(s.amountCents / 100);

/** Shown while the card is "charged". Cosmetic stages: the sandbox answers in milliseconds, a real provider does not. */
const STAGES = ['Contacting your bank', 'Authorizing the payment', 'Securing your subscription'];
/** Long enough to read the first stages; a real provider takes 1–3 s. */
const MIN_PROCESSING_MS = 1600;

function Processing({ amount }: { amount: string }) {
  const [stage, setStage] = useState(0);
  const status = useRef<HTMLParagraphElement>(null);
  // The clicked button is gone: keep keyboard and screen-reader users on the progress, not on <body>.
  useEffect(() => status.current?.focus(), []);
  useEffect(() => {
    const timer = setInterval(() => setStage((s) => Math.min(s + 1, STAGES.length - 1)), 650);
    return () => clearInterval(timer);
  }, []);
  return (
    <section className={`${styles.card} ${styles.processing}`}>
      <div className={styles.cardArt} aria-hidden="true">
        <span className={styles.chip} />
        <span className={styles.cardNumber}>···· ···· ···· 4242</span>
        <span className={styles.shine} />
      </div>
      <div className={styles.spinnerRow}>
        <span className={styles.spinner} aria-hidden="true" />
        <p className={styles.processingTitle} role="status" tabIndex={-1} ref={status}>
          Processing {amount}… <span className={styles.srOnly}>{STAGES[stage]}</span>
        </p>
      </div>
      <ol className={styles.stages}>
        {STAGES.map((label, i) => (
          <li key={label} data-state={i < stage ? 'done' : i === stage ? 'active' : 'pending'}>
            <span className={styles.dot} aria-hidden="true" />
            {label}
          </li>
        ))}
      </ol>
      <p className={styles.muted}>Please don&apos;t close this page.</p>
    </section>
  );
}

export function FakeCheckout({ session }: { session: FakeSessionView }) {
  const [busy, setBusy] = useState<'paid' | 'declined' | null>(null);
  const [error, setError] = useState('');

  async function pay(outcome: 'paid' | 'declined') {
    setBusy(outcome);
    setError('');
    const minimum = new Promise((resolve) => setTimeout(resolve, outcome === 'paid' ? MIN_PROCESSING_MS : 0));
    try {
      const res = await fetch(`/api/fake-provider/sessions/${session.id}/complete`, {
        method: 'POST',
        // The payment's trace: complete → outbox → signed webhook → inbox → processed subscription.
        headers: { 'Content-Type': 'application/json', traceparent: newTraceparent() },
        body: JSON.stringify({ outcome }),
      });
      if (!res.ok) throw new Error();
      const { redirectUrl } = (await res.json()) as { redirectUrl: string };
      await minimum;
      location.assign(redirectUrl);
    } catch {
      setError('Payment could not be processed. Please try again.');
      setBusy(null);
    }
  }

  const finished = session.status !== 'open';
  return (
    <main className={styles.page}>
      <p className={styles.sandbox} role="note">
        Test mode · Funnel Lab payment sandbox · no real money moves
      </p>
      <section className={styles.card} aria-labelledby="order">
        <h1 id="order">{session.planTitle}</h1>
        <p className={styles.price}>
          {money(session)} <span>/ {session.interval}</span>
        </p>
        {session.trialDays > 0 && <p className={styles.muted}>{session.trialDays}-day free trial, then {money(session)} every {session.interval}. Cancel any time.</p>}
        <p className={styles.muted}>Receipt to {session.email}</p>
      </section>

      {busy === 'paid' ? (
        <Processing amount={session.trialDays > 0 ? 'your free trial' : money(session)} />
      ) : finished ? (
        <p className={styles.muted}>This checkout is already {session.status}.</p>
      ) : (
        <section className={styles.card} aria-label="Test cards">
          <button type="button" className={styles.pay} disabled={busy !== null} onClick={() => pay('paid')}>
            Pay with test card ···· 4242
          </button>
          <button type="button" className={styles.decline} disabled={busy !== null} onClick={() => pay('declined')}>
            Use declined test card ···· 0002
          </button>
          {error && <p className={styles.error} role="alert">{error}</p>}
        </section>
      )}
      <a className={styles.back} href={session.cancelUrl}>← Back to plans</a>
    </main>
  );
}
