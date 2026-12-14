'use client';

import { RegisterRequest } from '@funnel-lab/contracts';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState, type FormEvent } from 'react';
import { BotCheck, GoogleIcon, PasswordInput, useAuthPage, waitLabel } from '@/components/auth/auth-kit';
import { api, ApiError } from '@/lib/api';
import { ensureAwake } from '@/lib/server-wake';

function RegisterForm() {
  const router = useRouter();
  const next = useSearchParams().get('next') ?? '/admin';
  const page = useAuthPage(next);
  const { options, optionsError, wake, bot } = page;
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'google' | 'register' | null>(null);
  const disabled = busy !== null || !page.ready;

  async function run(action: 'google' | 'register', work: () => Promise<void>) {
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

  function submit(e: FormEvent) {
    e.preventDefault();
    // Same zod schema as the API: the first problem, in plain words.
    const parsed = RegisterRequest.safeParse({ email, password });
    if (!parsed.success) {
      const issue = parsed.error.issues[0]!;
      return setError(issue.path[0] === 'email' ? 'Enter a valid email' : `Password: ${issue.message.toLowerCase()}`);
    }
    void run('register', async () => {
      await api('/auth/register', { method: 'POST', body: { ...parsed.data, turnstileToken: bot.take() } });
      router.replace(page.target);
    });
  }

  const loginHref = next === '/admin' ? '/admin/login' : `/admin/login?next=${encodeURIComponent(next)}`;

  return (
    <main className="container" style={{ maxWidth: 440, paddingTop: 80 }}>
      <div className="card stack">
        <h1>Create an account</h1>
        <p className="muted small" style={{ margin: 0 }}>
          Your workspace starts with sample funnels and A/B tests to explore. Everything you create is kept in your account.
        </p>
        {!options && !optionsError && <p className="muted">Loading…</p>}
        {optionsError && <p className="error" role="alert">{optionsError}</p>}

        {options?.google && (
          <>
            <button type="button" className="btn btn-google" onClick={() => void run('google', page.google)} disabled={disabled}>
              <GoogleIcon />
              {waitLabel('Sign up with Google', busy === 'google', wake)}
            </button>
            <div className="divider">or with email and a password</div>
          </>
        )}

        {options && (
          <form className="stack" onSubmit={submit} noValidate>
            <label>
              Email
              <input className="input" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
            </label>
            <PasswordInput value={password} onChange={setPassword} autoComplete="new-password" />
            <button className="btn btn-primary" disabled={disabled}>{waitLabel('Create account', busy === 'register', wake)}</button>
          </form>
        )}
        {error && <p className="error" role="alert">{error}</p>}

        {options && (
          <p className="small" style={{ margin: 0 }}>
            Already have an account? <Link href={loginHref}>Sign in</Link>
          </p>
        )}
        <p className="muted small" style={{ margin: 0 }}>
          By creating an account you accept the <a href="/terms">terms</a> and the <a href="/privacy">privacy policy</a>.
        </p>
        <BotCheck bot={bot} show={Boolean(options)} />
      </div>
    </main>
  );
}

export default function RegisterPage() {
  return (
    <Suspense>
      <RegisterForm />
    </Suspense>
  );
}
