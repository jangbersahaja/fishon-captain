-- Account deletion (see .kiro/specs/account-deletion/design.md section 3).
-- Hand-written and ADDITIVE ONLY: new enums, new nullable/defaulted columns on
-- "User", two new tables. No existing column or row is changed.
-- Do NOT generate this with `prisma migrate dev`; migration history in the
-- live database has drifted from this folder.

-- CreateEnum
CREATE TYPE "AccountStatus" AS ENUM ('ACTIVE', 'PENDING_DELETION', 'DELETED');

-- CreateEnum
CREATE TYPE "AccountDeletionStatus" AS ENUM ('PENDING', 'AWAITING_RESOLUTION', 'PROCESSING', 'COMPLETED', 'CANCELLED', 'FAILED');

-- CreateEnum
CREATE TYPE "AccountDeletionOutcome" AS ENUM ('ANONYMIZED', 'HARD_DELETED');

-- AlterTable
ALTER TABLE "User"
  ADD COLUMN "accountStatus" "AccountStatus" NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN "deletionRequestedAt" TIMESTAMP(3),
  ADD COLUMN "deletionScheduledFor" TIMESTAMP(3),
  ADD COLUMN "deletedAt" TIMESTAMP(3),
  ADD COLUMN "sessionVersion" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "account_deletion_requests" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "userRole" TEXT NOT NULL,
    "status" "AccountDeletionStatus" NOT NULL DEFAULT 'PENDING',
    "source" TEXT NOT NULL,
    "reason" VARCHAR(500),
    "idempotencyKey" TEXT NOT NULL,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "scheduledFor" TIMESTAMP(3) NOT NULL,
    "cancelledAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "outcome" "AccountDeletionOutcome",
    "policyVersion" TEXT,
    "blockers" JSONB,
    "postponedNoticeSentAt" TIMESTAMP(3),
    "lastCheckedAt" TIMESTAMP(3),
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "lastErrorCode" VARCHAR(100),
    "leaseUntil" TIMESTAMP(3),
    "pendingCleanup" JSONB,
    "emailHash" VARCHAR(64),
    "deactivatedCharterIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "account_deletion_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "account_deletion_codes" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "codeHash" VARCHAR(64) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "account_deletion_codes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "account_deletion_requests_idempotencyKey_key" ON "account_deletion_requests"("idempotencyKey");

-- CreateIndex
CREATE INDEX "account_deletion_requests_status_scheduledFor_idx" ON "account_deletion_requests"("status", "scheduledFor");

-- CreateIndex
CREATE INDEX "account_deletion_requests_userId_idx" ON "account_deletion_requests"("userId");

-- CreateIndex
CREATE INDEX "account_deletion_codes_userId_createdAt_idx" ON "account_deletion_codes"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "User_accountStatus_idx" ON "User"("accountStatus");

-- At most one open request per user. Prisma cannot express a partial unique
-- index, so it lives only here (design section 3.3).
CREATE UNIQUE INDEX "account_deletion_requests_one_open_per_user"
  ON "account_deletion_requests"("userId")
  WHERE "status" IN ('PENDING', 'AWAITING_RESOLUTION', 'PROCESSING');
