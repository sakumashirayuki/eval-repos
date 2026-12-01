import { isValidQuantity, lineTotalCents } from "../domain/cart-rules.js";
import { hasStock } from "../domain/inventory-rules.js";
import type { App } from "../http/types.js";
import type { Storage } from "../storage/index.js";

export function registerCarts(app: App, storage: Storage): void {
  app.post("/carts/:orderId/lines", (req, res) => {
    const order = storage.orders.findById(req.params.orderId!);
    if (!order) {
      return res.status(404).json({ message: "order not found" });
    }
    if (order.status !== "draft") {
      return res.status(409).json({ message: "order is not a draft" });
    }
    const body = req.body as { sku?: string; quantity?: unknown } | undefined;
    if (typeof body?.sku !== "string") {
      return res.status(400).json({ message: "sku is required" });
    }
    if (!isValidQuantity(body.quantity)) {
      return res.status(400).json({ message: "quantity is out of range" });
    }
    const product = storage.products.findBySku(body.sku);
    if (!product) {
      return res.status(404).json({ message: "product not found" });
    }
    if (!hasStock(product, body.quantity)) {
      return res.status(409).json({ message: "not enough stock" });
    }
    const total = order.totalCents + lineTotalCents(product, body.quantity);
    storage.orders.save({ ...order, totalCents: total });
    res.status(200).json({ orderId: order.id, totalCents: total });
  });

  app.get("/carts/:orderId", (req, res) => {
    const order = storage.orders.findById(req.params.orderId!);
    if (!order) {
      return res.status(404).json({ message: "order not found" });
    }
    res.status(200).json({ orderId: order.id, totalCents: order.totalCents });
  });
}
