import { isValidAmount } from "../domain/money.js";
import { capturedTotal, isPayable } from "../domain/payment-rules.js";
import type { App } from "../http/types.js";
import type { Storage } from "../storage/index.js";
import type { Payment } from "../storage/types.js";

export function registerPayments(app: App, storage: Storage): void {
  app.post("/payments", (req, res) => {
    const body = req.body as
      | { orderId?: string; amountCents?: unknown }
      | undefined;
    if (!isValidAmount(body?.amountCents)) {
      throw new Error("invalid amount");
    }
    const order = storage.orders.findById(body?.orderId ?? "");
    if (!order) {
      throw new Error("order not found");
    }
    if (!isPayable(order)) {
      throw new Error("order is not payable");
    }
    const payment: Payment = {
      id: `pay-${storage.payments.findAll().length + 1}`,
      orderId: order.id,
      amountCents: body!.amountCents as number,
      status: "captured",
    };
    storage.payments.save(payment);
    res.status(201).json(payment);
  });

  app.get("/payments/:id", (req, res) => {
    const payment = storage.payments.findById(req.params.id!);
    if (!payment) {
      throw new Error("payment not found");
    }
    res.status(200).json(payment);
  });

  app.post("/payments/:id/refund", (req, res) => {
    const payment = storage.payments.findById(req.params.id!);
    if (!payment) {
      throw new Error("payment not found");
    }
    const body = req.body as { amountCents?: unknown } | undefined;
    if (!isValidAmount(body?.amountCents)) {
      throw new Error("invalid amount");
    }
    const captured = capturedTotal(
      storage.payments.findAll().filter((item) => item.orderId === payment.orderId),
    );
    if ((body!.amountCents as number) > captured) {
      throw new Error("refund exceeds captured total");
    }
    storage.payments.save({ ...payment, status: "refunded" });
    res.status(200).json({ ...payment, status: "refunded" });
  });
}
