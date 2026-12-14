'use client';

import { MagicLinkRequest, PasswordLoginRequest } from '@funnel-lab/contracts';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState, type FormEvent } from 'react';
import { BotCheck, GoogleIcon, PasswordInput, useAuthPage, waitLabel } from '@/components/auth/auth-kit';
import { api, ApiError } from '@/lib/api';
import { ensureAwake } from '@/lib/server-wake';

const GOOGLE_ERRORS: Record<string, string> = {
  'google-cancelled': 'Google sign-in was cancelled. Pick an account to continue.',
  'google-failed': 'Google sign-in did not finish. Try again.',
};

type Action = 'google' | 'password' | 'link' | 'demo';

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const next = params.get('next') ?? '/admin';
  const autoDemo = /^\/admin\/demo(\/|$)/.test(next);
  const page = useAuthPage(next);
  const { options, optionsError, wake, bot } = page;
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  // Email links exist only where email delivery does (development, tests); the password form is the default.
  const [mode, setMode] = useState<'password' | 'link'>('password');
  const [error, setError] = useState<string | null>(GOOGLE_ERRORS[params.get('error') ?? ''] ?? null);
  // Separate from the sign-in error: a busy demo (429, or 503 when the sandbox cap is reached) is not a wrong password.
  const [demoError, setDemoError] = useState<{ busy: boolean; text: string } | null>(null);
  const [devLink, setDevLink] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState<Action | null>(null);

  const label = (text: string, action: Action) => waitLabel(text, busy === action, wake);
  const disabled = busy !== null || !page.ready;

  async function run(action: Action, work: () => Promise<void>) {
    setBusy(action);
    setError(null);
    try {
      await ensureAwake();
      await work();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong');
      setBusy(null);
    }
  }

  function signIn(e: FormEvent) {
    e.preventDefault();
    // Same zod schema as the API: instant feedback, and the server still validates.
    const parsed = PasswordLoginRequest.safeParse({ email, password });
    if (!parsed.success) return setError('Enter your email and password');
    void run('password', async () => {
      await api('/auth/login', { method: 'POST', body: { ...parsed.data, turnstileToken: bot.take() } });
      router.replace(page.target);
    });
  }

  function sendLink(e: FormEvent) {
    e.preventDefault();
    const parsed = MagicLinkRequest.safeParse({ email });
    if (!parsed.success) return setError('Enter a valid email');
    void run('link', async () => {
      const res = await api<{ sent: boolean; devLink?: string }>('/auth/magic-link', { method: 'POST', body: { ...parsed.data, turnstileToken: bot.take() } });
      setSent(true);
      setDevLink(res.devLink ?? null);
      setBusy(null);
    });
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
    if (autoDemo && page.ready && !started.current) {
      started.current = true;
      void sandbox();
    }
  });

  const registerHref = next === '/admin' ? '/admin/register' : `/admin/register?next=${encodeURIComponent(next)}`;

  return (
    <main className="container" style={{ maxWidth: 440, paddingTop: 80 }}>
      <div className="card stack">
        <h1>Sign in</h1>
        {!options && !optionsError && <p className="muted">Loading sign-in options…</p>}
        {optionsError && <p className="error" role="alert">{optionsError}</p>}

        {options?.google && (
          <>
            <button type="button" className="btn btn-google" onClick={() => void run('google', page.google)} disabled={disabled}>
              <GoogleIcon />
              {label('Continue with Google', 'google')}
            </button>
            <div className="divider">or with email</div>
          </>
        )}

        {options && mode === 'password' && (
          <form className="stack" onSubmit={signIn} noValidate>
            <label>
              Email
              <input className="input" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
            </label>
            <PasswordInput value={password} onChange={setPassword} autoComplete="current-password" />
            <button className="btn btn-primary" disabled={disabled}>{label('Sign in', 'password')}</button>
          </form>
        )}

        {options && mode === 'link' &&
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
            <form className="stack" onSubmit={sendLink} noValidate>
              <label>
                Email
                <input className="input" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
              </label>
              <button className="btn btn-primary" disabled={disabled}>{label('Send me a link', 'link')}</button>
            </form>
          ))}

        {error && <p className="error" role="alert">{error}</p>}
        {options && (
          <p className="small" style={{ margin: 0 }}>
            No account yet? <Link href={registerHref}>Create one</Link>
            {options.email && (
              <>
                {' · '}
                <button type="button" className="link-button" onClick={() => { setMode(mode === 'password' ? 'link' : 'password'); setError(null); }}>
                  {mode === 'password' ? 'Email me a sign-in link instead' : 'Use a password instead'}
                </button>
              </>
            )}
          </p>
        )}
        <p className="muted small" style={{ margin: 0 }}>
          By signing in you accept the <a href="/terms">terms</a> and the <a href="/privacy">privacy policy</a>.
        </p>

        <hr style={{ border: 0, borderTop: '1px solid var(--border)', width: '100%' }} />
        <div className="stack" style={{ gap: 6 }}>
          <button className="btn" onClick={sandbox} disabled={disabled}>
            {label('Try the demo without an account', 'demo')}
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
        <BotCheck bot={bot} show={Boolean(options)} />
      </div>
    </main>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}
