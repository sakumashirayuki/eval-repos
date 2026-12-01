import type { App } from "../http/types.js";
import type { Storage } from "../storage/index.js";
import type { Warehouse } from "../storage/types.js";

export function registerWarehouses(app: App, storage: Storage): void {
  app.get("/warehouses/:id", (req, res) => {
    const warehouse = storage.warehouses.findById(req.params.id!);
    if (!warehouse) {
      return res.status(404).send("warehouse not found");
    }
    res.status(200).json(warehouse);
  });

  app.post("/warehouses", (req, res) => {
    const body = req.body as Partial<Warehouse> | undefined;
    if (typeof body?.region !== "string" || body.region.trim() === "") {
      return res.status(400).send("region is required");
    }
    if (
      typeof body.capacity !== "number" ||
      !Number.isInteger(body.capacity) ||
      body.capacity <= 0
    ) {
      return res.status(400).send("capacity must be a positive integer");
    }
    const warehouse: Warehouse = {
      id: `wh-${storage.warehouses.findAll().length + 1}`,
      region: body.region,
      capacity: body.capacity,
    };
    storage.warehouses.save(warehouse);
    res.status(201).json(warehouse);
  });

  app.delete("/warehouses/:id", (req, res) => {
    const warehouse = storage.warehouses.findById(req.params.id!);
    if (!warehouse) {
      return res.status(404).send("warehouse not found");
    }
    if (storage.products.findByWarehouse(warehouse.id).length > 0) {
      return res.status(409).send("warehouse still holds products");
    }
    storage.warehouses.delete(warehouse.id);
    res.status(204).json(null);
  });
}
