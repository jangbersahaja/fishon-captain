"use client";

import { formatLongDate } from "@/lib/account-deletion/ui";
import Link from "next/link";
import { useEffect, useState } from "react";

/**
 * Shown on every captain portal page while a deletion request is open (R5.2).
 * Reads the status from the API (which reads the database), not from the
 * session, because the session copy can lag by a few minutes.
 */
export default function AccountDeletionBanner() {
  const [scheduledFor, setScheduledFor] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch("/api/account/deletion", { cache: "no-store" });
        if (!res.ok) return;
        const body = (await res.json()) as {
          request?: { status: string; scheduledFor: string } | null;
        };
        const r = body.request;
        if (alive && r && (r.status === "PENDING" || r.status === "AWAITING_RESOLUTION")) {
          setScheduledFor(r.scheduledFor);
        }
      } catch {
        // The banner is a courtesy; never break the page for it.
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  if (!scheduledFor) return null;

  return (
    <div role="status" className="px-4 py-3 border-b border-amber-200 bg-amber-50">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-amber-900">
        <span>
          Your account is scheduled for deletion on or after{" "}
          {formatLongDate(scheduledFor)}. Your charters are switched off.
        </span>
        <Link
          href="/captain/settings/delete"
          className="font-medium underline hover:no-underline"
        >
          Review or cancel
        </Link>
      </div>
    </div>
  );
}
