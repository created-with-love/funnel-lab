# ADR-004: PaymentProvider interface, FakeProvider until a sandbox is available

- Status: accepted
- Date: 2026-12-11

## Context

Week 3 needs real payment mechanics: a hosted checkout, signed webhooks, and a subscription lifecycle. The plan was Paddle
Billing's sandbox, but registering a payment sandbox from Ukraine is uncertain, and the project must not stall on it.
The interesting engineering (idempotency, inbox, out-of-order events, a state machine) does not depend on which provider it is.

## Decision

- All payment code talks to one interface, `PaymentProvider` (`apps/api/src/payments/provider.ts`), with four methods:
  `createCheckout`, `verifyWebhook`, `parseEvent` and `fetchSubscription`. An adapter maps a provider's API and webhook
  format to our types. One DI binding (env `PAYMENT_PROVIDER`) chooses the adapter.
- **FakeProvider** is a complete stand-in, built to behave like Paddle, not like a mock:
  - a hosted checkout page (`/pay/fake/:session`) with test cards for success and decline, clearly labelled "Test mode";
  - its own storage (`FakeProvider*` tables) that our code never reads directly;
  - a subscription lifecycle (renew, payment failed, recover, cancel) driven by operators and tests;
  - webhooks signed `ts=…;h1=HMAC-SHA256(secret, "ts:body")` and delivered **asynchronously through a queue with retries**;
  - a chaos mode that delivers every webhook twice with random delays. The e2e suite runs in it.
- In production the fake provider requires its own secret (`FAKE_PROVIDER_SECRET`), because the dev default is public.

## Alternatives

- **Mock the provider in tests only.** That would test our code against our own assumptions and leave no working demo.
- **Stripe test mode.** It has the same availability question, and Paddle (merchant of record) fits the product better.

## Consequences

- The demo works end to end, including the failure modes that matter (duplicates, reordering, declines), with no external account.
- A Paddle adapter is roughly 150 lines: the webhook schema, signature check (Paddle uses the same `ts;h1` scheme) and two API calls.
  Its hosted checkout runs on Paddle's domain, so the CSP needs the provider's domains for `frame-src` / `connect-src`.
- The fake provider runs in our process for convenience. The boundary is still real: an HTTP webhook with a signature,
  and the adapter's methods.
