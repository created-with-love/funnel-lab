-- Email + password accounts. The address of a password account is not proven (no email delivery yet), so
-- "emailVerified" says whether Google or an email link has confirmed it; until then Google sign-in takes the account over.
ALTER TABLE "User" ADD COLUMN "passwordHash" TEXT,
ADD COLUMN "emailVerified" BOOLEAN NOT NULL DEFAULT false;

-- Everyone so far came in through an email link or Google, both of which prove the address. Sandbox users are throwaway.
UPDATE "User" SET "emailVerified" = true WHERE "email" NOT LIKE '%@sandbox.funnel-lab.dev';
