import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: { user: { findUnique: vi.fn() } },
  verifyDeletionCode: vi.fn(),
  issueDeletionCode: vi.fn(),
  checkDeletionMfa: vi.fn(),
  consumeBackupCode: vi.fn(),
  requestDeletion: vi.fn(),
  cancelDeletion: vi.fn(),
  findOpenRequest: vi.fn(),
  findRequestByKey: vi.fn(),
  getDeletionOverview: vi.fn(),
  getOutstandingItems: vi.fn(),
  sendCodeEmail: vi.fn(),
  sendRequestedEmail: vi.fn(),
  sendCancelledEmail: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: m.getServerSession }));
vi.mock("@/lib/auth", () => ({ default: {}, authOptions: {} }));
vi.mock("@/lib/headers", () => ({ applySecurityHeaders: (r: Response) => r }));
vi.mock("@/lib/prisma", () => ({ prisma: m.prisma }));
vi.mock("@/lib/rateLimiter", () => ({
  rateLimit: vi.fn(async () => ({ allowed: true, remaining: 9 })),
}));
vi.mock("@/lib/account-deletion/codes", () => ({
  verifyDeletionCode: m.verifyDeletionCode,
  issueDeletionCode: m.issueDeletionCode,
  CODE_TTL_MS: 600000,
}));
vi.mock("@/lib/account-deletion/mfa", () => ({
  checkDeletionMfa: m.checkDeletionMfa,
  consumeBackupCode: m.consumeBackupCode,
}));
vi.mock("@/lib/account-deletion/outstanding", () => ({
  getOutstandingItems: m.getOutstandingItems,
}));
vi.mock("@/lib/account-deletion/service", () => ({
  requestDeletion: m.requestDeletion,
  cancelDeletion: m.cancelDeletion,
  findOpenRequest: m.findOpenRequest,
  findRequestByKey: m.findRequestByKey,
  getDeletionOverview: m.getDeletionOverview,
  isEligibleRole: (r: string) => r === "CAPTAIN" || r === "CREW",
}));
vi.mock("@/lib/account-deletion/emails", () => ({
  sendDeletionCodeEmail: m.sendCodeEmail,
  sendDeletionRequestedEmail: m.sendRequestedEmail,
  sendDeletionCancelledEmail: m.sendCancelledEmail,
}));

import { POST as cancel } from "../account/deletion/cancel/route";
import { POST as sendCode } from "../account/deletion/code/route";
import { GET, POST } from "../account/deletion/route";

const req = (body: unknown, headers: Record<string, string> = {}, url = "http://x/api/account/deletion") =>
  new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
const KEY = { "idempotency-key": "key-12345678" };
const reqView = {
  id: "r1",
  status: "PENDING",
  requestedAt: new Date(),
  scheduledFor: new Date("2027-01-13T00:00:00Z"),
  blockers: null,
};

beforeEach(() => {
  vi.resetAllMocks();
  m.getServerSession.mockResolvedValue({ user: { id: "u1", role: "CAPTAIN" } });
  m.prisma.user.findUnique.mockResolvedValue({ email: "c@x.y", name: "Cap", role: "CAPTAIN", accountStatus: "ACTIVE" });
  m.findOpenRequest.mockResolvedValue(null);
  m.findRequestByKey.mockResolvedValue(null);
  m.checkDeletionMfa.mockResolvedValue({ required: false, remainingBackupCodes: null });
  m.requestDeletion.mockResolvedValue({ request: reqView, replayed: false });
  m.getOutstandingItems.mockResolvedValue({ codes: [], counts: {} });
  m.issueDeletionCode.mockResolvedValue({ code: "123456", expiresAt: 1 });
  m.cancelDeletion.mockResolvedValue({ status: "CANCELLED", restoredCharterIds: ["c1"] });
});

describe("authentication", () => {
  it("401 for every route without a session", async () => {
    m.getServerSession.mockResolvedValue(null);
    expect((await GET()).status).toBe(401);
    expect((await POST(req({}, KEY))).status).toBe(401);
    expect((await sendCode()).status).toBe(401);
    expect((await cancel()).status).toBe(401);
  });

  it("401 for a revoked session (no user)", async () => {
    m.getServerSession.mockResolvedValue({ expires: "x" });
    expect((await GET()).status).toBe(401);
  });

  it("an admin impersonating a captain deletes nothing of the captain's: the session user is used", async () => {
    m.getServerSession.mockResolvedValue({ user: { id: "admin1", role: "ADMIN" } });
    m.prisma.user.findUnique.mockResolvedValue({ email: "a@x.y", name: "Admin", role: "ADMIN" });
    const res = await POST(
      req({ confirmation: "DELETE", code: "123456" }, KEY, "http://x/api/account/deletion?adminUserId=captain1")
    );
    // admin is not an eligible role, and the captain id in the query is never used
    expect(res.status).toBe(403);
    expect(m.requestDeletion).not.toHaveBeenCalled();
    expect(m.prisma.user.findUnique.mock.calls[0][0].where.id).toBe("admin1");
  });
});

describe("POST /api/account/deletion", () => {
  const body = { confirmation: "DELETE", code: "123456" };

  it("400 without an Idempotency-Key", async () => {
    const res = await POST(req(body));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("IDEMPOTENCY_KEY_REQUIRED");
  });

  it("400 without the DELETE confirmation", async () => {
    const res = await POST(req({ code: "123456" }, KEY));
    expect((await res.json()).code).toBe("CONFIRMATION_REQUIRED");
  });

  it("202 on success; checks MFA, then the emailed code, then uses the backup code", async () => {
    const order: string[] = [];
    m.checkDeletionMfa.mockImplementation(async () => (order.push("mfa"), { required: true, remainingBackupCodes: null }));
    m.verifyDeletionCode.mockImplementation(async () => void order.push("code"));
    m.consumeBackupCode.mockImplementation(async () => void order.push("consume"));
    m.requestDeletion.mockImplementation(async () => (order.push("request"), { request: reqView, replayed: false }));
    const res = await POST(req({ ...body, mfaCode: "654321" }, KEY));
    expect(res.status).toBe(202);
    expect(order).toEqual(["mfa", "code", "consume", "request"]);
    expect(m.checkDeletionMfa).toHaveBeenCalledWith("u1", "654321");
    expect(m.sendRequestedEmail).toHaveBeenCalledTimes(1);
  });

  it("MFA failure stops before the emailed code is spent", async () => {
    const { DeletionError } = await import("@/lib/account-deletion/errors");
    m.checkDeletionMfa.mockRejectedValue(new DeletionError("MFA_INVALID"));
    const res = await POST(req(body, KEY));
    expect(res.status).toBe(401);
    expect((await res.json()).code).toBe("MFA_INVALID");
    expect(m.verifyDeletionCode).not.toHaveBeenCalled();
    expect(m.requestDeletion).not.toHaveBeenCalled();
  });

  it("a wrong emailed code does not use up a backup code or create a request", async () => {
    const { DeletionError } = await import("@/lib/account-deletion/errors");
    m.verifyDeletionCode.mockRejectedValue(new DeletionError("CODE_INVALID"));
    const res = await POST(req(body, KEY));
    expect(res.status).toBe(401);
    expect(m.consumeBackupCode).not.toHaveBeenCalled();
    expect(m.requestDeletion).not.toHaveBeenCalled();
  });

  it("a replay answers 202 without asking for a code again", async () => {
    m.findRequestByKey.mockResolvedValue(reqView);
    const res = await POST(req(body, KEY));
    expect(res.status).toBe(202);
    expect(m.verifyDeletionCode).not.toHaveBeenCalled();
    expect(m.requestDeletion).not.toHaveBeenCalled();
  });

  it("409 when a request is already open, before spending the code", async () => {
    m.findOpenRequest.mockResolvedValue(reqView);
    const res = await POST(req(body, KEY));
    expect(res.status).toBe(409);
    expect(m.verifyDeletionCode).not.toHaveBeenCalled();
  });

  it("an email failure does not undo the request", async () => {
    m.sendRequestedEmail.mockRejectedValue(new Error("smtp"));
    const res = await POST(req(body, KEY));
    expect(res.status).toBe(202);
  });

  it("the response never contains the code", async () => {
    const res = await POST(req(body, KEY));
    expect(JSON.stringify(await res.json())).not.toContain("123456");
  });
});

describe("POST /api/account/deletion/code", () => {
  it("emails the code and does not return it", async () => {
    const res = await sendCode();
    expect(res.status).toBe(200);
    expect(m.sendCodeEmail).toHaveBeenCalledWith(expect.objectContaining({ code: "123456", to: "c@x.y" }));
    expect(JSON.stringify(await res.json())).not.toContain("123456");
  });

  it("500 EMAIL_SEND_FAILED when the email cannot be sent", async () => {
    m.sendCodeEmail.mockRejectedValue(new Error("smtp"));
    const res = await sendCode();
    expect(res.status).toBe(500);
    expect((await res.json()).code).toBe("EMAIL_SEND_FAILED");
  });

  it("refuses when a request is already open", async () => {
    m.findOpenRequest.mockResolvedValue(reqView);
    expect((await sendCode()).status).toBe(409);
    expect(m.issueDeletionCode).not.toHaveBeenCalled();
  });
});

describe("POST /api/account/deletion/cancel", () => {
  it("cancels and reports how many charters came back", async () => {
    const res = await cancel();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "CANCELLED", restoredCharters: 1 });
    expect(m.cancelDeletion).toHaveBeenCalledWith({ userId: "u1" });
  });

  it("409 when the request can no longer be cancelled", async () => {
    const { DeletionError } = await import("@/lib/account-deletion/errors");
    m.cancelDeletion.mockRejectedValue(new DeletionError("NOT_CANCELLABLE"));
    expect((await cancel()).status).toBe(409);
  });
});
