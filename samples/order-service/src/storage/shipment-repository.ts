import type { Shipment } from "./types.js";

export class ShipmentRepository {
  readonly #items = new Map<string, Shipment>();

  constructor(seed: readonly Shipment[] = []) {
    for (const item of seed) this.#items.set(item.id, item);
  }

  findById(id: string): Shipment | undefined {
    return this.#items.get(id);
  }

  findByOrderId(orderId: string): Shipment | undefined {
    return [...this.#items.values()].find((item) => item.orderId === orderId);
  }

  findAll(): readonly Shipment[] {
    return [...this.#items.values()];
  }

  save(shipment: Shipment): void {
    this.#items.set(shipment.id, shipment);
  }
}
