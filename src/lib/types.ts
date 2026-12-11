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
  // The card's latest statement; absent for cards fetched before statements were tracked.
  statement?: StatementFacts | null;
  // An APR Snowball worked out from recent interest charges; absent until transactions are read.
  derivedApr?: DerivedApr | null;
};

// The latest statement as the institution reports it (closing date, balance, due date), plus what
// its transactions show: payments and credits posted since it closed, and whether it charged
// interest. The last two are null without transaction access.
export type StatementFacts = {
  closedOn: string | null;
  balance: number | null;
  dueOn: string | null;
  paidSince: number | null;
  interestCharged: boolean | null;
};

// cycleEnds: the closing dates of the two back-to-back cycles that agreed, newer first.
// newerCycleDisagrees: the newest cycle gives a different APR, which isn't confirmed yet (absent
// in APRs saved before it existed). matchesPlaid is null when the institution reports no APR.
export type DerivedApr = { percentage: number; cycleEnds: string[]; newerCycleDisagrees?: boolean; matchesPlaid: boolean | null };

export type Connection = {
  id: string;
  institution: string;
  cards: Card[];
  fetchedAt: string | null;
  // When Snowball last tried to refresh this connection, successful or not. Null before the first attempt is recorded.
  refreshAttemptedAt: string | null;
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
