import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  del: vi.fn(),
  db: {
    account: { findMany: vi.fn() },
    googleCalendarSettings: { findUnique: vi.fn() },
  },
}));
vi.mock("@vercel/blob", () => ({ del: m.del }));
vi.mock("@/lib/prisma", () => ({ prisma: m.db }));

import { relabelMarketMessages, revokeGoogleTokensFor, runCleanup } from "../cleanup";

const ENV = { ...process.env };
beforeEach(() => {
  vi.resetAllMocks();
  process.env = { ...ENV, FISHON_MARKET_API_URL: "https://market.test/", CAPTAIN_API_SECRET: "s3cret-s3cret-s3cret-s3cret-12" };
});

const okFetch = () => vi.fn(async () => new Response("{}", { status: 200 })) as unknown as typeof fetch;

describe("relabelMarketMessages", () => {
  it("POSTs the id with the secret header and nothing else", async () => {
    const f = okFetch();
    expect(await relabelMarketMessages("u1", f)).toBe(true);
    const [url, init] = (f as any).mock.calls[0];
    expect(url).toBe("https://market.test/api/internal/account-deletion/captain-messages");
    expect(init.method).toBe("POST");
    expect(init.headers["x-captain-api-secret"]).toBe(process.env.CAPTAIN_API_SECRET);
    expect(JSON.parse(init.body)).toEqual({ captainUserId: "u1" });
  });

  it("returns false (never throws) on a failed response, a network error, or missing config", async () => {
    expect(await relabelMarketMessages("u1", vi.fn(async () => new Response("", { status: 500 })) as any)).toBe(false);
    expect(await relabelMarketMessages("u1", vi.fn(async () => { throw new Error("net"); }) as any)).toBe(false);
    delete process.env.CAPTAIN_API_SECRET;
    expect(await relabelMarketMessages("u1", okFetch())).toBe(false);
  });
});

describe("runCleanup", () => {
  it("returns null when everything succeeds", async () => {
    m.del.mockResolvedValue(undefined);
    expect(
      await runCleanup({ blobUrls: ["a", "b", "a"], marketMessages: { captainUserId: "u1" } }, okFetch())
    ).toBeNull();
    expect(m.del).toHaveBeenCalledWith(["a", "b"]); // de-duplicated
  });

  it("keeps only what failed, to retry later", async () => {
    m.del.mockRejectedValue(new Error("blob down"));
    const left = await runCleanup(
      { blobUrls: ["a"], marketMessages: { captainUserId: "u1" } },
      vi.fn(async () => new Response("", { status: 503 })) as any
    );
    expect(left).toEqual({ blobUrls: ["a"], marketMessages: { captainUserId: "u1" } });
  });

  it("drops the finished part on a partial failure", async () => {
    m.del.mockResolvedValue(undefined);
    const left = await runCleanup(
      { blobUrls: ["a"], marketMessages: { captainUserId: "u1" } },
      vi.fn(async () => new Response("", { status: 500 })) as any
    );
    expect(left).toEqual({ marketMessages: { captainUserId: "u1" } });
  });

  it("does nothing for an empty job", async () => {
    expect(await runCleanup({}, okFetch())).toBeNull();
    expect(m.del).not.toHaveBeenCalled();
  });
});

describe("revokeGoogleTokensFor", () => {
  it("revokes sign-in and calendar tokens and counts successes", async () => {
    m.db.account.findMany.mockResolvedValue([{ access_token: "at", refresh_token: "rt" }]);
    m.db.googleCalendarSettings.findUnique.mockResolvedValue({ googleAccessToken: "cat", googleRefreshToken: null });
    const f = vi.fn(async () => new Response("", { status: 200 }));
    vi.stubGlobal("fetch", f);
    expect(await revokeGoogleTokensFor("u1")).toBe(3);
    expect(f).toHaveBeenCalledTimes(3);
    vi.unstubAllGlobals();
  });

  it("is best effort: errors are swallowed", async () => {
    m.db.account.findMany.mockResolvedValue([{ access_token: "at", refresh_token: null }]);
    m.db.googleCalendarSettings.findUnique.mockResolvedValue(null);
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("net"); }));
    expect(await revokeGoogleTokensFor("u1")).toBe(0);
    vi.unstubAllGlobals();
  });
});
