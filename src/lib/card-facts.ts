import type { Card } from "./types";

// Access Snowball asks each bank for, beyond card details.
export const EXTRA_ACCESS = ["statements", "transactions"] as const;

// What a bank offers but the person hasn't allowed yet.
export function missingAccess(connection: { access: string[]; offered: string[] }): string[] {
  return EXTRA_ACCESS.filter((product) => connection.offered.includes(product) && !connection.access.includes(product));
}

// Facts Plaid's card details can't supply, which the card's statement can.
// No APR at all: the rate is unknown. A 0% purchase or special APR: a promo whose
// end month and later rate Plaid never sends.
export function needsStatement(card: Card): boolean {
  if (!card.aprs.length) return true;
  return card.aprs.some((apr) => (apr.type === "purchase_apr" || apr.type === "special") && apr.percentage === 0);
}
