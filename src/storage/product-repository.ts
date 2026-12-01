import type { Product } from "./types.js";

export class ProductRepository {
  readonly #items = new Map<string, Product>();

  constructor(seed: readonly Product[] = []) {
    for (const item of seed) this.#items.set(item.sku, item);
  }

  findBySku(sku: string): Product | undefined {
    return this.#items.get(sku);
  }

  findByWarehouse(warehouseId: string): readonly Product[] {
    return [...this.#items.values()].filter(
      (item) => item.warehouseId === warehouseId,
    );
  }

  findAll(): readonly Product[] {
    return [...this.#items.values()];
  }

  save(product: Product): void {
    this.#items.set(product.sku, product);
  }
}
