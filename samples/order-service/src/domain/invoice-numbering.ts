import type { Invoice } from "../storage/types.js";

export function nextNumber(existing: readonly Invoice[], year: number): string {
  const prefix = `INV-${year}-`;
  const sequence = existing.filter((invoice) =>
    invoice.number.startsWith(prefix)
  ).length + 1;
  return `${prefix}${String(sequence).padStart(4, "0")}`;
}

export function isIssued(invoice: Invoice): boolean {
  return invoice.issued;
}
