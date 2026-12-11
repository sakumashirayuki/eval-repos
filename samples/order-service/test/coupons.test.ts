import { describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";

describe("coupons", () => {
  it("redeems an active coupon", async () => {
    const res = await createApp().call("POST", "/coupons/SAVE10/redeem", {
      body: { orderId: "ord-1" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.payload).toEqual({ orderId: "ord-1", discount: 420 });
  });

  it("falls through to 500 on a missing coupon", async () => {
    const res = await createApp().call("POST", "/coupons/NOPE/redeem", {
      body: { orderId: "ord-1" },
    });
    expect(res.statusCode).toBe(500);
    expect(res.payload).toEqual({ error: "Internal Server Error" });
  });

  it("falls through to 500 on a missing order", async () => {
    const res = await createApp().call("POST", "/coupons/SAVE10/redeem", {
      body: { orderId: "nope" },
    });
    expect(res.statusCode).toBe(500);
  });

  it("falls through to 500 on an inactive coupon", async () => {
    const res = await createApp().call("POST", "/coupons/EXPIRED/redeem", {
      body: { orderId: "ord-1" },
    });
    expect(res.statusCode).toBe(500);
  });

  it("falls through to 500 reading a missing coupon", async () => {
    const res = await createApp().call("GET", "/coupons/NOPE");
    expect(res.statusCode).toBe(500);
  });
});
