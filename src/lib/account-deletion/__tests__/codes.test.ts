import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  accountDeletionCode: {
    count: vi.fn(),
    create: vi.fn(),
    findFirst: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

import {
  hashDeletionCode,
  issueDeletionCode,
  verifyDeletionCode,
} from "../codes";

const now = new Date("2026-12-14T00:00:00Z");
const row = (over: Record<string, unknown> = {}) => ({
  id: "c1",
  userId: "u1",
  codeHash: hashDeletionCode("u1", "123456"),
  expiresAt: new Date(now.getTime() + 60_000),
  attempts: 0,
  usedAt: null,
  ...over,
});

beforeEach(() => {
  vi.resetAllMocks();
  db.accountDeletionCode.count.mockResolvedValue(0);
  db.accountDeletionCode.updateMany.mockResolvedValue({ count: 1 });
});

describe("issueDeletionCode", () => {
  it("stores only a hash, never the plain code", async () => {
    const r = await issueDeletionCode("u1", now);
    const data = db.accountDeletionCode.create.mock.calls[0][0].data;
    expect(r.code).toMatch(/^\d{6}$/);
    expect(data.codeHash).toBe(hashDeletionCode("u1", r.code));
    expect(JSON.stringify(data)).not.toContain(r.code);
    expect(data.expiresAt.getTime() - now.getTime()).toBe(10 * 60 * 1000);
  });

  it("allows 3 per 15 minutes, then RATE_LIMITED", async () => {
    db.accountDeletionCode.count.mockResolvedValue(3);
    await expect(issueDeletionCode("u1", now)).rejects.toMatchObject({
      code: "RATE_LIMITED",
    });
    expect(db.accountDeletionCode.create).not.toHaveBeenCalled();
  });
});

describe("verifyDeletionCode", () => {
  it("accepts the right code once and marks it used", async () => {
    db.accountDeletionCode.findFirst.mockResolvedValue(row());
    await verifyDeletionCode("u1", "123456", now);
    expect(db.accountDeletionCode.updateMany).toHaveBeenCalledWith({
      where: { id: "c1", usedAt: null },
      data: { usedAt: now },
    });
  });

  it("rejects a malformed code", async () => {
    await expect(verifyDeletionCode("u1", "12ab", now)).rejects.toMatchObject({
      code: "CODE_REQUIRED",
    });
  });

  it("counts a wrong code and rejects it", async () => {
    db.accountDeletionCode.findFirst.mockResolvedValue(row());
    await expect(verifyDeletionCode("u1", "000000", now)).rejects.toMatchObject({
      code: "CODE_INVALID",
    });
    expect(db.accountDeletionCode.update).toHaveBeenCalledWith({
      where: { id: "c1" },
      data: { attempts: { increment: 1 } },
    });
  });

  it("locks the code after 5 wrong tries, even for the right code", async () => {
    db.accountDeletionCode.findFirst.mockResolvedValue(row({ attempts: 5 }));
    await expect(verifyDeletionCode("u1", "123456", now)).rejects.toMatchObject({
      code: "RATE_LIMITED",
    });
    expect(db.accountDeletionCode.updateMany).not.toHaveBeenCalled();
  });

  it("rejects an expired code", async () => {
    db.accountDeletionCode.findFirst.mockResolvedValue(
      row({ expiresAt: new Date(now.getTime() - 1) })
    );
    await expect(verifyDeletionCode("u1", "123456", now)).rejects.toMatchObject({
      code: "CODE_EXPIRED",
    });
  });

  it("rejects when no code was ever issued", async () => {
    db.accountDeletionCode.findFirst.mockResolvedValue(null);
    await expect(verifyDeletionCode("u1", "123456", now)).rejects.toMatchObject({
      code: "CODE_INVALID",
    });
  });

  it("a code issued for another user does not match", async () => {
    db.accountDeletionCode.findFirst.mockResolvedValue(
      row({ codeHash: hashDeletionCode("someone-else", "123456") })
    );
    await expect(verifyDeletionCode("u1", "123456", now)).rejects.toMatchObject({
      code: "CODE_INVALID",
    });
  });

  it("two racing submissions: the second loses", async () => {
    db.accountDeletionCode.findFirst.mockResolvedValue(row());
    db.accountDeletionCode.updateMany.mockResolvedValue({ count: 0 });
    await expect(verifyDeletionCode("u1", "123456", now)).rejects.toMatchObject({
      code: "CODE_INVALID",
    });
  });
});
