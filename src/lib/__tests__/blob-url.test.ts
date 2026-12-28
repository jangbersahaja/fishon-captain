import { describe, expect, it } from "vitest";
import { isOwnBlobUrl, isValidVideoKey } from "../blob-url";

const HOST = "https://abc123.public.blob.vercel-storage.com";
const KEY = "captain-videos/1765681200000-ab12cd-clip.mp4";

describe("isValidVideoKey", () => {
  it("accepts keys the upload flow creates", () => {
    expect(isValidVideoKey(KEY)).toBe(true);
    expect(isValidVideoKey("captain-videos/u1/1765-clip.mov")).toBe(true);
    expect(isValidVideoKey("captain-videos/thumbs/1-ab.jpg")).toBe(true);
  });
  it("rejects other prefixes, traversal and odd characters", () => {
    expect(isValidVideoKey("verification/u1/id.jpg")).toBe(false);
    expect(isValidVideoKey("captain-videos/../verification/u1/id.jpg")).toBe(false);
    expect(isValidVideoKey("captain-videos/a b.mp4")).toBe(false);
    expect(isValidVideoKey("captain-videos/a?x=1")).toBe(false);
    expect(isValidVideoKey("")).toBe(false);
    expect(isValidVideoKey(undefined)).toBe(false);
    expect(isValidVideoKey("captain-videos/" + "a".repeat(300))).toBe(false);
  });
});

describe("isOwnBlobUrl", () => {
  it("accepts a blob URL whose path is exactly the key", () => {
    expect(isOwnBlobUrl(`${HOST}/${KEY}`, KEY, {})).toBe(true);
  });

  it("accepts the configured BLOB_HOSTNAME as well", () => {
    expect(
      isOwnBlobUrl(`https://media.example.com/${KEY}`, KEY, { BLOB_HOSTNAME: "media.example.com" })
    ).toBe(true);
    expect(isOwnBlobUrl(`https://media.example.com/${KEY}`, KEY, {})).toBe(false);
  });

  it("rejects hosts that are not ours (SSRF)", () => {
    for (const bad of [
      `https://evil.example.com/${KEY}`,
      `https://169.254.169.254/${KEY}`,
      `https://localhost/${KEY}`,
      `https://127.0.0.1/${KEY}`,
      `https://abc.public.blob.vercel-storage.com.evil.com/${KEY}`,
      `https://evil.com/.public.blob.vercel-storage.com/${KEY}`,
      `https://user:pw@abc.public.blob.vercel-storage.com/${KEY}`,
      `https://abc.public.blob.vercel-storage.com:8443/${KEY}`,
    ]) {
      expect(isOwnBlobUrl(bad, KEY, {}), bad).toBe(false);
    }
  });

  it("requires https", () => {
    expect(isOwnBlobUrl(`http://abc.public.blob.vercel-storage.com/${KEY}`, KEY, {})).toBe(false);
    expect(isOwnBlobUrl(`file:///etc/passwd`, KEY, {})).toBe(false);
    expect(isOwnBlobUrl(`ftp://abc.public.blob.vercel-storage.com/${KEY}`, KEY, {})).toBe(false);
  });

  it("requires the path to equal the key (no pointing at someone else's file)", () => {
    expect(isOwnBlobUrl(`${HOST}/captain-videos/other-clip.mp4`, KEY, {})).toBe(false);
    expect(isOwnBlobUrl(`${HOST}/verification/u1/id.jpg`, "verification/u1/id.jpg", {})).toBe(false);
    expect(isOwnBlobUrl(`${HOST}/${KEY}/extra`, KEY, {})).toBe(false);
  });

  it("rejects query strings, fragments and malformed input", () => {
    expect(isOwnBlobUrl(`${HOST}/${KEY}?download=1`, KEY, {})).toBe(false);
    expect(isOwnBlobUrl(`${HOST}/${KEY}#x`, KEY, {})).toBe(false);
    expect(isOwnBlobUrl("not a url", KEY, {})).toBe(false);
    expect(isOwnBlobUrl(undefined, KEY, {})).toBe(false);
    expect(isOwnBlobUrl(`${HOST}/${KEY}`, undefined, {})).toBe(false);
    expect(isOwnBlobUrl(`${HOST}/%E0%A4%A`, "captain-videos/x", {})).toBe(false);
  });

  it("handles percent-encoded paths that decode to the key", () => {
    expect(isOwnBlobUrl(`${HOST}/captain-videos%2F1-ab-clip.mp4`, "captain-videos/1-ab-clip.mp4", {})).toBe(true);
  });
});
