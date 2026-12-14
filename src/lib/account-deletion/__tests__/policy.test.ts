import { describe, it, expect } from "vitest";
import {
  CAPTAIN_DELETION_POLICY,
  assertPolicyReady,
  canPurge,
  scheduledFor,
  type CaptainDeletionPolicy,
} from "../policy";

const complete: CaptainDeletionPolicy = CAPTAIN_DELETION_POLICY;
const undecided: CaptainDeletionPolicy = {
  ...CAPTAIN_DELETION_POLICY,
  categories: { ...CAPTAIN_DELETION_POLICY.categories, identityDocuments: null },
};

describe("captain deletion policy", () => {
  it("the shipped policy is complete (Q7: documents deleted at purge)", () => {
    expect(CAPTAIN_DELETION_POLICY.categories.identityDocuments).toBe("DELETE");
    expect(assertPolicyReady(CAPTAIN_DELETION_POLICY).ready).toBe(true);
  });

  it("is not ready while identity documents are undecided", () => {
    const r = assertPolicyReady(undecided);
    expect(r.ready).toBe(false);
    expect(r.missing).toEqual(["categories.identityDocuments"]);
  });

  it("is ready when every required value is set; hold 0 counts as set", () => {
    expect(assertPolicyReady(complete)).toEqual({ ready: true, missing: [] });
  });

  it("rejects a negative or fractional hold", () => {
    expect(assertPolicyReady({ ...complete, postCompletionHoldDays: -1 }).ready).toBe(false);
    expect(assertPolicyReady({ ...complete, postCompletionHoldDays: 1.5 }).ready).toBe(false);
    expect(assertPolicyReady({ ...complete, postCompletionHoldDays: null }).ready).toBe(false);
  });

  it("canPurge needs all three gates", () => {
    const env = {
      ACCOUNT_DELETION_PURGE_ENABLED: "true",
      ACCOUNT_DELETION_APPROVED_POLICY_VERSION: complete.version,
    };
    expect(canPurge(complete, env).allowed).toBe(true);
    expect(canPurge(complete, {}).reasons).toEqual([
      "PURGE_DISABLED",
      "POLICY_VERSION_NOT_APPROVED",
    ]);
    expect(canPurge(undecided, env).reasons).toEqual(["POLICY_INCOMPLETE"]);
    expect(
      canPurge(complete, { ...env, ACCOUNT_DELETION_APPROVED_POLICY_VERSION: "old" }).allowed
    ).toBe(false);
    expect(canPurge(complete, { ...env, ACCOUNT_DELETION_PURGE_ENABLED: "TRUE" }).allowed).toBe(false);
  });

  it("schedules after the grace period", () => {
    const from = new Date("2026-12-01T00:00:00Z");
    expect(scheduledFor(from).toISOString()).toBe("2026-12-31T00:00:00.000Z");
  });
});
