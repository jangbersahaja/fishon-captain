import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => {
  const order: string[] = [];
  const methods: Record<string, Set<string>> = {};
  /** Every tx.model.method records its name and resolves to a safe default. */
  const tx: any = new Proxy(
    {},
    {
      get(_t, model: string) {
        return new Proxy(
          {},
          {
            get(_m, method: string) {
              (methods[model] ??= new Set()).add(method);
              return vi.fn(async () => {
                order.push(`${model}.${method}`);
                if (model === "captainProfile" && method === "findUnique") return { id: "p1" };
                if (model === "charter" && method === "findMany") return [{ id: "c1" }];
                if (method === "findMany") return [];
                if (method === "findUnique") return null;
                return { count: 0 };
              });
            },
          }
        );
      },
    }
  );
  return {
    order,
    methods,
    getServerSession: vi.fn(),
    prisma: {
      user: { findUnique: vi.fn() },
      payout: { count: vi.fn() },
      referralEarning: { count: vi.fn() },
      $transaction: vi.fn(async (cb: any) => cb(tx)),
    },
  };
});

vi.mock("next-auth", () => ({ getServerSession: m.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: {}, default: {} }));
vi.mock("@/lib/headers", () => ({ applySecurityHeaders: (r: Response) => r }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/prisma", () => ({ prisma: m.prisma }));

import { DELETE } from "../admin/users/[id]/route";

const call = () =>
  DELETE(new NextRequest("http://x/api/admin/users/u9", { method: "DELETE" }), {
    params: Promise.resolve({ id: "u9" }),
  });

beforeEach(() => {
  m.order.length = 0;
  for (const k of Object.keys(m.methods)) delete m.methods[k];
  m.getServerSession.mockReset();
  m.prisma.user.findUnique.mockReset();
  m.prisma.payout.count.mockReset();
  m.prisma.referralEarning.count.mockReset();
  m.prisma.$transaction.mockClear();
  m.getServerSession.mockResolvedValue({ user: { id: "admin1", role: "ADMIN", email: "a@x.y" } });
  m.prisma.user.findUnique.mockResolvedValue({ id: "u9", email: "c@x.y", role: "CAPTAIN" });
  m.prisma.payout.count.mockResolvedValue(0);
  m.prisma.referralEarning.count.mockResolvedValue(0);
});

describe("DELETE /api/admin/users/[id]", () => {
  it("403 for a non-admin", async () => {
    m.getServerSession.mockResolvedValue({ user: { id: "s1", role: "STAFF" } });
    expect((await call()).status).toBe(403);
    expect(m.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("409 with the counts when the user has payouts, and nothing is deleted", async () => {
    m.prisma.payout.count.mockResolvedValue(3);
    const res = await call();
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      code: "HAS_FINANCIAL_RECORDS",
      dependents: { payouts: 3, referralEarnings: 0 },
    });
    expect(m.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("409 when the user has referral earnings", async () => {
    m.prisma.referralEarning.count.mockResolvedValue(1);
    const res = await call();
    expect(res.status).toBe(409);
    expect((await res.json()).dependents.referralEarnings).toBe(1);
    expect(m.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("deletes a user with no financial records", async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect(m.order).toContain("user.delete");
  });

  it("never touches Payout or ReferralEarning inside the transaction", async () => {
    await call();
    expect(m.methods.payout).toBeUndefined();
    expect(m.methods.referralEarning).toBeUndefined();
  });

  it("deletes DraftNote rows before CharterDraft rows, for both the charter and the user", async () => {
    await call();
    const notes = m.order.map((x, i) => (x === "draftNote.deleteMany" ? i : -1)).filter((i) => i >= 0);
    const drafts = m.order.map((x, i) => (x === "charterDraft.deleteMany" ? i : -1)).filter((i) => i >= 0);
    expect(notes.length).toBe(2);
    expect(drafts.length).toBe(2);
    // each draft deletion is preceded by a note deletion
    expect(notes[0]).toBeLessThan(drafts[0]);
    expect(notes[1]).toBeLessThan(drafts[1]);
  });
});
