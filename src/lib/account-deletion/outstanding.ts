import { prisma } from "@/lib/prisma";
import { prismaMarket } from "@/lib/prisma-market";
import {
  CAPTAIN_DELETION_POLICY,
  type CaptainDeletionPolicy,
} from "./policy";

/**
 * Items that must be resolved before a captain account can be purged (R6.4).
 * One function serves the preview, the emails and the worker.
 * Returns codes and counts only: never personal data.
 * Reads the market database; it never writes to it.
 */
export type CaptainOutstandingCode =
  | "ACTIVE_BOOKINGS_ON_CHARTERS"
  | "EARNINGS_UNPAID"
  | "REFUND_IN_PROGRESS"
  | "PAYOUT_OPEN"
  | "REFERRAL_EARNING_UNPAID"
  | "POST_TRIP_HOLD";

export interface CaptainOutstandingItems {
  codes: CaptainOutstandingCode[];
  counts: Partial<Record<CaptainOutstandingCode, number>>;
}

/** Statuses that are not final: the trip, payment or approval is still open. */
export const OPEN_BOOKING_STATUSES = [
  "PENDING",
  "AWAITING_PAYMENT",
  "PAYMENT_AUTHORIZED",
  "PAID",
  "UNDER_REVIEW",
] as const;

export const OPEN_REFUND_STATUSES = ["PENDING", "PROCESSING", "FAILED"] as const;

/** Market payout states where the captain has not yet been paid. */
export const UNPAID_BOOKING_PAYOUT_STATUSES = [
  "PENDING",
  "SCHEDULED",
  "PROCESSING",
  "FAILED",
  "ON_HOLD",
] as const;

/** Captain-side payout rows that are not finished. */
export const OPEN_PAYOUT_STATUSES = [
  "PENDING",
  "APPROVED",
  "PROCESSING",
  "FAILED",
] as const;

export const UNPAID_REFERRAL_STATUSES = ["PENDING", "SCHEDULED"] as const;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface CaptainOutstandingOptions {
  /**
   * "preview": an undecided hold period (null) is not counted.
   * "purge": an undecided hold period blocks any account with completed trips.
   */
  mode?: "preview" | "purge";
  policy?: CaptainDeletionPolicy;
}

export async function getOutstandingItems(
  userId: string,
  now: Date = new Date(),
  options: CaptainOutstandingOptions = {}
): Promise<CaptainOutstandingItems> {
  const mode = options.mode ?? "preview";
  const policy = options.policy ?? CAPTAIN_DELETION_POLICY;
  const hold = policy.postCompletionHoldDays;

  // Charters this person owns or runs. Crew accounts own none, so every
  // booking-based check is skipped for them.
  const charters = await prisma.charter.findMany({
    where: { OR: [{ ownerId: userId }, { captain: { userId } }] },
    select: { id: true },
  });
  const charterIds = charters.map((c: { id: string }) => c.id);

  const counts: CaptainOutstandingItems["counts"] = {};
  const codes: CaptainOutstandingCode[] = [];
  const add = (code: CaptainOutstandingCode, n: number) => {
    if (n > 0) {
      counts[code] = n;
      codes.push(code);
    }
  };

  if (charterIds.length > 0) {
    const onCharters = { charterId: { in: charterIds } };
    const holdWhere =
      hold === null
        ? mode === "purge"
          ? { ...onCharters, status: "COMPLETED" }
          : null
        : {
            ...onCharters,
            status: "COMPLETED",
            updatedAt: { gt: new Date(now.getTime() - hold * DAY_MS) },
          };

    const [active, unpaid, refunds, postTrip] = await Promise.all([
      prismaMarket.booking.count({
        where: { ...onCharters, status: { in: [...OPEN_BOOKING_STATUSES] } },
      }),
      prismaMarket.booking.count({
        where: {
          ...onCharters,
          status: "COMPLETED",
          captainEarnings: { gt: 0 },
          payoutStatus: { in: [...UNPAID_BOOKING_PAYOUT_STATUSES] },
        },
      }),
      prismaMarket.booking.count({
        where: {
          ...onCharters,
          refundStatus: { in: [...OPEN_REFUND_STATUSES] },
        },
      }),
      holdWhere
        ? prismaMarket.booking.count({ where: holdWhere })
        : Promise.resolve(0),
    ]);
    add("ACTIVE_BOOKINGS_ON_CHARTERS", active);
    add("EARNINGS_UNPAID", unpaid);
    add("REFUND_IN_PROGRESS", refunds);
    add("POST_TRIP_HOLD", postTrip);
  }

  const [openPayouts, unpaidReferrals] = await Promise.all([
    prisma.payout.count({
      where: { ownerId: userId, status: { in: [...OPEN_PAYOUT_STATUSES] } },
    }),
    prisma.referralEarning.count({
      where: { earnerId: userId, status: { in: [...UNPAID_REFERRAL_STATUSES] } },
    }),
  ]);
  add("PAYOUT_OPEN", openPayouts);
  add("REFERRAL_EARNING_UNPAID", unpaidReferrals);

  return { codes, counts };
}
