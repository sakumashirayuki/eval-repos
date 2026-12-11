import { isValidAmount } from "../domain/money.js";
import { capturedTotal } from "../domain/payment-rules.js";
import type { App } from "../http/types.js";
import type { Storage } from "../storage/index.js";

export function registerRefunds(app: App, storage: Storage): void {
  app.post("/refunds", (req, res) => {
    const body = req.body as
      | { orderId?: string; amountCents?: unknown }
      | undefined;
    const order = storage.orders.findById(body?.orderId ?? "");
    if (!order) {
      throw new Error("order not found");
    }
    if (order.status === "cancelled") {
      throw new Error("order is already cancelled");
    }
    if (!isValidAmount(body?.amountCents)) {
      throw new Error("invalid amount");
    }
    const payments = storage.payments
      .findAll()
      .filter((payment) => payment.orderId === order.id);
    if (payments.length === 0) {
      throw new Error("order has no payments");
    }
    if ((body!.amountCents as number) > capturedTotal(payments)) {
      throw new Error("refund exceeds captured total");
    }
    storage.orders.save({ ...order, status: "cancelled" });
    res.status(201).json({ orderId: order.id, refunded: body!.amountCents });
  });
}
