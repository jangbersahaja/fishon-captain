import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    charter: { findMany: vi.fn() },
    payout: { count: vi.fn() },
    referralEarning: { count: vi.fn() },
  },
}));
vi.mock("@/lib/prisma-market", () => ({
  prismaMarket: { booking: { count: vi.fn() } },
}));

import { prisma } from "@/lib/prisma";
import { prismaMarket } from "@/lib/prisma-market";
import { getOutstandingItems } from "../outstanding";
import { CAPTAIN_DELETION_POLICY } from "../policy";

const p = prisma as any;
const m = prismaMarket as any;
const now = new Date("2026-12-14T00:00:00Z");

beforeEach(() => {
  vi.resetAllMocks();
  p.charter.findMany.mockResolvedValue([{ id: "c1" }]);
  p.payout.count.mockResolvedValue(0);
  p.referralEarning.count.mockResolvedValue(0);
  m.booking.count.mockResolvedValue(0);
});

describe("captain getOutstandingItems", () => {
  it("returns nothing for a clean account", async () => {
    expect(await getOutstandingItems("u1", now)).toEqual({ codes: [], counts: {} });
  });

  it("skips market reads when the user has no charters (crew)", async () => {
    p.charter.findMany.mockResolvedValue([]);
    await getOutstandingItems("u1", now);
    expect(m.booking.count).not.toHaveBeenCalled();
  });

  it("reports every code with its count", async () => {
    // order: active, unpaid, refunds, hold (hold 0 -> still queried, returns 0 below)
    m.booking.count
      .mockResolvedValueOnce(2)
      .mockResolvedValueOnce(3)
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(4);
    p.payout.count.mockResolvedValue(1);
    p.referralEarning.count.mockResolvedValue(5);
    const r = await getOutstandingItems("u1", now);
    expect(r.counts).toEqual({
      ACTIVE_BOOKINGS_ON_CHARTERS: 2,
      EARNINGS_UNPAID: 3,
      REFUND_IN_PROGRESS: 1,
      POST_TRIP_HOLD: 4,
      PAYOUT_OPEN: 1,
      REFERRAL_EARNING_UNPAID: 5,
    });
  });

  it("queries open payouts and unpaid referral earnings by the right statuses", async () => {
    await getOutstandingItems("u1", now);
    expect(p.payout.count.mock.calls[0][0].where.status.in).toEqual([
      "PENDING",
      "APPROVED",
      "PROCESSING",
      "FAILED",
    ]);
    expect(p.referralEarning.count.mock.calls[0][0].where.status.in).toEqual([
      "PENDING",
      "SCHEDULED",
    ]);
  });

  it("an undecided hold blocks only in purge mode", async () => {
    const policy = { ...CAPTAIN_DELETION_POLICY, postCompletionHoldDays: null };
    await getOutstandingItems("u1", now, { policy });
    expect(m.booking.count).toHaveBeenCalledTimes(3);
    m.booking.count.mockClear();
    await getOutstandingItems("u1", now, { policy, mode: "purge" });
    expect(m.booking.count).toHaveBeenCalledTimes(4);
  });

  it("only reads: the market client is never written to", async () => {
    await getOutstandingItems("u1", now);
    expect(Object.keys(m.booking)).toEqual(["count"]);
  });
});
