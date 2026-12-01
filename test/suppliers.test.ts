import { describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";

describe("suppliers", () => {
  it("returns a supplier", async () => {
    const res = await createApp().call("GET", "/suppliers/sup-1");
    expect(res.statusCode).toBe(200);
  });

  it("falls through to 500 on a missing supplier", async () => {
    const res = await createApp().call("GET", "/suppliers/sup-404");
    expect(res.statusCode).toBe(500);
    expect(res.payload).toEqual({ error: "Internal Server Error" });
  });

  it("falls through to 500 without a name", async () => {
    const res = await createApp().call("POST", "/suppliers", {
      body: { leadTimeDays: 3 },
    });
    expect(res.statusCode).toBe(500);
  });

  it("falls through to 500 on a duplicate name", async () => {
    const res = await createApp().call("POST", "/suppliers", {
      body: { name: "Acme", leadTimeDays: 3 },
    });
    expect(res.statusCode).toBe(500);
  });

  it("falls through to 500 deactivating an inactive supplier", async () => {
    const res = await createApp().call("POST", "/suppliers/sup-2/deactivate");
    expect(res.statusCode).toBe(500);
  });
});
