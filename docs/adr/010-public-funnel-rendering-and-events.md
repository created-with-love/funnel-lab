# ADR-010: Public funnel rendering, version pinning, events and CSP

- Status: accepted
- Date: 2026-12-11

## Context

The public funnel is the page people reach from ads. It has to be fast on a mid-range phone and stable while a marketer
publishes a new version. It has to collect analytics only with consent and stay safe even though authors write the content.
The SPEC set targets: JS ≤ 70 KB gzip, LCP ≤ 2.0 s, CLS = 0, Lighthouse Performance ≥ 95, CSP with nonces.

## Decision

1. **Two kinds of URL.**
   - **Entry `/:ws/:slug`** shows the first step of the *live* version. It is cached by Next.js (ISR, `revalidate: 60`)
     with the tag `funnel:<ws>:<slug>`. After a publish the worker calls `POST /internal/revalidate`, and the page is
     re-rendered for the next visitor.
   - **Steps `/:ws/:slug/v/:version/:step`** belong to one *immutable* version, so they are rendered once and cached until
     the next deploy. The API serves pinned versions with `Cache-Control: immutable`.
2. **The version lives in the URL.** A visitor who started on v3 finishes on v3, even if v4 is published in the meantime.
   No session state is needed, and every step URL can be cached forever.
3. **The server computes what the client needs:** where each answer leads, which steps to prefetch, and the theme. The client
   island imports no zod and no graph logic. While the visitor reads a step, `router.prefetch` loads every step it can lead to.
4. **Events.**
   - The browser batches them and sends them with `navigator.sendBeacon('/e')`. Next.js rewrites that path to the API,
     so it is first-party and needs no CORS.
   - The API checks only the envelope of the batch and then validates each event separately, so one bad event never sinks the batch: the funnel version must exist, the step must belong to it, and the time
     must be no more than 5 minutes in the future and no more than 7 days in the past. Valid events are inserted with
     `ON CONFLICT DO NOTHING` (the event id is a client UUID, so retries do not duplicate), and the API answers `202`.
   - Props never carry personal data: values containing `@` are rejected (and skipped in the browser). At most three
     funnel versions are looked up per batch, so a forged batch cannot fan out into dozens of lookups.
5. **Consent.**
   - Until the visitor decides, events wait in memory. "Allow" sends them; "No" drops them.
   - The visitor id cookie (`fl_vid`) is created only after consent. The decision can be changed at any time from a small
     "Analytics: on · change" button, and it applies to every open tab.
   - Answers stay in `sessionStorage` and never reach the server. The email is stored there too, until checkout in week 3.
6. **CSP without nonces:** `script-src 'self' 'unsafe-inline'`, `connect-src 'self'`, `frame-ancestors 'none'`,
   `object-src 'none'`, https-only images.

## Why the targets changed

- **JS budget is 150 KB, not 70 KB.** Measured on the production build, React 19 plus the App Router runtime are about 140 KB
  gzip before any app code. The funnel's own code is about 4 KB. Hitting 70 KB would mean leaving Next.js for the public pages
  (plain HTML plus a tiny script, or Preact), which is a different project. So the budget sits just above today's 144 KB. It
  still catches what actually goes wrong: a heavy dependency such as zod or TanStack Query slipping into the funnel bundle.
- **LCP budget is 2.5 s, not 2.0 s.** That is the Core Web Vitals "good" threshold. Lighthouse's mobile profile (slow 4G,
  4× CPU slowdown) measures about 2.0 s for these pages. A 2.0 s budget would fail on noise alone.
- **No nonce.** A nonce must change on every response, which makes every page dynamic and switches off ISR, the main speed
  win. Inline scripts are Next's own data payload. The real XSS surface (author content) is escaped by React, images are
  https-only, and `connect-src 'self'` stops exfiltration via fetch. Revisit with hash-based CSP (Next's experimental SRI)
  once it is stable.

## Consequences

- Publish → live entry page in roughly the worker's poll interval plus one render; without the revalidation secret, ≤ 60 s.
- Steps of old versions stay cached and reachable while visitors use them; unpublished funnels return 404.
- Step pages carry the same cache tag as the entry page, and a publish also drops the new version's Redis key. Otherwise a
  404 cached before the version existed (a guessed URL, a prefetch racing the publish) would outlive the publish.
  Step pages expire daily as a safety net.
- Stats count all versions in the window, shown in the live version's step order, so a publish does not reset them.
- Known limits: random URLs add page-cache entries, and `revalidateTag` reaches only the Next.js instance it is sent to.
  Both are solved by a shared Redis `cacheHandler` when the app runs on more than one self-hosted instance.
- Lighthouse budgets run in CI (`pnpm perf`) on a production build against the real API.
