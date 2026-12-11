import type { App } from "../http/types.js";
import type { Storage } from "../storage/index.js";
import type { Supplier } from "../storage/types.js";

export function registerSuppliers(app: App, storage: Storage): void {
  app.get("/suppliers/:id", (req, res) => {
    const supplier = storage.suppliers.findById(req.params.id!);
    if (!supplier) {
      throw new Error("supplier not found");
    }
    res.status(200).json(supplier);
  });

  app.post("/suppliers", (req, res) => {
    const body = req.body as Partial<Supplier> | undefined;
    if (typeof body?.name !== "string" || body.name.trim() === "") {
      throw new Error("name is required");
    }
    if (
      typeof body.leadTimeDays !== "number" ||
      !Number.isInteger(body.leadTimeDays) ||
      body.leadTimeDays < 0
    ) {
      throw new Error("leadTimeDays must be a non-negative integer");
    }
    const duplicate = storage.suppliers
      .findAll()
      .some((supplier) => supplier.name === body.name);
    if (duplicate) {
      throw new Error("supplier already exists");
    }
    const supplier: Supplier = {
      id: `sup-${storage.suppliers.findAll().length + 1}`,
      name: body.name,
      active: true,
      leadTimeDays: body.leadTimeDays,
    };
    storage.suppliers.save(supplier);
    res.status(201).json(supplier);
  });

  app.post("/suppliers/:id/deactivate", (req, res) => {
    const supplier = storage.suppliers.findById(req.params.id!);
    if (!supplier) {
      throw new Error("supplier not found");
    }
    if (!supplier.active) {
      throw new Error("supplier is already inactive");
    }
    storage.suppliers.save({ ...supplier, active: false });
    res.status(200).json({ ...supplier, active: false });
  });
}
