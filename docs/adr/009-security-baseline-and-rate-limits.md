# ADR-009: Security baseline and rate limits in Redis

- Status: accepted (amended 2026-12-11 after QA: quiet per-address limit, proxy hops, ops token, input and cache headers)
- Date: 2026-12-11

## Context

The API has public endpoints (sign-in, public funnels, later events and webhooks) and an admin with cookie sessions.
The main threats for a product like this: credential stuffing and email bombing through sign-in, scraping and
enumeration of funnels, CSRF and IDOR in the admin, oversized or malformed payloads, and abuse that drives up costs.

## Decision

**Authentication and sessions** — see ADR-007: magic links (hashed, single use, 15 min), opaque session in an
`HttpOnly; SameSite=Lax; Secure` cookie, only hashes stored. Sign-in answers the same for known and unknown addresses.
The session cookie is client input: only a string of the exact token shape is looked up (cookie-parser turns
`j:{...}` values into objects, which used to reach the hash function and produce 500s).
`NODE_ENV` is required with no default: sign-in links are returned in the response only in `development` and `test`,
so a deploy that forgets the variable fails at start instead of handing out links to anyone.

**Authorisation** — three global guards in a fixed order: rate limit → `Origin` check for unsafe methods (CSRF) →
session (deny by default, `@Public()` opt-out). `WorkspaceGuard` resolves the workspace from the session user:
non-members get 404 (no enumeration), viewers and the read-only demo workspace get 403 on writes.
Every query below the guard filters by `workspaceId`; IDOR is covered by tests.

**Rate limits** — counters live in Redis (`RateLimiter` implements `@nestjs/throttler` storage), so limits hold
across API instances. Fixed window, atomic Lua script (INCR + expiry + block marker in one round trip).
- Global: 300 requests / min / IP.
- Sign-in: 5 / min / IP for links, 10 / min / IP for verify and demo.
- Per address: 5 links / 15 min / email, keyed by SHA-256 of the email (no addresses in Redis).
  Over the limit the request is **dropped quietly**: still `202 { sent: true }`, but no token and no email.
  Trade-off: anyone can type someone else's address, so a 429 would lock the real owner out with a scary error and
  confirm to an attacker that the lockout works. With the quiet drop the owner still has the (up to 5) valid links
  the earlier requests sent, and the block ends with the window — 15 min after the first link, no extra penalty period.
  An attacker can still keep an address from getting *new* links by sending 5 requests every 15 min; that is
  accepted for now (the alternative, no per-address limit, allows email bombing).
- Per-IP 429 responses carry `Retry-After` and the same problem format as every other error.
- Fail open: if Redis is down, requests are allowed and a warning is logged. A payment or SMS endpoint
  would fail closed instead; that decision is per endpoint.
- Client IP comes from `X-Forwarded-For` with exactly `TRUST_PROXY_HOPS` trusted hops; trusting more would let
  clients spoof their IP. Measured with Next.js 16: the `/api/*` rewrite forwards `X-Forwarded-For` **unchanged**
  and does not append the client's address, so Next.js is not a hop. The client IP must come from the platform edge
  (CDN / load balancer) in front of Next.js, which sets or appends it: production `edge → Next.js → API` uses `1`;
  local development and e2e (browser → Next.js → API) use `0`, where everyone shares one bucket, which is fine for one machine.
  The variable is required when `NODE_ENV=production` (there is no safe default), and the API must not be reachable
  directly from the internet, or a client could send its own `X-Forwarded-For`.

**Input** — zod validation for every body (422 with field paths), JSON bodies capped at 256 KB (413),
slug format checked before the cache or database are touched. Strings reject NUL and lone surrogates and numbers
stay inside the `int4` range (Postgres cannot store either); as a safety net, Postgres "data exception" errors
(SQLSTATE class 22) map to 422, not 500. Step images accept `https:` URLs only (no `javascript:` / `data:`).

**Headers** — `helmet` (nosniff, frame protection, referrer policy, HSTS in production), `x-powered-by` off.
Every response defaults to `Cache-Control: no-store` and `Vary: Cookie`, so no shared cache stores one user's admin
data; only the public funnel read opts back in to `public, s-maxage=60` (and drops the `Vary`).

**Operations endpoint** — `GET /v1/ops/queues` shows global (cross-tenant) counts, so it is not for signed-in users:
it needs `Authorization: Bearer $OPS_TOKEN` and answers 404 when `OPS_TOKEN` is not configured.

**Errors** — RFC 9457 problem+json; no stack traces or SQL in responses; 5xx are logged server-side only.

**Secrets and data** — secrets only in env, validated at start; tokens and emails are not logged in production
(emails are masked); the sign-in email job is deleted from Redis once sent.

## Consequences and next steps

- Fixed windows allow a burst of up to 2× the limit at a window boundary. Acceptable here; a sliding window
  or token bucket is a drop-in change of the Lua script.
- Done in week 2: CSP on all pages, without nonces so funnel pages stay cacheable (see ADR-010).
- Planned: webhook signature checks and a separate
  limit for webhooks (week 3), `pnpm audit` and dependency review in CI, session list and "sign out everywhere".
