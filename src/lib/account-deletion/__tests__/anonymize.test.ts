import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { anonymizeCaptainUser, isTombstoneEmail, tombstoneEmail, urlsIn } from "../anonymize";
import { CAPTAIN_DELETION_POLICY, type CaptainDeletionPolicy } from "../policy";

const now = new Date("2027-01-20T00:00:00Z");
const BLOB = (n: string) => `https://abc.public.blob.vercel-storage.com/${n}`;

/** A transaction double: every model.method is a vi.fn with a safe default. */
function makeTx() {
  const bags = new Map<string, Record<string, ReturnType<typeof vi.fn>>>();
  const order: string[] = [];
  const defaults: Record<string, unknown> = { findMany: [], findUnique: null, count: 0 };
  const bagOf = (model: string) => {
    if (!bags.has(model)) bags.set(model, {});
    return bags.get(model)!;
  };
  const tx = new Proxy(
    {},
    {
      get(_t, model: string) {
        const bag = bagOf(model);
        return new Proxy(bag, {
          get(target, method: string) {
            if (!target[method]) {
              target[method] = vi.fn(async () => {
                order.push(`${model}.${method}`);
                return method in defaults ? defaults[method] : { count: 1 };
              });
            }
            return target[method];
          },
        });
      },
    }
  ) as unknown as Record<string, Record<string, ReturnType<typeof vi.fn>>>;
  /** Methods that were touched on a model (created on first access). */
  const methods = (model: string) => Object.keys(bagOf(model));
  return { tx, order, methods };
}

const policy: CaptainDeletionPolicy = CAPTAIN_DELETION_POLICY;
const run = (tx: unknown, p = policy) =>
  anonymizeCaptainUser(tx as never, { userId: "u1", image: BLOB("avatar.png") }, p, now);

let h: ReturnType<typeof makeTx>;
beforeEach(() => {
  h = makeTx();
  // a captain with a profile, one charter and a payout: must be anonymized in place
  h.tx.captainProfile.findUnique.mockResolvedValue({ id: "p1", avatarUrl: BLOB("p.png") });
  h.tx.charter.count.mockResolvedValue(1);
  h.tx.payout.count.mockResolvedValue(2);
});

describe("tombstone helpers", () => {
  it("builds and recognises the tombstone email", () => {
    expect(tombstoneEmail("u1")).toBe("deleted-u1@deleted.invalid");
    expect(isTombstoneEmail("Deleted-u1@Deleted.Invalid")).toBe(true);
    expect(isTombstoneEmail("a@b.c")).toBe(false);
  });
  it("urlsIn reads blob urls from document values only", () => {
    expect(urlsIn({ url: BLOB("a"), key: "k" })).toEqual([BLOB("a")]);
    expect(urlsIn([{ url: BLOB("a") }, { url: "https://example.com/x" }, null])).toEqual([BLOB("a")]);
    expect(urlsIn(null)).toEqual([]);
  });
});

describe("anonymizeCaptainUser (account with charters and payouts)", () => {
  it("keeps the User row, tombstones it and bumps sessionVersion", async () => {
    const r = await run(h.tx);
    expect(r.outcome).toBe("ANONYMIZED");
    expect(h.methods("user")).not.toContain("delete");
    const data = h.tx.user.update.mock.calls[0][0].data;
    expect(data).toMatchObject({
      email: "deleted-u1@deleted.invalid",
      name: null,
      phone: null,
      image: null,
      passwordHash: null,
      otpCode: null,
      passwordMfaEnabled: false,
      passwordMfaSecret: null,
      passwordMfaBackupCodes: [],
      accountStatus: "DELETED",
      deletedAt: now,
      sessionVersion: { increment: 1 },
    });
  });

  it("NEVER writes to Payout or ReferralEarning (only counts them)", async () => {
    await run(h.tx);
    expect(h.methods("payout")).toEqual(["count"]);
    expect(h.methods("referralEarning")).toEqual(["count"]);
  });

  it("deletes DraftNote rows before CharterDraft rows", async () => {
    await run(h.tx);
    const i = h.order.indexOf("draftNote.deleteMany");
    const j = h.order.indexOf("charterDraft.deleteMany");
    expect(i).toBeGreaterThanOrEqual(0);
    expect(j).toBeGreaterThan(i);
  });

  it("notes are removed both on the user's drafts and authored by the user", async () => {
    await run(h.tx);
    expect(h.tx.draftNote.deleteMany.mock.calls[0][0].where).toEqual({
      OR: [{ draft: { userId: "u1" } }, { authorId: "u1" }],
    });
  });

  it("anonymizes the profile and switches charters off, keeping the rows", async () => {
    await run(h.tx);
    expect(h.tx.captainProfile.update.mock.calls[0][0].data).toMatchObject({
      displayName: "Deleted captain",
      phone: "",
      bio: "",
      backupPhone: null,
      avatarUrl: null,
    });
    expect(h.tx.charter.updateMany.mock.calls[0][0].data).toEqual({
      isActive: false,
      backupPhone: null,
    });
    expect(h.methods("charter")).not.toContain("delete");
  });

  it("deactivates the referral code and removes the referee's own details", async () => {
    await run(h.tx);
    expect(h.tx.referralCode.updateMany.mock.calls[0][0]).toEqual({
      where: { ownerId: "u1" },
      data: { isActive: false },
    });
    expect(h.tx.referral.updateMany.mock.calls[0][0].where).toEqual({ inviteeId: "u1" });
  });

  it("clears only the person's own crew profile", async () => {
    h.tx.crewMember.findMany.mockResolvedValue([{ id: "cm1", avatarUrl: null }]);
    await run(h.tx);
    expect(h.tx.crewMember.updateMany.mock.calls[0][0].where).toEqual({ userId: "u1" });
    expect(h.tx.crewMember.updateMany.mock.calls[0][0].data).toMatchObject({
      displayName: "Deleted crew",
      email: null,
      emergencyPhone: null,
    });
  });

  it("deletes login, calendar and small per-user tables", async () => {
    await run(h.tx);
    for (const m of [
      "account",
      "session",
      "googleCalendarSettings",
      "passwordHistory",
      "notification",
      "notificationPreferences",
      "messageDismissal",
      "accountDeletionCode",
    ]) {
      expect(h.tx[m].deleteMany).toHaveBeenCalledWith({ where: { userId: "u1" } });
    }
  });

  it("redacts audit log snapshots but keeps the rows", async () => {
    await run(h.tx);
    const call = h.tx.auditLog.updateMany.mock.calls[0][0];
    expect(call.where).toEqual({ OR: [{ actorUserId: "u1" }, { entityId: "u1" }] });
    expect(call.data).toMatchObject({ before: Prisma.DbNull, after: Prisma.DbNull, ip: null, userAgent: null });
    expect(h.methods("auditLog")).not.toContain("deleteMany");
  });

  it("clears identity documents and bank details and collects their blob urls", async () => {
    h.tx.captainVerification.findUnique.mockResolvedValue({
      idFront: { url: BLOB("front.jpg") },
      idBack: { url: BLOB("back.jpg") },
      captainLicense: { url: BLOB("lic.pdf") },
      boatRegistration: null,
      fishingLicense: null,
      additional: [{ url: BLOB("extra.pdf") }],
      bankStatement: { url: BLOB("bank.pdf") },
    });
    const r = await run(h.tx);
    const data = h.tx.captainVerification.update.mock.calls[0][0].data;
    expect(data).toMatchObject({
      idFront: Prisma.DbNull,
      captainLicense: Prisma.DbNull,
      additional: [],
      bankAccountNumber: null,
      bankAccountHolder: null,
      bankName: null,
      bankStatement: Prisma.DbNull,
    });
    expect(r.blobUrls).toEqual(
      expect.arrayContaining([
        BLOB("front.jpg"),
        BLOB("back.jpg"),
        BLOB("lic.pdf"),
        BLOB("extra.pdf"),
        BLOB("bank.pdf"),
        BLOB("avatar.png"),
        BLOB("p.png"),
      ])
    );
    // the row stays: it is referenced by payouts
    expect(h.methods("captainVerification")).not.toContain("deleteMany");
  });

  it("deletes charter media and videos and collects their urls", async () => {
    h.tx.charterMedia.findMany.mockResolvedValue([{ url: BLOB("m1.jpg") }]);
    h.tx.captainVideo.findMany.mockResolvedValue([
      { originalUrl: BLOB("v.mp4"), thumbnailUrl: BLOB("t.jpg"), ready720pUrl: null },
    ]);
    const r = await run(h.tx);
    expect(h.tx.charterMedia.deleteMany).toHaveBeenCalled();
    expect(h.tx.captainVideo.deleteMany).toHaveBeenCalled();
    expect(r.blobUrls).toEqual(expect.arrayContaining([BLOB("m1.jpg"), BLOB("v.mp4"), BLOB("t.jpg")]));
  });

  it("a null optional category means do not touch (retain)", async () => {
    const p: CaptainDeletionPolicy = {
      ...policy,
      categories: { ...policy.categories, charterMedia: null, bankDetails: null, auditLogSnapshots: null },
    };
    await run(h.tx, p);
    expect(h.tx.charterMedia.deleteMany).not.toHaveBeenCalled();
    expect(h.tx.captainVideo.deleteMany).not.toHaveBeenCalled();
    expect(h.tx.auditLog.updateMany).not.toHaveBeenCalled();
  });

  it("only non-blob urls are never queued for deletion", async () => {
    h.tx.captainVerification.findUnique.mockResolvedValue({
      idFront: { url: "https://example.com/x.jpg" },
      idBack: null,
      captainLicense: null,
      boatRegistration: null,
      fishingLicense: null,
      additional: [],
      bankStatement: null,
    });
    const r = await run(h.tx);
    expect(r.blobUrls).not.toContain("https://example.com/x.jpg");
  });
});

describe("hard delete", () => {
  beforeEach(() => {
    h.tx.charter.count.mockResolvedValue(0);
    h.tx.payout.count.mockResolvedValue(0);
    h.tx.referralEarning.count.mockResolvedValue(0);
    h.tx.charterCrew.count.mockResolvedValue(0);
  });

  it("removes the user only when nothing depends on it", async () => {
    const r = await run(h.tx);
    expect(r.outcome).toBe("HARD_DELETED");
    expect(h.tx.user.delete).toHaveBeenCalledWith({ where: { id: "u1" } });
    expect(h.tx.user.update).not.toHaveBeenCalled();
  });

  it.each([
    ["charters", () => h.tx.charter.count.mockResolvedValue(1)],
    ["payouts", () => h.tx.payout.count.mockResolvedValue(1)],
    ["referral earnings", () => h.tx.referralEarning.count.mockResolvedValue(1)],
    ["crew assignments", () => h.tx.charterCrew.count.mockResolvedValue(1)],
  ])("a single dependent row (%s) forces anonymize-in-place", async (_n, setup) => {
    setup();
    const r = await run(h.tx);
    expect(r.outcome).toBe("ANONYMIZED");
    expect(h.methods("user")).not.toContain("delete");
  });

  it("hard delete still never touches payouts or earnings", async () => {
    await run(h.tx);
    expect(h.methods("payout")).toEqual(["count"]);
    expect(h.methods("referralEarning")).toEqual(["count"]);
  });
});

describe("idempotency", () => {
  it("can run twice on the same account without error", async () => {
    await run(h.tx);
    await expect(run(h.tx)).resolves.toMatchObject({ outcome: "ANONYMIZED" });
  });
});
