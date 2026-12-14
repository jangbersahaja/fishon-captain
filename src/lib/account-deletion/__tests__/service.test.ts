import { beforeEach, describe, expect, it, vi } from "vitest";

const tx = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
  accountDeletionRequest: {
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
    updateMany: vi.fn(),
  },
  charter: { findMany: vi.fn(), updateMany: vi.fn() },
}));
const db = vi.hoisted(() => ({
  ...tx,
  $transaction: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/prisma-market", () => ({ prismaMarket: { booking: { count: vi.fn() } } }));

import { cancelDeletion, requestDeletion } from "../service";

const now = new Date("2026-12-14T00:00:00Z");
const reqRow = (over: Record<string, unknown> = {}) => ({
  id: "r1",
  userId: "u1",
  status: "PENDING",
  requestedAt: now,
  scheduledFor: new Date("2027-01-13T00:00:00Z"),
  blockers: null,
  deactivatedCharterIds: [],
  ...over,
});

beforeEach(() => {
  vi.resetAllMocks();
  db.$transaction.mockImplementation(async (cb: (t: typeof tx) => unknown) => cb(tx));
  tx.user.findUnique.mockResolvedValue({ id: "u1", role: "CAPTAIN", accountStatus: "ACTIVE" });
  tx.accountDeletionRequest.findUnique.mockResolvedValue(null);
  tx.accountDeletionRequest.findFirst.mockResolvedValue(null);
  tx.accountDeletionRequest.create.mockImplementation(async ({ data }: any) =>
    reqRow({ ...data })
  );
  tx.charter.findMany.mockResolvedValue([]);
});

describe("requestDeletion", () => {
  const input = { userId: "u1", idempotencyKey: "key-12345678", source: "WEB" as const, now };

  it("switches off only live charters and records their ids", async () => {
    tx.charter.findMany.mockResolvedValue([{ id: "c1" }, { id: "c2" }]);
    const r = await requestDeletion(input);
    expect(r.replayed).toBe(false);
    // only charters that are currently on are selected
    expect(tx.charter.findMany.mock.calls[0][0].where.isActive).toBe(true);
    expect(tx.charter.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["c1", "c2"] } },
      data: { isActive: false },
    });
    expect(tx.accountDeletionRequest.create.mock.calls[0][0].data.deactivatedCharterIds).toEqual([
      "c1",
      "c2",
    ]);
  });

  it("marks the account PENDING_DELETION and does NOT bump sessionVersion", async () => {
    await requestDeletion(input);
    const data = tx.user.update.mock.calls[0][0].data;
    expect(data.accountStatus).toBe("PENDING_DELETION");
    expect(data).not.toHaveProperty("sessionVersion");
  });

  it("schedules 30 days out", async () => {
    const r = await requestDeletion(input);
    expect(r.request.scheduledFor.toISOString()).toBe("2027-01-13T00:00:00.000Z");
  });

  it("works for crew with no charters (no charter update)", async () => {
    tx.user.findUnique.mockResolvedValue({ id: "u1", role: "CREW", accountStatus: "ACTIVE" });
    await requestDeletion(input);
    expect(tx.charter.updateMany).not.toHaveBeenCalled();
  });

  it.each(["ADMIN", "STAFF", "OPERATOR"])("%s is not eligible", async (role) => {
    tx.user.findUnique.mockResolvedValue({ id: "u1", role, accountStatus: "ACTIVE" });
    await expect(requestDeletion(input)).rejects.toMatchObject({ code: "ROLE_NOT_ELIGIBLE" });
    expect(tx.charter.updateMany).not.toHaveBeenCalled();
  });

  it("same Idempotency-Key replays without touching charters", async () => {
    tx.accountDeletionRequest.findUnique.mockResolvedValue(reqRow());
    const r = await requestDeletion(input);
    expect(r.replayed).toBe(true);
    expect(tx.charter.updateMany).not.toHaveBeenCalled();
  });

  it("a key used by another user conflicts", async () => {
    tx.accountDeletionRequest.findUnique.mockResolvedValue(reqRow({ userId: "other" }));
    await expect(requestDeletion(input)).rejects.toMatchObject({
      code: "IDEMPOTENCY_KEY_CONFLICT",
    });
  });

  it("refuses a second open request", async () => {
    tx.accountDeletionRequest.findFirst.mockResolvedValue(reqRow());
    await expect(requestDeletion(input)).rejects.toMatchObject({
      code: "DELETION_ALREADY_REQUESTED",
    });
  });

  it("refuses a non-ACTIVE account", async () => {
    tx.user.findUnique.mockResolvedValue({ id: "u1", role: "CAPTAIN", accountStatus: "DELETED" });
    await expect(requestDeletion(input)).rejects.toMatchObject({ code: "ACCOUNT_NOT_ACTIVE" });
  });
});

describe("cancelDeletion", () => {
  beforeEach(() => {
    tx.accountDeletionRequest.findFirst.mockResolvedValue(
      reqRow({ deactivatedCharterIds: ["c1", "c2", "c3"] })
    );
    tx.accountDeletionRequest.updateMany.mockResolvedValue({ count: 1 });
  });

  it("restores only the charters this request switched off, and skips locked ones", async () => {
    // c3 was locked by an admin in the meantime, so the lookup excludes it
    tx.charter.findMany.mockResolvedValue([{ id: "c1" }, { id: "c2" }]);
    const r = await cancelDeletion({ userId: "u1", now });
    const where = tx.charter.findMany.mock.calls[0][0].where;
    expect(where).toEqual({ id: { in: ["c1", "c2", "c3"] }, isActive: false, isLocked: false });
    expect(tx.charter.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["c1", "c2"] } },
      data: { isActive: true },
    });
    expect(r.restoredCharterIds).toEqual(["c1", "c2"]);
  });

  it("never reactivates a charter that was already off before the request", async () => {
    tx.accountDeletionRequest.findFirst.mockResolvedValue(reqRow({ deactivatedCharterIds: [] }));
    await cancelDeletion({ userId: "u1", now });
    expect(tx.charter.findMany).not.toHaveBeenCalled();
    expect(tx.charter.updateMany).not.toHaveBeenCalled();
  });

  it("restores the account only when it is PENDING_DELETION", async () => {
    await cancelDeletion({ userId: "u1", now });
    expect(tx.user.updateMany).toHaveBeenCalledWith({
      where: { id: "u1", accountStatus: "PENDING_DELETION" },
      data: { accountStatus: "ACTIVE", deletionRequestedAt: null, deletionScheduledFor: null },
    });
  });

  it("cannot cancel once the worker holds the lease (PROCESSING)", async () => {
    tx.accountDeletionRequest.findFirst
      .mockResolvedValueOnce(null) // no cancellable request
      .mockResolvedValueOnce(reqRow({ status: "PROCESSING" })); // latest
    await expect(cancelDeletion({ userId: "u1", now })).rejects.toMatchObject({
      code: "NOT_CANCELLABLE",
    });
    expect(tx.charter.updateMany).not.toHaveBeenCalled();
  });

  it("NO_OPEN_REQUEST when nothing was ever requested", async () => {
    tx.accountDeletionRequest.findFirst.mockResolvedValue(null);
    await expect(cancelDeletion({ userId: "u1", now })).rejects.toMatchObject({
      code: "NO_OPEN_REQUEST",
    });
  });

  it("loses the race when the lease is taken between read and update", async () => {
    tx.accountDeletionRequest.updateMany.mockResolvedValue({ count: 0 });
    tx.accountDeletionRequest.findFirst
      .mockResolvedValueOnce(reqRow())
      .mockResolvedValueOnce(reqRow({ status: "PROCESSING" }));
    await expect(cancelDeletion({ userId: "u1", now })).rejects.toMatchObject({
      code: "NOT_CANCELLABLE",
    });
    expect(tx.user.updateMany).not.toHaveBeenCalled();
  });
});
