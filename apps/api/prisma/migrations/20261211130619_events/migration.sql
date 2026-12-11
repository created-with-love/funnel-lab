-- CreateTable
CREATE TABLE "Event" (
    "id" UUID NOT NULL,
    "visitorId" UUID NOT NULL,
    "funnelId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "stepId" TEXT,
    "props" JSONB,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Event_funnelId_version_occurredAt_idx" ON "Event"("funnelId", "version", "occurredAt");
