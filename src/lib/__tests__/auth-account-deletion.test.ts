import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), update: vi.fn() },
  captainProfile: { findUnique: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/env", () => ({ env: {} }));
vi.mock("@next-auth/prisma-adapter", () => ({ PrismaAdapter: () => ({}) }));
vi.mock("bcryptjs", () => ({ default: { compare: vi.fn(async () => true) } }));

import { authOptions } from "@/lib/auth";

const cb = authOptions.callbacks!;
const authorize = (
  authOptions.providers.find((p) => p.id === "credentials") as unknown as {
    options: { authorize: (c: unknown) => Promise<unknown> };
  }
).options.authorize;

beforeEach(() => vi.resetAllMocks());

describe("authorize", () => {
  const base = {
    id: "u1",
    email: "a@b.c",
    name: "A",
    passwordHash: "h",
    emailVerified: new Date(),
  };
  const creds = { email: "a@b.c", password: "pw" };

  it("lets a PENDING_DELETION account sign in (so it can cancel)", async () => {
    db.user.findUnique.mockResolvedValue({ ...base, accountStatus: "PENDING_DELETION" });
    expect(await authorize(creds)).toMatchObject({ id: "u1" });
  });

  it("rejects a DELETED account", async () => {
    db.user.findUnique.mockResolvedValue({ ...base, accountStatus: "DELETED" });
    expect(await authorize(creds)).toBeNull();
  });
});

describe("signIn", () => {
  it("returns false for a DELETED account (Google)", async () => {
    db.user.findUnique.mockResolvedValue({ accountStatus: "DELETED" });
    const ok = await cb.signIn!({
      user: { id: "u1", email: "x@y.z" },
      account: { type: "oauth", provider: "google" },
      profile: {},
    } as never);
    expect(ok).toBe(false);
  });

  it("allows a PENDING_DELETION account", async () => {
    db.user.findUnique.mockResolvedValue({ accountStatus: "PENDING_DELETION", role: "CAPTAIN", createdAt: new Date(0) });
    db.user.update.mockResolvedValue({});
    const ok = await cb.signIn!({
      user: { id: "u1", email: "x@y.z" },
      account: { type: "oauth", provider: "google" },
      profile: {},
    } as never);
    expect(ok).toBe(true);
  });
});

describe("jwt and session", () => {
  it("stamps sessionVersion and status at sign-in", async () => {
    db.user.findUnique.mockResolvedValue({ role: "CAPTAIN", accountStatus: "ACTIVE", sessionVersion: 4 });
    const t = (await cb.jwt!({ token: {}, user: { id: "u1" } } as never)) as Record<string, unknown>;
    expect(t).toMatchObject({ id: "u1", role: "CAPTAIN", sv: 4, st: "ACTIVE" });
  });

  it("a revoked token yields a session with no user", async () => {
    const s = (await cb.session!({
      session: { user: { name: "x" }, expires: "2027-01-01" },
      token: { id: "u1", revoked: true },
    } as never)) as { user?: unknown; expires: string };
    expect(s.user).toBeUndefined();
    expect(s.expires).toBe("2027-01-01");
  });

  it("a normal token keeps the user", async () => {
    db.captainProfile.findUnique.mockResolvedValue({ avatarUrl: null, phone: null });
    const s = (await cb.session!({
      session: { user: { name: "x" }, expires: "2027-01-01" },
      token: { id: "u1", role: "CAPTAIN" },
    } as never)) as { user: { id: string } };
    expect(s.user.id).toBe("u1");
  });
});
