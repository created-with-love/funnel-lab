# ADR-006: Raw events plus a recomputed daily rollup

- Status: accepted
- Date: 2026-12-11

## Context

The admin shows a 14-day trend of visitors. Counting distinct visitors over raw events for every chart refresh grows
with traffic. A rollup is the usual answer, but unique visitors are not additive: the same person on two days is one
visitor in the week and two in the days, so "add the new events to yesterday's numbers" is wrong.

## Decision

- Keep raw `Event` rows (the source of truth, idempotent by client id) and add `DailyFunnelStat`
  (funnel, UTC day, step → unique visitors; step `*` = any step).
- A BullMQ job (`analytics.rollup`, every minute) reads events received after a **watermark** (`RollupState`), finds the
  (funnel, day) pairs they touch, and **recounts those days** from raw events with `GROUPING SETS`, upserting rows.
- The watermark lags 2 minutes behind the worker's clock: `receivedAt` is stamped by the API process before the insert,
  so the lag covers a late commit and small clock skew between processes. One run takes at most 6 hours of the event
  stream (a backlog is worked off in steps); the first run starts at the oldest event. The state row is locked for the
  run, so two workers never count at once.
- Events without a step are refused at ingestion; the rollup also ignores them, so one bad row cannot jam it.
- The step table (7 days) still counts exact uniques from raw events with an index; the rollup serves the daily chart.

## Alternatives

- **Incremental counters.** Cheap, but wrong for unique visitors (or needs a per-day visitor set, i.e. the raw data again).
- **Materialized view refreshed on a schedule.** Recomputes everything every time.
- **HyperLogLog sketches** per day: mergeable approximate uniques for any range. The right next step at ×100 traffic
  (together with monthly partitions of `Event` and, eventually, a columnar store).

## Consequences

- The chart is up to ~3 minutes behind; a late event recounts its own day.
- Summing daily uniques gives visitor-days, not people; the UI shows days, never a sum.
