import { decrypt } from "@/lib/auth/mfa-encryption";
import { verifyBackupCode, verifyTOTPCode } from "@/lib/auth/mfa-totp";
import { prisma } from "@/lib/prisma";
import { DeletionError } from "./errors";

/**
 * Second factor for account deletion (R2.2).
 *
 * `verifyMFA` in the login flow consumes a backup code the moment it matches.
 * Here the check and the consumption are separate: the code is only used up
 * after the emailed code has also been accepted, so a typo in the email code
 * does not burn a backup code.
 */
export interface MfaCheck {
  /** true when the user has MFA enabled and a code was required */
  required: boolean;
  /** Backup codes to store once the whole request succeeded, or null. */
  remainingBackupCodes: string[] | null;
}

export async function checkDeletionMfa(
  userId: string,
  submitted: string | undefined | null
): Promise<MfaCheck> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      passwordMfaEnabled: true,
      passwordMfaMethod: true,
      passwordMfaSecret: true,
      passwordMfaBackupCodes: true,
    },
  });
  if (!user) throw new DeletionError("USER_NOT_FOUND");
  if (!user.passwordMfaEnabled) {
    return { required: false, remainingBackupCodes: null };
  }

  const code = String(submitted ?? "").trim();
  if (!code) throw new DeletionError("MFA_REQUIRED");

  if (
    /^\d{6}$/.test(code) &&
    user.passwordMfaMethod === "TOTP" &&
    user.passwordMfaSecret
  ) {
    let ok = false;
    try {
      ok = verifyTOTPCode(code, decrypt(user.passwordMfaSecret));
    } catch {
      ok = false;
    }
    if (ok) return { required: true, remainingBackupCodes: null };
  }

  if (user.passwordMfaBackupCodes?.length) {
    const result = verifyBackupCode(
      code,
      JSON.stringify(user.passwordMfaBackupCodes)
    );
    if (result.valid) {
      return {
        required: true,
        remainingBackupCodes: JSON.parse(result.remainingCodes) as string[],
      };
    }
  }

  throw new DeletionError("MFA_INVALID");
}

/** Use up the backup code a successful check reported. */
export async function consumeBackupCode(
  userId: string,
  check: MfaCheck
): Promise<void> {
  if (!check.remainingBackupCodes) return;
  await prisma.user.update({
    where: { id: userId },
    data: { passwordMfaBackupCodes: check.remainingBackupCodes },
  });
}
