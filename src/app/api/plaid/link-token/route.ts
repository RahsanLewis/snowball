import { CountryCode, CreditAccountSubtype, Products, type LinkTokenCreateRequest } from "plaid";
import { assertSameOrigin, failure, json, readBody, RequestError } from "@/lib/http";
import { fetchAccess, plaid } from "@/lib/plaid";
import { appUrl, requireUser } from "@/lib/auth";
import { missingAccess } from "@/lib/card-facts";
import { accessTokenFor } from "@/lib/store";

export const runtime = "nodejs";

// Months of statements requested. Plaid bills by statements in the range; the newest
// statement holds the current interest table.
const STATEMENT_MONTHS = 3;
// Days of transaction history Plaid fetches when transactions are first read: its maximum. It can't
// be raised later for that connection, and older billing cycles help confirm derived APRs.
const TRANSACTION_DAYS = 730;

function statementRange() {
  const today = new Date();
  const start = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - STATEMENT_MONTHS, today.getUTCDate()));
  return { start_date: start.toISOString().slice(0, 10), end_date: today.toISOString().slice(0, 10) };
}

// Body {} opens Link for a new bank, asking for everything at once. Body { connectionId }
// reopens Link in update mode for one of the person's own banks, asking only for what it
// offers but hasn't allowed yet.
export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await requireUser();
    const body = await readBody(request);
    const options: LinkTokenCreateRequest = {
      // The Supabase user id: stable and contains no personal details.
      user: { client_user_id: user.id },
      client_name: "Snowball",
      country_codes: [CountryCode.Us],
      language: "en",
      // OAuth banks return here; the URI must also be allowed in the Plaid Dashboard.
      redirect_uri: appUrl("/oauth"),
    };
    if (!("connectionId" in body)) {
      options.products = [Products.Liabilities];
      options.account_filters = { credit: { account_subtypes: [CreditAccountSubtype.CreditCard] } };
      // Optional, not required-if-supported: Plaid supports Statements only for depository accounts,
      // so for a credit-card-only link a bank that offers them (Chase) fails extraction, and a
      // required product would fail the whole connection. Update mode can still add them later.
      options.optional_products = [Products.Statements];
      options.statements = statementRange();
      // Consent only: Plaid bills Transactions when Snowball first uses it.
      options.additional_consented_products = [Products.Transactions];
      options.transactions = { days_requested: TRANSACTION_DAYS };
    } else {
      if (typeof body.connectionId !== "string") throw new RequestError("Choose a bank to update.");
      const accessToken = await accessTokenFor(user.id, body.connectionId);
      if (accessToken === null) throw new RequestError("Connection not found.", 404);
      // Ask Plaid now rather than trusting saved access, which may be out of date.
      const { allowed, offered } = await fetchAccess(accessToken);
      const missing = missingAccess({ access: allowed, offered });
      if (!missing.length) throw new RequestError("This bank already has all the access it offers.", 409);
      options.access_token = accessToken;
      // Plaid adds Statements after linking only as an update-mode product with a date range.
      if (missing.includes("statements")) { options.products = [Products.Statements]; options.statements = statementRange(); }
      if (missing.includes("transactions")) {
        options.additional_consented_products = [Products.Transactions];
        options.transactions = { days_requested: TRANSACTION_DAYS };
      }
    }
    const { data } = await plaid().linkTokenCreate(options);
    return json({ linkToken: data.link_token });
  } catch (error) { return failure(error); }
}
