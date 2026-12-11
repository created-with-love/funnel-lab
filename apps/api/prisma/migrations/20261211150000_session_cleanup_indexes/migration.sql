-- Never written: sessions are not sliding.
ALTER TABLE "Session" DROP COLUMN "lastSeenAt";

-- The per-email limit lives in Redis now; the hourly cleanup deletes by expiry instead.
DROP INDEX "MagicLinkToken_email_createdAt_idx";
CREATE INDEX "MagicLinkToken_expiresAt_idx" ON "MagicLinkToken"("expiresAt");
