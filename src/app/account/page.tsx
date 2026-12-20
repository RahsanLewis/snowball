import Link from "next/link";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { currentUser, requireUser } from "@/lib/auth";
import { paceEmailsEnabled, setPaceEmailsEnabled } from "@/lib/store";
import { signOut } from "../(auth)/actions";

// Turns pace emails on or off for the signed-in person.
async function setPaceEmails(formData: FormData) {
  "use server";
  const user = await requireUser();
  await setPaceEmailsEnabled(user.id, formData.get("enabled") === "true");
  revalidatePath("/account");
}

const providerNames: Record<string, string> = { email: "Email and password", google: "Google" };

export default async function AccountPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await currentUser();
  if (!user) redirect("/sign-in?next=/account");
  const passwordUpdated = (await searchParams).password === "updated";
  // Settings are extra: if they can't be read, the rest of the page still shows.
  const paceEmails = await paceEmailsEnabled(user.id).catch(() => null);
  const methods = user.providers.map((provider) => providerNames[provider] ?? provider).join(", ") || "—";
  return <section className="narrow">
    <h1 className="page-title">Account</h1>
    {passwordUpdated && <p className="notice" role="status">Your password was updated.</p>}
    <dl className="details group">
      <div><dt>Email</dt><dd>{user.email ?? "—"}</dd></div>
      <div><dt>Sign-in method</dt><dd>{methods}</dd></div>
    </dl>
    {paceEmails !== null && <form action={setPaceEmails} className="setting group">
      <input type="hidden" name="enabled" value={String(!paceEmails)} />
      <div>
        <p className="setting-title" id="pace-emails-title">Pace emails <span className="muted">· {paceEmails ? "On" : "Off"}</span></p>
        <p className="muted" id="pace-emails-detail">An email when you fall behind your payoff plan, and when you reach a milestone. They never include amounts or card names.</p>
      </div>
      <button className="secondary" aria-describedby="pace-emails-title pace-emails-detail">{paceEmails ? "Turn off" : "Turn on"}</button>
    </form>}
    <ul className="rows group">
      {user.providers.includes("email") && <li><Link className="row compact" href="/reset-password"><span className="row-main">Change password</span><span className="chev" aria-hidden="true">›</span></Link></li>}
      <li><Link className="row compact" href="/about"><span className="row-main">About Snowball</span><span className="chev" aria-hidden="true">›</span></Link></li>
    </ul>
    <form action={signOut}><button className="row-button danger-text">Sign out</button></form>
  </section>;
}
