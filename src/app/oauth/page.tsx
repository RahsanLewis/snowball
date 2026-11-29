import { redirect } from "next/navigation";
import { currentUser } from "@/lib/auth";
import { OAuthReturn } from "@/components/oauth-return";

// OAuth banks send the browser back here; ConnectionsProvider reopens Link to finish connecting.
export default async function OAuthPage() {
  if (!await currentUser()) redirect("/sign-in");
  return <section>
    <h1 className="page-title">Connecting your bank</h1>
    <OAuthReturn />
  </section>;
}
