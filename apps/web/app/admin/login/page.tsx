'use client';

import { AdminPath, MagicLinkRequest, type AuthOptions } from '@funnel-lab/contracts';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState, type FormEvent } from 'react';
import { useTurnstile } from '@/components/auth/turnstile';
import { api, ApiError } from '@/lib/api';
import { ensureAwake, useServerWake } from '@/lib/server-wake';

const GOOGLE_ERRORS: Record<string, string> = {
  'google-cancelled': 'Google sign-in was cancelled. Pick an account to continue.',
  'google-failed': 'Google sign-in did not finish. Try again.',
};

type Action = 'google' | 'email' | 'demo';

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const next = params.get('next') ?? '/admin';
  const autoDemo = /^\/admin\/demo(\/|$)/.test(next);
  const [options, setOptions] = useState<AuthOptions | null>(null);
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(GOOGLE_ERRORS[params.get('error') ?? ''] ?? null);
  // Separate from the sign-in error: a busy demo (429, or 503 when the sandbox cap is reached) is not a wrong address.
  const [demoError, setDemoError] = useState<{ busy: boolean; text: string } | null>(null);
  const [devLink, setDevLink] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState<Action | null>(null);
  const wake = useServerWake();
  const bot = useTurnstile(options?.turnstileSiteKey);

  // What this deployment offers; the first request also wakes a sleeping API (the notice explains the wait).
  // Again once a wake-up that had given up succeeds ("Try again" in the notice).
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

  const waitLabel = (label: string, action: Action) =>
    busy !== action ? label : wake.status === 'waking' ? `Waiting for the server… ${wake.seconds} s` : 'One moment…';
  const disabled = busy !== null || !options || !bot.ready;

  async function google() {
    setBusy('google');
    setError(null);
    try {
      await ensureAwake();
      const target = AdminPath.safeParse(next);
      const { url } = await api<{ url: string }>('/auth/google', {
        method: 'POST',
        body: { turnstileToken: bot.take(), ...(target.success && !autoDemo ? { next: target.data } : {}) },
      });
      window.location.assign(url);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong');
      setBusy(null);
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    // Same zod schema as the API: instant feedback, and the server still validates.
    const parsed = MagicLinkRequest.safeParse({ email });
    if (!parsed.success) return setError('Enter a valid email');
    setBusy('email');
    setError(null);
    try {
      await ensureAwake();
      const res = await api<{ sent: boolean; devLink?: string }>('/auth/magic-link', {
        method: 'POST',
        body: { ...parsed.data, turnstileToken: bot.take() },
      });
      setSent(true);
      setDevLink(res.devLink ?? null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong');
    } finally {
      setBusy(null);
    }
  }

  /** A personal copy of the demo with full rights: create, edit, start and pause anything. */
  async function sandbox() {
    setBusy('demo');
    setDemoError(null);
    try {
      await ensureAwake();
      const { workspace } = await api<{ workspace: string }>('/auth/sandbox', { method: 'POST', body: { turnstileToken: bot.take() } });
      router.replace(next.startsWith('/admin/demo/experiments') ? `/admin/${workspace}/experiments` : `/admin/${workspace}`);
    } catch (err) {
      const busy = err instanceof ApiError && (err.status === 429 || err.status === 503);
      setDemoError({ busy, text: err instanceof ApiError ? err.message : 'Demo is unavailable' });
      setBusy(null);
    }
  }

  // /admin/demo is the link we hand out: arriving there signed out goes straight into a fresh copy of the demo,
  // as soon as the server is up and the bot check has passed.
  const started = useRef(false);
  useEffect(() => {
    if (autoDemo && options && bot.ready && !started.current) {
      started.current = true;
      void sandbox();
    }
  });

  const ownAccount = options && (options.google || options.email);

  return (
    <main className="container" style={{ maxWidth: 440, paddingTop: 80 }}>
      <div className="card stack">
        <h1>Sign in</h1>
        {!options && !optionsError && <p className="muted">Loading sign-in options…</p>}
        {optionsError && <p className="error" role="alert">{optionsError}</p>}

        {options?.google && (
          <button type="button" className="btn btn-google" onClick={google} disabled={disabled}>
            <GoogleIcon />
            {waitLabel('Continue with Google', 'google')}
          </button>
        )}

        {options?.email && options.google && <div className="divider">or with a link by email</div>}
        {options?.email &&
          (sent ? (
            <div className="stack">
              <p>We sent a sign-in link to <b>{email}</b>. It works once and expires in 15 minutes.</p>
              {devLink && (
                <p className="notice">
                  Email delivery is not connected yet. <a href={`${devLink}&next=${encodeURIComponent(next)}`}>Open the sign-in link</a>
                </p>
              )}
            </div>
          ) : (
            <form className="stack" onSubmit={submit} noValidate>
              <label>
                Email
                <input className="input" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
              </label>
              <button className="btn btn-primary" disabled={disabled}>{waitLabel('Send me a link', 'email')}</button>
            </form>
          ))}

        {error && <p className="error" role="alert">{error}</p>}
        {ownAccount && (
          <p className="muted small" style={{ margin: 0 }}>
            New here? The first sign-in creates your account and an empty workspace of your own. By signing in you accept
            the <a href="/terms">terms</a> and the <a href="/privacy">privacy policy</a>.
          </p>
        )}
        {options && !ownAccount && (
          <p className="muted small" style={{ margin: 0 }}>
            Personal accounts are not open on this deployment yet. The demo below has every feature.
          </p>
        )}

        <hr style={{ border: 0, borderTop: '1px solid var(--border)', width: '100%' }} />
        <div className="stack" style={{ gap: 6 }}>
          <button className="btn btn-primary" onClick={sandbox} disabled={disabled}>
            {waitLabel('Try the demo: your own workspace', 'demo')}
          </button>
          {demoError && (
            <p className={demoError.busy ? 'notice' : 'error'} role="alert" style={{ margin: 0 }}>
              {demoError.text}
            </p>
          )}
          <p className="muted small" style={{ margin: 0 }}>
            A private copy with sample funnels and A/B tests, no sign-up. Change anything; it is deleted after 24 hours.
          </p>
        </div>

        {/* Cloudflare's widget: empty unless Cloudflare wants a click from this visitor. */}
        <div ref={bot.ref} />
        {bot.enabled && !bot.ready && !bot.failed && options && <p className="muted small" style={{ margin: 0 }}>Checking that you are not a bot…</p>}
        {bot.failed && (
          <p className="error" role="alert">
            The bot check (Cloudflare Turnstile) could not run. Allow challenges.cloudflare.com in your blocker, or reload the page.
          </p>
        )}
      </div>
    </main>
  );
}

function GoogleIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}
