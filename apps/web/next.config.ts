import type { NextConfig } from 'next';

const API_URL = process.env['API_URL'] ?? 'http://localhost:4000';
const isDev = process.env.NODE_ENV === 'development';

/** Cloudflare Turnstile, the bot check on the sign-in page: its script and the iframe it draws. */
const TURNSTILE = 'https://challenges.cloudflare.com';

/**
 * CSP without nonces (docs/architecture.md → "Безпека"): a nonce makes every page dynamic, and funnel pages are
 * cached (ISR) on purpose. So inline scripts stay allowed ('unsafe-inline', needed for Next's inline data), while
 * everything else is locked down: the only third-party script is Turnstile, connections only to our origin, no framing
 * of our pages, https images only.
 * Next step: hash-based CSP via experimental SRI once it is stable.
 */
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' ${TURNSTILE}${isDev ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' https: data:",
  "font-src 'self'",
  "connect-src 'self'",
  `frame-src ${TURNSTILE}`,
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const config: NextConfig = {
  // The browser only talks to this origin: /api/* is proxied to the NestJS API, /e is the analytics beacon.
  // Same origin means the session cookie is first-party and no CORS is needed (ADR-007).
  async rewrites() {
    return [
      // Liveness only (no database): the sign-in page pings it to tell a sleeping demo API from a broken one.
      { source: '/api/healthz', destination: `${API_URL}/healthz` },
      { source: '/api/:path*', destination: `${API_URL}/v1/:path*` },
      { source: '/e', destination: `${API_URL}/v1/public/events` },
    ];
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: csp },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=()' },
        ],
      },
    ];
  },
  poweredByHeader: false,
};

export default config;
