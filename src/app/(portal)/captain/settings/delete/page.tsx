import DeleteAccountFlow from "@/components/captain/DeleteAccountFlow";
import authOptions from "@/lib/auth";
import { getServerSession } from "next-auth";
import Link from "next/link";
import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

/**
 * Account deletion for the signed-in user. It always acts on the real session
 * user: an admin viewing a captain (adminUserId) cannot delete that captain
 * from here, so the query parameter is deliberately not read.
 */
export default async function DeleteAccountPage() {
  const session = await getServerSession(authOptions);
  if (!session?.user) redirect("/auth?mode=signin");

  return (
    <div className="px-6 py-8 space-y-6 max-w-3xl">
      <div>
        <Link
          href="/captain/settings"
          className="text-sm text-muted-foreground hover:underline"
        >
          ← Back to settings
        </Link>
        <h1 className="mt-2 text-3xl font-bold tracking-tight">
          Delete account
        </h1>
        <p className="mt-2 text-muted-foreground">
          Permanently delete your Fishon captain account and personal data.
        </p>
      </div>
      <DeleteAccountFlow />
    </div>
  );
}
