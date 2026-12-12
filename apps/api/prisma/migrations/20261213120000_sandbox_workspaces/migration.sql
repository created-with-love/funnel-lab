-- Personal demo sandboxes: a workspace with an expiry is deleted (with everything in it) by the hourly cleanup.
ALTER TABLE "Workspace" ADD COLUMN "expiresAt" TIMESTAMP(3);
CREATE INDEX "Workspace_expiresAt_idx" ON "Workspace"("expiresAt");
