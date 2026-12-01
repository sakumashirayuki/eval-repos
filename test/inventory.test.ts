import { describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";

describe("inventory", () => {
  it("reserves stock", async () => {
    const res = await createApp().call("POST", "/inventory/SKU-1/reserve", {
      body: { quantity: 2 },
    });
    expect(res.statusCode).toBe(200);
  });

  // 这一条返回纯文本，与同文件其他分支的 JSON 结构不一致。
  it("returns a bare string when stock is short", async () => {
    const res = await createApp().call("POST", "/inventory/SKU-2/reserve", {
      body: { quantity: 1 },
    });
    expect(res.statusCode).toBe(400);
    expect(res.payload).toBe("insufficient stock");
  });

  it("rejects a non-positive quantity", async () => {
    const res = await createApp().call("POST", "/inventory/SKU-1/reserve", {
      body: { quantity: 0 },
    });
    expect(res.statusCode).toBe(400);
    expect(res.payload).toEqual({ message: "quantity must be positive" });
  });

  it("reports a missing product", async () => {
    const res = await createApp().call("GET", "/inventory/SKU-404");
    expect(res.statusCode).toBe(404);
    expect(res.payload).toEqual({ message: "product not found" });
  });

  it("rejects a malformed low filter", async () => {
    const res = await createApp().call("GET", "/inventory", {
      query: { low: "maybe" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.payload).toEqual({ message: "low must be true or false" });
  });
});
