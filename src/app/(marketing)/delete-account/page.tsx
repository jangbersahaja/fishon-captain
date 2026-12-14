import type { Metadata } from "next";
import Link from "next/link";

/**
 * Public account-deletion page for captains and crew.
 *
 * Google Play requires a web page where a user can ask for deletion without
 * the app installed. It must be reachable signed out, name the app, make the
 * path obvious, and say what is deleted and what is kept. Keep the wording in
 * sync with the Privacy Policy and the market's /delete-account page. This
 * path is outside the proxy matcher, so it needs no sign-in.
 */
export const metadata: Metadata = {
  title: "Delete your Fishon captain account | Fishon",
  description:
    "How to delete your Fishon captain or crew account and what happens to your data.",
  robots: { index: true, follow: true },
};

const STEPS = [
  "Sign in to your Fishon captain account.",
  "Open Settings and choose Delete account.",
  "We email you a 6-digit code. If you use two-step verification, you also enter a code from your authenticator app.",
  "Enter the code, type DELETE, and confirm.",
];

const TIMELINE = [
  "Nothing is deleted straight away. Your account waits 30 days, and you can cancel any time before then by signing in.",
  "As soon as you confirm, your charters are switched off so no new bookings can be made. Bookings you already have are not cancelled and your guests are not affected.",
  "After 30 days we delete your account automatically, once any open bookings, payouts, refunds and earnings are settled. If something is still open we tell you by email and wait.",
  "We email you when the account has been deleted.",
];

const DELETED = [
  "Your profile, contact details and profile photo",
  "Your login, password and two-step verification",
  "Your charter listings are switched off, and their photos and videos are deleted",
  "Your identity documents and licences",
  "Your bank details",
  "Your notifications, preferences and Google Calendar connection",
];

const KEPT = [
  "Payout records and referral earnings, without your name, email or phone number, because we are required to keep financial records.",
  "Booking and payment records of your guests' trips, without your personal details.",
];

export default function DeleteCaptainAccountPage() {
  const marketBase = (
    process.env.NEXT_PUBLIC_SITE_URL || "https://www.fishon.my"
  ).replace(/\/$/, "");

  return (
    <div className="relative isolate">
      <section className="bg-gradient-to-br from-slate-900 via-slate-800 to-slate-900 text-white">
        <div className="mx-auto max-w-7xl px-4 py-20 sm:py-24">
          <h1 className="text-3xl sm:text-4xl font-bold tracking-tight mb-4">
            Delete your Fishon captain account
          </h1>
          <p className="text-slate-300 max-w-2xl text-sm sm:text-base leading-relaxed">
            This page explains how captains and crew can delete their Fishon
            account and what happens to their data.
          </p>
          <p className="mt-2 text-xs text-slate-400">
            Fishon is operated by Kartel Motion Ventures.
          </p>
        </div>
      </section>

      <div className="mx-auto max-w-3xl px-4 py-12 prose prose-slate space-y-10">
        <section id="how">
          <h2>How to delete your account</h2>
          <ol>
            {STEPS.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
          <p className="not-prose">
            <Link
              href="/auth?mode=signin&next=/captain/settings/delete"
              className="inline-block px-5 py-2.5 text-sm font-medium text-white bg-red-600 rounded-md hover:bg-red-700"
            >
              Sign in to delete your account
            </Link>
          </p>
        </section>

        <section id="what-happens">
          <h2>What happens next</h2>
          <ul>
            {TIMELINE.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        </section>

        <section id="data-deleted">
          <h2>Data we delete</h2>
          <ul>
            {DELETED.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        </section>

        <section id="data-kept">
          <h2>Data we keep, and why</h2>
          <ul>
            {KEPT.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
          <p>
            More detail is in our <Link href="/privacy">Privacy Policy</Link>.
          </p>
        </section>

        <section id="anglers">
          <h2>Booking trips as a guest?</h2>
          <p>
            If you also have an angler account on fishon.my, it is deleted
            separately.
          </p>
          <p className="not-prose">
            <a
              href={`${marketBase}/en/delete-account`}
              className="inline-block px-5 py-2.5 text-sm font-medium border rounded-md border-slate-300 text-slate-900 hover:bg-slate-50"
            >
              Delete an angler account
            </a>
          </p>
        </section>

        <section id="help">
          <h2>Need help?</h2>
          <p>
            Can&apos;t sign in? Email{" "}
            <a href="mailto:support@fishon.my">support@fishon.my</a> from the
            address on your account and we will help you.
          </p>
        </section>
      </div>
    </div>
  );
}
