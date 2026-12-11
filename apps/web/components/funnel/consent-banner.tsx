'use client';

import { useSyncExternalStore } from 'react';
import { getConsent, onConsentChange, setConsent } from '@/lib/funnel-client';
import styles from './funnel.module.css';

/**
 * Asks once, before any analytics leave the browser. Fixed to the bottom of the viewport, so appearing after
 * hydration shifts nothing (CLS = 0). Until the visitor decides, events wait in memory; "No" drops them.
 */
export function ConsentBanner() {
  // On the server there is no choice to read; `undefined` keeps the banner out of the HTML (no flash for returning visitors).
  const consent = useSyncExternalStore(onConsentChange, getConsent, () => undefined);
  if (consent === undefined) return null;
  if (consent !== null) {
    // The decision can be changed at any time (and withdrawn as easily as it was given).
    return (
      <button type="button" className={styles.privacy} onClick={() => setConsent(null)}>
        Analytics: {consent === 'granted' ? 'on' : 'off'} · change
      </button>
    );
  }
  return (
    <section className={styles.consent} aria-label="Analytics consent">
      <p>We count anonymous step views to improve this quiz. No ads, no third parties.</p>
      <div className={styles.consentActions}>
        <button type="button" onClick={() => setConsent('denied')}>No, thanks</button>
        <button type="button" className={styles.consentAccept} onClick={() => setConsent('granted')}>Allow</button>
      </div>
    </section>
  );
}
