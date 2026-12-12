-- Tests can end (optionally sending all traffic to the winner), and new groups start a new run instead of wiping data.
ALTER TYPE "ExperimentStatus" ADD VALUE 'ended';

ALTER TABLE "Experiment" ADD COLUMN "run" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "Experiment" ADD COLUMN "winner" TEXT;
ALTER TABLE "Experiment" ADD COLUMN "endedAt" TIMESTAMP(3);

ALTER TABLE "Assignment" ADD COLUMN "run" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "Assignment" DROP CONSTRAINT "Assignment_pkey";
ALTER TABLE "Assignment" ADD CONSTRAINT "Assignment_pkey" PRIMARY KEY ("experimentId", "visitorId", "run");

CREATE TABLE "ExperimentRun" (
    "experimentId" UUID NOT NULL,
    "run" INTEGER NOT NULL,
    "variants" JSONB NOT NULL,
    "traffic" INTEGER NOT NULL,
    "conditions" JSONB NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ExperimentRun_pkey" PRIMARY KEY ("experimentId", "run"),
    CONSTRAINT "ExperimentRun_experimentId_fkey" FOREIGN KEY ("experimentId") REFERENCES "Experiment"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
