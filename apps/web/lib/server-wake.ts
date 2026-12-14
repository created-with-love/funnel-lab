'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';

/**
 * The demo API runs on a free host that sleeps after 15 minutes without requests; the first request after that waits
 * while it boots (30–60 s, sometimes more). Without a word from the page that looks like a hang. This pings the
 * API's liveness check once per page load (and again after a long idle), and lets the page say what is going on.
 */
export type WakeStatus = 'checking' | 'waking' | 'ready' | 'down';

/** Quicker than this is a normal request: no notice, so an awake server never flashes one. */
const SLOW_MS = 1_500;
const ATTEMPT_TIMEOUT_MS = 25_000;
const GIVE_UP_MS = 180_000;
/** The host sleeps after 15 idle minutes; a page left open longer checks again before the next action. */
const FRESH_MS = 10 * 60_000;

let state: { status: WakeStatus; startedAt: number } = { status: 'checking', startedAt: 0 };
let pending: Promise<void> | null = null;
let lastOk = 0;
const listeners = new Set<() => void>();

function set(status: WakeStatus) {
  if (state.status === status) return;
  state = { ...state, status };
  listeners.forEach((l) => l());
}

async function ping(): Promise<boolean> {
  try {
    const res = await fetch('/api/healthz', { cache: 'no-store', signal: AbortSignal.timeout(ATTEMPT_TIMEOUT_MS) });
    return res.ok;
  } catch {
    return false;
  }
}

/** Resolves once the API answers (or after giving up: the action then runs and shows its own error). */
export function ensureAwake(): Promise<void> {
  if (Date.now() - lastOk < FRESH_MS) return Promise.resolve();
  pending ??= (async () => {
    state = { status: 'checking', startedAt: Date.now() };
    listeners.forEach((l) => l());
    const slow = setTimeout(() => set('waking'), SLOW_MS);
    try {
      while (Date.now() - state.startedAt < GIVE_UP_MS) {
        if (await ping()) {
          lastOk = Date.now();
          set('ready');
          return;
        }
        // A booting host answers 502/503 at once; do not hammer it.
        await new Promise((r) => setTimeout(r, 2_000));
      }
      set('down');
    } finally {
      clearTimeout(slow);
      pending = null;
    }
  })();
  return pending;
}

export function useServerWake() {
  const current = useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => state,
    () => state,
  );
  // Seconds since the wait began, ticking only while there is something to show.
  const [, tick] = useState(0);
  useEffect(() => {
    if (current.status !== 'waking') return;
    const id = setInterval(() => tick((n) => n + 1), 1_000);
    return () => clearInterval(id);
  }, [current.status]);
  return { status: current.status, seconds: Math.round((Date.now() - current.startedAt) / 1000) };
}
