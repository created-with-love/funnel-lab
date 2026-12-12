/**
 * The entry funnel's side of an A/B test between funnels (ADR-005, revised). Tiny on purpose: it runs on the first
 * step of every funnel.
 */
import type { Assignment } from '@funnel-lab/contracts';
import { existingVisitorId, getConsent, saveAnswer } from './funnel-client';

/** Longer than this and the visitor simply continues in the entry funnel (and stays out of the test). */
const ASSIGN_TIMEOUT_MS = 1500;

/**
 * Asked when the first step shows: most funnels have no test, and then the answer costs no wait later.
 * Null when the API did not answer (cold start, 429): then only a remembered group applies (`rememberedTest`).
 */
export async function testIsRunning(funnelId: string): Promise<boolean | null> {
  try {
    const res = await fetch(`/api/public/experiments/running?funnelId=${encodeURIComponent(funnelId)}`, { signal: AbortSignal.timeout(ASSIGN_TIMEOUT_MS) });
    return res.ok ? ((await res.json()) as { running: boolean }).running : null;
  } catch {
    return null;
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

type Next = NonNullable<NonNullable<Assignment['experiment']>['next']>;
/** The group this browser got last time, per entry funnel: the server stores it too, but may be slow or say 429. */
interface Remembered {
  experimentId: string;
  visitorId: string;
  /** Null: group A (stays in the entry funnel). */
  next: Next | null;
  /** The answer `next.stepId` was computed for: another answer may lead elsewhere in the group's funnel. */
  answer: string[];
  /** When it was stored: an old copy is not trusted (the test may have ended or changed meanwhile). */
  at: number;
}
const REMEMBER_MS = 7 * 24 * 3600_000;
const rememberKey = (funnelId: string) => `fl_ab:${funnelId}`;

function remembered(funnelId: string, visitorId: string): Remembered | null {
  try {
    const value = JSON.parse(localStorage.getItem(rememberKey(funnelId)) ?? 'null') as Remembered | null;
    // A new visitor id (cookie cleared) is a new visitor; an old copy may describe a test that is over.
    return value?.visitorId === visitorId && Date.now() - value.at < REMEMBER_MS ? value : null;
  } catch {
    return null;
  }
}

/** The server said no test runs on this funnel: a remembered group must not outlive the test. */
export const forgetTest = (funnelId: string) => remember(funnelId, null);

function remember(funnelId: string, value: Remembered | null) {
  try {
    if (value) localStorage.setItem(rememberKey(funnelId), JSON.stringify(value));
    else localStorage.removeItem(rememberKey(funnelId));
  } catch {
    // storage blocked (private mode, quota): the server's record still decides when it answers
  }
}

const nextUrl = (next: Next) => `/${next.workspace}/${next.slug}/v/${next.version}/${next.stepId}`;

/** Where the remembered group continues (null: group A, or nothing remembered), without asking the server. */
export function rememberedTest(funnelId: string, stepId: string, answer: string[]): string | null {
  const visitorId = existingVisitorId();
  if (!visitorId || getConsent() !== 'granted') return null;
  const last = remembered(funnelId, visitorId);
  if (!last?.next) return null;
  saveAnswer({ id: last.next.funnelId, version: last.next.version }, stepId, answer);
  // A different answer may lead elsewhere in the group's funnel, and only the server knows its graph:
  // open that funnel at the shared first step instead, where the visitor answers again.
  const same = last.answer.length > 0 && JSON.stringify(last.answer) === JSON.stringify(answer);
  return nextUrl(same ? last.next : { ...last.next, stepId });
}

/**
 * After the first step: the URL to continue at if the visitor's group is another funnel, else null (stay here).
 * Only visitors who allowed analytics take part: the visitor id is what keeps their group stable. The others are
 * only asked where to go (an ended test may ship its winner to everyone), under a throwaway id, and nothing is kept.
 *
 * The server decides and stores the group; the browser keeps a copy. When the server cannot answer in time (a cold
 * start) or refuses (429: many visitors behind one NAT), a returning visitor of group B goes on in B instead of
 * silently landing in A, which would mix the groups' numbers.
 */
export async function joinTest(funnelId: string, stepId: string, answer: string[], shareAnswer: boolean): Promise<string | null> {
  const consented = getConsent() === 'granted' && existingVisitorId();
  const visitorId = consented || crypto.randomUUID();
  let assignment: Assignment;
  try {
    const res = await fetch('/api/public/experiments/assign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // Only choice answers leave the browser (an email never does); the server needs them for answer conditions.
      body: JSON.stringify({ funnelId, visitorId, answer: shareAnswer ? answer : [], utm: utm(), participate: !!consented }),
      signal: AbortSignal.timeout(ASSIGN_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`assign answered ${res.status}`);
    assignment = (await res.json()) as Assignment;
  } catch {
    // Timeout, offline or refused: the remembered group, else the entry funnel goes on as usual (out of the test).
    return consented ? rememberedTest(funnelId, stepId, answer) : null;
  }

  const exp = assignment.experiment;
  // Not in a test (none running, conditions not met): forget an old group, the server is the source of truth.
  // Only choice answers are kept, like what is sent: an email typed on the first step never lands in storage.
  if (consented) remember(funnelId, exp ? { experimentId: exp.id, visitorId, next: exp.next, answer: shareAnswer ? answer : [], at: Date.now() } : null);
  if (!exp?.next) return null;
  // The shared first step was answered here; the other funnel's paywall may want to repeat that answer.
  saveAnswer({ id: exp.next.funnelId, version: exp.next.version }, stepId, answer);
  return nextUrl(exp.next);
}
