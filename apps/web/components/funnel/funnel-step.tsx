'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import { preload } from 'react-dom';
import { forgetTest, joinTest, rememberedTest, testIsRunning } from '@/lib/experiment-client';
import { saveAnswer, track, utmProps } from '@/lib/funnel-client';
import type { StepProps } from '@/lib/public-api';
import styles from './funnel.module.css';
import { Paywall } from './paywall';

/** One step of a public funnel. Rendered on the server; this island only adds the interaction. */
export function FunnelStep({ funnel, step, isFirst, progress, next, prefetch, answerLabels, emailStepId }: StepProps) {
  const router = useRouter();
  const viewed = useRef(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [email, setEmail] = useState('');
  // A/B test on this entry funnel (first step only): asked when the step shows, joined when it is answered.
  const testRunning = useRef<Promise<boolean | null> | null>(null);
  const [joining, setJoining] = useState(false);
  const completing = useRef(false); // a ref, not state: clicks before the next render must see it too

  useEffect(() => {
    if (viewed.current) return; // React strict mode runs effects twice in development
    viewed.current = true;
    track(funnel, 'step_view', step.id, isFirst ? utmProps() : undefined);
    if (isFirst) testRunning.current = testIsRunning(funnel.id);
    // While the visitor reads this step, fetch every step it can lead to, and their images.
    // 'full': the step's data too, not only the route tree (the default for pages that are not prerendered at build).
    prefetch.urls.forEach((url) => router.prefetch(url, { kind: 'full' }));
    prefetch.images.forEach((src) => preload(src, { as: 'image' }));
  }, [funnel, step, isFirst, prefetch, router]);

  // Open again for each step shown (also when Back brings a kept page back: effects run again then).
  useEffect(() => {
    completing.current = false;
  }, [step.id]);

  async function complete(answer: string[], props?: Record<string, string>) {
    // Every step, not only the first: a double click would send step_complete twice and push twice.
    if (completing.current) return;
    completing.current = true;
    saveAnswer(funnel, step.id, answer);
    track(funnel, 'step_complete', step.id, props);
    if (isFirst && testRunning.current) {
      setJoining(true);
      const running = await testRunning.current;
      // Unknown (the API did not answer): a returning visitor keeps the group this browser remembers.
      const elsewhere = running
        ? await joinTest(funnel.id, step.id, answer, step.type === 'single' || step.type === 'multi')
        : running === null
          ? rememberedTest(funnel.id, step.id, answer)
          : (forgetTest(funnel.id), null); // no test any more: a remembered group must not outlive it
      if (elsewhere) return router.push(elsewhere); // another group's funnel, from its second step
      setJoining(false);
    }
    const to = next.byOption.find((r) => answer.includes(r.optionId))?.to ?? next.fallback;
    if (to) router.push(`/${funnel.workspace}/${funnel.slug}/v/${funnel.version}/${to}`);
    else completing.current = false; // nowhere to go (a broken route): nothing to guard
  }

  const theme = { '--primary': funnel.theme.primary, '--radius': `${funnel.theme.radius}px` } as CSSProperties;

  return (
    <main className={styles.page} style={theme} aria-busy={joining || undefined}>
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
            <button key={o.id} type="button" className={styles.option} disabled={joining} onClick={() => void complete([o.id], { answer: o.id })}>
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
            void complete(selected, { answer: selected.join(',') });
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
          <button className={styles.cta} disabled={selected.length === 0 || joining}>Continue</button>
        </form>
      )}

      {step.type === 'info' && (
        <div className={styles.stack}>
          {step.image && <img className={styles.image} src={step.image} alt="" width={640} height={360} fetchPriority="high" />}
          <p className={styles.body}>{step.body}</p>
          <button type="button" className={styles.cta} disabled={joining} onClick={() => void complete([])}>Continue</button>
        </div>
      )}

      {step.type === 'email' && (
        <form
          className={styles.stack}
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            // The address stays in this tab until checkout (week 3); events never carry it.
            void complete([email.trim()]);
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

      {step.type === 'paywall' && <Paywall funnel={funnel} step={step} answerLabels={answerLabels} emailStepId={emailStepId} />}
    </main>
  );
}
