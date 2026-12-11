-- CreateEnum
CREATE TYPE "ExperimentStatus" AS ENUM ('draft', 'running', 'stopped');

-- CreateTable
CREATE TABLE "Experiment" (
    "id" UUID NOT NULL,
    "funnelId" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "status" "ExperimentStatus" NOT NULL DEFAULT 'draft',
    "variants" JSONB NOT NULL,
    "mde" DOUBLE PRECISION NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "stoppedAt" TIMESTAMP(3),

    CONSTRAINT "Experiment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Assignment" (
    "experimentId" UUID NOT NULL,
    "visitorId" UUID NOT NULL,
    "variant" TEXT NOT NULL,
    "assignedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Assignment_pkey" PRIMARY KEY ("experimentId","visitorId")
);

-- CreateTable
CREATE TABLE "DailyFunnelStat" (
    "funnelId" UUID NOT NULL,
    "day" DATE NOT NULL,
    "stepId" TEXT NOT NULL,
    "views" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DailyFunnelStat_pkey" PRIMARY KEY ("funnelId","day","stepId")
);

-- CreateTable
CREATE TABLE "RollupState" (
    "name" TEXT NOT NULL,
    "watermark" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RollupState_pkey" PRIMARY KEY ("name")
);

-- CreateIndex
CREATE INDEX "Experiment_funnelId_status_idx" ON "Experiment"("funnelId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "Experiment_funnelId_key_key" ON "Experiment"("funnelId", "key");

-- CreateIndex
CREATE INDEX "Event_receivedAt_idx" ON "Event"("receivedAt");

-- AddForeignKey
ALTER TABLE "Experiment" ADD CONSTRAINT "Experiment_funnelId_fkey" FOREIGN KEY ("funnelId") REFERENCES "Funnel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

