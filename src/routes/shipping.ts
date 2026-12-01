import {
  estimateDays,
  isKnownCarrier,
  isKnownZone,
} from "../domain/shipping-zones.js";
import type { App } from "../http/types.js";
import type { Storage } from "../storage/index.js";
import type { Shipment } from "../storage/types.js";

export function registerShipping(app: App, storage: Storage): void {
  app.post("/shipments", (req, res) => {
    const body = req.body as
      | { orderId?: string; carrier?: string; zone?: string }
      | undefined;
    const order = storage.orders.findById(body?.orderId ?? "");
    if (!order) {
      return res.status(404).json({ message: "order not found" });
    }
    if (order.status !== "placed") {
      return res.status(409).json({ message: "order is not ready to ship" });
    }
    if (typeof body?.carrier !== "string" || !isKnownCarrier(body.carrier)) {
      return res.status(400).json({ message: "unknown carrier" });
    }
    if (typeof body.zone !== "string" || !isKnownZone(body.zone)) {
      return res.status(400).json({ message: "unknown zone" });
    }
    if (storage.shipments.findByOrderId(order.id)) {
      return res.status(409).json({ message: "order already has a shipment" });
    }
    const shipment: Shipment = {
      id: `shp-${storage.shipments.findAll().length + 1}`,
      orderId: order.id,
      carrier: body.carrier,
      zone: body.zone,
      status: "pending",
    };
    storage.shipments.save(shipment);
    res.status(201).json({
      ...shipment,
      etaDays: estimateDays(body.zone, body.carrier),
    });
  });

  app.get("/shipments/:id", (req, res) => {
    const shipment = storage.shipments.findById(req.params.id!);
    if (!shipment) {
      return res.status(404).json({ message: "shipment not found" });
    }
    res.status(200).json(shipment);
  });
}
