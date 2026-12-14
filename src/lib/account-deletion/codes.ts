import { prisma } from "@/lib/prisma";
import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { DeletionError } from "./errors";

/**
 * Account-deletion confirmation codes.
 *
 * Stored hashed in their own table (`account_deletion_codes`), so they can
 * never overwrite or satisfy the plain-text login / password-reset OTP kept on
 * `User.otpCode`. A code is single use, expires after 10 minutes and locks
 * after 5 wrong tries.
 */
export const CODE_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const RATE_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
export const MAX_CODE_REQUESTS = 3; // per window
export const MAX_WRONG_ATTEMPTS = 5; // per code

function secret(): string {
  return (
    process.env.ACCOUNT_DELETION_CODE_SECRET ||
    process.env.NEXTAUTH_SECRET ||
    "deletion-dev-secret"
  );
}

/** Keyed hash bound to the user, so a stolen row is useless on its own. */
export function hashDeletionCode(userId: string, code: string): string {
  return createHmac("sha256", secret())
    .update(`${userId}|${code}`)
    .digest("hex");
}

function safeEqualHex(a: string, b: string): boolean {
  const ba = Buffer.from(a, "hex");
  const bb = Buffer.from(b, "hex");
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

export function generateDeletionCode(): string {
  return String(randomInt(100000, 1000000));
}

export interface IssuedCode {
  code: string; // plain code, to be emailed once and never stored or logged
  expiresAt: number;
}

/** Create a new code. Throws RATE_LIMITED after 3 in 15 minutes. */
export async function issueDeletionCode(
  userId: string,
  now: Date = new Date()
): Promise<IssuedCode> {
  const since = new Date(now.getTime() - RATE_WINDOW_MS);
  const recent = await prisma.accountDeletionCode.count({
    where: { userId, createdAt: { gte: since } },
  });
  if (recent >= MAX_CODE_REQUESTS) throw new DeletionError("RATE_LIMITED");

  const code = generateDeletionCode();
  const expiresAt = new Date(now.getTime() + CODE_TTL_MS);
  await prisma.accountDeletionCode.create({
    data: { userId, codeHash: hashDeletionCode(userId, code), expiresAt },
  });
  return { code, expiresAt: expiresAt.getTime() };
}

/**
 * Check a submitted code and consume it.
 * Throws CODE_REQUIRED, RATE_LIMITED, CODE_INVALID or CODE_EXPIRED.
 */
export async function verifyDeletionCode(
  userId: string,
  submitted: string,
  now: Date = new Date()
): Promise<void> {
  const code = String(submitted ?? "").trim();
  if (!/^\d{6}$/.test(code)) throw new DeletionError("CODE_REQUIRED");

  const latest = await prisma.accountDeletionCode.findFirst({
    where: { userId, usedAt: null },
    orderBy: { createdAt: "desc" },
  });
  if (!latest) throw new DeletionError("CODE_INVALID");
  if (latest.attempts >= MAX_WRONG_ATTEMPTS) {
    throw new DeletionError("RATE_LIMITED");
  }

  if (!safeEqualHex(latest.codeHash, hashDeletionCode(userId, code))) {
    await prisma.accountDeletionCode.update({
      where: { id: latest.id },
      data: { attempts: { increment: 1 } },
    });
    throw new DeletionError("CODE_INVALID");
  }

  if (latest.expiresAt.getTime() <= now.getTime()) {
    throw new DeletionError("CODE_EXPIRED");
  }

  // Single use. updateMany so two racing submissions cannot both succeed.
  const used = await prisma.accountDeletionCode.updateMany({
    where: { id: latest.id, usedAt: null },
    data: { usedAt: now },
  });
  if (used.count !== 1) throw new DeletionError("CODE_INVALID");
}
