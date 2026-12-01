import { describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";

describe("payments", () => {
  it("captures a payment", async () => {
    const res = await createApp().call("POST", "/payments", {
      body: { orderId: "ord-2", amountCents: 100 },
    });
    expect(res.statusCode).toBe(201);
  });

  // 报错走 throw，被应用层统一落成 500，与其他端点不一致。
  it("falls through to 500 on an invalid amount", async () => {
    const res = await createApp().call("POST", "/payments", {
      body: { orderId: "ord-2", amountCents: 0 },
    });
    expect(res.statusCode).toBe(500);
    expect(res.payload).toEqual({ error: "Internal Server Error" });
  });

  it("falls through to 500 on a missing order", async () => {
    const res = await createApp().call("POST", "/payments", {
      body: { orderId: "nope", amountCents: 100 },
    });
    expect(res.statusCode).toBe(500);
  });

  it("falls through to 500 on a missing payment", async () => {
    const res = await createApp().call("GET", "/payments/nope");
    expect(res.statusCode).toBe(500);
  });

  it("rejects a refund above the captured total", async () => {
    const res = await createApp().call("POST", "/payments/pay-1/refund", {
      body: { amountCents: 999_999 },
    });
    expect(res.statusCode).toBe(500);
  });
});
