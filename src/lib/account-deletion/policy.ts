/**
 * Account deletion retention policy (captain).
 *
 * One reviewable place for every retention choice. A value of `null` means
 * "legal / finance have not decided": it is never treated as a default.
 * `assertPolicyReady()` refuses to call the policy ready while any REQUIRED
 * value is null. The purge worker writes only when the policy is ready AND the
 * operator has enabled purge AND approved this exact `version`.
 *
 * See .kiro/specs/account-deletion/design.md sections 4 and 12.
 */

export type IdentityDocumentsAction = "DELETE" | "RETAIN";
export type BankDetailsAction = "DELETE" | "RETAIN";
export type PayoutSnapshotAction = "RETAIN";
export type CharterMediaAction = "DELETE" | "RETAIN";
export type AuditLogAction = "REDACT" | "RETAIN";

export interface CaptainDeletionPolicy {
  /** Bump on every change. Legal approves a specific version. */
  version: string;
  /** Decided by the owner: 30 days. */
  gracePeriodDays: number;
  /** Trips completed this many days ago or earlier no longer hold the account. */
  postCompletionHoldDays: number | null;
  categories: {
    /**
     * REQUIRED. KYC documents (IC / licence). Whether they may be deleted or
     * must be kept for a statutory period is a legal decision (Q7).
     */
    identityDocuments: IdentityDocumentsAction | null;
    /** Bank name, account number and holder on CaptainVerification. */
    bankDetails: BankDetailsAction | null;
    /** Bank details copied into Payout rows are financial records: kept. */
    payoutBankSnapshot: PayoutSnapshotAction;
    charterMedia: CharterMediaAction | null;
    auditLogSnapshots: AuditLogAction | null;
  };
}

/** Keys that MUST be non-null before any purge write (dot paths). */
export const REQUIRED_POLICY_KEYS = [
  "postCompletionHoldDays",
  "categories.identityDocuments",
] as const;

export const CAPTAIN_DELETION_POLICY: CaptainDeletionPolicy = {
  version: "2026-12-v2",
  gracePeriodDays: 30,
  // Same answer as the market: no refund after completion, so no hold.
  postCompletionHoldDays: 0,
  categories: {
    identityDocuments: "DELETE", // Q7, answered by the owner: deleted at purge
    bankDetails: "DELETE",
    payoutBankSnapshot: "RETAIN",
    charterMedia: "DELETE",
    auditLogSnapshots: "REDACT",
  },
};

function getByPath(obj: unknown, path: string): unknown {
  return path
    .split(".")
    .reduce<unknown>(
      (acc, key) =>
        acc && typeof acc === "object"
          ? (acc as Record<string, unknown>)[key]
          : undefined,
      obj
    );
}

export interface PolicyReadiness {
  ready: boolean;
  missing: string[];
}

/** A day count must be a whole number, zero or more. 0 is a real value. */
function isDays(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0;
}

export function assertPolicyReady(
  policy: CaptainDeletionPolicy = CAPTAIN_DELETION_POLICY
): PolicyReadiness {
  const missing: string[] = REQUIRED_POLICY_KEYS.filter((key) => {
    const v = getByPath(policy, key);
    if (v === null || v === undefined) return true;
    return key === "postCompletionHoldDays" ? !isDays(v) : false;
  });
  return { ready: missing.length === 0, missing };
}

type Env = Record<string, string | undefined>;

/** Operator switch. Anything other than the exact string "true" is off. */
export function isPurgeEnabled(env: Env = process.env): boolean {
  return env.ACCOUNT_DELETION_PURGE_ENABLED === "true";
}

/** The policy version the operator (legal) approved. */
export function approvedPolicyVersion(env: Env = process.env): string | null {
  const v = env.ACCOUNT_DELETION_APPROVED_POLICY_VERSION?.trim();
  return v ? v : null;
}

export type PurgeBlockReason =
  | "POLICY_INCOMPLETE"
  | "PURGE_DISABLED"
  | "POLICY_VERSION_NOT_APPROVED";

export interface PurgeDecision {
  allowed: boolean;
  reasons: PurgeBlockReason[];
  missing: string[];
}

export function canPurge(
  policy: CaptainDeletionPolicy = CAPTAIN_DELETION_POLICY,
  env: Env = process.env
): PurgeDecision {
  const reasons: PurgeBlockReason[] = [];
  const readiness = assertPolicyReady(policy);
  if (!readiness.ready) reasons.push("POLICY_INCOMPLETE");
  if (!isPurgeEnabled(env)) reasons.push("PURGE_DISABLED");
  if (approvedPolicyVersion(env) !== policy.version) {
    reasons.push("POLICY_VERSION_NOT_APPROVED");
  }
  return { allowed: reasons.length === 0, reasons, missing: readiness.missing };
}

/** Scheduled purge date for a request made at `from`. */
export function scheduledFor(
  from: Date,
  policy: CaptainDeletionPolicy = CAPTAIN_DELETION_POLICY
): Date {
  return new Date(from.getTime() + policy.gracePeriodDays * 24 * 60 * 60 * 1000);
}
