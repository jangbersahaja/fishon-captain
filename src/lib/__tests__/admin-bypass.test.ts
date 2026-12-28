import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getEffectiveUserId, verifyAdminBypassPassword } from "../adminBypass";

const ENV = { ...process.env };
beforeEach(() => {
  process.env = { ...ENV };
});
afterEach(() => {
  process.env = { ...ENV };
});

describe("verifyAdminBypassPassword", () => {
  it("fails closed when ADMIN_BYPASS_PASSWORD is not set, even for the old default", async () => {
    delete process.env.ADMIN_BYPASS_PASSWORD;
    expect(await verifyAdminBypassPassword("fishon2025")).toBe(false);
    expect(await verifyAdminBypassPassword("")).toBe(false);
    expect(await verifyAdminBypassPassword("anything")).toBe(false);
  });

  it("fails closed when it is set to an empty string", async () => {
    process.env.ADMIN_BYPASS_PASSWORD = "";
    expect(await verifyAdminBypassPassword("")).toBe(false);
  });

  it("accepts only the exact configured password", async () => {
    process.env.ADMIN_BYPASS_PASSWORD = "correct-horse-battery";
    expect(await verifyAdminBypassPassword("correct-horse-battery")).toBe(true);
    expect(await verifyAdminBypassPassword("correct-horse-batter")).toBe(false);
    expect(await verifyAdminBypassPassword("correct-horse-battery!")).toBe(false);
    expect(await verifyAdminBypassPassword("fishon2025")).toBe(false);
    expect(await verifyAdminBypassPassword("")).toBe(false);
  });

  it("does not throw for non-string input", async () => {
    process.env.ADMIN_BYPASS_PASSWORD = "secret";
    expect(await verifyAdminBypassPassword(undefined as unknown as string)).toBe(false);
    expect(await verifyAdminBypassPassword(null as unknown as string)).toBe(false);
  });
});

describe("getEffectiveUserId", () => {
  const admin = { user: { id: "admin1", role: "ADMIN" } };
  it("lets only an ADMIN act as another user", () => {
    expect(getEffectiveUserId({ session: admin, query: { adminUserId: "cap1" } })).toBe("cap1");
    for (const role of ["CAPTAIN", "STAFF", "CREW", "OPERATOR", undefined]) {
      expect(
        getEffectiveUserId({ session: { user: { id: "u1", role } }, query: { adminUserId: "cap1" } })
      ).toBe("u1");
    }
  });
  it("is the session user without adminUserId, and undefined without a session", () => {
    expect(getEffectiveUserId({ session: admin })).toBe("admin1");
    expect(getEffectiveUserId({ session: null, query: { adminUserId: "cap1" } })).toBeUndefined();
  });
});
