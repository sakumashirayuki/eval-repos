import type { Order, Payment } from "../storage/types.js";

export function isPayable(order: Order): boolean {
  return order.status === "draft" || order.status === "placed";
}

export function capturedTotal(payments: readonly Payment[]): number {
  return payments
    .filter((payment) => payment.status === "captured")
    .reduce((sum, payment) => sum + payment.amountCents, 0);
}
