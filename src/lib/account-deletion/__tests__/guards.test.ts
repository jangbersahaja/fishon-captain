import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ user: { findUnique: vi.fn() } }));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/headers", () => ({ applySecurityHeaders: (r: Response) => r }));

import { assertAccountActive, pendingDeletionResponse } from "../guards";

beforeEach(() => vi.resetAllMocks());

describe("assertAccountActive", () => {
  it("passes for ACTIVE", async () => {
    db.user.findUnique.mockResolvedValue({ accountStatus: "ACTIVE" });
    await expect(assertAccountActive("u1")).resolves.toBeUndefined();
  });
  it("throws ACCOUNT_PENDING_DELETION for PENDING_DELETION", async () => {
    db.user.findUnique.mockResolvedValue({ accountStatus: "PENDING_DELETION" });
    await expect(assertAccountActive("u1")).rejects.toMatchObject({
      code: "ACCOUNT_PENDING_DELETION",
      status: 403,
    });
  });
});

describe("pendingDeletionResponse", () => {
  it("is null for an active account", async () => {
    db.user.findUnique.mockResolvedValue({ accountStatus: "ACTIVE" });
    expect(await pendingDeletionResponse("u1")).toBeNull();
  });
  it("is a 403 with the stable code for a pending account", async () => {
    db.user.findUnique.mockResolvedValue({ accountStatus: "PENDING_DELETION" });
    const res = (await pendingDeletionResponse("u1")) as Response;
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "ACCOUNT_PENDING_DELETION" });
  });
});
