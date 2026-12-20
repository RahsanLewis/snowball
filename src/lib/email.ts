import "server-only";
import nodemailer from "nodemailer";
import type { Milestone } from "@/lib/pace";

// Pace emails, sent through the SMTP server in .env.local. They carry no dollar amounts, card
// names, or bank names: email isn't private the way the signed-in app is.

export type Email = { subject: string; text: string };
export type OutgoingEmail = Email & { to: string; unsubscribeUrl: string };

const footer = (planUrl: string) => `Open your plan: ${planUrl}`;

export function behindEmail(planUrl: string): Email {
  return {
    subject: "You’ve fallen behind your payoff plan",
    text: `At the end of last month you owed more than your payoff plan had for it.\n\nSnowball can show you how far behind you are and a catch-up payment that gets you back to the month you planned.\n\n${footer(planUrl)}`,
  };
}

function milestoneLine(milestone: Milestone): string {
  if (milestone.kind === "card") return "You’ve paid off a card.";
  if (milestone.kind === "debt_free") return "You’re debt-free. Every card is paid off.";
  return `Your debt is down by ${{ 25: "a quarter", 50: "half", 75: "three quarters" }[milestone.paidOff]}.`;
}

// One email for everything reached in a month, biggest news first. Paying off two cards reads once.
export function milestoneEmail(reached: Milestone[], planUrl: string): Email {
  const rank = (milestone: Milestone) => milestone.kind === "debt_free" ? 0 : milestone.kind === "share" ? 100 - milestone.paidOff : 200;
  const sorted = [...reached].sort((a, b) => rank(a) - rank(b));
  const debtFree = sorted.some((milestone) => milestone.kind === "debt_free");
  const lines = debtFree ? [milestoneLine(sorted[0])] : [...new Set(sorted.map(milestoneLine))];
  return {
    subject: debtFree ? "You’re debt-free" : "You’ve reached a milestone on your payoff plan",
    text: `${lines.join("\n")}\n\n${footer(planUrl)}`,
  };
}

const settings = () => ({
  host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT ?? 587),
  user: process.env.SMTP_USER, password: process.env.SMTP_PASSWORD, from: process.env.EMAIL_FROM,
});

export function emailConfigured(): boolean {
  const { host, port, from } = settings();
  return !!host && !!from && Number.isInteger(port) && port > 0;
}

// Sends one email. Throws when SMTP isn't configured or the server refuses it; the error never
// carries the password. Port 465 uses TLS from the start; other ports must upgrade with STARTTLS.
export async function sendEmail({ to, subject, text, unsubscribeUrl }: OutgoingEmail) {
  if (!emailConfigured()) throw new Error("EMAIL_NOT_CONFIGURED");
  const { host, port, user, password, from } = settings();
  const transport = nodemailer.createTransport({
    host, port, secure: port === 465, requireTLS: port !== 465,
    auth: user ? { user, pass: password ?? "" } : undefined,
    connectionTimeout: 20_000, socketTimeout: 20_000,
  });
  try {
    await transport.sendMail({
      from, to, subject,
      text: `${text}\n\nTo stop these emails: ${unsubscribeUrl}`,
      headers: { "List-Unsubscribe": `<${unsubscribeUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
    });
  } catch { throw new Error("EMAIL_NOT_SENT"); }
  finally { transport.close(); }
}
