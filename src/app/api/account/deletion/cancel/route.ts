import { sendDeletionCancelledEmail } from "@/lib/account-deletion/emails";
import {
  errorResponse,
  json,
  requireUserId,
} from "@/lib/account-deletion/http";
import { cancelDeletion } from "@/lib/account-deletion/service";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

/**
 * POST /api/account/deletion/cancel
 * Cancels the open request and switches back on only the charters that the
 * request itself switched off. Needs no code: the user is signed in, and
 * cancelling can only restore their own account.
 */
export async function POST() {
  try {
    const userId = await requireUserId();
    const result = await cancelDeletion({ userId });

    try {
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { email: true, name: true },
      });
      if (user) {
        await sendDeletionCancelledEmail({
          to: user.email,
          userName: user.name,
          charterRestored: result.restoredCharterIds.length > 0,
        });
      }
    } catch (mailError) {
      console.error(
        "[account-deletion] cancelled email failed:",
        mailError instanceof Error ? mailError.name : "unknown"
      );
    }

    return json({
      success: true,
      status: result.status,
      restoredCharters: result.restoredCharterIds.length,
    });
  } catch (e) {
    return errorResponse(e);
  }
}
