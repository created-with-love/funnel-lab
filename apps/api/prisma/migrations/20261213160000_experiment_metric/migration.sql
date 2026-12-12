-- What decides a test: subscribed (the only metric so far), paid, or revenue per visitor.
CREATE TYPE "ExperimentMetric" AS ENUM ('subscribed', 'paid', 'revenue');
ALTER TABLE "Experiment" ADD COLUMN "metric" "ExperimentMetric" NOT NULL DEFAULT 'subscribed';

-- When a subscription was first charged, so "paid" does not depend on today's status. Existing rows: best effort,
-- the subscriptions that are active or past due now were charged at least once, by their last update at the latest.
ALTER TABLE "Subscription" ADD COLUMN "firstChargedAt" TIMESTAMP(3);
UPDATE "Subscription" SET "firstChargedAt" = "updatedAt" WHERE status IN ('active', 'past_due');
