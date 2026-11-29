export type Card = {
  id: string;
  name: string;
  mask: string | null;
  balance: number | null;
  creditLimit: number | null;
  currency: string | null;
  minimumPayment: number | null;
  dueDate: string | null;
  aprs: { percentage: number; type: string }[];
};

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
  apr: number;
  paymentCents: number;
};
export type PayoffPlan = {
  version: 2;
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
