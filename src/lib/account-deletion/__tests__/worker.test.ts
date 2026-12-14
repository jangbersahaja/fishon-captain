import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => {
  const db: Record<string, any> = {
    accountDeletionRequest: {
      findMany: vi.fn(),
      updateMany: vi.fn(),
      update: vi.fn(),
    },
    user: { findUnique: vi.fn() },
    charter: { count: vi.fn() },
    charterMedia: { count: vi.fn() },
    charterDraft: { count: vi.fn() },
    payout: { count: vi.fn() },
    referralEarning: { count: vi.fn() },
    $transaction: vi.fn(),
  };
  return {
    db,
    getOutstandingItems: vi.fn(),
    anonymizeCaptainUser: vi.fn(),
    runCleanup: vi.fn(),
    revoke: vi.fn(),
    sendCompleted: vi.fn(),
    sendPostponed: vi.fn(),
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  };
});

vi.mock("@/lib/prisma", () => ({ prisma: m.db }));
vi.mock("@/lib/logger", () => ({ logger: m.logger }));
vi.mock("../outstanding", () => ({ getOutstandingItems: m.getOutstandingItems }));
vi.mock("../anonymize", () => ({ anonymizeCaptainUser: m.anonymizeCaptainUser }));
vi.mock("../cleanup", () => ({
  runCleanup: m.runCleanup,
  revokeGoogleTokensFor: m.revoke,
}));
vi.mock("../emails", () => ({
  sendDeletionCompletedEmail: m.sendCompleted,
  sendDeletionPostponedEmail: m.sendPostponed,
}));

import { processAccountDeletions } from "../worker";
import { CAPTAIN_DELETION_POLICY } from "../policy";

const now = new Date("2027-02-01T00:00:00Z");
const OPEN_ENV = {
  ACCOUNT_DELETION_PURGE_ENABLED: "true",
  ACCOUNT_DELETION_APPROVED_POLICY_VERSION: CAPTAIN_DELETION_POLICY.version,
};
const cand = { id: "r1", userId: "u1", attemptCount: 0, postponedNoticeSentAt: null };

beforeEach(() => {
  vi.resetAllMocks();
  const req = m.db.accountDeletionRequest;
  req.findMany.mockImplementation(async (a: any) =>
    a?.where?.status === "COMPLETED" ? [] : [cand]
  );
  req.updateMany.mockResolvedValue({ count: 1 });
  req.update.mockResolvedValue({});
  m.getOutstandingItems.mockResolvedValue({ codes: [], counts: {} });
  for (const k of ["charter", "charterMedia", "charterDraft", "payout", "referralEarning"]) {
    m.db[k].count.mockResolvedValue(0);
  }
  m.db.user.findUnique.mockResolvedValue({
    id: "u1",
    email: "c@x.y",
    name: "Cap",
    image: null,
    accountStatus: "PENDING_DELETION",
  });
  m.db.$transaction.mockImplementation(async (cb: any) => cb(m.db));
  m.anonymizeCaptainUser.mockResolvedValue({ outcome: "ANONYMIZED", blobUrls: ["u"], counts: {} });
  m.runCleanup.mockResolvedValue(null);
  m.revoke.mockResolvedValue(0);
});

describe("dry run (default)", () => {
  it("writes nothing to the account while purge is off", async () => {
    const s = await processAccountDeletions({ now, env: {} });
    expect(s).toMatchObject({ dryRun: true, blockedByPolicy: 1, completed: 0 });
    expect(m.anonymizeCaptainUser).not.toHaveBeenCalled();
    expect(m.db.$transaction).not.toHaveBeenCalled();
    expect(m.revoke).not.toHaveBeenCalled();
    expect(m.sendCompleted).not.toHaveBeenCalled();
    const last = m.db.accountDeletionRequest.update.mock.calls.at(-1)![0];
    expect(last.data.status).toBe("AWAITING_RESOLUTION");
    expect(last.data.blockers.codes).toEqual(["POLICY_NOT_APPROVED"]);
  });

  it("stays a dry run when purge is on but the policy version is not approved", async () => {
    const s = await processAccountDeletions({
      now,
      env: { ACCOUNT_DELETION_PURGE_ENABLED: "true", ACCOUNT_DELETION_APPROVED_POLICY_VERSION: "old" },
    });
    expect(s.dryRun).toBe(true);
    expect(m.anonymizeCaptainUser).not.toHaveBeenCalled();
  });

  it("stays a dry run when the policy is incomplete, even if enabled and approved", async () => {
    const incomplete = {
      ...CAPTAIN_DELETION_POLICY,
      categories: { ...CAPTAIN_DELETION_POLICY.categories, identityDocuments: null },
    };
    const s = await processAccountDeletions({ now, env: OPEN_ENV, policy: incomplete });
    expect(s.dryRun).toBe(true);
    expect(m.anonymizeCaptainUser).not.toHaveBeenCalled();
  });
});

describe("purge", () => {
  it("anonymizes in one transaction when every gate is open", async () => {
    const s = await processAccountDeletions({ now, env: OPEN_ENV });
    expect(s).toMatchObject({ completed: 1, dryRun: false });
    expect(m.anonymizeCaptainUser).toHaveBeenCalledTimes(1);
    expect(m.revoke).toHaveBeenCalledWith("u1");
    const completed = m.db.accountDeletionRequest.update.mock.calls.find(
      (c: any) => c[0].data.status === "COMPLETED"
    )![0];
    expect(completed.data).toMatchObject({ outcome: "ANONYMIZED", policyVersion: "2026-12-v2", reason: null });
  });

  it("cleans up after the commit: blobs and the market chat labels", async () => {
    await processAccountDeletions({ now, env: OPEN_ENV });
    expect(m.runCleanup).toHaveBeenCalledWith({
      blobUrls: ["u"],
      marketMessages: { captainUserId: "u1" },
    });
  });

  it("keeps what cleanup could not finish on the request", async () => {
    m.runCleanup.mockResolvedValue({ marketMessages: { captainUserId: "u1" } });
    await processAccountDeletions({ now, env: OPEN_ENV });
    const call = m.db.accountDeletionRequest.update.mock.calls.find(
      (c: any) => c[0].data.pendingCleanup
    )![0];
    expect(call.data.pendingCleanup).toEqual({ marketMessages: { captainUserId: "u1" } });
  });

  it("sends the farewell email to the original address", async () => {
    await processAccountDeletions({ now, env: OPEN_ENV });
    expect(m.sendCompleted).toHaveBeenCalledWith({ to: "c@x.y", userName: "Cap" });
  });

  it("a failing farewell email does not undo the purge", async () => {
    m.sendCompleted.mockRejectedValue(new Error("smtp"));
    const s = await processAccountDeletions({ now, env: OPEN_ENV });
    expect(s.completed).toBe(1);
  });

  it("an already DELETED account just completes the request", async () => {
    m.db.user.findUnique.mockResolvedValue({ id: "u1", email: "x", name: null, image: null, accountStatus: "DELETED" });
    const s = await processAccountDeletions({ now, env: OPEN_ENV });
    expect(s.completed).toBe(1);
    expect(m.anonymizeCaptainUser).not.toHaveBeenCalled();
  });
});

describe("postponement", () => {
  it("waits while anything is outstanding and tells the user once", async () => {
    m.getOutstandingItems.mockResolvedValue({
      codes: ["EARNINGS_UNPAID"],
      counts: { EARNINGS_UNPAID: 2 },
    });
    const s = await processAccountDeletions({ now, env: OPEN_ENV });
    expect(s.postponed).toBe(1);
    expect(m.anonymizeCaptainUser).not.toHaveBeenCalled();
    expect(m.sendPostponed).toHaveBeenCalledWith({
      to: "c@x.y",
      userName: "Cap",
      codes: ["EARNINGS_UNPAID"],
    });
  });

  it("does not send a second notice", async () => {
    m.getOutstandingItems.mockResolvedValue({ codes: ["PAYOUT_OPEN"], counts: {} });
    m.db.accountDeletionRequest.findMany.mockImplementation(async (a: any) =>
      a?.where?.status === "COMPLETED" ? [] : [{ ...cand, postponedNoticeSentAt: now }]
    );
    await processAccountDeletions({ now, env: OPEN_ENV });
    expect(m.sendPostponed).not.toHaveBeenCalled();
  });

  it("reads outstanding items in purge mode", async () => {
    await processAccountDeletions({ now, env: OPEN_ENV });
    expect(m.getOutstandingItems.mock.calls[0][2]).toMatchObject({ mode: "purge" });
  });
});

describe("leases and failures", () => {
  it("skips a request another run already holds", async () => {
    m.db.accountDeletionRequest.updateMany.mockResolvedValue({ count: 0 });
    const s = await processAccountDeletions({ now, env: OPEN_ENV });
    expect(s.skipped).toBe(1);
    expect(m.getOutstandingItems).not.toHaveBeenCalled();
  });

  it("only leases requests that are not cancelled", async () => {
    await processAccountDeletions({ now, env: OPEN_ENV });
    expect(m.db.accountDeletionRequest.updateMany.mock.calls[0][0].where.status).toEqual({
      in: ["PENDING", "AWAITING_RESOLUTION"],
    });
  });

  it("a failure is recorded and retried, then gives up after 5 attempts", async () => {
    m.anonymizeCaptainUser.mockRejectedValue(Object.assign(new Error("boom"), { code: "P2003" }));
    let s = await processAccountDeletions({ now, env: OPEN_ENV });
    expect(s.failed).toBe(1);
    let data = m.db.accountDeletionRequest.update.mock.calls.at(-1)![0].data;
    expect(data).toMatchObject({ status: "AWAITING_RESOLUTION", attemptCount: 1, lastErrorCode: "P2003" });

    m.db.accountDeletionRequest.findMany.mockImplementation(async (a: any) =>
      a?.where?.status === "COMPLETED" ? [] : [{ ...cand, attemptCount: 4 }]
    );
    s = await processAccountDeletions({ now, env: OPEN_ENV });
    data = m.db.accountDeletionRequest.update.mock.calls.at(-1)![0].data;
    expect(data.status).toBe("FAILED");
    expect(m.logger.error).toHaveBeenCalledWith("account_deletion_failed", expect.any(Object));
  });

  it("logs hold ids and codes only, never an email", async () => {
    await processAccountDeletions({ now, env: {} });
    expect(JSON.stringify(m.logger.info.mock.calls)).not.toContain("c@x.y");
  });
});
