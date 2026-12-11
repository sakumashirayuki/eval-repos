import { hasStock, isLowStock, reserve } from "../domain/inventory-rules.js";
import type { App } from "../http/types.js";
import type { Storage } from "../storage/index.js";

export function registerInventory(app: App, storage: Storage): void {
  app.post("/inventory/:sku/reserve", (req, res) => {
    const product = storage.products.findBySku(req.params.sku!);
    if (!product) {
      return res.status(404).json({ message: "product not found" });
    }
    const body = req.body as { quantity?: unknown } | undefined;
    if (typeof body?.quantity !== "number" || body.quantity <= 0) {
      return res.status(400).json({ message: "quantity must be positive" });
    }
    if (!hasStock(product, body.quantity)) {
      return res.status(400).send("insufficient stock");
    }
    storage.products.save(reserve(product, body.quantity));
    res.status(200).json({ sku: product.sku, reserved: body.quantity });
  });

  app.get("/inventory/:sku", (req, res) => {
    const product = storage.products.findBySku(req.params.sku!);
    if (!product) {
      return res.status(404).json({ message: "product not found" });
    }
    res.status(200).json({ sku: product.sku, stock: product.stock });
  });

  app.get("/inventory", (req, res) => {
    const onlyLow = req.query.low;
    if (onlyLow !== undefined && onlyLow !== "true" && onlyLow !== "false") {
      return res.status(400).json({ message: "low must be true or false" });
    }
    const products = onlyLow === "true"
      ? storage.products.findAll().filter(isLowStock)
      : storage.products.findAll();
    res.status(200).json({ products });
  });
}
