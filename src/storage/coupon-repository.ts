import type { Coupon } from "./types.js";

export class CouponRepository {
  readonly #items = new Map<string, Coupon>();

  constructor(seed: readonly Coupon[] = []) {
    for (const item of seed) this.#items.set(item.code, item);
  }

  findByCode(code: string): Coupon | undefined {
    return this.#items.get(code.toUpperCase());
  }

  findAll(): readonly Coupon[] {
    return [...this.#items.values()];
  }

  save(coupon: Coupon): void {
    this.#items.set(coupon.code.toUpperCase(), coupon);
  }
}
