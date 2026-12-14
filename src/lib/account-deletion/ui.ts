/**
 * Pure helpers for the account-deletion screens, kept out of the React
 * components so they can be unit-tested without a DOM.
 */

/** Shape of GET /api/account/deletion. */
export interface DeletionOverviewDTO {
  accountStatus: string;
  canRequest: boolean;
  mfaRequired: boolean;
  request: {
    id: string;
    status: string;
    requestedAt: string;
    scheduledFor: string;
    blockers: { codes?: string[]; counts?: Record<string, number> } | null;
  } | null;
  gracePeriodDays: number;
  outstanding: { codes: string[]; counts: Record<string, number> };
  deletes: string[];
  retains: { item: string; reason: string }[];
}

export type FlowView =
  | "request" // no request yet: preview, then confirm
  | "waiting" // PENDING / AWAITING_RESOLUTION: can cancel
  | "processing" // the worker holds it: read-only
  | "unavailable"; // cannot request (e.g. ADMIN, or already deleted)

export function viewFor(o: DeletionOverviewDTO): FlowView {
  const status = o.request?.status;
  if (status === "PENDING" || status === "AWAITING_RESOLUTION") return "waiting";
  if (status === "PROCESSING") return "processing";
  if (o.canRequest) return "request";
  return "unavailable";
}

/** Plain-English text per API error code. Unknown codes use `generic`. */
export const ERROR_TEXT: Record<string, string> = {
  UNAUTHENTICATED: "Please sign in again to continue.",
  ROLE_NOT_ELIGIBLE:
    "This account type can't be deleted here. Please contact support.",
  CONFIRMATION_REQUIRED: 'Type "DELETE" to confirm.',
  IDEMPOTENCY_KEY_REQUIRED: "Something went wrong. Please reload and try again.",
  IDEMPOTENCY_KEY_CONFLICT: "Something went wrong. Please reload and try again.",
  CODE_REQUIRED: "Enter the 6-digit code we emailed you.",
  CODE_INVALID: "That code isn't right.",
  CODE_EXPIRED: "That code has expired. Send a new one.",
  MFA_REQUIRED: "Enter the code from your authenticator app (or a backup code).",
  MFA_INVALID: "That authenticator or backup code isn't right.",
  RATE_LIMITED: "Too many attempts. Please try again later.",
  DELETION_ALREADY_REQUESTED: "A deletion request is already open.",
  ACCOUNT_NOT_ACTIVE: "This account can't start a new deletion request.",
  NO_OPEN_REQUEST: "There is no deletion request to cancel.",
  NOT_CANCELLABLE: "This request can no longer be cancelled.",
  USER_NOT_FOUND: "Account not found.",
  EMAIL_SEND_FAILED: "We couldn't send the email. Please try again in a moment.",
  INTERNAL_ERROR: "Something went wrong. Please try again.",
  generic: "Something went wrong. Please try again.",
};

export function errorText(code: unknown): string {
  return typeof code === "string" && code in ERROR_TEXT
    ? ERROR_TEXT[code]
    : ERROR_TEXT.generic;
}

/** What is deleted, in plain words, per `deletes` item from the API. */
export const DELETES_TEXT: Record<string, string> = {
  profile: "Your profile and contact details",
  login: "Your login, password and two-step verification",
  charters_and_photos: "Your charters are switched off, and their photos and videos are deleted",
  identity_documents: "Your identity documents and licences",
  bank_details: "Your bank details",
  notifications: "Your notifications and preferences",
  calendar_connection: "Your Google Calendar connection",
};

/** What is kept, per `retains` item from the API. */
export const RETAINS_TEXT: Record<string, string> = {
  payout_records: "Payout records",
  referral_earnings: "Referral earnings records",
  bookings_and_payments: "Booking and payment records",
  identity_documents: "Identity documents",
};

export const RETAIN_REASON_TEXT: Record<string, string> = {
  financial_records: "Kept without your personal details, because we are required to keep financial records.",
  legal_obligation: "Kept because the law requires it.",
};

/** Reasons the account can't be deleted yet, shown to the user. */
export const BLOCKER_TEXT: Record<string, string> = {
  ACTIVE_BOOKINGS_ON_CHARTERS: "You still have bookings on your charters that aren't finished.",
  EARNINGS_UNPAID: "You have completed trips whose earnings haven't been paid out yet.",
  REFUND_IN_PROGRESS: "A refund on one of your bookings is still being processed.",
  PAYOUT_OPEN: "A payout to you is still being processed.",
  REFERRAL_EARNING_UNPAID: "You have referral earnings that haven't been paid out yet.",
  POST_TRIP_HOLD: "A recent trip is still within our dispute window.",
};

/** Blocker codes the user should see. Internal codes (policy) are hidden. */
export function visibleBlockers(codes: unknown): string[] {
  if (!Array.isArray(codes)) return [];
  return codes.filter(
    (c): c is string => typeof c === "string" && c in BLOCKER_TEXT
  );
}

/** A fresh Idempotency-Key. Reuse it for retries of the same attempt. */
export function newIdempotencyKey(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  const bytes = new Uint8Array(16);
  if (c && typeof c.getRandomValues === "function") c.getRandomValues(bytes);
  else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * The confirm button needs a 6-digit emailed code, the typed word, and, when
 * two-step verification is on, a code from the authenticator or a backup code.
 */
export function canSubmit(
  code: string,
  confirmation: string,
  mfaRequired = false,
  mfaCode = ""
): boolean {
  if (!/^\d{6}$/.test(code.trim())) return false;
  if (confirmation !== "DELETE") return false;
  if (mfaRequired && mfaCode.trim().length < 6) return false;
  return true;
}

/** "7 January 2027" in Malaysia time. */
export function formatLongDate(iso: string | Date): string {
  const d = typeof iso === "string" ? new Date(iso) : iso;
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-MY", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Asia/Kuala_Lumpur",
  });
}
