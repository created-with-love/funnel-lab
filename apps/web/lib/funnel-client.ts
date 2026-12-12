/**
 * Browser side of the public funnel: consent, the visitor id, answers and analytics events.
 * Deliberately tiny and dependency-free (no zod, no contracts runtime): it ships on the critical path.
 */
import type { EventName, FunnelEvent } from '@funnel-lab/contracts';

// ---- consent ----

export type Consent = 'granted' | 'denied' | null;
const CONSENT_KEY = 'fl_consent';
const VISITOR_COOKIE = 'fl_vid';
const listeners = new Set<() => void>();

export function getConsent(): Consent {
  try {
    const value = localStorage.getItem(CONSENT_KEY);
    return value === 'granted' || value === 'denied' ? value : null;
  } catch {
    return null; // storage blocked (private mode, strict settings): treat as undecided
  }
}

/** `null` withdraws a decision: the banner asks again (GDPR: withdrawing must be as easy as giving). */
export function setConsent(value: 'granted' | 'denied' | null) {
  try {
    if (value) localStorage.setItem(CONSENT_KEY, value);
    else localStorage.removeItem(CONSENT_KEY);
  } catch {
    /* the choice still applies to this page */
  }
  if (value === 'granted') flush();
  else {
    pending.length = 0; // events collected while undecided are dropped, never sent
    document.cookie = `${VISITOR_COOKIE}=; Max-Age=0; Path=/; SameSite=Lax`;
    // A/B groups remembered per funnel (experiment-client.ts) hold the visitor id: they go with it.
    try {
      for (const key of Object.keys(localStorage)) if (key.startsWith('fl_ab:')) localStorage.removeItem(key);
    } catch {
      /* storage blocked: nothing was stored either */
    }
  }
  listeners.forEach((l) => l());
}

if (typeof window !== 'undefined') {
  // A choice made in another tab applies here too.
  addEventListener('storage', (e) => e.key === CONSENT_KEY && listeners.forEach((l) => l()));
}

export function onConsentChange(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The visitor id if it exists (consent was given), without creating one. */
export function existingVisitorId(): string | undefined {
  return document.cookie.match(/(?:^|; )fl_vid=([0-9a-f-]{36})/)?.[1];
}

/**
 * Random id in a first-party cookie, created only after consent. A cookie rather than localStorage so the
 * server can read it later (A/B assignment in week 4). It identifies a browser, not a person.
 */
function visitorId(): string {
  const existing = existingVisitorId();
  if (existing) return existing;
  const id = crypto.randomUUID();
  const secure = location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${VISITOR_COOKIE}=${id}; Max-Age=31536000; Path=/; SameSite=Lax${secure}`;
  return id;
}

// ---- events ----

type PendingEvent = Omit<FunnelEvent, 'visitorId'>;
const pending: PendingEvent[] = [];
const MAX_PENDING = 200; // a visitor who never answers the banner must not grow memory forever

/** Props must pass the API schema, or the event is dropped: no control characters, ≤ 200 characters (not half an emoji). */
const clean = (value: string) => Array.from(value.replace(/[\u0000-\u001f\u007f]/g, '')).slice(0, 200).join('');
let timer: ReturnType<typeof setTimeout> | undefined;

export function track(funnel: { id: string; version: number }, name: EventName, stepId?: string, props?: Record<string, string>) {
  if (getConsent() === 'denied' || pending.length >= MAX_PENDING) return;
  const cleanProps = props && Object.fromEntries(Object.entries(props).map(([k, v]) => [k, clean(v)]));
  pending.push({
    id: crypto.randomUUID(),
    funnelId: funnel.id,
    version: funnel.version,
    name,
    ...(stepId ? { stepId } : {}),
    ...(cleanProps && Object.keys(cleanProps).length > 0 ? { props: cleanProps } : {}),
    occurredAt: new Date().toISOString(),
  });
  // Undecided: keep events in memory; they are sent if the visitor accepts, dropped if they decline.
  if (getConsent() === 'granted') {
    clearTimeout(timer);
    timer = setTimeout(flush, 1000); // batch the events of one interaction into one request
  }
}

/**
 * sendBeacon survives page unloads and never blocks navigation. It goes to `/e` on our own origin,
 * which Next.js rewrites to the API: first-party, no CORS, not on tracker blocklists.
 */
function flush() {
  clearTimeout(timer);
  if (pending.length === 0 || getConsent() !== 'granted') return;
  const vid = visitorId();
  while (pending.length > 0) {
    const events = pending.splice(0, 50).map((e) => ({ ...e, visitorId: vid }));
    const body = new Blob([JSON.stringify({ events })], { type: 'application/json' });
    if (!navigator.sendBeacon?.('/e', body)) void fetch('/e', { method: 'POST', body, keepalive: true }).catch(() => {});
  }
}

if (typeof window !== 'undefined') {
  // The last chance to send: tab hidden, closed or put in the back/forward cache.
  addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && flush());
  addEventListener('pagehide', flush);
}

// ---- answers (this tab only, never sent to the server) ----

const answersKey = (funnel: { id: string; version: number }) => `fl:${funnel.id}:${funnel.version}`;
export type Answers = Record<string, string[]>;

export function readAnswers(funnel: { id: string; version: number }): Answers {
  try {
    return JSON.parse(sessionStorage.getItem(answersKey(funnel)) ?? '{}') as Answers;
  } catch {
    return {};
  }
}

export function saveAnswer(funnel: { id: string; version: number }, stepId: string, answer: string[]) {
  try {
    sessionStorage.setItem(answersKey(funnel), JSON.stringify({ ...readAnswers(funnel), [stepId]: answer }));
  } catch {
    /* storage blocked: the funnel still works, the paywall just cannot repeat the answers */
  }
}

/** utm_* tags from the landing URL, attached to the first step view only. Values with an `@` are skipped: newsletters
 *  sometimes put the reader's email into a utm tag, and events never carry personal data. */
export function utmProps(): Record<string, string> {
  const props: Record<string, string> = {};
  new URLSearchParams(location.search).forEach((value, key) => {
    if (/^utm_[a-z]{1,20}$/.test(key) && !value.includes('@') && Object.keys(props).length < 5) props[key] = value;
  });
  return props;
}
