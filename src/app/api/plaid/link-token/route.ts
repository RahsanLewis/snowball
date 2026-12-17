import { CountryCode, CreditAccountSubtype, Products, type LinkTokenCreateRequest } from "plaid";
import { assertSameOrigin, failure, json, readBody } from "@/lib/http";
import { plaid } from "@/lib/plaid";
import { appUrl, requireUser } from "@/lib/auth";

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

// Opens Link for a new bank, asking for everything Snowball uses at once. Snowball never asks a
// connected bank for more access; a bank that needs it is disconnected and connected again.
export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await requireUser();
    // The body isn't used, but reading it keeps the JSON-only rule every account route follows.
    await readBody(request);
    const options: LinkTokenCreateRequest = {
      // The Supabase user id: stable and contains no personal details.
      user: { client_user_id: user.id },
      client_name: "Snowball",
      country_codes: [CountryCode.Us],
      language: "en",
      // OAuth banks return here; the URI must also be allowed in the Plaid Dashboard.
      redirect_uri: appUrl("/oauth"),
      products: [Products.Liabilities],
      account_filters: { credit: { account_subtypes: [CreditAccountSubtype.CreditCard] } },
      // Optional, not required-if-supported: Plaid supports Statements only for depository accounts,
      // so for a credit-card-only link a bank that offers them (Chase) fails extraction, and a
      // required product would fail the whole connection.
      optional_products: [Products.Statements],
      statements: statementRange(),
      // Consent only: Plaid bills Transactions when Snowball first uses it.
      additional_consented_products: [Products.Transactions],
      transactions: { days_requested: TRANSACTION_DAYS },
    };
    const { data } = await plaid().linkTokenCreate(options);
    return json({ linkToken: data.link_token });
  } catch (error) { return failure(error); }
}
