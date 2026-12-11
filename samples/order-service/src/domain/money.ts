export function isValidAmount(value: unknown): value is number {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value > 0;
}

export function formatCents(cents: number, currency: string): string {
  return `${(cents / 100).toFixed(2)} ${currency}`;
}
