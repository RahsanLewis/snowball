"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

const icon = (shapes: ReactNode) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{shapes}</svg>;

const links = [
  { href: "/", label: "Cards", icon: icon(<><rect x="2.75" y="5.25" width="18.5" height="13.5" rx="2.5" /><path d="M2.75 10h18.5M6.5 15h3.5" /></>) },
  { href: "/plan", label: "Plan", icon: icon(<><path d="M3.5 4v14.5a1.5 1.5 0 0 0 1.5 1.5h15.5" /><path d="M7.5 8.5l4 4 3-2.5 5 5.5" /></>) },
  { href: "/account", label: "Account", icon: icon(<><circle cx="12" cy="12" r="9.25" /><circle cx="12" cy="9.75" r="3.25" /><path d="M5.75 18.75c1.1-2.5 3.5-3.75 6.25-3.75s5.15 1.25 6.25 3.75" /></>) },
];

// The logo: a snowball rolling down a slope.
function Brand() {
  return <Link className="brand" href="/">
    <svg className="brand-mark" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="9" /><circle cx="18.5" cy="13.5" r="6.5" /><path d="M5.2 20.4a1.3 1.3 0 0 1 1.7-.7l20 8.2a1.3 1.3 0 0 1-1 2.4l-20-8.2a1.3 1.3 0 0 1-.7-1.7z" /></svg>
    snowball
  </Link>;
}

// Signed in: the logo and the three destinations, laid out by CSS as a sidebar on wide screens and
// as a top bar with a bottom tab bar on narrow ones. Signed out: the logo and a sign-in link.
export function AppHeader({ signedIn }: { signedIn: boolean }) {
  const pathname = usePathname();
  const under = (path: string) => pathname === path || pathname.startsWith(`${path}/`);
  // Cards live on the home page; a single card's page is under /cards.
  const current = (href: string) => href === "/" ? pathname === "/" || under("/cards") : under(href);
  return <header className="nav">
    <Brand />
    {signedIn
      ? <nav className="nav-links" aria-label="Main">{links.map(({ href, label, icon }) =>
        <Link key={href} href={href} className={href === "/account" ? "nav-account" : undefined} aria-current={current(href) ? "page" : undefined}>{icon}{label}</Link>)}
      </nav>
      : !under("/sign-in") && <Link className="link-text" href="/sign-in">Sign in</Link>}
  </header>;
}
