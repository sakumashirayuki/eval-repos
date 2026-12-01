import type { Order } from "../storage/types.js";

const TRANSITIONS: Readonly<Record<Order["status"], readonly Order["status"][]>> = {
  draft: ["placed", "cancelled"],
  placed: ["shipped", "cancelled"],
  shipped: [],
  cancelled: [],
};

export function canTransition(
  from: Order["status"],
  to: Order["status"],
): boolean {
  return TRANSITIONS[from].includes(to);
}

export function isTerminal(status: Order["status"]): boolean {
  return TRANSITIONS[status].length === 0;
}
