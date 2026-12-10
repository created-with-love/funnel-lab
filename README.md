# Funnel Lab

Build subscription quiz funnels, take payments in a sandbox and run A/B tests with honest statistics.
A full-stack portfolio project: **Next.js 16 · NestJS 12 · PostgreSQL · Prisma · zod**.

> **Status: week 1 of 4.** The admin (sign-in, workspaces, funnel editor with publishing) works end to end.
> Public funnel rendering, payments and experiments are next. The full plan is in [docs/SPEC.md](docs/SPEC.md).

## What works today

- **Magic link sign-in** with cookie sessions; a **read-only demo workspace** for reviewers, no email needed.
- **Workspaces and roles**: owners edit, viewers read; other workspaces are invisible (404, not 403).
- **Funnel editor**: the config is checked live in the browser with the same zod schemas the API uses.
  A draft with a broken graph can be saved, but only a valid graph can be published.
- **Immutable published versions**, with a row lock so parallel publishes never get the same version number.
- **Optimistic locking**: two tabs editing the same funnel → the second save gets a conflict instead of silently overwriting.

## Architecture

```mermaid
flowchart LR
  B[Browser] -->|pages| W[Next.js app]
  B -->|/api/*| W
  W -->|rewrite /api → /v1| A[NestJS API]
  A --> P[(PostgreSQL)]
  C[packages/contracts<br/>zod schemas] -.-> W
  C -.-> A
```

```
apps/web            Next.js: admin today, public funnels next
apps/api            NestJS REST API, Prisma schema and migrations
packages/contracts  zod schemas shared by both: funnel config, DTOs, graph validation
docs/               spec and architecture decision records
```

## Key decisions

- [ADR-001](docs/adr/001-monorepo-and-shared-contracts.md) — one set of zod contracts for types and runtime validation on both sides;
  drafts are shape-checked, publishing also checks the graph (orphans, cycles, one terminal paywall).
- [ADR-007](docs/adr/007-cookie-sessions-instead-of-jwt.md) — opaque sessions in `HttpOnly` cookies, only hashes in the database,
  same-origin API through a rewrite, `Origin` check against CSRF.

## Quality

- **27 tests**: unit tests for the funnel graph rules; API integration tests against a **real Postgres**
  (single-use magic links, CSRF, workspace isolation, roles, optimistic locking, concurrent publishing).
- Errors leave the API as RFC 9457 `application/problem+json`.
- CI on every push: typecheck, tests with a Postgres service container, build.

## Run locally

Requirements: Node 24, pnpm 12, PostgreSQL (local, or `docker compose -f infra/docker-compose.yml up -d`).

```bash
pnpm install
cp apps/api/.env.example apps/api/.env       # point DATABASE_URL and TEST_DATABASE_URL at your Postgres
cp apps/web/.env.example apps/web/.env.local
pnpm db:migrate && pnpm db:seed               # schema + read-only demo workspace
pnpm dev                                      # web on :3000, API on :4000
```

Open http://localhost:3000/admin/login. Without email delivery, the sign-in link is shown on the page in development.

```bash
pnpm test        # unit + API integration tests (needs TEST_DATABASE_URL)
pnpm typecheck
pnpm build
```

## Roadmap

| Week | Scope |
|---|---|
| ✅ 1 | Monorepo, contracts, auth, workspaces, funnel editor, publishing, CI |
| 2 | Public funnel renderer (SSR + prefetch of the next step), event ingestion, consent, Lighthouse budgets |
| 3 | Payments sandbox, webhook inbox with retries and idempotency, subscription state machine |
| 4 | A/B tests, rollups, dashboard with z-test and SRM check, OpenTelemetry, k6, demo deploy |
