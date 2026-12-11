import { describe, expect, it } from "vitest";

import { createApp, createStorage } from "../src/app.js";

describe("orders", () => {
  it("returns the order", async () => {
    const res = await createApp().call("GET", "/orders/ord-1");
    expect(res.statusCode).toBe(200);
  });

  it("reports a missing order", async () => {
    const res = await createApp().call("GET", "/orders/nope");
    expect(res.statusCode).toBe(404);
    expect(res.payload).toEqual({ message: "order not found" });
  });

  it("requires a userId", async () => {
    const res = await createApp().call("POST", "/orders", { body: {} });
    expect(res.statusCode).toBe(400);
    expect(res.payload).toEqual({ message: "userId is required" });
  });

  it("rejects an unknown user", async () => {
    const res = await createApp().call("POST", "/orders", {
      body: { userId: "usr-404" },
    });
    expect(res.statusCode).toBe(404);
    expect(res.payload).toEqual({ message: "user not found" });
  });

  it("rejects an inactive user", async () => {
    const res = await createApp().call("POST", "/orders", {
      body: { userId: "usr-2" },
    });
    expect(res.statusCode).toBe(403);
    expect(res.payload).toEqual({ message: "user is not active" });
  });

  it("rejects an illegal transition", async () => {
    const storage = createStorage();
    const res = await createApp(storage).call("PATCH", "/orders/ord-1/status", {
      body: { status: "draft" },
    });
    expect(res.statusCode).toBe(409);
    expect(res.payload).toEqual({
      message: "cannot move order from placed to draft",
    });
  });
});
