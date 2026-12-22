import { prisma } from "@/lib/prisma";

/**
 * JWT session revocation for account deletion.
 *
 * The captain app uses JWT sessions, so a token stays valid until it expires.
 * The jwt callback calls `applySessionGuard`, which re-reads `accountStatus`
 * and `sessionVersion` at most every 5 minutes and marks the token revoked
 * when the account was deleted or its sessionVersion changed.
 */
export const SESSION_RECHECK_MS = 5 * 60 * 1000;

export interface GuardClaims {
  id?: string;
  /** sessionVersion at the last check */
  sv?: number;
  /** accountStatus at the last check */
  st?: string;
  /** epoch ms of the last check */
  checkedAt?: number;
  /** true once the session must no longer be honoured */
  revoked?: boolean;
}

export function stampSessionClaims<T extends GuardClaims>(
  token: T,
  user: { accountStatus: string; sessionVersion: number },
  now: number = Date.now()
): T {
  token.sv = user.sessionVersion;
  token.st = user.accountStatus;
  token.checkedAt = now;
  if (user.accountStatus === "DELETED") token.revoked = true;
  return token;
}

/**
 * Re-check the account if the last check is older than 5 minutes. Fails open on
 * a database error, so a database blip cannot sign everyone out.
 */
export async function applySessionGuard<T extends GuardClaims>(
  token: T,
  now: number = Date.now()
): Promise<T> {
  if (!token.id || token.revoked) return token;

  const checkedAt = typeof token.checkedAt === "number" ? token.checkedAt : 0;
  if (now - checkedAt < SESSION_RECHECK_MS) return token;

  try {
    const u = await prisma.user.findUnique({
      where: { id: token.id },
      select: { accountStatus: true, sessionVersion: true },
    });

    if (!u || u.accountStatus === "DELETED") {
      token.revoked = true;
      return token;
    }

    // Tokens issued before this feature have no `sv`: adopt the current
    // version instead of revoking everyone at rollout.
    if (typeof token.sv === "number" && token.sv !== u.sessionVersion) {
      token.revoked = true;
      return token;
    }

    token.sv = u.sessionVersion;
    token.st = u.accountStatus;
    token.checkedAt = now;
  } catch (error) {
    console.error(
      "[session-guard] recheck failed, keeping session:",
      error instanceof Error ? error.message : "unknown error"
    );
  }
  return token;
}
