import Link from "next/link";
import { redirect } from "next/navigation";
import { currentUser } from "@/lib/auth";
import { signOut } from "../(auth)/actions";

const providerNames: Record<string, string> = { email: "Email and password", google: "Google" };

export default async function AccountPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await currentUser();
  if (!user) redirect("/sign-in?next=/account");
  const passwordUpdated = (await searchParams).password === "updated";
  const methods = user.providers.map((provider) => providerNames[provider] ?? provider).join(", ") || "—";
  return <section className="narrow">
    <h1 className="page-title">Account</h1>
    {passwordUpdated && <p className="notice" role="status">Your password was updated.</p>}
    <dl className="details group">
      <div><dt>Email</dt><dd>{user.email ?? "—"}</dd></div>
      <div><dt>Sign-in method</dt><dd>{methods}</dd></div>
    </dl>
    <ul className="rows group">
      {user.providers.includes("email") && <li><Link className="row compact" href="/reset-password"><span className="row-main">Change password</span><span className="chev" aria-hidden="true">›</span></Link></li>}
      <li><Link className="row compact" href="/about"><span className="row-main">About Snowball</span><span className="chev" aria-hidden="true">›</span></Link></li>
    </ul>
    <form action={signOut}><button className="row-button danger-text">Sign out</button></form>
  </section>;
}
