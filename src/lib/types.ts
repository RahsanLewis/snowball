export type Card = {
  id: string;
  name: string;
  mask: string | null;
  balance: number | null;
  creditLimit: number | null;
  currency: string | null;
  minimumPayment: number | null;
  dueDate: string | null;
  // balance: the part of the card's balance this APR applies to, when the institution reports it.
  aprs: { percentage: number; type: string; balance?: number | null }[];
  // An APR Snowball worked out from recent interest charges; absent until transactions are read.
  derivedApr?: DerivedApr | null;
};

// cycleEnds: the billing cycles it came from, newest first. matchesPlaid is null when the
// institution reports no APR to compare with.
export type DerivedApr = { percentage: number; cycleEnds: string[]; matchesPlaid: boolean | null };

export type Connection = {
  id: string;
  institution: string;
  cards: Card[];
  fetchedAt: string | null;
  error: string | null;
  // Plaid products allowed for this connection, such as "liabilities", "transactions", "statements".
  access: string[];
  // Plaid products the institution offers for this connection, whether allowed or not.
  offered: string[];
};

// One statement Plaid has for a card's account. The PDF itself is fetched on demand.
export type StatementSummary = { id: string; year: number; month: number; datePosted: string | null };

// `notice` carries a warning that should replace the usual success message.
export type DashboardData = { connections: Connection[]; notice?: string };

export type PlanPayment = {
  connectionId: string;
  cardId: string;
  name: string;
  mask: string | null;
  institution: string;
  // The card's highest APR with a balance; rates lists each rate balance it was modelled with.
  apr: number;
  rates: { type: string; apr: number; balanceCents: number }[];
  paymentCents: number;
};
export type PayoffPlan = {
  version: 3;
  years: number;
  months: number;
  startMonth: string;
  targetMonth: string;
  estimatedPayoffMonth: string;
  monthlyBudgetCents: number;
  interestCents: number;
  totalPaidCents: number;
  method: "avalanche";
  initialPayments: PlanPayment[];
  sourceFingerprint: string;
};
