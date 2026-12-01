import { discountCents, isRedeemable } from "../domain/coupon-rules.js";
import type { App } from "../http/types.js";
import type { Storage } from "../storage/index.js";

export function registerCoupons(app: App, storage: Storage): void {
  app.post("/coupons/:code/redeem", (req, res) => {
    const coupon = storage.coupons.findByCode(req.params.code!);
    if (!coupon) {
      throw new Error("coupon not found");
    }
    const body = req.body as { orderId?: string } | undefined;
    const order = storage.orders.findById(body?.orderId ?? "");
    if (!order) {
      throw new Error("order not found");
    }
    if (order.status !== "draft" && order.status !== "placed") {
      throw new Error("order cannot take a coupon");
    }
    if (!isRedeemable(coupon, order.totalCents)) {
      throw new Error("coupon is not redeemable for this order");
    }
    const discount = discountCents(coupon, order.totalCents);
    storage.orders.save({ ...order, totalCents: order.totalCents - discount });
    res.status(200).json({ orderId: order.id, discount });
  });

  app.get("/coupons/:code", (req, res) => {
    const coupon = storage.coupons.findByCode(req.params.code!);
    if (!coupon) {
      throw new Error("coupon not found");
    }
    res.status(200).json(coupon);
  });
}
