import { Prisma } from "@prisma/client";
import type { CaptainDeletionPolicy } from "./policy";

/**
 * Anonymize one captain or crew account (design section 6.2).
 *
 * Runs inside ONE database transaction supplied by the caller. The `User` row
 * is KEPT (anonymized in place) while charters, payouts, referral earnings or
 * crew assignments still need it. It is hard-deleted only when nothing depends
 * on it.
 *
 * `Payout` and `ReferralEarning` rows are financial records and are NEVER
 * modified or deleted here. Every step is safe to run twice. A policy value of
 * null for an optional category means "do not touch", never a default deletion.
 */

type Tx = Prisma.TransactionClient;

export const TOMBSTONE_DOMAIN = "deleted.invalid";

export function tombstoneEmail(userId: string): string {
  return `deleted-${userId}@${TOMBSTONE_DOMAIN}`;
}

export function isTombstoneEmail(email: string): boolean {
  return email.trim().toLowerCase().endsWith(`@${TOMBSTONE_DOMAIN}`);
}

export interface PurgeSnapshot {
  userId: string;
  image: string | null;
}

export interface AnonymizeResult {
  outcome: "ANONYMIZED" | "HARD_DELETED";
  /** Blob URLs found in rows we removed or cleared (deleted after the commit). */
  blobUrls: string[];
  /** Rows touched per step. Counts only, never personal data. */
  counts: Record<string, number>;
}

const isBlobUrl = (u: unknown): u is string =>
  typeof u === "string" && u.includes("blob.vercel-storage.com");

/** URLs inside a verification document value (one object or a list of them). */
export function urlsIn(value: unknown): string[] {
  if (!value) return [];
  if (Array.isArray(value)) return value.flatMap(urlsIn);
  if (typeof value === "object") {
    const v = value as Record<string, unknown>;
    return isBlobUrl(v.url) ? [v.url] : [];
  }
  return [];
}

export async function anonymizeCaptainUser(
  tx: Tx,
  snap: PurgeSnapshot,
  policy: CaptainDeletionPolicy,
  now: Date
): Promise<AnonymizeResult> {
  const { userId } = snap;
  const cat = policy.categories;
  const counts: Record<string, number> = {};
  const blobUrls: string[] = [];
  const bump = (k: string, n: number) => {
    counts[k] = (counts[k] ?? 0) + n;
  };
  const addUrl = (u: unknown) => {
    if (isBlobUrl(u)) blobUrls.push(u);
  };

  const profile = await tx.captainProfile.findUnique({
    where: { userId },
    select: { id: true, avatarUrl: true },
  });
  const charterWhere = {
    OR: [{ ownerId: userId }, ...(profile ? [{ captainId: profile.id }] : [])],
  };

  // ---- Charter media and videos -------------------------------------------
  if (cat.charterMedia === "DELETE") {
    const mediaWhere = {
      OR: [
        { ownerId: userId },
        ...(profile ? [{ captainId: profile.id }] : []),
        { charter: charterWhere },
      ],
    };
    const media = await tx.charterMedia.findMany({
      where: mediaWhere,
      select: { url: true },
    });
    media.forEach((m) => addUrl(m.url));
    bump("charterMedia", (await tx.charterMedia.deleteMany({ where: mediaWhere })).count);

    const videoWhere = {
      OR: [
        { ownerId: userId },
        ...(profile ? [{ captainId: profile.id }] : []),
        { charter: charterWhere },
      ],
    };
    const videos = await tx.captainVideo.findMany({
      where: videoWhere,
      select: { originalUrl: true, thumbnailUrl: true, ready720pUrl: true },
    });
    videos.forEach((v) => {
      addUrl(v.originalUrl);
      addUrl(v.thumbnailUrl);
      addUrl(v.ready720pUrl);
    });
    // CharterVideo links cascade with the video.
    bump("captainVideos", (await tx.captainVideo.deleteMany({ where: videoWhere })).count);
  }

  // ---- Drafts: notes first, then the drafts (R13.3 ordering) --------------
  const notesOnDrafts = await tx.draftNote.deleteMany({
    where: { OR: [{ draft: { userId } }, { authorId: userId }] },
  });
  bump("draftNotes", notesOnDrafts.count);
  bump("drafts", (await tx.charterDraft.deleteMany({ where: { userId } })).count);

  // ---- Identity documents and bank details --------------------------------
  const verification = await tx.captainVerification.findUnique({
    where: { userId },
    select: {
      idFront: true,
      idBack: true,
      captainLicense: true,
      boatRegistration: true,
      fishingLicense: true,
      additional: true,
      bankStatement: true,
    },
  });
  if (verification) {
    const data: Prisma.CaptainVerificationUpdateInput = {};
    const JsonNull = Prisma.DbNull;
    if (cat.identityDocuments === "DELETE") {
      [
        verification.idFront,
        verification.idBack,
        verification.captainLicense,
        verification.boatRegistration,
        verification.fishingLicense,
        verification.additional,
      ].forEach((v) => urlsIn(v).forEach(addUrl));
      Object.assign(data, {
        idFront: JsonNull,
        idBack: JsonNull,
        captainLicense: JsonNull,
        boatRegistration: JsonNull,
        fishingLicense: JsonNull,
        additional: [],
      });
    }
    if (cat.bankDetails === "DELETE") {
      urlsIn(verification.bankStatement).forEach(addUrl);
      Object.assign(data, {
        bankAccountHolder: null,
        bankAccountNumber: null,
        bankBranch: null,
        bankName: null,
        bankSwiftCode: null,
        bankStatement: JsonNull,
      });
    }
    if (Object.keys(data).length > 0) {
      await tx.captainVerification.update({ where: { userId }, data });
      bump("verification", 1);
    }
  }

  // ---- Profile and charters (kept: bookings and payouts reference them) ---
  if (profile) {
    addUrl(profile.avatarUrl);
    await tx.captainProfile.update({
      where: { id: profile.id },
      data: {
        firstName: "Deleted",
        lastName: "captain",
        displayName: "Deleted captain",
        phone: "",
        bio: "",
        backupPhone: null,
        avatarUrl: null,
      },
    });
    bump("captainProfile", 1);
  }
  bump(
    "charters",
    (
      await tx.charter.updateMany({
        where: charterWhere,
        data: { isActive: false, backupPhone: null },
      })
    ).count
  );

  // ---- Crew: only the person's own profile --------------------------------
  const ownCrew = await tx.crewMember.findMany({
    where: { userId },
    select: { id: true, avatarUrl: true },
  });
  for (const c of ownCrew) addUrl(c.avatarUrl);
  bump(
    "crewProfiles",
    (
      await tx.crewMember.updateMany({
        where: { userId },
        data: {
          firstName: "Deleted",
          lastName: "crew",
          displayName: "Deleted crew",
          email: null,
          phone: "",
          avatarUrl: null,
          bio: null,
          emergencyName: null,
          emergencyPhone: null,
          emergencyRelation: null,
          internalNotes: null,
          isActive: false,
        },
      })
    ).count
  );

  // ---- Referrals: switch the code off, remove the invitee's own details ----
  await tx.referralCode.updateMany({
    where: { ownerId: userId },
    data: { isActive: false },
  });
  await tx.referral.updateMany({
    where: { inviteeId: userId },
    data: { inviteeEmail: null, sourceIp: null, sourceUserAgent: null },
  });

  // ---- Login, sessions, calendar, small per-user tables --------------------
  bump("accounts", (await tx.account.deleteMany({ where: { userId } })).count);
  bump("sessions", (await tx.session.deleteMany({ where: { userId } })).count);
  await tx.googleCalendarSettings.deleteMany({ where: { userId } });
  await tx.passwordHistory.deleteMany({ where: { userId } });
  bump("notifications", (await tx.notification.deleteMany({ where: { userId } })).count);
  await tx.notificationPreferences.deleteMany({ where: { userId } });
  await tx.messageDismissal.deleteMany({ where: { userId } });
  await tx.accountDeletionCode.deleteMany({ where: { userId } });

  // ---- Audit log: keep the event, drop the snapshots ----------------------
  if (cat.auditLogSnapshots === "REDACT") {
    const JsonDbNull = Prisma.DbNull;
    bump(
      "auditLogs",
      (
        await tx.auditLog.updateMany({
          where: { OR: [{ actorUserId: userId }, { entityId: userId }] },
          data: {
            before: JsonDbNull,
            after: JsonDbNull,
            changed: JsonDbNull,
            ip: null,
            userAgent: null,
          },
        })
      ).count
    );
  }

  addUrl(snap.image);

  // ---- Does anything still need the User row? ------------------------------
  const [charters, payouts, earnings, assignments] = await Promise.all([
    tx.charter.count({ where: charterWhere }),
    tx.payout.count({ where: { ownerId: userId } }),
    tx.referralEarning.count({ where: { earnerId: userId } }),
    tx.charterCrew.count({ where: { crew: { userId } } }),
  ]);

  if (charters + payouts + earnings + assignments === 0) {
    // Nothing depends on this account: remove it completely.
    await tx.crewMember.deleteMany({ where: { userId } });
    if (profile) {
      await tx.charterCaptain.deleteMany({ where: { captainId: profile.id } });
      await tx.captainProfile.delete({ where: { id: profile.id } });
    }
    await tx.captainVerification.deleteMany({ where: { userId } });
    // ReferralCode and Referral rows cascade with the user.
    await tx.user.delete({ where: { id: userId } });
    return { outcome: "HARD_DELETED", blobUrls, counts };
  }

  // ---- Tombstone the User row ---------------------------------------------
  await tx.user.update({
    where: { id: userId },
    data: {
      email: tombstoneEmail(userId),
      name: null,
      firstName: null,
      lastName: null,
      phone: null,
      image: null,
      passwordHash: null,
      emailVerified: null,
      emailVerificationToken: null,
      emailVerificationExpires: null,
      resetPasswordToken: null,
      resetPasswordExpires: null,
      otpCode: null,
      otpExpires: null,
      otpPurpose: null,
      otpAttempts: 0,
      lastOtpSentAt: null,
      lockedUntil: null,
      loginAttempts: 0,
      forcePasswordReset: false,
      passwordMfaEnabled: false,
      passwordMfaMethod: null,
      passwordMfaSecret: null,
      passwordMfaVerifiedAt: null,
      passwordMfaBackupCodes: [],
      googleCalendarTestUser: false,
      accountStatus: "DELETED",
      deletedAt: now,
      deletionScheduledFor: null,
      sessionVersion: { increment: 1 },
    },
  });
  return { outcome: "ANONYMIZED", blobUrls, counts };
}
