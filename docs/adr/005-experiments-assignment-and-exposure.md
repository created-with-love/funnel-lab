# ADR-005: Deterministic assignment, exposure on view, frozen weights

- Status: accepted; revised 2026-12-13 (tests between funnels, see the end)
- Date: 2026-12-11

## Context

Week 4 adds A/B tests of the paywall copy. An A/B result is only as good as its assignment and its denominator:
a visitor who switches arms, a group that includes people who never saw the variant, or a split that silently drifts
from 50/50 all produce confident, wrong answers.

## Decision

- **Assignment is a function:** `pickByWeight(hash32(visitorId + ":" + experimentId) % 10000, weights)`
  (`packages/stats`). No table lookup, no sticky sessions; every server gives the same answer. The experiment id in the
  hash makes concurrent tests independent.
- **Exposure is the unit:** a visitor enters the test when the paywall *rendered* their variant. The browser then sends
  an `exposure` event in the normal analytics batch; the API recomputes the variant and stores `Assignment`
  (first exposure only, `ON CONFLICT DO NOTHING`). Forged arms and tests that are not running are ignored.
- **Consent first:** only visitors with the analytics cookie (`fl_vid`) take part. Others see the control and are not counted.
- **No flicker, no contamination:** the copy stays invisible (space reserved) until the assignment arrives; after 1.5 s
  the control is shown and no exposure is sent, so a slow answer never puts a visitor in the wrong arm.
- **One running test per funnel**, checked under a row lock on the funnel. Weights are frozen once running;
  a stopped test is final (changing weights mid-test mixes populations; stop and start a new test instead).
- **Results:** conversion = provider-confirmed purchases (webhooks) after exposure; two-proportion z-test with a 95 %
  interval; SRM chi-square check (p < 0.001 → "results cannot be trusted"); sample size for the planned MDE
  shown as progress, to discourage stopping at the first p < 0.05.
- The public side caches "which test runs on this funnel" for 10 s per process; start/stop clear it locally.

## Alternatives

- **Assign at funnel entry and store it.** Simpler joins, but dilutes both arms with visitors who never reached the paywall.
- **Assign in the browser.** Saves a request, but the browser would have to know the running test (the funnel pages are
  cached for everyone) and the server would still have to recompute to trust it.
- **Bayesian results.** Friendlier wording, but the classic test plus SRM and a planned sample is what reviewers and
  most analytics teams expect, and it keeps the math checkable against tables.

## Consequences

- Results describe visitors who consented to analytics.
- Up to 10 s after a stop, another API instance may still assign; exposures are still recorded only for a running test.
- A visitor who clears cookies gets a new id and may land in another arm; this is noise shared equally by both arms.
- Exposure time is capped at server time (fast phone clocks), and only checkouts started before the stop count.
- Analytics events are anonymous, so a script could stuff one arm with minted visitor ids. Today: the per-IP rate limit,
  at most two exposures per batch, and the SRM alarm as the signal. Next: a signed token from `/assign` that the
  exposure must carry.
- The sample size uses the control's rate so far, so the estimate moves while A collects data; up to three treatment
  arms are compared with the control without a multiple-comparison correction (documented, not hidden).

## Revision 2026-12-13: tests between funnels

The product needs to compare whole funnels (a shorter quiz, another price, other copy), not only the paywall text, and to
target who takes part. Copy tests are removed; one model remains.

- **A test belongs to an entry funnel** (group A, where the traffic lands) and splits its visitors between up to four
  funnels of the workspace. Shares are 1–99 % per group (sum 100); a traffic share of 1–100 % decides who takes part at all.
- **The split happens after the first step**, because a condition may depend on its answer. Every funnel of a test must
  open with the same first step (id, type, options), checked at start; group B–D visitors continue in their own funnel
  from the step their answer leads to.
- **Conditions** (all must hold): a UTM tag of the landing URL, the country (platform geo lookup, set by the web proxy,
  never by the browser), the answer to the first step.
- **The assignment is stored** at that moment and is the unit of analysis (it replaces the `exposure` event): the funnels
  diverge right there, so the visitor already experiences their group. A stored group wins over later changes of
  conditions or traffic. The hash stays: the same visitor gets the same group on any server.
- **The first step stays put:** publishing a different first step (id, type, options) of a funnel in a running or paused
  test is refused. The entry funnel must open with a choice or info step: answers leave the browser only for choices.
- **Statuses:** draft → running ⇄ paused. Name, traffic and conditions change in place while paused. New groups or shares
  after a start begin a new run (back to draft; the earlier run's settings and results are kept, assignments carry the
  run number): mixing two splits in one result would bias it. Ramping up is done with the traffic share, which keeps
  the groups comparable. (History: groups first froze at the first start, then a change wiped the results; product
  testing found both a dead end.) `ended` freezes the results and may ship a winner: everyone who answers the first
  step continues in the winner's funnel, uncounted. A paused test keeps its participants' groups and admits nobody new.
- **Consequences:** one extra request on the entry funnel's first step (`running`, while the visitor reads), and an
  `assign` round trip only when a test runs (≤ 1.5 s, else the visitor stays in the entry funnel). Purchases count in
  any funnel of the test. Each test names its primary metric (subscribed, paid or revenue per visitor) before the
  start; revenue is compared with a bootstrap interval, the rates with the z-test.
