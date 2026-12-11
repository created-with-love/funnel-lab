# ADR-007: Cookie sessions in Postgres instead of JWT

- Status: accepted
- Date: 2026-12-10

## Context

The admin needs sign-in. Common choices: a JWT kept by the client, or an opaque session id in a cookie.

## Decision

- Opaque 256-bit session token in an `HttpOnly; SameSite=Lax` cookie (`Secure` in production; local dev runs on plain http). Postgres stores only its SHA-256,
  so a database leak does not leak usable sessions. Same for magic link tokens, which are also single use
  (claimed with a conditional `UPDATE … WHERE usedAt IS NULL`, so two parallel clicks cannot both succeed).
- The browser talks only to the Next.js origin; `/api/*` is rewritten to the API. The cookie is first-party and there is no CORS.
- CSRF: `SameSite=Lax` plus a global guard that rejects state-changing requests whose `Origin` is not the web app.

## Why not JWT

- Logout and "revoke all sessions" are a `DELETE`, not a deny-list.
- Nothing readable by JavaScript, so an XSS cannot exfiltrate the token.
- The extra database read per request is cheap at this scale; the session lookup is a primary-key hit.

## Consequences

- Every request touches the `Session` table. If that ever matters, cache sessions for a few seconds in memory.
- Magic links need email delivery. Until it is wired up, non-production environments return the link in the API response.
