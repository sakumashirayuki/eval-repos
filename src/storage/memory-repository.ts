import type { Repository } from "./types.js";

export class MemoryRepository<T extends { readonly id: string }>
  implements Repository<T> {
  readonly #items = new Map<string, T>();

  constructor(seed: readonly T[] = []) {
    for (const item of seed) this.#items.set(item.id, item);
  }

  findById(id: string): T | undefined {
    return this.#items.get(id);
  }

  findAll(): readonly T[] {
    return [...this.#items.values()];
  }

  save(entity: T): void {
    this.#items.set(entity.id, entity);
  }

  delete(id: string): boolean {
    return this.#items.delete(id);
  }
}
