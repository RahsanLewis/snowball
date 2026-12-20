import { timingSafeEqual } from "node:crypto";
import { sendEmail } from "@/lib/email";
import { json } from "@/lib/http";
import { runPaceChecks } from "@/lib/pace-check";
import { refreshConnections } from "@/lib/refresh-connections";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Compared in constant time, so the response time doesn't leak how much of a guess was right.
function authorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  const given = request.headers.get("authorization");
  if (!secret || secret.length < 32 || !given) return false;
  const expected = Buffer.from(`Bearer ${secret}`);
  const actual = Buffer.from(given);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

// The scheduled pace check, for a scheduler to call once a day with "Authorization: Bearer
// CRON_SECRET". There is no signed-in user and no browser, so the secret is the only guard; without
// one configured (at least 32 characters) the route answers nobody. The response is counts only.
export async function POST(request: Request) {
  if (!authorized(request)) return json({ error: "Not found." }, 404);
  try { return json(await runPaceChecks(new Date(), { refresh: refreshConnections, send: sendEmail })); }
  catch { return json({ error: "The pace check couldn’t run." }, 500); }
}
