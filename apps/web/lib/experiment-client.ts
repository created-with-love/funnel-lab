/**
 * The entry funnel's side of an A/B test between funnels (ADR-005, revised). Tiny on purpose: it runs on the first
 * step of every funnel.
 */
import type { Assignment } from '@funnel-lab/contracts';
import { existingVisitorId, getConsent, saveAnswer } from './funnel-client';

/** Longer than this and the visitor simply continues in the entry funnel (and stays out of the test). */
const ASSIGN_TIMEOUT_MS = 1500;

/** Asked when the first step shows: most funnels have no test, and then the answer costs no wait later. */
export async function testIsRunning(funnelId: string): Promise<boolean> {
  try {
    const res = await fetch(`/api/public/experiments/running?funnelId=${encodeURIComponent(funnelId)}`, { signal: AbortSignal.timeout(ASSIGN_TIMEOUT_MS) });
    return res.ok && ((await res.json()) as { running: boolean }).running;
  } catch {
    return false;
  }
}

/** The landing URL's utm_* tags, for UTM conditions (values with an @ are skipped: no personal data). */
function utm(): Record<string, string> {
  const tags: Record<string, string> = {};
  new URLSearchParams(location.search).forEach((value, key) => {
    if (/^utm_[a-z]{1,20}$/.test(key) && !value.includes('@') && Object.keys(tags).length < 5) tags[key] = value.slice(0, 200);
  });
  return tags;
}

/**
 * After the first step: the URL to continue at if the visitor's group is another funnel, else null (stay here).
 * Only visitors who allowed analytics take part: the visitor id is what keeps their group stable.
 */
export async function joinTest(funnelId: string, stepId: string, answer: string[], shareAnswer: boolean): Promise<string | null> {
  const visitorId = existingVisitorId();
  if (!visitorId || getConsent() !== 'granted') return null;
  try {
    const res = await fetch('/api/public/experiments/assign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // Only choice answers leave the browser (an email never does); the server needs them for answer conditions.
      body: JSON.stringify({ funnelId, visitorId, answer: shareAnswer ? answer : [], utm: utm() }),
      signal: AbortSignal.timeout(ASSIGN_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const next = ((await res.json()) as Assignment).experiment?.next;
    if (!next) return null;
    // The shared first step was answered here; the other funnel's paywall may want to repeat that answer.
    saveAnswer({ id: next.funnelId, version: next.version }, stepId, answer);
    return `/${next.workspace}/${next.slug}/v/${next.version}/${next.stepId}`;
  } catch {
    return null; // timeout or offline: the entry funnel goes on as usual
  }
}
