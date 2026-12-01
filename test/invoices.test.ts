import { describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";

describe("invoices", () => {
  it("falls through to 500 on a missing order", async () => {
    const res = await createApp().call("POST", "/invoices", {
      body: { orderId: "nope" },
    });
    expect(res.statusCode).toBe(500);
    expect(res.payload).toEqual({ error: "Internal Server Error" });
  });

  it("falls through to 500 on a draft order", async () => {
    const res = await createApp().call("POST", "/invoices", {
      body: { orderId: "ord-2" },
    });
    expect(res.statusCode).toBe(500);
  });

  it("falls through to 500 on a duplicate invoice", async () => {
    const res = await createApp().call("POST", "/invoices", {
      body: { orderId: "ord-1" },
    });
    expect(res.statusCode).toBe(500);
  });

  it("falls through to 500 on a missing invoice", async () => {
    const res = await createApp().call("POST", "/invoices/inv-404/issue");
    expect(res.statusCode).toBe(500);
  });

  it("falls through to 500 when already issued", async () => {
    const res = await createApp().call("POST", "/invoices/inv-1/issue");
    expect(res.statusCode).toBe(500);
  });
});
