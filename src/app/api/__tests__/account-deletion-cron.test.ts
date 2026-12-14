import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock("@/lib/account-deletion/worker", () => ({ processAccountDeletions: m.run }));

import { GET, POST } from "../cron/process-account-deletions/route";

const ENV = { ...process.env };
const call = (h: (r: Request) => Promise<Response>, auth?: string) =>
  h(new Request("http://x/api/cron/process-account-deletions", { headers: auth ? { authorization: auth } : {} }));

beforeEach(() => {
  vi.resetAllMocks();
  process.env = { ...ENV };
  m.run.mockResolvedValue({ dryRun: true, considered: 1 });
});

describe("cron route", () => {
  it("fails closed when CRON_SECRET is not set, even with a header", async () => {
    delete process.env.CRON_SECRET;
    const res = await call(GET, "Bearer undefined");
    expect(res.status).toBe(500);
    expect(m.run).not.toHaveBeenCalled();
  });

  it("401 without or with the wrong bearer token", async () => {
    process.env.CRON_SECRET = "cron-secret";
    expect((await call(GET)).status).toBe(401);
    expect((await call(GET, "Bearer nope")).status).toBe(401);
    expect(m.run).not.toHaveBeenCalled();
  });

  it("runs the worker for the right token on GET and POST, returning counts only", async () => {
    process.env.CRON_SECRET = "cron-secret";
    for (const h of [GET, POST]) {
      const res = await call(h, "Bearer cron-secret");
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ success: true, dryRun: true, considered: 1 });
    }
    expect(m.run).toHaveBeenCalledTimes(2);
  });

  it("500 without leaking the error", async () => {
    process.env.CRON_SECRET = "cron-secret";
    m.run.mockRejectedValue(new Error("secret db detail"));
    const res = await call(GET, "Bearer cron-secret");
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("secret db detail");
  });
});
