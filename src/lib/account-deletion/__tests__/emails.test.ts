import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("@/lib/services/email-service", () => ({ sendTransactionalEmail: m.send }));

import {
  sendDeletionCancelledEmail,
  sendDeletionCodeEmail,
  sendDeletionCompletedEmail,
  sendDeletionPostponedEmail,
  sendDeletionRequestedEmail,
} from "../emails";

const sent = () => m.send.mock.calls[0][0] as { to: string; subject: string; html: string };
beforeEach(() => {
  vi.resetAllMocks();
  m.send.mockResolvedValue(true);
});

describe("deletion emails", () => {
  it("the code email carries the code and its expiry, and nothing else secret", async () => {
    await sendDeletionCodeEmail({ to: "c@x.y", userName: "Cap", code: "482913", expiryMinutes: 10 });
    expect(sent().html).toContain("482913");
    expect(sent().html).toContain("10 minutes");
    expect(sent().to).toBe("c@x.y");
  });

  it("escapes the user's name", async () => {
    await sendDeletionCodeEmail({ to: "c@x.y", userName: "<script>x</script>", code: "111111", expiryMinutes: 10 });
    expect(sent().html).not.toContain("<script>");
    expect(sent().html).toContain("&lt;script&gt;");
  });

  it("the notices carry no code and no token, only a link to the settings page", async () => {
    const date = new Date("2027-01-13T00:00:00Z");
    await sendDeletionRequestedEmail({ to: "c@x.y", userName: "Cap", scheduledFor: date, outstandingCodes: ["PAYOUT_OPEN"] });
    await sendDeletionPostponedEmail({ to: "c@x.y", userName: "Cap", codes: ["EARNINGS_UNPAID"] });
    await sendDeletionCancelledEmail({ to: "c@x.y", userName: "Cap", charterRestored: true });
    await sendDeletionCompletedEmail({ to: "c@x.y", userName: "Cap" });
    for (const [opts] of m.send.mock.calls) {
      expect(opts.html).not.toMatch(/\b\d{6}\b/);
      expect(opts.html).not.toMatch(/token=|code=/i);
    }
  });

  it("the requested email says charters are off, existing bookings are fine, and names the date", async () => {
    await sendDeletionRequestedEmail({ to: "c@x.y", scheduledFor: new Date("2027-01-13T00:00:00Z"), outstandingCodes: ["EARNINGS_UNPAID"] });
    const html = sent().html;
    expect(html).toContain("2027");
    expect(html).toMatch(/charters have been switched off/);
    expect(html).toMatch(/not affected/);
    expect(html).toContain("completed trips whose earnings");
    expect(html).toContain("/captain/settings/delete");
  });

  it("the cancelled email mentions restored charters only when some were", async () => {
    await sendDeletionCancelledEmail({ to: "c@x.y", charterRestored: false });
    expect(sent().html).not.toContain("switched back on");
    m.send.mockClear();
    await sendDeletionCancelledEmail({ to: "c@x.y", charterRestored: true });
    expect(sent().html).toContain("switched back on");
  });

  it("a failed send throws, so callers can react", async () => {
    m.send.mockResolvedValue(false);
    await expect(
      sendDeletionCodeEmail({ to: "c@x.y", code: "123456", expiryMinutes: 10 })
    ).rejects.toThrow();
  });
});
