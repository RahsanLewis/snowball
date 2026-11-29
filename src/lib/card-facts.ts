import type { Card } from "./types";

// Facts Plaid's card details can't supply, which the card's statement can.
// No APR at all: the rate is unknown. A 0% purchase or special APR: a promo whose
// end month and later rate Plaid never sends.
export function needsStatement(card: Card): boolean {
  if (!card.aprs.length) return true;
  return card.aprs.some((apr) => (apr.type === "purchase_apr" || apr.type === "special") && apr.percentage === 0);
}
