import { describe, expect, it } from "vitest";
import {
  BLOCKER_TEXT,
  ERROR_TEXT,
  canSubmit,
  errorText,
  formatLongDate,
  newIdempotencyKey,
  viewFor,
  visibleBlockers,
  type DeletionOverviewDTO,
} from "../ui";
import { DeletionError, type DeletionErrorCode } from "../errors";

const base: DeletionOverviewDTO = {
  accountStatus: "ACTIVE",
  canRequest: true,
  mfaRequired: false,
  request: null,
  gracePeriodDays: 30,
  outstanding: { codes: [], counts: {} },
  deletes: [],
  retains: [],
};
const withStatus = (status: string): DeletionOverviewDTO => ({
  ...base,
  canRequest: false,
  request: { id: "r", status, requestedAt: "", scheduledFor: "", blockers: null },
});

describe("viewFor", () => {
  it("maps request status to a screen", () => {
    expect(viewFor(base)).toBe("request");
    expect(viewFor(withStatus("PENDING"))).toBe("waiting");
    expect(viewFor(withStatus("AWAITING_RESOLUTION"))).toBe("waiting");
    expect(viewFor(withStatus("PROCESSING"))).toBe("processing");
    expect(viewFor({ ...base, canRequest: false })).toBe("unavailable");
  });
});

describe("canSubmit", () => {
  it("needs a 6-digit code and the typed word", () => {
    expect(canSubmit("123456", "DELETE")).toBe(true);
    expect(canSubmit("12345", "DELETE")).toBe(false);
    expect(canSubmit("123456", "delete")).toBe(false);
  });
  it("also needs an authenticator code when two-step verification is on", () => {
    expect(canSubmit("123456", "DELETE", true, "")).toBe(false);
    expect(canSubmit("123456", "DELETE", true, "12345")).toBe(false);
    expect(canSubmit("123456", "DELETE", true, "654321")).toBe(true);
    expect(canSubmit("123456", "DELETE", true, "ABCD-EFGH")).toBe(true);
  });
});

describe("text", () => {
  it("every server error code has its own message", () => {
    const codes: DeletionErrorCode[] = [
      "UNAUTHENTICATED", "ROLE_NOT_ELIGIBLE", "CONFIRMATION_REQUIRED", "IDEMPOTENCY_KEY_REQUIRED",
      "IDEMPOTENCY_KEY_CONFLICT", "CODE_REQUIRED", "CODE_INVALID", "CODE_EXPIRED", "MFA_REQUIRED",
      "MFA_INVALID", "RATE_LIMITED", "DELETION_ALREADY_REQUESTED", "ACCOUNT_NOT_ACTIVE",
      "NO_OPEN_REQUEST", "NOT_CANCELLABLE", "USER_NOT_FOUND", "EMAIL_SEND_FAILED", "INTERNAL_ERROR",
    ];
    for (const c of codes) {
      expect(ERROR_TEXT[c], c).toBeTruthy();
      expect(new DeletionError(c).code).toBe(c);
    }
  });
  it("unknown codes fall back to the generic message", () => {
    expect(errorText("NOPE")).toBe(ERROR_TEXT.generic);
    expect(errorText(undefined)).toBe(ERROR_TEXT.generic);
  });
  it("shows only user-facing blockers, never policy codes", () => {
    expect(
      visibleBlockers(["EARNINGS_UNPAID", "POLICY_NOT_APPROVED", "PAYOUT_OPEN", 3])
    ).toEqual(["EARNINGS_UNPAID", "PAYOUT_OPEN"]);
    expect(visibleBlockers(null)).toEqual([]);
  });
  it("every outstanding code the server can return has text", () => {
    for (const c of [
      "ACTIVE_BOOKINGS_ON_CHARTERS", "EARNINGS_UNPAID", "REFUND_IN_PROGRESS",
      "PAYOUT_OPEN", "REFERRAL_EARNING_UNPAID", "POST_TRIP_HOLD",
    ]) {
      expect(BLOCKER_TEXT[c], c).toBeTruthy();
    }
  });
});

describe("helpers", () => {
  it("makes distinct idempotency keys that pass the server check", () => {
    const a = newIdempotencyKey();
    expect(a).not.toBe(newIdempotencyKey());
    expect(a).toMatch(/^[A-Za-z0-9._:-]{8,128}$/);
  });
  it("formats dates in Malaysia time", () => {
    expect(formatLongDate("2027-01-13T20:00:00Z")).toContain("14");
    expect(formatLongDate("nonsense")).toBe("");
  });
});
