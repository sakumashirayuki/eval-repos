import { canTransition, isTerminal } from "../domain/order-status.js";
import type { App } from "../http/types.js";
import type { Storage } from "../storage/index.js";
import type { Order } from "../storage/types.js";

export function registerOrders(app: App, storage: Storage): void {
  app.get("/orders/:id", (req, res) => {
    const order = storage.orders.findById(req.params.id!);
    if (!order) {
      return res.status(404).json({ message: "order not found" });
    }
    res.status(200).json(order);
  });

  app.post("/orders", (req, res) => {
    const body = req.body as Partial<Order> | undefined;
    if (!body || typeof body.userId !== "string") {
      return res.status(400).json({ message: "userId is required" });
    }
    const user = storage.users.findById(body.userId);
    if (!user) {
      return res.status(404).json({ message: "user not found" });
    }
    if (!user.active) {
      return res.status(403).json({ message: "user is not active" });
    }
    const order: Order = {
      id: `ord-${storage.orders.findAll().length + 1}`,
      userId: user.id,
      status: "draft",
      totalCents: 0,
      currency: "CNY",
      createdAt: new Date(0).toISOString(),
    };
    storage.orders.save(order);
    res.status(201).json(order);
  });

  app.patch("/orders/:id/status", (req, res) => {
    const order = storage.orders.findById(req.params.id!);
    if (!order) {
      return res.status(404).json({ message: "order not found" });
    }
    const body = req.body as { status?: Order["status"] } | undefined;
    const next = body?.status;
    if (!next) {
      return res.status(400).json({ message: "status is required" });
    }
    if (isTerminal(order.status) || !canTransition(order.status, next)) {
      return res.status(409).json({
        message: `cannot move order from ${order.status} to ${next}`,
      });
    }
    storage.orders.save({ ...order, status: next });
    res.status(200).json({ ...order, status: next });
  });
}
