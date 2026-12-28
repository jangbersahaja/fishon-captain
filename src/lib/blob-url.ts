/**
 * Checks for URLs the client hands back to the server after a direct upload.
 *
 * `/api/blob/finish` receives `videoUrl` and `blobKey` from the browser or the
 * mobile app, then probes the URL with ffprobe. Without a check, a caller could
 * point the server at any address (SSRF) or register a file that is not theirs.
 * A video is accepted only when its URL is on our Vercel Blob host and its path
 * is exactly the key that was uploaded.
 */

/** Keys the video upload flow creates (see /api/blob/create and /api/blob/upload). */
export const VIDEO_KEY_PREFIX = "captain-videos/";

const BLOB_HOST_SUFFIX = ".public.blob.vercel-storage.com";

function allowedHost(host: string, env: Record<string, string | undefined>) {
  const h = host.toLowerCase();
  if (h.endsWith(BLOB_HOST_SUFFIX)) return true;
  const configured = env.BLOB_HOSTNAME?.trim().toLowerCase();
  return !!configured && h === configured;
}

/** A safe blob key: our prefix, no traversal, no odd characters. */
export function isValidVideoKey(key: unknown): key is string {
  return (
    typeof key === "string" &&
    key.startsWith(VIDEO_KEY_PREFIX) &&
    key.length <= 300 &&
    !key.includes("..") &&
    /^[A-Za-z0-9._\-/]+$/.test(key)
  );
}

/**
 * true when `url` is an https URL on our blob host whose path equals `key`.
 * Query strings and fragments are not allowed.
 */
export function isOwnBlobUrl(
  url: unknown,
  key: unknown,
  env: Record<string, string | undefined> = process.env
): boolean {
  if (typeof url !== "string" || !isValidVideoKey(key)) return false;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== "https:") return false;
  if (u.username || u.password || u.port) return false;
  if (u.search || u.hash) return false;
  if (!allowedHost(u.hostname, env)) return false;
  let path: string;
  try {
    path = decodeURIComponent(u.pathname.slice(1));
  } catch {
    return false;
  }
  return path === key;
}
