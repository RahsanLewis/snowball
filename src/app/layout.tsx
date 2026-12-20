import type { Metadata } from "next";
import { Figtree, Fraunces } from "next/font/google";
import Link from "next/link";
import { AppHeader } from "@/components/app-header";
import { ConnectionsProvider, StatusLine } from "@/components/connections-provider";
import { currentUser } from "@/lib/auth";
import "./globals.css";

// Figtree for text and Fraunces for headings and large amounts, downloaded at build time and served from this site.
const sans = Figtree({ subsets: ["latin"], variable: "--font-sans" });
const display = Fraunces({ subsets: ["latin"], variable: "--font-display" });

export const metadata: Metadata = {
  title: "Snowball · Your debt, in focus",
  description: "Connect your credit cards and take the first step toward paying down debt.",
};

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const signedIn = !!await currentUser();
  return <html lang="en" className={`${sans.variable} ${display.variable}`}><body className={signedIn ? "signed-in" : "signed-out"}>
    <ConnectionsProvider enabled={signedIn}>
      <AppHeader signedIn={signedIn} />
      <div className="content">
        <main className="page"><StatusLine />{children}</main>
        <footer className="footer"><Link href="/about">About Snowball</Link></footer>
      </div>
    </ConnectionsProvider>
  </body></html>;
}
