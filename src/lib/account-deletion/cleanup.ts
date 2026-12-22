import { prisma } from "@/lib/prisma";
import { del } from "@vercel/blob";

/**
 * Work that cannot be part of the database transaction: deleting files from
 * Vercel Blob, revoking Google OAuth tokens, and asking the market to relabel
 * the captain's chat messages. File and chat cleanup is tracked on the request
 * (`pendingCleanup`) and retried by later worker runs. Token revocation is
 * best-effort and never persisted (we do not store secrets).
 */

export interface PendingCleanup {
  /** Delete these exact blob URLs. */
  blobUrls?: string[];
  /** Ask the market to relabel this captain's chat messages. */
  marketMessages?: { captainUserId: string };
}

const CHUNK = 100;

async function delChunks(urls: string[]): Promise<string[]> {
  const failed: string[] = [];
  for (let i = 0; i < urls.length; i += CHUNK) {
    const chunk = urls.slice(i, i + CHUNK);
    try {
      await del(chunk);
    } catch {
      failed.push(...chunk);
    }
  }
  return failed;
}

/**
 * POST the market `captain-messages` endpoint. Returns true on success.
 * Never throws and never logs the secret or the response body.
 */
export async function relabelMarketMessages(
  captainUserId: string,
  fetchImpl: typeof fetch = fetch
): Promise<boolean> {
  const base = process.env.FISHON_MARKET_API_URL;
  const secret = process.env.CAPTAIN_API_SECRET;
  if (!base || !secret) return false;
  try {
    const res = await fetchImpl(
      `${base.replace(/\/$/, "")}/api/internal/account-deletion/captain-messages`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-captain-api-secret": secret,
        },
        body: JSON.stringify({ captainUserId }),
        signal: AbortSignal.timeout(10_000),
      }
    );
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Do what we can. Returns what is LEFT to retry, or null when done.
 * Never throws: an outage must not undo or block a finished purge.
 */
export async function runCleanup(
  p: PendingCleanup,
  fetchImpl: typeof fetch = fetch
): Promise<PendingCleanup | null> {
  const left: PendingCleanup = {};

  const failedUrls = await delChunks([...new Set(p.blobUrls ?? [])]);
  if (failedUrls.length > 0) left.blobUrls = failedUrls;

  if (p.marketMessages) {
    const ok = await relabelMarketMessages(
      p.marketMessages.captainUserId,
      fetchImpl
    );
    if (!ok) left.marketMessages = p.marketMessages;
  }

  return left.blobUrls || left.marketMessages ? left : null;
}

/**
 * Revoke the user's Google tokens (call BEFORE the rows are deleted).
 * Covers the sign-in account and the Calendar connection. Best effort.
 */
export async function revokeGoogleTokensFor(userId: string): Promise<number> {
  const [accounts, calendar] = await Promise.all([
    prisma.account.findMany({
      where: { userId, provider: "google" },
      select: { access_token: true, refresh_token: true },
    }),
    prisma.googleCalendarSettings.findUnique({
      where: { userId },
      select: { googleAccessToken: true, googleRefreshToken: true },
    }),
  ]);

  const tokens: (string | null | undefined)[] = [
    ...accounts.flatMap((a) => [a.refresh_token, a.access_token]),
    calendar?.googleRefreshToken,
    calendar?.googleAccessToken,
  ];

  let revoked = 0;
  for (const token of tokens) {
    if (!token) continue;
    try {
      const res = await fetch("https://oauth2.googleapis.com/revoke", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token }).toString(),
        signal: AbortSignal.timeout(5000),
      });
      if (res.ok) revoked++;
    } catch {
      // best effort
    }
  }
  return revoked;
}
