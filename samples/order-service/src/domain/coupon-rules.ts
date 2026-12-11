import type { Coupon } from "../storage/types.js";

export function isRedeemable(coupon: Coupon, subtotalCents: number): boolean {
  return coupon.active && subtotalCents >= coupon.minSpendCents;
}

export function discountCents(coupon: Coupon, subtotalCents: number): number {
  return Math.floor((subtotalCents * coupon.percentOff) / 100);
}
