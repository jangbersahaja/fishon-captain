import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ user: { findUnique: vi.fn() } }));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

import {
  SESSION_RECHECK_MS,
  applySessionGuard,
  stampSessionClaims,
} from "../session-guard";

beforeEach(() => vi.resetAllMocks());

describe("stampSessionClaims", () => {
  it("records version and status", () => {
    const t = stampSessionClaims({ id: "u1" }, { accountStatus: "ACTIVE", sessionVersion: 2 }, 1000);
    expect(t).toMatchObject({ sv: 2, st: "ACTIVE", checkedAt: 1000 });
    expect(t.revoked).toBeUndefined();
  });
  it("revokes a DELETED account at once", () => {
    expect(
      stampSessionClaims({ id: "u1" }, { accountStatus: "DELETED", sessionVersion: 0 }).revoked
    ).toBe(true);
  });
});

describe("applySessionGuard", () => {
  const fresh = { id: "u1", sv: 0, st: "ACTIVE", checkedAt: 1_000_000 };

  it("does not read the database inside the 5 minute window", async () => {
    await applySessionGuard({ ...fresh }, fresh.checkedAt + SESSION_RECHECK_MS - 1);
    expect(db.user.findUnique).not.toHaveBeenCalled();
  });

  it("keeps a PENDING_DELETION session so the user can cancel", async () => {
    db.user.findUnique.mockResolvedValue({ accountStatus: "PENDING_DELETION", sessionVersion: 0 });
    const t = await applySessionGuard({ ...fresh }, fresh.checkedAt + SESSION_RECHECK_MS);
    expect(t.revoked).toBeUndefined();
    expect(t.st).toBe("PENDING_DELETION");
  });

  it("revokes when the account is DELETED", async () => {
    db.user.findUnique.mockResolvedValue({ accountStatus: "DELETED", sessionVersion: 1 });
    const t = await applySessionGuard({ ...fresh }, fresh.checkedAt + SESSION_RECHECK_MS);
    expect(t.revoked).toBe(true);
  });

  it("revokes when the user row is gone (hard delete)", async () => {
    db.user.findUnique.mockResolvedValue(null);
    const t = await applySessionGuard({ ...fresh }, fresh.checkedAt + SESSION_RECHECK_MS);
    expect(t.revoked).toBe(true);
  });

  it("revokes when sessionVersion changed", async () => {
    db.user.findUnique.mockResolvedValue({ accountStatus: "ACTIVE", sessionVersion: 1 });
    const t = await applySessionGuard({ ...fresh }, fresh.checkedAt + SESSION_RECHECK_MS);
    expect(t.revoked).toBe(true);
  });

  it("adopts the current version for tokens issued before this feature", async () => {
    db.user.findUnique.mockResolvedValue({ accountStatus: "ACTIVE", sessionVersion: 3 });
    const t = await applySessionGuard({ id: "u1" }, 10 * SESSION_RECHECK_MS);
    expect(t.revoked).toBeUndefined();
    expect(t.sv).toBe(3);
  });

  it("fails open on a database error", async () => {
    db.user.findUnique.mockRejectedValue(new Error("db down"));
    const t = await applySessionGuard({ ...fresh }, fresh.checkedAt + SESSION_RECHECK_MS);
    expect(t.revoked).toBeUndefined();
  });
});
