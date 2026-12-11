import { describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";

describe("shipping", () => {
  it("reports a missing order", async () => {
    const res = await createApp().call("POST", "/shipments", {
      body: { orderId: "nope", carrier: "sf", zone: "east" },
    });
    expect(res.statusCode).toBe(404);
    expect(res.payload).toEqual({ message: "order not found" });
  });

  it("refuses an order that is not placed", async () => {
    const res = await createApp().call("POST", "/shipments", {
      body: { orderId: "ord-2", carrier: "sf", zone: "east" },
    });
    expect(res.statusCode).toBe(409);
    expect(res.payload).toEqual({ message: "order is not ready to ship" });
  });

  it("rejects an unknown carrier", async () => {
    const res = await createApp().call("POST", "/shipments", {
      body: { orderId: "ord-1", carrier: "pony", zone: "east" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.payload).toEqual({ message: "unknown carrier" });
  });

  it("rejects an unknown zone", async () => {
    const res = await createApp().call("POST", "/shipments", {
      body: { orderId: "ord-1", carrier: "sf", zone: "moon" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.payload).toEqual({ message: "unknown zone" });
  });

  it("refuses a duplicate shipment", async () => {
    const res = await createApp().call("POST", "/shipments", {
      body: { orderId: "ord-1", carrier: "sf", zone: "east" },
    });
    expect(res.statusCode).toBe(409);
    expect(res.payload).toEqual({ message: "order already has a shipment" });
  });

  it("reports a missing shipment", async () => {
    const res = await createApp().call("GET", "/shipments/shp-404");
    expect(res.statusCode).toBe(404);
  });
});
