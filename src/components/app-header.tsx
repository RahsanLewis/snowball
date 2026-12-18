"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const links = [{ href: "/", label: "Cards" }, { href: "/plan", label: "Plan" }];

export function AppHeader({ signedIn }: { signedIn: boolean }) {
  const pathname = usePathname();
  const under = (path: string) => pathname === path || pathname.startsWith(`${path}/`);
  // Cards live on the home page; a single card's page is under /cards.
  const current = (href: string) => href === "/" ? pathname === "/" || under("/cards") : under(href);
  return <header className="topbar">
    <div className="topbar-inner">
      <Link className="brand" href="/">snowball</Link>
      {signedIn && <nav className="segments" aria-label="Main">{links.map(({ href, label }) =>
        <Link key={href} href={href} aria-current={current(href) ? "page" : undefined}>{label}</Link>)}
      </nav>}
      <div className="topbar-end">
        {signedIn
          ? <Link className="account-link" href="/account" aria-label="Account" aria-current={under("/account") ? "page" : undefined}>
            <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <circle cx="12" cy="12" r="10" /><circle cx="12" cy="9.75" r="3.25" /><path d="M5.5 19.25c1.1-2.7 3.6-4 6.5-4s5.4 1.3 6.5 4" />
            </svg>
          </Link>
          : !under("/sign-in") && <Link className="link-text" href="/sign-in">Sign in</Link>}
      </div>
    </div>
  </header>;
}
