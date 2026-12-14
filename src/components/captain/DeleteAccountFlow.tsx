"use client";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  BLOCKER_TEXT,
  DELETES_TEXT,
  RETAIN_REASON_TEXT,
  RETAINS_TEXT,
  canSubmit,
  errorText,
  formatLongDate,
  newIdempotencyKey,
  viewFor,
  visibleBlockers,
  type DeletionOverviewDTO,
} from "@/lib/account-deletion/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

/**
 * Self-service account deletion for captains and crew.
 *
 *   preview -> email a code -> enter the code (+ authenticator code when
 *   two-step verification is on) and type DELETE -> request sent
 *
 * After the request the screen shows the scheduled date and a Cancel button
 * (the same screen is what the user sees whenever they come back). All state
 * lives on the server; this component only reads it and calls the API.
 */
export default function DeleteAccountFlow() {
  const [overview, setOverview] = useState<DeletionOverviewDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);

  const [step, setStep] = useState<"preview" | "code">("preview");
  const [codeSent, setCodeSent] = useState(false);
  const [code, setCode] = useState("");
  const [mfaCode, setMfaCode] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [reason, setReason] = useState("");
  const [sending, setSending] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // One key per attempt: a retry after a network error reuses it, so the
  // server answers with the original result instead of creating a second one.
  const keyRef = useRef<string>("");
  if (!keyRef.current) keyRef.current = newIdempotencyKey();

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/account/deletion", { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      setOverview((await res.json()) as DeletionOverviewDTO);
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const showError = (body: unknown) => {
    setError(errorText((body as { code?: unknown } | null)?.code));
  };

  async function sendCode() {
    setSending(true);
    setError(null);
    try {
      const res = await fetch("/api/account/deletion/code", { method: "POST" });
      const body = await res.json().catch(() => null);
      if (!res.ok) return showError(body);
      setCodeSent(true);
      toast.success("We emailed you a 6-digit code.");
    } catch {
      setError(errorText("generic"));
    } finally {
      setSending(false);
    }
  }

  async function submit() {
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/account/deletion", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": keyRef.current,
        },
        body: JSON.stringify({
          code: code.trim(),
          confirmation,
          mfaCode: overview?.mfaRequired ? mfaCode.trim() : undefined,
          reason: reason.trim() || undefined,
          source: "WEB",
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) return showError(body);

      keyRef.current = newIdempotencyKey(); // a later request is a new attempt
      setCode("");
      setMfaCode("");
      setConfirmation("");
      setReason("");
      setCodeSent(false);
      setStep("preview");
      toast.success("Deletion requested. You can cancel any time before the date shown.");
      await load();
    } catch {
      // Network failure: keep the same key so a retry cannot double-submit.
      setError(errorText("generic"));
    } finally {
      setSubmitting(false);
    }
  }

  async function cancel() {
    setCancelling(true);
    setError(null);
    try {
      const res = await fetch("/api/account/deletion/cancel", { method: "POST" });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        showError(body);
        await load(); // the state may have changed (e.g. purge started)
        return;
      }
      toast.success("Deletion cancelled. Your account is active again.");
      await load();
    } catch {
      setError(errorText("generic"));
    } finally {
      setCancelling(false);
    }
  }

  if (loading) {
    return (
      <p className="text-sm text-muted-foreground" role="status">
        Loading…
      </p>
    );
  }
  if (loadFailed || !overview) {
    return (
      <p className="text-sm text-red-600" role="alert">
        We couldn&apos;t load this page. Please reload.
      </p>
    );
  }

  const view = viewFor(overview);
  const days = overview.gracePeriodDays;
  const scheduled = overview.request
    ? formatLongDate(overview.request.scheduledFor)
    : "";

  const errorBox = error ? (
    <p className="text-sm text-red-600" role="alert">
      {error}
    </p>
  ) : null;

  if (view === "unavailable") {
    return (
      <Card>
        <CardContent className="pt-6 text-sm text-slate-700">
          This account can&apos;t be deleted here. Please contact
          support@fishon.my.
        </CardContent>
      </Card>
    );
  }

  if (view === "processing") {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Deleting your account</CardTitle>
          <CardDescription>
            Your account is being deleted now. This can no longer be cancelled.
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  if (view === "waiting" && overview.request) {
    const onHold = overview.request.status === "AWAITING_RESOLUTION";
    const blockers = visibleBlockers(overview.request.blockers?.codes);
    return (
      <Card>
        <CardHeader>
          <CardTitle>
            {onHold ? "Deletion is waiting" : "Your account is scheduled for deletion"}
          </CardTitle>
          <CardDescription>
            {onHold
              ? `The 30-day wait ended on ${scheduled}, but we can't delete your account yet. We'll delete it automatically once the items below are settled.`
              : `Your account will be deleted on or after ${scheduled}. Until then you can cancel.`}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {onHold && blockers.length > 0 && (
            <ul className="pl-5 space-y-1 text-sm list-disc text-slate-700">
              {blockers.map((c) => (
                <li key={c}>{BLOCKER_TEXT[c]}</li>
              ))}
            </ul>
          )}
          <p className="text-sm text-slate-600">
            Your charters are switched off, so no new bookings can be made.
            Bookings you already have are not cancelled: you can still manage
            them.
          </p>
          {errorBox}
          <Button
            variant="outline"
            onClick={cancel}
            disabled={cancelling}
            aria-busy={cancelling}
          >
            {cancelling ? "Cancelling…" : "Cancel deletion"}
          </Button>
        </CardContent>
      </Card>
    );
  }

  if (step === "preview") {
    const open = visibleBlockers(overview.outstanding.codes);
    return (
      <Card>
        <CardHeader>
          <CardTitle>Delete your account</CardTitle>
        </CardHeader>
        <CardContent className="space-y-6">
          <section>
            <h2 className="font-semibold text-slate-900">What happens next</h2>
            <p className="mt-1 text-sm text-slate-700">
              Nothing is deleted straight away. Your account waits {days} days,
              and you can cancel any time before then.
            </p>
            <p className="mt-2 text-sm text-slate-700">
              After that we delete your account automatically, once any open
              bookings, payouts and earnings are settled.
            </p>
            <p className="mt-2 text-sm text-slate-700">
              From the moment you confirm, your charters are switched off so no
              new bookings can be made. Existing bookings are not cancelled and
              the guests are not affected.
            </p>
          </section>

          {open.length > 0 && (
            <section className="p-4 border rounded-md border-amber-200 bg-amber-50">
              <h2 className="font-semibold text-amber-900">
                Open items right now
              </h2>
              <ul className="pl-5 mt-1 space-y-1 text-sm list-disc text-amber-900">
                {open.map((c) => (
                  <li key={c}>{BLOCKER_TEXT[c]}</li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-amber-800">
                These don&apos;t stop you from asking. Your account is deleted
                once they are settled.
              </p>
            </section>
          )}

          <section>
            <h2 className="font-semibold text-slate-900">What we delete</h2>
            <ul className="pl-5 mt-1 space-y-1 text-sm list-disc text-slate-700">
              {overview.deletes.map((d) => (
                <li key={d}>{DELETES_TEXT[d] ?? d}</li>
              ))}
            </ul>
          </section>

          <section>
            <h2 className="font-semibold text-slate-900">What we keep</h2>
            <ul className="pl-5 mt-1 space-y-1 text-sm list-disc text-slate-700">
              {overview.retains.map((r) => (
                <li key={r.item}>
                  {RETAINS_TEXT[r.item] ?? r.item}.{" "}
                  <span className="text-slate-500">
                    {RETAIN_REASON_TEXT[r.reason] ?? ""}
                  </span>
                </li>
              ))}
            </ul>
          </section>

          <Button
            variant="destructive"
            onClick={() => {
              setError(null);
              setStep("code");
            }}
          >
            Continue
          </Button>
        </CardContent>
      </Card>
    );
  }

  const ready = canSubmit(code, confirmation, overview.mfaRequired, mfaCode);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Confirm it&apos;s you</CardTitle>
        <CardDescription>
          We&apos;ll email you a 6-digit code. Enter it below
          {overview.mfaRequired ? ", with a code from your authenticator app," : ""}{" "}
          and type DELETE.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div>
          <Button variant="outline" onClick={sendCode} disabled={sending}>
            {sending ? "Sending…" : codeSent ? "Send a new code" : "Email me a code"}
          </Button>
          {codeSent && (
            <p className="mt-2 text-sm text-slate-600" role="status">
              Code sent. It expires in 10 minutes.
            </p>
          )}
        </div>

        <div className="space-y-2">
          <Label htmlFor="deletion-code">6-digit code from your email</Label>
          <Input
            id="deletion-code"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
            className="max-w-[12rem] tracking-widest"
          />
        </div>

        {overview.mfaRequired && (
          <div className="space-y-2">
            <Label htmlFor="deletion-mfa">Authenticator or backup code</Label>
            <Input
              id="deletion-mfa"
              autoComplete="off"
              maxLength={16}
              value={mfaCode}
              onChange={(e) => setMfaCode(e.target.value)}
              className="max-w-[12rem]"
            />
          </div>
        )}

        <div className="space-y-2">
          <Label htmlFor="deletion-confirm">Type DELETE to confirm</Label>
          <Input
            id="deletion-confirm"
            autoComplete="off"
            value={confirmation}
            onChange={(e) => setConfirmation(e.target.value)}
            className="max-w-[12rem]"
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="deletion-reason">Reason (optional)</Label>
          <Input
            id="deletion-reason"
            maxLength={500}
            placeholder="Why are you leaving?"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </div>

        {errorBox}

        <div className="flex flex-wrap gap-3">
          <Button
            variant="destructive"
            onClick={submit}
            disabled={!ready || submitting}
            aria-busy={submitting}
          >
            {submitting ? "Requesting…" : "Delete my account"}
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              setError(null);
              setStep("preview");
            }}
            disabled={submitting}
          >
            Back
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
