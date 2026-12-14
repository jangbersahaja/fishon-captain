import { prisma } from "@/lib/prisma";
import { applySecurityHeaders } from "@/lib/headers";
import { NextResponse } from "next/server";
import { DeletionError } from "./errors";

/**
 * Block changes that would undo or work against a pending deletion (R2.4):
 * reactivating a charter, publishing a draft, changing bank details.
 * Existing bookings stay manageable, so approve / reject / cancel are NOT
 * guarded.
 */
export async function assertAccountActive(userId: string): Promise<void> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { accountStatus: true },
  });
  if (user && user.accountStatus !== "ACTIVE") {
    throw new DeletionError("ACCOUNT_PENDING_DELETION");
  }
}

/** Returns a 403 response when the account is pending deletion, else null. */
export async function pendingDeletionResponse(
  userId: string
): Promise<Response | null> {
  try {
    await assertAccountActive(userId);
    return null;
  } catch (e) {
    if (e instanceof DeletionError) {
      return applySecurityHeaders(
        NextResponse.json(e.toBody(), { status: e.status })
      );
    }
    throw e;
  }
}
