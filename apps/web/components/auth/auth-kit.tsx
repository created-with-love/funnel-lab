'use client';

import { AdminPath, type AuthOptions } from '@funnel-lab/contracts';
import { useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { ensureAwake, useServerWake } from '@/lib/server-wake';
import { useTurnstile } from './turnstile';

/** Shared by the sign-in and sign-up pages: what this deployment offers, the bot check, the server wake-up, Google. */
export function useAuthPage(next: string) {
  const [options, setOptions] = useState<AuthOptions | null>(null);
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const wake = useServerWake();
  const bot = useTurnstile(options?.turnstileSiteKey);

  // The first request also wakes a sleeping API (the notice explains the wait); again once a wake-up that had given up
  // succeeds ("Try again" in the notice).
  useEffect(() => {
    if (options || (optionsError && wake.status !== 'ready')) return;
    let cancelled = false;
    setOptionsError(null);
    ensureAwake()
      .then(() => api<AuthOptions>('/auth/options'))
      .then((o) => !cancelled && setOptions(o))
      .catch((err) => !cancelled && setOptionsError(err instanceof ApiError ? err.message : 'The server is not answering. Reload the page in a minute.'));
    return () => {
      cancelled = true;
    };
  }, [wake.status]);

  /** Where to land after signing in: only admin pages, and not the shared demo link. */
  const target = (() => {
    const parsed = AdminPath.safeParse(next);
    return parsed.success && !/^\/admin\/demo(\/|$)/.test(next) ? parsed.data : undefined;
  })();

  async function google() {
    await ensureAwake();
    const { url } = await api<{ url: string }>('/auth/google', { method: 'POST', body: { turnstileToken: bot.take(), ...(target ? { next: target } : {}) } });
    window.location.assign(url);
  }

  return { options, optionsError, wake, bot, target: target ?? '/admin', google, ready: Boolean(options) && bot.ready };
}

export function BotCheck({ bot, show }: { bot: ReturnType<typeof useTurnstile>; show: boolean }) {
  return (
    <>
      {/* Cloudflare's widget: empty unless Cloudflare wants a click from this visitor. */}
      <div ref={bot.ref} />
      {show && bot.enabled && !bot.ready && !bot.failed && <p className="muted small" style={{ margin: 0 }}>Checking that you are not a bot…</p>}
      {bot.failed && (
        <p className="error" role="alert">
          The bot check (Cloudflare Turnstile) could not run. Allow challenges.cloudflare.com in your blocker, or reload the page.
        </p>
      )}
    </>
  );
}

export function GoogleIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

export function waitLabel(label: string, mine: boolean, wake: { status: string; seconds: number }) {
  if (!mine) return label;
  return wake.status === 'waking' ? `Waiting for the server… ${wake.seconds} s` : 'One moment…';
}

export function PasswordInput({ value, onChange, autoComplete }: { value: string; onChange: (v: string) => void; autoComplete: 'current-password' | 'new-password' }) {
  const [shown, setShown] = useState(false);
  return (
    <div className="stack" style={{ gap: 4 }}>
      <label htmlFor={autoComplete}>Password</label>
      <div style={{ position: 'relative' }}>
      <input
        id={autoComplete}
        className="input"
        type={shown ? 'text' : 'password'}
        autoComplete={autoComplete}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        required
        style={{ paddingRight: 64 }}
      />
      <button type="button" className="link-button small muted" aria-label={shown ? 'Hide password' : 'Show password'} onClick={() => setShown((s) => !s)} style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)' }}>
        {shown ? 'Hide' : 'Show'}
      </button>
      </div>
      {autoComplete === 'new-password' && <span className="muted small">At least 8 characters.</span>}
    </div>
  );
}
