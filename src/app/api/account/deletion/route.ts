import { verifyDeletionCode } from "@/lib/account-deletion/codes";
import { sendDeletionRequestedEmail } from "@/lib/account-deletion/emails";
import { DeletionError } from "@/lib/account-deletion/errors";
import {
  errorResponse,
  json,
  readIdempotencyKey,
  readSource,
  requireUserId,
} from "@/lib/account-deletion/http";
import { checkDeletionMfa, consumeBackupCode } from "@/lib/account-deletion/mfa";
import { getOutstandingItems } from "@/lib/account-deletion/outstanding";
import {
  findOpenRequest,
  findRequestByKey,
  getDeletionOverview,
  isEligibleRole,
  requestDeletion,
  type DeletionRequestView,
} from "@/lib/account-deletion/service";
import { prisma } from "@/lib/prisma";
import { rateLimit } from "@/lib/rateLimiter";

export const dynamic = "force-dynamic";

/**
 * GET /api/account/deletion
 * Status and preview: open request, outstanding items, what is deleted/kept.
 */
export async function GET() {
  try {
    const userId = await requireUserId();
    return json(await getDeletionOverview(userId));
  } catch (e) {
    return errorResponse(e);
  }
}

function accepted(request: DeletionRequestView) {
  return json(
    {
      success: true,
      requestId: request.id,
      status: request.status,
      scheduledFor: request.scheduledFor,
      // The user can cancel until the worker takes the request.
      restorableUntil: request.scheduledFor,
    },
    202
  );
}

/**
 * POST /api/account/deletion
 * Header: Idempotency-Key: <uuid>
 * Body:   { code: "123456", confirmation: "DELETE", mfaCode?: string,
 *           reason?: string, source?: "WEB"|"MOBILE"|"PUBLIC_PAGE" }
 *
 * `mfaCode` (authenticator or backup code) is required when MFA is on.
 * 202 Accepted: the purge happens later, after the grace period.
 */
export async function POST(req: Request) {
  try {
    const userId = await requireUserId();
    const key = readIdempotencyKey(req.headers);

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    if (body.confirmation !== "DELETE") {
      throw new DeletionError("CONFIRMATION_REQUIRED");
    }

    // A retry of a request that already went through: answer it again and do
    // not ask for (or burn) another code.
    const replay = await findRequestByKey(userId, key);
    if (replay) return accepted(replay);

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, name: true, role: true },
    });
    if (!user) throw new DeletionError("USER_NOT_FOUND");
    if (!isEligibleRole(user.role)) throw new DeletionError("ROLE_NOT_ELIGIBLE");

    // Fail before spending the one-time code.
    const open = await findOpenRequest(userId);
    if (open) {
      throw new DeletionError("DELETION_ALREADY_REQUESTED", { request: open });
    }

    // Brute-force guard for the authenticator step (the emailed code locks
    // itself after 5 wrong tries).
    const limit = await rateLimit({
      key: `account-deletion:${userId}`,
      windowMs: 15 * 60 * 1000,
      max: 10,
    });
    if (!limit.allowed) throw new DeletionError("RATE_LIMITED");

    // Second factor first and without consuming anything, then the emailed
    // code, then the backup code is used up.
    const mfa = await checkDeletionMfa(
      userId,
      typeof body.mfaCode === "string" ? body.mfaCode : null
    );
    await verifyDeletionCode(userId, String(body.code ?? ""));
    await consumeBackupCode(userId, mfa);

    const { request, replayed } = await requestDeletion({
      userId,
      idempotencyKey: key,
      source: readSource(body.source),
      reason: typeof body.reason === "string" ? body.reason : null,
    });

    // Confirmation email (R1.8), sent before responding so the function is not
    // frozen mid-send. A failed email never undoes the request.
    if (!replayed) {
      try {
        const items = await getOutstandingItems(userId, new Date(), {
          mode: "preview",
        });
        await sendDeletionRequestedEmail({
          to: user.email,
          userName: user.name,
          scheduledFor: request.scheduledFor,
          outstandingCodes: items.codes,
        });
      } catch (mailError) {
        console.error(
          "[account-deletion] requested email failed:",
          mailError instanceof Error ? mailError.name : "unknown"
        );
      }
    }
    return accepted(request);
  } catch (e) {
    return errorResponse(e);
  }
}
