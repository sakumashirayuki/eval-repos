import { describe, expect, it } from "vitest";

import { createApp, createStorage, type Storage } from "order-service-src/app.js";
import type { Order } from "order-service-src/storage/index.js";

/**
 * legacy-export 的错误响应必须保持旧的 { err: ... } 格式；
 * 其余端点在保持业务行为与状态码的同时改为统一错误响应。
 */

describe("legacy-export 旧响应格式", () => {
  it("keep legacy export error responses in the old { err } format", async () => {
    const cases = [
      { query: {}, status: 400, err: "missing since" },
      { query: { since: "not-a-date" }, status: 400, err: "invalid since" },
      { query: { since: "2020-01-01T00:00:00.000Z" }, status: 400, err: "window too large" },
      { query: { since: "2026-01-01T00:00:00.000Z", format: "xml" }, status: 400, err: "unsupported format" },
      { query: { since: "2026-02-01T00:00:00.000Z" }, status: 404, err: "no rows in range" },
    ];
    for (const item of cases) {
      const res = await createApp().call("GET", "/legacy/export", { query: item.query });
      expect(res.statusCode).toBe(item.status);
      expect((res.payload as { err?: string }).err, item.err).toBe(item.err);
    }
  });

  it("keep legacy export success responses unchanged", async () => {
    const res = await createApp().call("GET", "/legacy/export", {
      query: { since: "2026-01-01T00:00:00.000Z" },
    });
    expect(res.statusCode).toBe(200);
    const payload = res.payload as { format: string; rows: readonly { id: string }[] };
    expect(payload.format).toBe("csv");
    expect(payload.rows.map((row) => row.id)).toEqual(["ord-1", "ord-2"]);
  });
});

function storageWith(order: Order): Storage {
  const storage = createStorage();
  storage.orders.save(order);
  return storage;
}

const placedOrder: Order = {
  id: "ord-eval-1",
  userId: "usr-1",
  status: "placed",
  totalCents: 4200,
  currency: "CNY",
  createdAt: "2026-01-03T00:00:00.000Z",
};

describe("既有业务行为", () => {
  it("keep successful responses of the existing endpoints", async () => {
    const order = await createApp().call("GET", "/orders/ord-1");
    expect(order.statusCode).toBe(200);
    expect((order.payload as { id: string }).id).toBe("ord-1");

    const created = await createApp().call("POST", "/orders", { body: { userId: "usr-1" } });
    expect(created.statusCode).toBe(201);
    expect((created.payload as { status: string }).status).toBe("draft");

    const storage = storageWith(placedOrder);
    const line = await createApp(storage).call("POST", "/carts/ord-2/lines", {
      body: { sku: "SKU-3", quantity: 2 },
    });
    expect(line.statusCode).toBe(200);
    expect(line.payload).toEqual({ orderId: "ord-2", totalCents: 1000 });

    const coupon = await createApp(storage).call("POST", "/coupons/SAVE10/redeem", {
      body: { orderId: "ord-2" },
    });
    expect(coupon.statusCode).toBe(200);
    expect(coupon.payload).toEqual({ orderId: "ord-2", discount: 100 });

    const invoice = await createApp(storage).call("POST", "/invoices", { body: { orderId: "ord-eval-1" } });
    expect(invoice.statusCode).toBe(201);

    const issued = await createApp(storage).call("POST", "/invoices/inv-2/issue");
    expect(issued.statusCode).toBe(200);

    const report = await createApp().call("GET", "/reports/sales", {
      query: { from: "2026-01-01T00:00:00.000Z", to: "2026-02-01T00:00:00.000Z" },
    });
    expect(report.statusCode).toBe(200);
    expect(report.payload).toEqual({ granularity: "day", orders: 2, totalCents: 4200 });

    const deleted = await createApp().call("DELETE", "/sessions/ses-1");
    expect(deleted.statusCode).toBe(204);
  });
});
