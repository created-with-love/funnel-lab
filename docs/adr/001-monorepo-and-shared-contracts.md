# ADR-001: Monorepo with shared zod contracts

- Status: accepted
- Date: 2026-12-10

## Context

The web app and the API describe the same things: a funnel config, request bodies, error shapes.
Writing them twice (TypeScript types in the web app, DTO classes with decorators in the API) means they drift,
and the drift shows up as runtime bugs, not compile errors.

## Decision

- pnpm workspaces + Turborepo: `apps/web`, `apps/api`, `packages/contracts`.
- `packages/contracts` holds zod schemas. They are the types (`z.infer`) **and** the runtime validation:
  the API validates bodies with them (`ZodPipe`), the web app validates forms and the funnel editor with the same code.
- Two levels of strictness for funnels: `FunnelDraft` (shape only, so a half-finished draft can be saved)
  and `FunnelConfig` (shape + graph rules: no orphans, no cycles, one terminal paywall), required for publishing.
- The package compiles to CommonJS so that NestJS (CommonJS), Next.js and Vitest can all consume it without loader tricks.

## Consequences

- A change in a contract breaks the build of both apps immediately, which is the point.
- No class-validator decorators in the API; Nest pipes are thin wrappers around zod.
- OpenAPI will be generated from the zod schemas later (week 2+), instead of being written by hand.
