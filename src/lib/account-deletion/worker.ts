import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { anonymizeCaptainUser } from "./anonymize";
import {
  revokeGoogleTokensFor,
  runCleanup,
  type PendingCleanup,
} from "./cleanup";
import {
  sendDeletionCompletedEmail,
  sendDeletionPostponedEmail,
} from "./emails";
import { getOutstandingItems } from "./outstanding";
import {
  CAPTAIN_DELETION_POLICY,
  canPurge,
  type CaptainDeletionPolicy,
} from "./policy";

/**
 * Daily purge worker for captain and crew accounts (design section 9).
 *
 * For each request whose grace period is over: take a lease, check for open
 * bookings / payouts / earnings, check the three policy gates, then anonymize
 * in ONE transaction. Until legal approves the policy and the operator enables
 * purge, it only does a DRY RUN: it counts what it would touch, writes nothing
 * to the account, and leaves the request AWAITING_RESOLUTION.
 *
 * Summaries and logs hold ids and counts only, never personal data.
 */

export const LEASE_MS = 10 * 60 * 1000;
export const MAX_ATTEMPTS = 5;
/** Stop taking new requests after this long, to stay inside the function limit. */
const TIME_BUDGET_MS = 45_000;

export interface WorkerOptions {
  limit?: number;
  now?: Date;
  policy?: CaptainDeletionPolicy;
  env?: Record<string, string | undefined>;
}

export interface WorkerSummary {
  dryRun: boolean;
  considered: number;
  skipped: number;
  postponed: number;
  blockedByPolicy: number;
  completed: number;
  failed: number;
  cleanupRetried: number;
}

type RequestRow = {
  id: string;
  userId: string;
  attemptCount: number;
  postponedNoticeSentAt: Date | null;
};

function errorCode(e: unknown): string {
  const prismaCode = (e as { code?: unknown })?.code;
  if (typeof prismaCode === "string") return prismaCode.slice(0, 100);
  return (e instanceof Error ? e.name : "UnknownError").slice(0, 100);
}

/** What a purge would touch, as counts. Used for the dry run. */
async function dryRunCounts(userId: string): Promise<Record<string, number>> {
  const [charters, media, drafts, payouts, earnings] = await Promise.all([
    prisma.charter.count({
      where: { OR: [{ ownerId: userId }, { captain: { userId } }] },
    }),
    prisma.charterMedia.count({ where: { ownerId: userId } }),
    prisma.charterDraft.count({ where: { userId } }),
    prisma.payout.count({ where: { ownerId: userId } }),
    prisma.referralEarning.count({ where: { earnerId: userId } }),
  ]);
  return { charters, media, drafts, payouts, referralEarnings: earnings };
}

async function release(
  r: RequestRow,
  now: Date,
  blockers: Prisma.InputJsonValue
) {
  await prisma.accountDeletionRequest.update({
    where: { id: r.id },
    data: {
      status: "AWAITING_RESOLUTION",
      blockers,
      lastCheckedAt: now,
      leaseUntil: null,
      lastErrorCode: null,
    },
  });
}

async function fail(r: RequestRow, now: Date, e: unknown) {
  const attempts = r.attemptCount + 1;
  const giveUp = attempts >= MAX_ATTEMPTS;
  await prisma.accountDeletionRequest.update({
    where: { id: r.id },
    data: {
      status: giveUp ? "FAILED" : "AWAITING_RESOLUTION",
      attemptCount: attempts,
      lastErrorCode: errorCode(e),
      lastCheckedAt: now,
      leaseUntil: null,
    },
  });
  if (giveUp) {
    logger.error("account_deletion_failed", {
      requestId: r.id,
      code: errorCode(e),
    });
  }
}

export async function processAccountDeletions(
  opts: WorkerOptions = {}
): Promise<WorkerSummary> {
  const startedAt = Date.now();
  const now = opts.now ?? new Date();
  const policy = opts.policy ?? CAPTAIN_DELETION_POLICY;
  const decision = canPurge(policy, opts.env ?? process.env);
  const limit = opts.limit ?? 20;

  const summary: WorkerSummary = {
    dryRun: false,
    considered: 0,
    skipped: 0,
    postponed: 0,
    blockedByPolicy: 0,
    completed: 0,
    failed: 0,
    cleanupRetried: 0,
  };

  const candidates = await prisma.accountDeletionRequest.findMany({
    where: {
      OR: [
        { status: "PENDING", scheduledFor: { lte: now } },
        { status: "AWAITING_RESOLUTION" },
      ],
    },
    orderBy: [
      { lastCheckedAt: { sort: "asc", nulls: "first" } },
      { requestedAt: "asc" },
    ],
    take: limit,
    select: {
      id: true,
      userId: true,
      attemptCount: true,
      postponedNoticeSentAt: true,
    },
  });

  for (const c of candidates) {
    if (Date.now() - startedAt > TIME_BUDGET_MS) break;
    summary.considered++;

    // Take the lease. Two overlapping runs cannot both match, and a user who
    // cancels first (status CANCELLED) no longer matches.
    const leased = await prisma.accountDeletionRequest.updateMany({
      where: {
        id: c.id,
        status: { in: ["PENDING", "AWAITING_RESOLUTION"] },
        OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }],
      },
      data: {
        status: "PROCESSING",
        leaseUntil: new Date(now.getTime() + LEASE_MS),
      },
    });
    if (leased.count !== 1) {
      summary.skipped++;
      continue;
    }

    try {
      // 1. Anything still open? Then wait.
      const open = await getOutstandingItems(c.userId, now, {
        mode: "purge",
        policy,
      });
      if (open.codes.length > 0) {
        await release(c, now, { codes: open.codes, counts: open.counts });
        summary.postponed++;
        await notifyPostponedOnce(c, open.codes, now);
        continue;
      }

      // 2. Policy gates. Not open yet: count what we WOULD do and stop.
      if (!decision.allowed) {
        const counts = await dryRunCounts(c.userId);
        logger.info("account_deletion_dry_run", {
          requestId: c.id,
          reasons: decision.reasons,
          missing: decision.missing,
          counts,
        });
        await release(c, now, {
          codes: ["POLICY_NOT_APPROVED"],
          counts: {},
          reasons: decision.reasons,
          missing: decision.missing,
        });
        summary.blockedByPolicy++;
        summary.dryRun = true;
        continue;
      }

      // 3. Purge.
      await purgeOne(c, policy, now);
      summary.completed++;
    } catch (e) {
      summary.failed++;
      await fail(c, now, e).catch((err) =>
        logger.error("account_deletion_fail_update_failed", {
          requestId: c.id,
          code: errorCode(err),
        })
      );
    }
  }

  summary.cleanupRetried = await retryPendingCleanup();
  return summary;
}

async function notifyPostponedOnce(
  r: RequestRow,
  codes: string[],
  now: Date
): Promise<void> {
  if (r.postponedNoticeSentAt) return;
  try {
    const user = await prisma.user.findUnique({
      where: { id: r.userId },
      select: { email: true, name: true },
    });
    if (!user) return;
    await sendDeletionPostponedEmail({
      to: user.email,
      userName: user.name,
      codes,
    });
    await prisma.accountDeletionRequest.update({
      where: { id: r.id },
      data: { postponedNoticeSentAt: now },
    });
  } catch (e) {
    // Not fatal: the next run tries again because the timestamp is unset.
    logger.warn("account_deletion_postponed_email_failed", {
      requestId: r.id,
      code: errorCode(e),
    });
  }
}

async function purgeOne(
  r: RequestRow,
  policy: CaptainDeletionPolicy,
  now: Date
): Promise<void> {
  const user = await prisma.user.findUnique({
    where: { id: r.userId },
    select: { id: true, email: true, name: true, image: true, accountStatus: true },
  });

  // Already gone (an earlier run finished the account but not the request).
  if (!user || user.accountStatus === "DELETED") {
    await prisma.accountDeletionRequest.update({
      where: { id: r.id },
      data: {
        status: "COMPLETED",
        outcome: user ? "ANONYMIZED" : "HARD_DELETED",
        completedAt: now,
        policyVersion: policy.version,
        reason: null,
        blockers: Prisma.DbNull,
        leaseUntil: null,
        lastCheckedAt: now,
        lastErrorCode: null,
      },
    });
    return;
  }

  // Held in memory only, for the farewell email after the data is gone.
  const original = { email: user.email, name: user.name };

  // Before the Account rows are deleted. Best effort.
  await revokeGoogleTokensFor(user.id).catch(() => 0);

  const result = await prisma.$transaction(
    async (tx) => {
      const out = await anonymizeCaptainUser(
        tx,
        { userId: user.id, image: user.image },
        policy,
        now
      );
      await tx.accountDeletionRequest.update({
        where: { id: r.id },
        data: {
          status: "COMPLETED",
          outcome: out.outcome,
          completedAt: now,
          policyVersion: policy.version,
          reason: null, // free text the user typed
          blockers: Prisma.DbNull,
          leaseUntil: null,
          lastCheckedAt: now,
          lastErrorCode: null,
        },
      });
      return out;
    },
    { timeout: 30_000, maxWait: 10_000 }
  );

  // After the commit: files and chat labels, then the farewell email. Neither
  // can undo the purge; what fails is kept in pendingCleanup and retried.
  const todo: PendingCleanup = {
    blobUrls: result.blobUrls,
    marketMessages: { captainUserId: r.userId },
  };
  const left = await runCleanup(todo);
  if (left) {
    await prisma.accountDeletionRequest.update({
      where: { id: r.id },
      data: { pendingCleanup: left as Prisma.InputJsonValue },
    });
  }

  try {
    await sendDeletionCompletedEmail({
      to: original.email,
      userName: original.name,
    });
  } catch (e) {
    logger.warn("account_deletion_completed_email_failed", {
      requestId: r.id,
      code: errorCode(e),
    });
  }

  logger.info("account_deletion_completed", {
    requestId: r.id,
    outcome: result.outcome,
    counts: result.counts,
  });
}

/** Retry cleanup that failed after an earlier, completed purge. */
async function retryPendingCleanup(): Promise<number> {
  const rows = await prisma.accountDeletionRequest.findMany({
    where: { status: "COMPLETED", pendingCleanup: { not: Prisma.DbNull } },
    take: 10,
    select: { id: true, pendingCleanup: true },
  });
  let n = 0;
  for (const row of rows) {
    try {
      const left = await runCleanup(row.pendingCleanup as PendingCleanup);
      await prisma.accountDeletionRequest.update({
        where: { id: row.id },
        data: {
          pendingCleanup: left
            ? (left as Prisma.InputJsonValue)
            : Prisma.DbNull,
        },
      });
      n++;
    } catch (e) {
      logger.warn("account_deletion_cleanup_retry_failed", {
        requestId: row.id,
        code: errorCode(e),
      });
    }
  }
  return n;
}
