import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { AdminPath } from '@funnel-lab/contracts';
import { ENV, type Env } from '../config/env';

const AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);
/** Lives only between "Continue with Google" and Google sending the browser back. */
export const OAUTH_COOKIE = 'fl_oauth';
export const OAUTH_COOKIE_TTL_MS = 10 * 60 * 1000;

/** Any reason the sign-in did not finish; the browser goes back to the sign-in page with a short code. */
export class GoogleSignInError extends Error {
  constructor(readonly code: 'cancelled' | 'failed', message: string) {
    super(message);
  }
}

const b64url = (buf: Buffer) => buf.toString('base64url');

/**
 * "Sign in with Google": OAuth 2.0 authorization code flow with PKCE, done by the API (the client secret never reaches
 * the browser). The first sign-in creates the account and a personal workspace, the same as the first email link.
 *
 * - `state` (in an httpOnly cookie and in the URL) ties Google's answer to the browser that started it: no login CSRF.
 * - PKCE ties the code to the same start, so a leaked code alone is useless.
 * - The ID token comes straight from Google's token endpoint over TLS, so its claims are trusted without checking its
 *   signature (OpenID Connect Core 3.1.3.7); issuer, audience, expiry and a verified email are still checked.
 */
@Injectable()
export class GoogleAuth {
  private readonly logger = new Logger('GoogleAuth');

  constructor(@Inject(ENV) private readonly env: Env) {}

  get enabled() {
    return Boolean(this.env.GOOGLE_CLIENT_ID && this.env.GOOGLE_CLIENT_SECRET);
  }

  /** Through the web app's /api rewrite, like every other request: the session cookie is set on the web origin. */
  private get redirectUri() {
    return `${this.env.APP_URL}/api/auth/google/callback`;
  }

  start(next = '/admin'): { url: string; cookie: string } {
    const state = b64url(randomBytes(24));
    const verifier = b64url(randomBytes(32));
    const url = new URL(AUTHORIZE_URL);
    url.search = new URLSearchParams({
      client_id: this.env.GOOGLE_CLIENT_ID!,
      redirect_uri: this.redirectUri,
      response_type: 'code',
      scope: 'openid email',
      state,
      code_challenge: b64url(createHash('sha256').update(verifier).digest()),
      code_challenge_method: 'S256',
      prompt: 'select_account',
    }).toString();
    return { url: url.toString(), cookie: [state, verifier, b64url(Buffer.from(next))].join('.') };
  }

  /** Checks Google's answer against the cookie and returns the verified email and where to go next. */
  async finish(query: Record<string, unknown>, cookie: unknown): Promise<{ email: string; next: string }> {
    if (query['error'] === 'access_denied') throw new GoogleSignInError('cancelled', 'Cancelled on Google');
    const [state, verifier, rawNext] = typeof cookie === 'string' ? cookie.split('.') : [];
    const given = typeof query['state'] === 'string' ? query['state'] : '';
    if (!state || !verifier || !safeEqual(state, given)) throw new GoogleSignInError('failed', 'State does not match');
    const code = query['code'];
    if (typeof code !== 'string' || !code || code.length > 2048) throw new GoogleSignInError('failed', 'No code');

    let body: { id_token?: string; error?: string };
    try {
      const res = await fetch(TOKEN_URL, {
        method: 'POST',
        body: new URLSearchParams({
          code,
          client_id: this.env.GOOGLE_CLIENT_ID!,
          client_secret: this.env.GOOGLE_CLIENT_SECRET!,
          redirect_uri: this.redirectUri,
          grant_type: 'authorization_code',
          code_verifier: verifier,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      body = (await res.json()) as typeof body;
    } catch (err) {
      throw new GoogleSignInError('failed', `Token endpoint unreachable: ${(err as Error).message}`);
    }
    if (!body.id_token) throw new GoogleSignInError('failed', `No ID token: ${body.error ?? 'unknown'}`);

    const claims = decodeJwtPayload(body.id_token);
    const now = Date.now() / 1000;
    if (
      !claims ||
      !ISSUERS.has(String(claims['iss'])) ||
      claims['aud'] !== this.env.GOOGLE_CLIENT_ID ||
      typeof claims['exp'] !== 'number' || claims['exp'] < now ||
      claims['email_verified'] !== true ||
      typeof claims['email'] !== 'string'
    ) {
      throw new GoogleSignInError('failed', 'ID token claims rejected');
    }
    const next = AdminPath.safeParse(rawNext ? Buffer.from(rawNext, 'base64url').toString() : '');
    return { email: claims['email'].toLowerCase(), next: next.success ? next.data : '/admin' };
  }

  logFailure(err: unknown) {
    this.logger.warn(`Google sign-in did not finish: ${(err as Error).message}`);
  }
}

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function decodeJwtPayload(jwt: string): Record<string, unknown> | null {
  try {
    const payload: unknown = JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString());
    return payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
