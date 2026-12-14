import { sendTransactionalEmail } from "@/lib/services/email-service";

/**
 * Account-deletion emails for captains and crew. Inline templates (design
 * section 10): the shared @fishon/email package is external and is not changed
 * for this feature.
 *
 * Never log or persist the code: it only travels inside the email body.
 * None of the notices carries a code or a token.
 */

export const SUPPORT_EMAIL = "support@fishon.my";

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function appUrl(): string {
  return (process.env.NEXT_PUBLIC_APP_URL || "https://captain.fishon.my").replace(
    /\/$/,
    ""
  );
}

const settingsLink = () => `${appUrl()}/captain/settings/delete`;

function formatDate(d: Date): string {
  return d.toLocaleDateString("en-MY", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Asia/Kuala_Lumpur",
  });
}

function layout(innerHtml: string): string {
  return `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#0f172a;line-height:1.5">${innerHtml}</body></html>`;
}

const RULE = '<hr style="border:none;border-top:1px solid #e2e8f0;margin:24px 0">';

/** Plain-language reason for each blocker code. */
export const BLOCKER_TEXT: Record<string, { en: string; ms: string }> = {
  ACTIVE_BOOKINGS_ON_CHARTERS: {
    en: "You still have bookings on your charters that aren't finished yet.",
    ms: "Anda masih mempunyai tempahan pada charter anda yang belum selesai.",
  },
  EARNINGS_UNPAID: {
    en: "You have completed trips whose earnings haven't been paid out yet.",
    ms: "Anda mempunyai trip yang telah selesai tetapi pendapatannya belum dibayar.",
  },
  REFUND_IN_PROGRESS: {
    en: "A refund on one of your bookings is still being processed.",
    ms: "Bayaran balik pada satu tempahan anda masih diproses.",
  },
  PAYOUT_OPEN: {
    en: "A payout to you is still being processed.",
    ms: "Satu pembayaran kepada anda masih diproses.",
  },
  REFERRAL_EARNING_UNPAID: {
    en: "You have referral earnings that haven't been paid out yet.",
    ms: "Anda mempunyai pendapatan rujukan yang belum dibayar.",
  },
  POST_TRIP_HOLD: {
    en: "A recent trip is still within our dispute window.",
    ms: "Satu trip baru-baru ini masih dalam tempoh pertikaian kami.",
  },
};

function reasonsList(codes: string[], lang: "en" | "ms"): string {
  const items = codes
    .map((c) => BLOCKER_TEXT[c]?.[lang])
    .filter((t): t is string => !!t)
    .map((t) => `<li>${escapeHtml(t)}</li>`);
  return items.length ? `<ul>${items.join("")}</ul>` : "";
}

/** Send, and turn a failed send into a thrown error. */
async function deliver(to: string, subject: string, html: string) {
  const ok = await sendTransactionalEmail({ to, subject, html });
  if (!ok) throw new Error("email send failed");
}

export interface SendDeletionCodeParams {
  to: string;
  userName?: string | null;
  code: string;
  expiryMinutes: number;
}

export async function sendDeletionCodeEmail(p: SendDeletionCodeParams) {
  const name = escapeHtml(p.userName?.trim() || "there");
  const code = escapeHtml(p.code);
  const html = layout(`
  <p>Hi ${name},</p>
  <p>You asked to delete your Fishon captain account. Enter this code to confirm:</p>
  <p style="font-size:32px;font-weight:bold;letter-spacing:8px;background:#f5f5f5;padding:16px 24px;display:inline-block;border-radius:8px">${code}</p>
  <p>The code expires in ${p.expiryMinutes} minutes. Nothing is deleted yet: your account stays for a 30-day grace period and you can cancel any time before then.</p>
  <p>If you did not ask for this, ignore this email and change your password.</p>
  ${RULE}
  <p>Hai ${name}, anda meminta untuk memadam akaun kapten Fishon anda. Masukkan kod di atas untuk mengesahkan. Kod tamat tempoh dalam ${p.expiryMinutes} minit. Tiada apa dipadam lagi; anda boleh membatalkannya dalam tempoh 30 hari. Jika bukan anda yang meminta, abaikan e-mel ini.</p>`);
  await deliver(p.to, "Confirm your Fishon account deletion", html);
}

export interface RequestedEmailParams {
  to: string;
  userName?: string | null;
  scheduledFor: Date;
  outstandingCodes?: string[];
}

/** Sent when the request is accepted (R1.8). */
export async function sendDeletionRequestedEmail(p: RequestedEmailParams) {
  const name = escapeHtml(p.userName?.trim() || "there");
  const date = escapeHtml(formatDate(p.scheduledFor));
  const codes = p.outstandingCodes ?? [];
  const waits = codes.length > 0;
  const html = layout(`
  <p>Hi ${name},</p>
  <p>We received your request to delete your Fishon account. It will be deleted on or after <strong>${date}</strong>.</p>
  ${
    waits
      ? `<p>Deletion only happens once nothing is left open, so it may be later than that date:</p>${reasonsList(codes, "en")}`
      : ""
  }
  <p>Your charters have been switched off, so no new bookings can be made. Bookings you already have are not affected: you can still manage them and the guests are not cancelled. Until the date above you can still sign in and <a href="${settingsLink()}">cancel the request</a>.</p>
  <p>We keep payout and booking records where we are required to, without your personal details. Your identity documents and bank details are deleted.</p>
  <p>Didn't ask for this? Cancel it using the link above and contact ${SUPPORT_EMAIL}.</p>
  ${RULE}
  <p>Hai ${name}, kami telah menerima permintaan anda untuk memadam akaun Fishon. Akaun anda akan dipadam pada atau selepas <strong>${date}</strong>.${waits ? " Pemadaman hanya berlaku apabila tiada urusan yang tertunggak, jadi ia mungkin lebih lewat." : ""} Charter anda telah dimatikan, jadi tiada tempahan baharu boleh dibuat; tempahan sedia ada tidak terjejas. Anda masih boleh log masuk dan <a href="${settingsLink()}">membatalkan permintaan</a>. Hubungi ${SUPPORT_EMAIL} jika bukan anda yang meminta.</p>`);
  await deliver(p.to, "We received your account deletion request", html);
}

export interface PostponedEmailParams {
  to: string;
  userName?: string | null;
  codes: string[];
}

/** Sent once when the grace period is over but something is still open (R6.2). */
export async function sendDeletionPostponedEmail(p: PostponedEmailParams) {
  const name = escapeHtml(p.userName?.trim() || "there");
  const html = layout(`
  <p>Hi ${name},</p>
  <p>Your 30-day wait for deleting your Fishon account is over, but we can't delete it yet:</p>
  ${reasonsList(p.codes, "en")}
  <p>We'll delete your account automatically once these are settled. You don't need to do anything, and you can still <a href="${settingsLink()}">cancel the request</a>.</p>
  <p>Questions? ${SUPPORT_EMAIL}</p>
  ${RULE}
  <p>Hai ${name}, tempoh menunggu 30 hari telah tamat tetapi akaun anda belum boleh dipadam:</p>
  ${reasonsList(p.codes, "ms")}
  <p>Kami akan memadam akaun anda secara automatik selepas semua ini selesai. Anda masih boleh <a href="${settingsLink()}">membatalkan permintaan</a>.</p>`);
  await deliver(p.to, "Your Fishon account deletion is on hold", html);
}

export interface CancelledEmailParams {
  to: string;
  userName?: string | null;
  charterRestored?: boolean;
}

export async function sendDeletionCancelledEmail(p: CancelledEmailParams) {
  const name = escapeHtml(p.userName?.trim() || "there");
  const html = layout(`
  <p>Hi ${name},</p>
  <p>Your request to delete your Fishon account has been cancelled. Your account is active again.${
    p.charterRestored
      ? " The charters we switched off for you are switched back on."
      : ""
  }</p>
  <p>If you didn't do this, please change your password and contact ${SUPPORT_EMAIL}.</p>
  ${RULE}
  <p>Hai ${name}, permintaan anda untuk memadam akaun Fishon telah dibatalkan. Akaun anda aktif semula.${
    p.charterRestored ? " Charter yang kami matikan telah dihidupkan semula." : ""
  }</p>`);
  await deliver(p.to, "Your account deletion request was cancelled", html);
}

export interface CompletedEmailParams {
  to: string;
  userName?: string | null;
}

/**
 * Sent after the purge, to the ORIGINAL address held in memory only. The
 * address is gone from our database by then.
 */
export async function sendDeletionCompletedEmail(p: CompletedEmailParams) {
  const name = escapeHtml(p.userName?.trim() || "there");
  const html = layout(`
  <p>Hi ${name},</p>
  <p>Your Fishon account has been deleted. Your personal details, identity documents and bank details have been removed.</p>
  <p>We keep payout, booking and earnings records where we are required to, without your name, email or phone number.</p>
  <p>This is the last email you'll get from us about your account. Questions? ${SUPPORT_EMAIL}</p>
  ${RULE}
  <p>Hai ${name}, akaun Fishon anda telah dipadam. Butiran peribadi, dokumen pengenalan dan butiran bank anda telah dibuang. Kami menyimpan rekod pembayaran, tempahan dan pendapatan yang diwajibkan, tanpa nama, e-mel atau nombor telefon anda.</p>`);
  await deliver(p.to, "Your Fishon account has been deleted", html);
}
