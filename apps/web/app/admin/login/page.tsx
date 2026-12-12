'use client';

import { MagicLinkRequest } from '@funnel-lab/contracts';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState, type FormEvent } from 'react';
import { api, ApiError } from '@/lib/api';

function LoginForm() {
  const router = useRouter();
  const next = useSearchParams().get('next') ?? '/admin';
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  // Separate from the email error: a busy demo (429, or 503 when the sandbox cap is reached) is not a wrong address.
  const [demoError, setDemoError] = useState<{ busy: boolean; text: string } | null>(null);
  const [devLink, setDevLink] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    // Same zod schema as the API: instant feedback, and the server still validates.
    const parsed = MagicLinkRequest.safeParse({ email });
    if (!parsed.success) return setError('Enter a valid email');
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ sent: boolean; devLink?: string }>('/auth/magic-link', { method: 'POST', body: parsed.data });
      setSent(true);
      setDevLink(res.devLink ?? null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  }

  /** A personal copy of the demo with full rights: create, edit, start and pause anything. */
  async function sandbox() {
    setBusy(true);
    setDemoError(null);
    try {
      const { workspace } = await api<{ workspace: string }>('/auth/sandbox', { method: 'POST' });
      router.replace(next.startsWith('/admin/demo/experiments') ? `/admin/${workspace}/experiments` : `/admin/${workspace}`);
    } catch (err) {
      const busy = err instanceof ApiError && (err.status === 429 || err.status === 503);
      setDemoError({ busy, text: err instanceof ApiError ? err.message : 'Demo is unavailable' });
      setBusy(false);
    }
  }

  // /admin/demo is the link we hand out: arriving there signed out goes straight into a fresh copy of the demo.
  const autoDemo = /^\/admin\/demo(\/|$)/.test(next);
  const started = useRef(false);
  useEffect(() => {
    if (autoDemo && !started.current) {
      started.current = true;
      void sandbox();
    }
  });

  return (
    <main className="container" style={{ maxWidth: 440, paddingTop: 80 }}>
      <div className="card stack">
        <h1>Sign in</h1>
        {sent ? (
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
            {error && <p className="error" role="alert">{error}</p>}
            <button className="btn btn-primary" disabled={busy}>Send me a link</button>
          </form>
        )}
        <hr style={{ border: 0, borderTop: '1px solid var(--border)', width: '100%' }} />
        <div className="stack" style={{ gap: 6 }}>
          <button className="btn btn-primary" onClick={sandbox} disabled={busy}>
            Try the demo: your own workspace
          </button>
          {demoError && (
            <p className={demoError.busy ? 'notice' : 'error'} role="alert" style={{ margin: 0 }}>
              {demoError.text}
            </p>
          )}
          <p className="muted small" style={{ margin: 0 }}>
            A private copy with two funnels and a running A/B test. Change anything; it is deleted after 24 hours.
          </p>
        </div>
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
