import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const m = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: {
    charter: { findUnique: vi.fn(), update: vi.fn() },
    user: { findUnique: vi.fn() },
  },
}));

vi.mock("next-auth", () => ({ getServerSession: m.getServerSession }));
vi.mock("@/lib/auth", () => ({ default: {}, authOptions: {} }));
vi.mock("@/lib/headers", () => ({ applySecurityHeaders: (r: Response) => r }));
vi.mock("@/lib/prisma", () => ({ prisma: m.prisma }));

import { PATCH as ownerToggle } from "../captain/charters/[id]/status/route";
import { PATCH as sharedToggle } from "../charters/[id]/status/route";

const params = { params: Promise.resolve({ id: "c1" }) };
const patch = (isActive: boolean) =>
  new NextRequest("http://x/api/charters/c1/status", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ isActive }),
  });

beforeEach(() => {
  vi.resetAllMocks();
  m.getServerSession.mockResolvedValue({ user: { id: "u1", role: "CAPTAIN" } });
  m.prisma.charter.findUnique.mockResolvedValue({
    ownerId: "u1",
    captainId: "p1",
    name: "Boat",
    isActive: false,
    isLocked: false,
  });
  m.prisma.charter.update.mockResolvedValue({ id: "c1", isActive: true });
});

describe.each([
  ["captain/charters/[id]/status", ownerToggle],
  ["charters/[id]/status", sharedToggle],
])("%s while the account is pending deletion", (_name, handler) => {
  it("refuses to reactivate a charter", async () => {
    m.prisma.user.findUnique.mockResolvedValue({ accountStatus: "PENDING_DELETION" });
    const res = await handler(patch(true), params);
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("ACCOUNT_PENDING_DELETION");
    expect(m.prisma.charter.update).not.toHaveBeenCalled();
  });

  it("still lets the owner switch a charter off", async () => {
    m.prisma.user.findUnique.mockResolvedValue({ accountStatus: "PENDING_DELETION" });
    m.prisma.charter.findUnique.mockResolvedValue({
      ownerId: "u1",
      captainId: "p1",
      name: "Boat",
      isActive: true,
      isLocked: false,
    });
    m.prisma.charter.update.mockResolvedValue({ id: "c1", isActive: false });
    const res = await handler(patch(false), params);
    expect(res.status).toBe(200);
  });

  it("reactivation works for an active account", async () => {
    m.prisma.user.findUnique.mockResolvedValue({ accountStatus: "ACTIVE" });
    const res = await handler(patch(true), params);
    expect(res.status).toBe(200);
    expect(m.prisma.charter.update).toHaveBeenCalled();
  });
});
