import { requireUser } from "@/lib/auth";
import { failure, json } from "@/lib/http";
import { paceFor } from "@/lib/pace-check";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The signed-in person's pace: each month's check since their plan was saved, the next check, and
// the milestones they've reached.
export async function GET() {
  try { return json((await paceFor((await requireUser()).id, new Date())).view); }
  catch (error) { return failure(error); }
}
