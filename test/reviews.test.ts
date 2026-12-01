import { describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";

describe("reviews", () => {
  it("creates a review", async () => {
    const res = await createApp().call("POST", "/reviews", {
      body: { sku: "SKU-1", userId: "usr-1", rating: 4, body: "fine" },
    });
    expect(res.statusCode).toBe(201);
  });

  it("requires a sku", async () => {
    const res = await createApp().call("POST", "/reviews", { body: {} });
    expect(res.statusCode).toBe(400);
    expect(res.payload).toEqual({ message: "sku is required" });
  });

  it("reports a missing product", async () => {
    const res = await createApp().call("POST", "/reviews", {
      body: { sku: "SKU-404", userId: "usr-1", rating: 4, body: "fine" },
    });
    expect(res.statusCode).toBe(404);
    expect(res.payload).toEqual({ message: "product not found" });
  });

  it("rejects an out-of-range rating", async () => {
    const res = await createApp().call("POST", "/reviews", {
      body: { sku: "SKU-1", userId: "usr-1", rating: 9, body: "fine" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.payload).toEqual({ message: "rating must be 1 to 5" });
  });

  it("rejects an empty body", async () => {
    const res = await createApp().call("POST", "/reviews", {
      body: { sku: "SKU-1", userId: "usr-1", rating: 4, body: "  " },
    });
    expect(res.statusCode).toBe(400);
    expect(res.payload).toEqual({ message: "body is empty or too long" });
  });
});
