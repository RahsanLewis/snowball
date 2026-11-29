import { CountryCode, CreditAccountSubtype, Products, type LinkTokenCreateRequest } from "plaid";
import { assertSameOrigin, failure, json, readBody, RequestError } from "@/lib/http";
import { plaid } from "@/lib/plaid";
import { appUrl, requireUser } from "@/lib/auth";
import { accessTokenFor } from "@/lib/store";

export const runtime = "nodejs";

// Months of statements requested when a person allows statement access. Plaid bills by
// statements in the range; the newest statement holds the current interest table.
const STATEMENT_MONTHS = 3;
const ACCESS_KINDS = ["transactions", "statements"] as const;
type AccessKind = (typeof ACCESS_KINDS)[number];

const day = (date: Date) => date.toISOString().slice(0, 10);

// Body {} opens Link for a new bank. Body { connectionId, access } reopens Link in update mode
// for one of the person's own connections, to allow transactions or statements.
export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await requireUser();
    const body = await readBody(request);
    const updating = "connectionId" in body || "access" in body;
    if (updating && (typeof body.connectionId !== "string" || !ACCESS_KINDS.includes(body.access as AccessKind))) {
      throw new RequestError("Choose a connection and the access to allow.");
    }
    const options: LinkTokenCreateRequest = {
      // The Supabase user id: stable and contains no personal details.
      user: { client_user_id: user.id },
      client_name: "Snowball",
      country_codes: [CountryCode.Us],
      language: "en",
      // OAuth banks return here; the URI must also be allowed in the Plaid Dashboard.
      redirect_uri: appUrl("/oauth"),
    };
    if (!updating) {
      options.products = [Products.Liabilities];
      options.account_filters = { credit: { account_subtypes: [CreditAccountSubtype.CreditCard] } };
      // Consent only: Plaid bills Transactions when Snowball first uses it.
      options.additional_consented_products = [Products.Transactions];
    } else {
      const accessToken = await accessTokenFor(user.id, body.connectionId as string);
      if (accessToken === null) throw new RequestError("Connection not found.", 404);
      options.access_token = accessToken;
      if (body.access === "transactions") options.additional_consented_products = [Products.Transactions];
      else {
        // Plaid adds Statements only through update mode, as a product with a date range.
        const today = new Date();
        const start = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - STATEMENT_MONTHS, today.getUTCDate()));
        options.products = [Products.Statements];
        options.statements = { start_date: day(start), end_date: day(today) };
      }
    }
    const { data } = await plaid().linkTokenCreate(options);
    return json({ linkToken: data.link_token });
  } catch (error) { return failure(error); }
}
