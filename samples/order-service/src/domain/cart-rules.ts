import type { Product } from "../storage/types.js";

export const MAX_LINE_QUANTITY = 20;

export interface CartLine {
  readonly sku: string;
  readonly quantity: number;
}

export function isValidQuantity(value: unknown): value is number {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value > 0 &&
    value <= MAX_LINE_QUANTITY;
}

export function lineTotalCents(product: Product, quantity: number): number {
  return product.priceCents * quantity;
}
