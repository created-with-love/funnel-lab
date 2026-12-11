'use client';

import type { FakeSessionView } from '@funnel-lab/contracts';
import { useState } from 'react';
import { newTraceparent } from '@/lib/trace';
import styles from './fake-checkout.module.css';

const money = (s: FakeSessionView) => new Intl.NumberFormat('en-US', { style: 'currency', currency: s.currency }).format(s.amountCents / 100);

export function FakeCheckout({ session }: { session: FakeSessionView }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function pay(outcome: 'paid' | 'declined') {
    setBusy(true);
    setError('');
    try {
      const res = await fetch(`/api/fake-provider/sessions/${session.id}/complete`, {
        method: 'POST',
        // The payment's trace: complete → outbox → signed webhook → inbox → processed subscription.
        headers: { 'Content-Type': 'application/json', traceparent: newTraceparent() },
        body: JSON.stringify({ outcome }),
      });
      if (!res.ok) throw new Error();
      location.assign(((await res.json()) as { redirectUrl: string }).redirectUrl);
    } catch {
      setError('Payment could not be processed. Please try again.');
      setBusy(false);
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

      {finished ? (
        <p className={styles.muted}>This checkout is already {session.status}.</p>
      ) : (
        <section className={styles.card} aria-label="Test cards">
          <button type="button" className={styles.pay} disabled={busy} onClick={() => pay('paid')}>
            Pay with test card ···· 4242
          </button>
          <button type="button" className={styles.decline} disabled={busy} onClick={() => pay('declined')}>
            Use declined test card ···· 0002
          </button>
          {error && <p className={styles.error} role="alert">{error}</p>}
        </section>
      )}
      <a className={styles.back} href={session.cancelUrl}>← Back to plans</a>
    </main>
  );
}
