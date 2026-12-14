import { CODE_TTL_MS, issueDeletionCode } from "@/lib/account-deletion/codes";
import { sendDeletionCodeEmail } from "@/lib/account-deletion/emails";
import { DeletionError } from "@/lib/account-deletion/errors";
import {
  errorResponse,
  json,
  requireUserId,
} from "@/lib/account-deletion/http";
import { findOpenRequest, isEligibleRole } from "@/lib/account-deletion/service";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

/**
 * POST /api/account/deletion/code
 * Emails a 6-digit confirmation code (10 minutes, 3 per 15 minutes).
 *
 * The email is sent BEFORE responding: on Vercel a function can be frozen once
 * the response is sent, so background sends are unreliable.
 */
export async function POST() {
  try {
    const userId = await requireUserId();

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, name: true, role: true, accountStatus: true },
    });
    if (!user) throw new DeletionError("USER_NOT_FOUND");
    if (!isEligibleRole(user.role)) throw new DeletionError("ROLE_NOT_ELIGIBLE");

    const open = await findOpenRequest(userId);
    if (open) {
      throw new DeletionError("DELETION_ALREADY_REQUESTED", { request: open });
    }
    if (user.accountStatus !== "ACTIVE") {
      throw new DeletionError("ACCOUNT_NOT_ACTIVE");
    }

    const issued = await issueDeletionCode(userId);

    try {
      await sendDeletionCodeEmail({
        to: user.email,
        userName: user.name,
        code: issued.code,
        expiryMinutes: Math.round(CODE_TTL_MS / 60000),
      });
    } catch (mailError) {
      console.error(
        "[account-deletion] code email failed:",
        mailError instanceof Error ? mailError.name : "unknown"
      );
      throw new DeletionError("EMAIL_SEND_FAILED");
    }

    return json({ expiresAt: issued.expiresAt });
  } catch (e) {
    return errorResponse(e);
  }
}
