import "server-only";
import { Configuration, PlaidApi, PlaidEnvironments } from "plaid";
import type { Card, StatementSummary } from "./types";
import type { CardTransaction } from "./derived-apr";

export function plaid() {
  const clientId = process.env.PLAID_CLIENT_ID;
  const secret = process.env.PLAID_SECRET;
  if (!clientId || !secret) throw new Error("PLAID_NOT_CONFIGURED");
  return new PlaidApi(new Configuration({
    basePath: PlaidEnvironments.production,
    baseOptions: { timeout: 20000, headers: { "PLAID-CLIENT-ID": clientId, "PLAID-SECRET": secret } },
  }));
}

const sortedSet = (values: string[]) => [...new Set(values)].sort();

// What the person has allowed Snowball to read from this connection (products Plaid has added
// plus products consented to for later use), and what its institution offers at all.
export async function fetchAccess(accessToken: string): Promise<{ allowed: string[]; offered: string[] }> {
  const { data } = await plaid().itemGet({ access_token: accessToken });
  const allowed = sortedSet([...(data.item.products ?? []), ...(data.item.consented_products ?? [])]);
  return { allowed, offered: sortedSet([...allowed, ...(data.item.available_products ?? [])]) };
}

// Statements Plaid has for one account of the connection, newest first.
export async function listStatements(accessToken: string, accountId: string): Promise<StatementSummary[]> {
  const { data } = await plaid().statementsList({ access_token: accessToken });
  return (data.accounts.find((account) => account.account_id === accountId)?.statements ?? [])
    .map((statement) => ({ id: statement.statement_id, year: statement.year, month: statement.month, datePosted: statement.date_posted ?? null }))
    .sort((a, b) => b.year - a.year || b.month - a.month);
}

// One statement's PDF, exactly as the institution provided it. Callers stream it; it is never saved.
export async function downloadStatement(accessToken: string, statementId: string): Promise<Buffer> {
  const { data } = await plaid().statementsDownload({ access_token: accessToken, statement_id: statementId }, { responseType: "arraybuffer" });
  return Buffer.from(data as unknown as ArrayBuffer);
}

// Fetches a connection's current credit cards from Plaid. Callers decide where to save them.
export async function fetchCards(accessToken: string): Promise<{ cards: Card[]; fetchedAt: string }> {
  const { data } = await plaid().liabilitiesGet({ access_token: accessToken });
  const liabilities = new Map((data.liabilities.credit ?? []).map((item) => [item.account_id, item]));
  const cards = data.accounts.filter((account) => account.type === "credit" && account.subtype === "credit card").map((account) => {
    const liability = liabilities.get(account.account_id);
    return {
      id: account.account_id,
      name: account.name,
      mask: account.mask,
      balance: account.balances.current,
      creditLimit: account.balances.limit ?? null,
      currency: account.balances.iso_currency_code ?? account.balances.unofficial_currency_code ?? null,
      minimumPayment: liability?.minimum_payment_amount ?? null,
      dueDate: liability?.next_payment_due_date ?? null,
      aprs: (liability?.aprs ?? []).map((apr) => ({ percentage: apr.apr_percentage, type: apr.apr_type, balance: apr.balance_subject_to_apr ?? null })),
      statement: {
        closedOn: liability?.last_statement_issue_date ?? null, balance: liability?.last_statement_balance ?? null,
        dueOn: liability?.next_payment_due_date ?? null, paidSince: null, interestCharged: null,
      },
    };
  });
  return { cards, fetchedAt: new Date().toISOString() };
}

// Posted and pending transactions for the given card accounts between two dates (inclusive),
// for working out derived APRs. Callers use them in memory only; they are never saved.
export async function fetchTransactions(accessToken: string, accountIds: string[], from: string, to: string): Promise<CardTransaction[]> {
  const transactions: CardTransaction[] = [];
  for (let total = Infinity; transactions.length < total;) {
    const { data } = await plaid().transactionsGet({
      access_token: accessToken, start_date: from, end_date: to,
      options: { account_ids: accountIds, count: 500, offset: transactions.length, include_personal_finance_category: true },
    });
    total = data.total_transactions;
    if (!data.transactions.length) break;
    transactions.push(...data.transactions.map((transaction) => ({
      accountId: transaction.account_id, date: transaction.date, amount: transaction.amount, pending: transaction.pending,
      category: transaction.personal_finance_category?.detailed ?? null, name: transaction.name,
    })));
  }
  return transactions;
}
