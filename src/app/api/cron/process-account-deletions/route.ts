import { processAccountDeletions } from "@/lib/account-deletion/worker";
import { NextResponse } from "next/server";

/**
 * Daily account-deletion worker.
 *
 * Vercel Cron calls GET; POST is for a manual trigger. Both require
 * `Authorization: Bearer ${CRON_SECRET}`, and the route refuses to run when
 * CRON_SECRET is not set (fail closed). The response holds counts only.
 *
 * Until legal approves the retention policy and ACCOUNT_DELETION_PURGE_ENABLED
 * is "true", this only does a dry run and changes no account.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function handle(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    console.error("[ACCOUNT_DELETION_CRON] CRON_SECRET not configured");
    return NextResponse.json(
      { error: "Cron job not configured" },
      { status: 500 }
    );
  }
  if (req.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const summary = await processAccountDeletions();
    return NextResponse.json({ success: true, ...summary });
  } catch (e) {
    console.error(
      "[ACCOUNT_DELETION_CRON] failed:",
      e instanceof Error ? e.name : "unknown"
    );
    return NextResponse.json(
      { success: false, error: "Worker failed" },
      { status: 500 }
    );
  }
}

export const GET = handle;
export const POST = handle;
