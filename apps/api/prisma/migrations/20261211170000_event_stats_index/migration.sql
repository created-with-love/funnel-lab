-- Stats read all versions of a funnel in a time window.
DROP INDEX "Event_funnelId_version_occurredAt_idx";
CREATE INDEX "Event_funnelId_occurredAt_idx" ON "Event"("funnelId", "occurredAt");
