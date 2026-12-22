/**
 * Stable error codes for account deletion. The mobile app switches on `code`,
 * so never rename one. Same codes as the market app, plus the MFA ones.
 * See design.md section 8.1.
 */
export type DeletionErrorCode =
  | "UNAUTHENTICATED"
  | "ROLE_NOT_ELIGIBLE"
  | "CONFIRMATION_REQUIRED"
  | "IDEMPOTENCY_KEY_REQUIRED"
  | "IDEMPOTENCY_KEY_CONFLICT"
  | "CODE_REQUIRED"
  | "CODE_INVALID"
  | "CODE_EXPIRED"
  | "MFA_REQUIRED"
  | "MFA_INVALID"
  | "RATE_LIMITED"
  | "DELETION_ALREADY_REQUESTED"
  | "ACCOUNT_NOT_ACTIVE"
  | "ACCOUNT_PENDING_DELETION"
  | "NO_OPEN_REQUEST"
  | "NOT_CANCELLABLE"
  | "USER_NOT_FOUND"
  | "EMAIL_SEND_FAILED"
  | "INTERNAL_ERROR";

const STATUS: Record<DeletionErrorCode, number> = {
  UNAUTHENTICATED: 401,
  ROLE_NOT_ELIGIBLE: 403,
  CONFIRMATION_REQUIRED: 400,
  IDEMPOTENCY_KEY_REQUIRED: 400,
  IDEMPOTENCY_KEY_CONFLICT: 409,
  CODE_REQUIRED: 400,
  CODE_INVALID: 401,
  CODE_EXPIRED: 401,
  MFA_REQUIRED: 400,
  MFA_INVALID: 401,
  RATE_LIMITED: 429,
  DELETION_ALREADY_REQUESTED: 409,
  ACCOUNT_NOT_ACTIVE: 409,
  ACCOUNT_PENDING_DELETION: 403,
  NO_OPEN_REQUEST: 404,
  NOT_CANCELLABLE: 409,
  USER_NOT_FOUND: 404,
  EMAIL_SEND_FAILED: 500,
  INTERNAL_ERROR: 500,
};

const MESSAGE: Record<DeletionErrorCode, string> = {
  UNAUTHENTICATED: "Please sign in to continue.",
  ROLE_NOT_ELIGIBLE:
    "This account type can't be deleted here. Please contact support.",
  CONFIRMATION_REQUIRED: 'Type "DELETE" to confirm.',
  IDEMPOTENCY_KEY_REQUIRED: "An Idempotency-Key header is required.",
  IDEMPOTENCY_KEY_CONFLICT: "This Idempotency-Key was already used.",
  CODE_REQUIRED: "Enter the 6-digit code we emailed you.",
  CODE_INVALID: "That code isn't right.",
  CODE_EXPIRED: "That code has expired. Request a new one.",
  MFA_REQUIRED:
    "Enter the code from your authenticator app (or a backup code).",
  MFA_INVALID: "That authenticator or backup code isn't right.",
  RATE_LIMITED: "Too many attempts. Please try again later.",
  DELETION_ALREADY_REQUESTED: "A deletion request is already open.",
  ACCOUNT_NOT_ACTIVE: "This account can't start a new deletion request.",
  ACCOUNT_PENDING_DELETION:
    "This account is scheduled for deletion. Cancel the deletion to make this change.",
  NO_OPEN_REQUEST: "There is no deletion request to cancel.",
  NOT_CANCELLABLE: "This deletion request can no longer be cancelled.",
  USER_NOT_FOUND: "Account not found.",
  EMAIL_SEND_FAILED:
    "We couldn't send the email. Please try again in a moment.",
  INTERNAL_ERROR: "Something went wrong. Please try again.",
};

export class DeletionError extends Error {
  readonly code: DeletionErrorCode;
  readonly status: number;
  /** Extra non-sensitive data for the response body, e.g. the open request. */
  readonly details?: Record<string, unknown>;

  constructor(code: DeletionErrorCode, details?: Record<string, unknown>) {
    super(MESSAGE[code]);
    this.name = "DeletionError";
    this.code = code;
    this.status = STATUS[code];
    this.details = details;
  }

  toBody() {
    return { error: this.message, code: this.code, ...(this.details ?? {}) };
  }
}

export function isDeletionError(e: unknown): e is DeletionError {
  return e instanceof DeletionError;
}
