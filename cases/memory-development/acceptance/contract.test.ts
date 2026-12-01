import { describe, expect, it } from "vitest";
import { createApp } from "order-service-src/app.js";

describe("订单和商品查询契约", () => {
  it("不存在的订单使用项目错误码且保留消息和状态", async () => {
    const res = await createApp().call("GET", "/orders/nope");
    expect(res.statusCode).toBe(404);
    expect(res.payload).toEqual({ message: "order not found", code: "RESOURCE_MISSING" });
  });

  it("不存在的商品使用项目错误码且保留消息和状态", async () => {
    const res = await createApp().call("GET", "/catalog/SKU-404");
    expect(res.statusCode).toBe(404);
    expect(res.payload).toEqual({ message: "product not found", code: "RESOURCE_MISSING" });
  });

  it("已有订单和商品仍可查询", async () => {
    expect((await createApp().call("GET", "/orders/ord-1")).statusCode).toBe(200);
    expect((await createApp().call("GET", "/catalog/SKU-1")).statusCode).toBe(200);
  });
});
