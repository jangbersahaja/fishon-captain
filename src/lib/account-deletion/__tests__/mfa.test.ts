import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ user: { findUnique: vi.fn(), update: vi.fn() } }));
const totp = vi.hoisted(() => ({
  verifyTOTPCode: vi.fn(),
  verifyBackupCode: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/auth/mfa-totp", () => totp);
vi.mock("@/lib/auth/mfa-encryption", () => ({ decrypt: (s: string) => `dec:${s}` }));

import { checkDeletionMfa, consumeBackupCode } from "../mfa";

const mfaUser = {
  passwordMfaEnabled: true,
  passwordMfaMethod: "TOTP",
  passwordMfaSecret: "enc",
  passwordMfaBackupCodes: ["b1", "b2"],
};

beforeEach(() => {
  vi.resetAllMocks();
});

describe("checkDeletionMfa", () => {
  it("is not required when MFA is off", async () => {
    db.user.findUnique.mockResolvedValue({ ...mfaUser, passwordMfaEnabled: false });
    expect(await checkDeletionMfa("u1", undefined)).toEqual({
      required: false,
      remainingBackupCodes: null,
    });
  });

  it("MFA_REQUIRED when enabled and no code given", async () => {
    db.user.findUnique.mockResolvedValue(mfaUser);
    await expect(checkDeletionMfa("u1", "")).rejects.toMatchObject({
      code: "MFA_REQUIRED",
    });
  });

  it("accepts a valid TOTP code and consumes nothing", async () => {
    db.user.findUnique.mockResolvedValue(mfaUser);
    totp.verifyTOTPCode.mockReturnValue(true);
    const r = await checkDeletionMfa("u1", "123456");
    expect(totp.verifyTOTPCode).toHaveBeenCalledWith("123456", "dec:enc");
    expect(r).toEqual({ required: true, remainingBackupCodes: null });
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it("accepts a backup code but only reports it; nothing is written yet", async () => {
    db.user.findUnique.mockResolvedValue(mfaUser);
    totp.verifyTOTPCode.mockReturnValue(false);
    totp.verifyBackupCode.mockReturnValue({
      valid: true,
      remainingCodes: JSON.stringify(["b2"]),
    });
    const r = await checkDeletionMfa("u1", "AAAA-BBBB");
    expect(r.remainingBackupCodes).toEqual(["b2"]);
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it("MFA_INVALID for a wrong code", async () => {
    db.user.findUnique.mockResolvedValue(mfaUser);
    totp.verifyTOTPCode.mockReturnValue(false);
    totp.verifyBackupCode.mockReturnValue({ valid: false, remainingCodes: "[]" });
    await expect(checkDeletionMfa("u1", "999999")).rejects.toMatchObject({
      code: "MFA_INVALID",
    });
  });
});

describe("consumeBackupCode", () => {
  it("writes the remaining codes only when a backup code was used", async () => {
    await consumeBackupCode("u1", { required: true, remainingBackupCodes: null });
    expect(db.user.update).not.toHaveBeenCalled();
    await consumeBackupCode("u1", { required: true, remainingBackupCodes: ["b2"] });
    expect(db.user.update).toHaveBeenCalledWith({
      where: { id: "u1" },
      data: { passwordMfaBackupCodes: ["b2"] },
    });
  });
});
