import { formatCents } from "../domain/money.js";
import type { App } from "../http/types.js";
import type { Storage } from "../storage/index.js";

export function registerCatalog(app: App, storage: Storage): void {
  app.get("/catalog/:sku", (req, res) => {
    const product = storage.products.findBySku(req.params.sku!);
    if (!product) {
      return res.status(404).json({ message: "product not found" });
    }
    res.status(200).json({
      ...product,
      price: formatCents(product.priceCents, "CNY"),
    });
  });

  app.get("/catalog", (req, res) => {
    const warehouseId = req.query.warehouseId;
    if (warehouseId !== undefined && warehouseId.trim() === "") {
      return res.status(400).json({ message: "warehouseId cannot be blank" });
    }
    if (warehouseId !== undefined && !storage.warehouses.findById(warehouseId)) {
      return res.status(404).json({ message: "warehouse not found" });
    }
    const products = warehouseId === undefined
      ? storage.products.findAll()
      : storage.products.findByWarehouse(warehouseId);
    res.status(200).json({ products });
  });

  app.patch("/catalog/:sku/price", (req, res) => {
    const product = storage.products.findBySku(req.params.sku!);
    if (!product) {
      return res.status(404).json({ message: "product not found" });
    }
    const body = req.body as { priceCents?: unknown } | undefined;
    if (
      typeof body?.priceCents !== "number" ||
      !Number.isInteger(body.priceCents) ||
      body.priceCents <= 0
    ) {
      return res.status(400).json({ message: "priceCents must be positive" });
    }
    storage.products.save({ ...product, priceCents: body.priceCents });
    res.status(200).json({ ...product, priceCents: body.priceCents });
  });
}
