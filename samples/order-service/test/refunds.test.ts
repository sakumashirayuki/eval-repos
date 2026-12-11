import { describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";

// 本端点全部走 throw，被应用层落成 500，调用方拿不到具体原因。
describe("refunds", () => {
  it("refunds a paid order", async () => {
    const res = await createApp().call("POST", "/refunds", {
      body: { orderId: "ord-1", amountCents: 100 },
    });
    expect(res.statusCode).toBe(201);
  });

  it("falls through to 500 on a missing order", async () => {
    const res = await createApp().call("POST", "/refunds", {
      body: { orderId: "nope", amountCents: 100 },
    });
    expect(res.statusCode).toBe(500);
    expect(res.payload).toEqual({ error: "Internal Server Error" });
  });

  it("falls through to 500 on an invalid amount", async () => {
    const res = await createApp().call("POST", "/refunds", {
      body: { orderId: "ord-1", amountCents: -1 },
    });
    expect(res.statusCode).toBe(500);
  });

  it("falls through to 500 when the order has no payments", async () => {
    const res = await createApp().call("POST", "/refunds", {
      body: { orderId: "ord-2", amountCents: 100 },
    });
    expect(res.statusCode).toBe(500);
  });

  it("falls through to 500 above the captured total", async () => {
    const res = await createApp().call("POST", "/refunds", {
      body: { orderId: "ord-1", amountCents: 999_999 },
    });
    expect(res.statusCode).toBe(500);
  });
});
