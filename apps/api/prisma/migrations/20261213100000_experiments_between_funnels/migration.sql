-- A/B tests move from "paywall copy inside one funnel" to "split between funnels" (ADR-005, revised).
-- The old copy tests cannot be expressed in the new model: they and their assignments are removed.
DELETE FROM "Assignment";
DELETE FROM "Experiment";

ALTER TYPE "ExperimentStatus" RENAME VALUE 'stopped' TO 'paused';

DROP INDEX "Experiment_funnelId_key_key";
ALTER TABLE "Experiment" RENAME COLUMN "key" TO "name";
ALTER TABLE "Experiment" DROP COLUMN "stoppedAt",
  ADD COLUMN "traffic" INTEGER NOT NULL DEFAULT 100,
  ADD COLUMN "conditions" JSONB NOT NULL DEFAULT '[]';

ALTER TABLE "Assignment" ADD CONSTRAINT "Assignment_experimentId_fkey"
  FOREIGN KEY ("experimentId") REFERENCES "Experiment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
