import { appUrl } from "@/lib/auth";
import { unsubscribeByToken } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The unsubscribe link in every pace email. The token in the link is the only proof needed, so it
// works signed out and from any device; all it can do is turn pace emails off. GET is for a person
// following the link; POST is the one-click unsubscribe mail apps send (RFC 8058).
async function unsubscribe(request: Request): Promise<boolean> {
  const token = new URL(request.url).searchParams.get("token");
  if (!token || token.length > 128) return false;
  try { return await unsubscribeByToken(token); } catch { return false; }
}

const page = (title: string, message: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${title} · Snowball</title></head><body style="max-width:32rem;margin:4rem auto;padding:0 1.25rem;font-family:system-ui,sans-serif;line-height:1.5"><h1 style="font-size:1.4rem">${title}</h1><p>${message}</p><p><a href="${appUrl("/account")}">Open your account</a></p></body></html>`;

export async function GET(request: Request) {
  const done = await unsubscribe(request);
  return new Response(done ? page("Pace emails are off", "Snowball won’t email you about your payoff plan. You can turn the emails back on from your account.")
    : page("This link didn’t work", "It may be incomplete or out of date. You can turn pace emails off from your account."),
  { status: done ? 200 : 404, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}

export async function POST(request: Request) {
  return new Response(null, { status: await unsubscribe(request) ? 200 : 404, headers: { "cache-control": "no-store" } });
}
