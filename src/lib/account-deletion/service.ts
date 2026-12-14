import { prisma } from "@/lib/prisma";
import { DeletionError } from "./errors";
import { getOutstandingItems, type CaptainOutstandingItems } from "./outstanding";
import {
  CAPTAIN_DELETION_POLICY,
  scheduledFor,
  type CaptainDeletionPolicy,
} from "./policy";

/** Request + cancel + overview for captain and crew users (design sections 2, 8). */

/** Roles that may delete their own account here. ADMIN, STAFF, OPERATOR use support. */
export const ELIGIBLE_ROLES = ["CAPTAIN", "CREW"] as const;

export const OPEN_STATUSES = [
  "PENDING",
  "AWAITING_RESOLUTION",
  "PROCESSING",
] as const;

/** The user may still cancel only before the worker takes the lease. */
const CANCELLABLE_STATUSES = ["PENDING", "AWAITING_RESOLUTION"] as const;

export type DeletionSource = "WEB" | "MOBILE" | "PUBLIC_PAGE";

export interface DeletionRequestView {
  id: string;
  status: string;
  requestedAt: Date;
  scheduledFor: Date;
  blockers: unknown;
}

function toView(r: {
  id: string;
  status: string;
  requestedAt: Date;
  scheduledFor: Date;
  blockers: unknown;
}): DeletionRequestView {
  return {
    id: r.id,
    status: r.status,
    requestedAt: r.requestedAt,
    scheduledFor: r.scheduledFor,
    blockers: r.blockers ?? null,
  };
}

function isUniqueViolation(e: unknown): boolean {
  return (
    !!e && typeof e === "object" && (e as { code?: string }).code === "P2002"
  );
}

export function isEligibleRole(role: string): boolean {
  return (ELIGIBLE_ROLES as readonly string[]).includes(role);
}

/** Charters this person owns or runs. */
export function ownedChartersWhere(userId: string) {
  return { OR: [{ ownerId: userId }, { captain: { userId } }] };
}

export interface RequestDeletionInput {
  userId: string;
  idempotencyKey: string;
  source: DeletionSource;
  reason?: string | null;
  now?: Date;
}

export interface RequestDeletionResult {
  request: DeletionRequestView;
  /** true when this was a retry of an earlier identical request */
  replayed: boolean;
}

export async function requestDeletion(
  input: RequestDeletionInput
): Promise<RequestDeletionResult> {
  const now = input.now ?? new Date();
  const reason = input.reason?.trim().slice(0, 500) || null;

  try {
    return await prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({
        where: { id: input.userId },
        select: { id: true, role: true, accountStatus: true },
      });
      if (!user) throw new DeletionError("USER_NOT_FOUND");

      const byKey = await tx.accountDeletionRequest.findUnique({
        where: { idempotencyKey: input.idempotencyKey },
      });
      if (byKey) {
        if (byKey.userId !== user.id) {
          throw new DeletionError("IDEMPOTENCY_KEY_CONFLICT");
        }
        return { request: toView(byKey), replayed: true };
      }

      if (!isEligibleRole(user.role)) {
        throw new DeletionError("ROLE_NOT_ELIGIBLE");
      }

      const open = await tx.accountDeletionRequest.findFirst({
        where: { userId: user.id, status: { in: [...OPEN_STATUSES] } },
        orderBy: { requestedAt: "desc" },
      });
      if (open) {
        throw new DeletionError("DELETION_ALREADY_REQUESTED", {
          request: toView(open),
        });
      }
      if (user.accountStatus !== "ACTIVE") {
        throw new DeletionError("ACCOUNT_NOT_ACTIVE");
      }

      // Switch off the charters that are on, and remember exactly which, so a
      // cancel turns back on only those (R2.3, R3.3).
      const live = await tx.charter.findMany({
        where: { ...ownedChartersWhere(user.id), isActive: true },
        select: { id: true },
      });
      const deactivatedCharterIds = live.map((c: { id: string }) => c.id);
      if (deactivatedCharterIds.length > 0) {
        await tx.charter.updateMany({
          where: { id: { in: deactivatedCharterIds } },
          data: { isActive: false },
        });
      }

      const when = scheduledFor(now);
      const created = await tx.accountDeletionRequest.create({
        data: {
          userId: user.id,
          userRole: user.role,
          status: "PENDING",
          source: input.source,
          reason,
          idempotencyKey: input.idempotencyKey,
          requestedAt: now,
          scheduledFor: when,
          deactivatedCharterIds,
        },
      });

      // Login keeps working during the grace period so the user can cancel and
      // handle open bookings; sessionVersion is NOT bumped here.
      await tx.user.update({
        where: { id: user.id },
        data: {
          accountStatus: "PENDING_DELETION",
          deletionRequestedAt: now,
          deletionScheduledFor: when,
        },
      });

      return { request: toView(created), replayed: false };
    });
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
    const byKey = await prisma.accountDeletionRequest.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
    });
    if (byKey && byKey.userId === input.userId) {
      return { request: toView(byKey), replayed: true };
    }
    const open = await prisma.accountDeletionRequest.findFirst({
      where: { userId: input.userId, status: { in: [...OPEN_STATUSES] } },
      orderBy: { requestedAt: "desc" },
    });
    throw new DeletionError("DELETION_ALREADY_REQUESTED", {
      ...(open ? { request: toView(open) } : {}),
    });
  }
}

export async function findOpenRequest(
  userId: string
): Promise<DeletionRequestView | null> {
  const open = await prisma.accountDeletionRequest.findFirst({
    where: { userId, status: { in: [...OPEN_STATUSES] } },
    orderBy: { requestedAt: "desc" },
  });
  return open ? toView(open) : null;
}

/** A request this user already made with this key (answers a retry cheaply). */
export async function findRequestByKey(
  userId: string,
  idempotencyKey: string
): Promise<DeletionRequestView | null> {
  const found = await prisma.accountDeletionRequest.findUnique({
    where: { idempotencyKey },
  });
  if (!found) return null;
  if (found.userId !== userId) throw new DeletionError("IDEMPOTENCY_KEY_CONFLICT");
  return toView(found);
}

export interface CancelDeletionInput {
  userId: string;
  now?: Date;
}

export async function cancelDeletion(
  input: CancelDeletionInput
): Promise<{ status: "CANCELLED"; restoredCharterIds: string[] }> {
  const now = input.now ?? new Date();

  return prisma.$transaction(async (tx) => {
    const open = await tx.accountDeletionRequest.findFirst({
      where: {
        userId: input.userId,
        status: { in: [...CANCELLABLE_STATUSES] },
      },
      orderBy: { requestedAt: "desc" },
    });

    // Conditional update: if the worker already took the lease (PROCESSING)
    // this matches nothing, so a cancel can never race a purge.
    const changed = open
      ? await tx.accountDeletionRequest.updateMany({
          where: { id: open.id, status: { in: [...CANCELLABLE_STATUSES] } },
          data: { status: "CANCELLED", cancelledAt: now },
        })
      : { count: 0 };

    if (!open || changed.count === 0) {
      const latest = await tx.accountDeletionRequest.findFirst({
        where: { userId: input.userId },
        orderBy: { requestedAt: "desc" },
      });
      if (!latest || latest.status === "CANCELLED") {
        throw new DeletionError("NO_OPEN_REQUEST");
      }
      throw new DeletionError("NOT_CANCELLABLE");
    }

    // Turn back on only the charters this request switched off, and never one
    // an admin has locked since.
    const ids = open.deactivatedCharterIds ?? [];
    let restoredCharterIds: string[] = [];
    if (ids.length > 0) {
      const restorable = await tx.charter.findMany({
        where: { id: { in: ids }, isActive: false, isLocked: false },
        select: { id: true },
      });
      restoredCharterIds = restorable.map((c: { id: string }) => c.id);
      if (restoredCharterIds.length > 0) {
        await tx.charter.updateMany({
          where: { id: { in: restoredCharterIds } },
          data: { isActive: true },
        });
      }
    }

    await tx.user.updateMany({
      where: { id: input.userId, accountStatus: "PENDING_DELETION" },
      data: {
        accountStatus: "ACTIVE",
        deletionRequestedAt: null,
        deletionScheduledFor: null,
      },
    });

    return { status: "CANCELLED" as const, restoredCharterIds };
  });
}

/** What the preview tells the user (R1.1). Static copy; the UI words it. */
export const DELETED_ITEMS = [
  "profile",
  "login",
  "charters_and_photos",
  "identity_documents",
  "bank_details",
  "notifications",
  "calendar_connection",
] as const;

export function retainedItems(
  policy: CaptainDeletionPolicy = CAPTAIN_DELETION_POLICY
): { item: string; reason: string }[] {
  const items = [
    { item: "payout_records", reason: "financial_records" },
    { item: "referral_earnings", reason: "financial_records" },
    { item: "bookings_and_payments", reason: "financial_records" },
  ];
  if (policy.categories.identityDocuments === "RETAIN") {
    items.push({ item: "identity_documents", reason: "legal_obligation" });
  }
  return items;
}

export interface DeletionOverview {
  accountStatus: string;
  canRequest: boolean;
  mfaRequired: boolean;
  request: DeletionRequestView | null;
  gracePeriodDays: number;
  outstanding: CaptainOutstandingItems;
  deletes: readonly string[];
  retains: readonly { item: string; reason: string }[];
}

export async function getDeletionOverview(
  userId: string,
  now: Date = new Date()
): Promise<DeletionOverview> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      role: true,
      accountStatus: true,
      passwordMfaEnabled: true,
    },
  });
  if (!user) throw new DeletionError("USER_NOT_FOUND");

  const [open, outstanding] = await Promise.all([
    prisma.accountDeletionRequest.findFirst({
      where: { userId, status: { in: [...OPEN_STATUSES] } },
      orderBy: { requestedAt: "desc" },
    }),
    getOutstandingItems(userId, now, { mode: "preview" }),
  ]);

  return {
    accountStatus: user.accountStatus,
    canRequest:
      isEligibleRole(user.role) && user.accountStatus === "ACTIVE" && !open,
    mfaRequired: !!user.passwordMfaEnabled,
    request: open ? toView(open) : null,
    gracePeriodDays: CAPTAIN_DELETION_POLICY.gracePeriodDays,
    outstanding,
    deletes: DELETED_ITEMS,
    retains: retainedItems(),
  };
}
