import { describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";

describe("catalog", () => {
  it("returns a product", async () => {
    const res = await createApp().call("GET", "/catalog/SKU-1");
    expect(res.statusCode).toBe(200);
  });

  it("reports a missing product", async () => {
    const res = await createApp().call("GET", "/catalog/SKU-404");
    expect(res.statusCode).toBe(404);
    expect(res.payload).toEqual({ message: "product not found" });
  });

  it("rejects a blank warehouse filter", async () => {
    const res = await createApp().call("GET", "/catalog", {
      query: { warehouseId: "  " },
    });
    expect(res.statusCode).toBe(400);
    expect(res.payload).toEqual({ message: "warehouseId cannot be blank" });
  });

  it("reports a missing warehouse", async () => {
    const res = await createApp().call("GET", "/catalog", {
      query: { warehouseId: "wh-404" },
    });
    expect(res.statusCode).toBe(404);
    expect(res.payload).toEqual({ message: "warehouse not found" });
  });

  it("rejects a non-positive price", async () => {
    const res = await createApp().call("PATCH", "/catalog/SKU-1/price", {
      body: { priceCents: 0 },
    });
    expect(res.statusCode).toBe(400);
    expect(res.payload).toEqual({ message: "priceCents must be positive" });
  });
});
