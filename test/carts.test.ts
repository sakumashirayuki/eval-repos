import { describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";

describe("carts", () => {
  it("adds a line to a draft order", async () => {
    const res = await createApp().call("POST", "/carts/ord-2/lines", {
      body: { sku: "SKU-1", quantity: 2 },
    });
    expect(res.statusCode).toBe(200);
    expect(res.payload).toEqual({ orderId: "ord-2", totalCents: 4200 });
  });

  it("reports a missing order", async () => {
    const res = await createApp().call("POST", "/carts/nope/lines", {
      body: { sku: "SKU-1", quantity: 1 },
    });
    expect(res.statusCode).toBe(404);
    expect(res.payload).toEqual({ message: "order not found" });
  });

  it("refuses a non-draft order", async () => {
    const res = await createApp().call("POST", "/carts/ord-1/lines", {
      body: { sku: "SKU-1", quantity: 1 },
    });
    expect(res.statusCode).toBe(409);
    expect(res.payload).toEqual({ message: "order is not a draft" });
  });

  it("rejects an out-of-range quantity", async () => {
    const res = await createApp().call("POST", "/carts/ord-2/lines", {
      body: { sku: "SKU-1", quantity: 999 },
    });
    expect(res.statusCode).toBe(400);
    expect(res.payload).toEqual({ message: "quantity is out of range" });
  });

  it("refuses when stock is short", async () => {
    const res = await createApp().call("POST", "/carts/ord-2/lines", {
      body: { sku: "SKU-2", quantity: 1 },
    });
    expect(res.statusCode).toBe(409);
    expect(res.payload).toEqual({ message: "not enough stock" });
  });
});
