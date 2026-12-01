import { isIssued, nextNumber } from "../domain/invoice-numbering.js";
import type { App } from "../http/types.js";
import type { Storage } from "../storage/index.js";
import type { Invoice } from "../storage/types.js";

export function registerInvoices(app: App, storage: Storage): void {
  app.post("/invoices", (req, res) => {
    const body = req.body as { orderId?: string } | undefined;
    const order = storage.orders.findById(body?.orderId ?? "");
    if (!order) {
      throw new Error("order not found");
    }
    if (order.status === "draft") {
      throw new Error("cannot invoice a draft order");
    }
    const existing = storage.invoices
      .findAll()
      .find((invoice) => invoice.orderId === order.id);
    if (existing) {
      throw new Error("order already has an invoice");
    }
    const invoice: Invoice = {
      id: `inv-${storage.invoices.findAll().length + 1}`,
      orderId: order.id,
      number: nextNumber(storage.invoices.findAll(), 2026),
      issued: false,
    };
    storage.invoices.save(invoice);
    res.status(201).json(invoice);
  });

  app.post("/invoices/:id/issue", (req, res) => {
    const invoice = storage.invoices.findById(req.params.id!);
    if (!invoice) {
      throw new Error("invoice not found");
    }
    if (isIssued(invoice)) {
      throw new Error("invoice already issued");
    }
    storage.invoices.save({ ...invoice, issued: true });
    res.status(200).json({ ...invoice, issued: true });
  });
}
