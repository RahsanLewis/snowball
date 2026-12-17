// Access Snowball asks each bank for, beyond card details.
export const EXTRA_ACCESS = ["statements", "transactions"] as const;

// What a bank offers but the person hasn't allowed yet.
export function missingAccess(connection: { access: string[]; offered: string[] }): string[] {
  return EXTRA_ACCESS.filter((product) => connection.offered.includes(product) && !connection.access.includes(product));
}
