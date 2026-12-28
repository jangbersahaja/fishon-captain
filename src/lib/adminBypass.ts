import { timingSafeEqual } from "node:crypto";
// Centralized admin bypass logic for all admin impersonation actions
// Usage: getEffectiveUserId({ session, query })

export function getEffectiveUserId({
  session,
  query,
}: {
  session: { user?: { id: string; role?: string } } | null;
  query?: { adminUserId?: string };
}): string | undefined {
  if (!session?.user) return undefined;
  const { id, role } = session.user;
  const adminUserId = query?.adminUserId;
  if (role === "ADMIN" && adminUserId) return adminUserId;
  return id;
}

// Example usage in API routes or pages:
// const userId = getEffectiveUserId({ session, query });

// For UI: use this to show "acting as" banners, warnings, etc.

// For password prompt, see below:
export async function verifyAdminBypassPassword(
  input: string
): Promise<boolean> {
  // Fail closed: with no ADMIN_BYPASS_PASSWORD configured, nobody can bypass.
  // There is deliberately no default value, because a default in the repo is a
  // password everyone can read.
  const required = process.env.ADMIN_BYPASS_PASSWORD;
  if (!required || typeof input !== "string" || input.length === 0) {
    return false;
  }
  const a = Buffer.from(input);
  const b = Buffer.from(required);
  // Constant-time compare (lengths must match first, or timingSafeEqual throws).
  return a.length === b.length && timingSafeEqual(a, b);
}

// Usage: await verifyAdminBypassPassword(passwordInput)
