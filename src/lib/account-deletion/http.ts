import authOptions from "@/lib/auth";
import { applySecurityHeaders } from "@/lib/headers";
import { getServerSession } from "next-auth";
import { NextResponse } from "next/server";
import { DeletionError, isDeletionError } from "./errors";

/** Small helpers shared by the /api/account/deletion routes. */

export function json(body: unknown, status = 200) {
  const res = NextResponse.json(body, {
    status,
    // Personal, per-user responses must never be cached.
    headers: { "Cache-Control": "no-store" },
  });
  return applySecurityHeaders(res);
}

/** Map any thrown error to the stable { error, code } response shape. */
export function errorResponse(e: unknown) {
  if (isDeletionError(e)) return json(e.toBody(), e.status);
  // Log the error class only: Prisma messages can echo query values.
  console.error(
    "[account-deletion] unexpected error:",
    e instanceof Error ? e.name : "unknown"
  );
  return json(new DeletionError("INTERNAL_ERROR").toBody(), 500);
}

/**
 * Signed-in user id, or throws UNAUTHENTICATED.
 *
 * Always the real session user. Admin impersonation (`adminUserId`) is ignored
 * on purpose: an admin viewing a captain must never be able to delete that
 * captain's account from here (R2.5).
 */
export async function requireUserId(): Promise<string> {
  const session = await getServerSession(authOptions);
  const id = (session?.user as { id?: string } | undefined)?.id;
  if (!id) throw new DeletionError("UNAUTHENTICATED");
  return id;
}

/** Idempotency-Key header: 8 to 128 safe characters (a UUID fits). */
export function readIdempotencyKey(headers: Headers): string {
  const key = headers.get("idempotency-key")?.trim() ?? "";
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(key)) {
    throw new DeletionError("IDEMPOTENCY_KEY_REQUIRED");
  }
  return key;
}

export const SOURCES = ["WEB", "MOBILE", "PUBLIC_PAGE"] as const;
export type Source = (typeof SOURCES)[number];

export function readSource(value: unknown): Source {
  return (SOURCES as readonly string[]).includes(String(value))
    ? (value as Source)
    : "WEB";
}
