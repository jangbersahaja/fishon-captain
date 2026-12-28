import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  put: vi.fn(),
  prisma: {
    captainProfile: { findUnique: vi.fn() },
    charter: { findUnique: vi.fn() },
    captainVideo: { create: vi.fn() },
    charterVideo: { findFirst: vi.fn(), create: vi.fn() },
  },
}));

vi.mock("next-auth", () => ({ getServerSession: m.getServerSession }));
vi.mock("@/lib/auth", () => ({ default: {}, authOptions: {} }));
vi.mock("@/lib/prisma", () => ({ prisma: m.prisma }));
vi.mock("@vercel/blob", () => ({ put: m.put }));
vi.mock("ffmpeg-static", () => ({ default: null }));
const probe = vi.hoisted(() => vi.fn());
vi.mock("fluent-ffmpeg", () => {
  const f = Object.assign(
    (url: string) => ({ ffprobe: (cb: (e: unknown, d: unknown) => void) => { probe(url); cb(null, { streams: [] }); } }),
    { setFfmpegPath: vi.fn() }
  );
  return { default: f };
});

import { POST } from "../blob/finish/route";

const HOST = "https://abc.public.blob.vercel-storage.com";
const KEY = "captain-videos/1765-ab12-clip.mp4";

function req(fields: Record<string, string>) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  return new Request("http://x/api/blob/finish", { method: "POST", body: fd }) as unknown as NextRequest;
}
const good = { videoUrl: `${HOST}/${KEY}`, blobKey: KEY, startSec: "0", endSec: "30", width: "1280", height: "720", ownerId: "self" };

beforeEach(() => {
  vi.resetAllMocks();
  m.getServerSession.mockResolvedValue({ user: { id: "u1" } });
  m.prisma.captainProfile.findUnique.mockResolvedValue({ id: "p1" });
  m.prisma.captainVideo.create.mockResolvedValue({ id: "v1", originalUrl: good.videoUrl, processStatus: "ready" });
});

describe("POST /api/blob/finish", () => {
  it("401 without a session", async () => {
    m.getServerSession.mockResolvedValue(null);
    expect((await POST(req(good))).status).toBe(401);
  });

  it("creates the video owned by the session user, ignoring the ownerId field", async () => {
    const res = await POST(req({ ...good, ownerId: "someone-else" }));
    expect(res.status).toBe(200);
    expect(m.prisma.captainVideo.create.mock.calls[0][0].data.ownerId).toBe("u1");
  });

  it.each([
    ["a foreign host", { videoUrl: `https://evil.example.com/${KEY}` }],
    ["the cloud metadata address", { videoUrl: `https://169.254.169.254/${KEY}` }],
    ["plain http", { videoUrl: `http://abc.public.blob.vercel-storage.com/${KEY}` }],
    ["a url that is not the key", { videoUrl: `${HOST}/captain-videos/other.mp4` }],
    ["a key outside captain-videos", { blobKey: "verification/u1/id.jpg", videoUrl: `${HOST}/verification/u1/id.jpg` }],
    ["a missing key", { blobKey: "" }],
  ])("400 invalid_video_url for %s, and nothing is probed or stored", async (_n, over) => {
    const res = await POST(req({ ...good, ...over, width: "", height: "" } as Record<string, string>));
    expect(res.status).toBe(400);
    expect(probe).not.toHaveBeenCalled();
    expect(m.prisma.captainVideo.create).not.toHaveBeenCalled();
  });

  it("will not attach a video to a charter the caller does not own", async () => {
    m.prisma.charter.findUnique.mockResolvedValue({ ownerId: "other", captain: { userId: "other" } });
    const res = await POST(req({ ...good, charterId: "c9" }));
    expect(res.status).toBe(404);
    expect(m.prisma.captainVideo.create).not.toHaveBeenCalled();
    expect(m.prisma.charterVideo.create).not.toHaveBeenCalled();
  });

  it("404 for a charter that does not exist", async () => {
    m.prisma.charter.findUnique.mockResolvedValue(null);
    expect((await POST(req({ ...good, charterId: "nope" }))).status).toBe(404);
  });

  it("attaches to the caller's own charter (owner or captain profile owner)", async () => {
    m.prisma.charter.findUnique.mockResolvedValue({ ownerId: "u1", captain: { userId: "u1" } });
    m.prisma.charterVideo.findFirst.mockResolvedValue(null);
    expect((await POST(req({ ...good, charterId: "c1" }))).status).toBe(200);
    expect(m.prisma.charterVideo.create).toHaveBeenCalled();
    m.prisma.charter.findUnique.mockResolvedValue({ ownerId: null, captain: { userId: "u1" } });
    expect((await POST(req({ ...good, charterId: "c1" }))).status).toBe(200);
  });

  it("works without a charter (the creation flow)", async () => {
    expect((await POST(req(good))).status).toBe(200);
    expect(m.prisma.charter.findUnique).not.toHaveBeenCalled();
  });
});
