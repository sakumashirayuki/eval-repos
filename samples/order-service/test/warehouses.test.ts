import { describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";

describe("warehouses", () => {
  it("returns a warehouse", async () => {
    const res = await createApp().call("GET", "/warehouses/wh-1");
    expect(res.statusCode).toBe(200);
  });

  it("reports a missing warehouse", async () => {
    const res = await createApp().call("GET", "/warehouses/wh-404");
    expect(res.statusCode).toBe(404);
    expect(res.payload).toBe("warehouse not found");
  });

  it("requires a region", async () => {
    const res = await createApp().call("POST", "/warehouses", {
      body: { capacity: 10 },
    });
    expect(res.statusCode).toBe(400);
    expect(res.payload).toBe("region is required");
  });

  it("rejects a non-positive capacity", async () => {
    const res = await createApp().call("POST", "/warehouses", {
      body: { region: "north", capacity: 0 },
    });
    expect(res.statusCode).toBe(400);
    expect(res.payload).toBe("capacity must be a positive integer");
  });

  it("refuses to delete a warehouse holding products", async () => {
    const res = await createApp().call("DELETE", "/warehouses/wh-1");
    expect(res.statusCode).toBe(409);
    expect(res.payload).toBe("warehouse still holds products");
  });

  it("deletes an empty warehouse", async () => {
    const app = createApp();
    const created = await app.call("POST", "/warehouses", {
      body: { region: "north", capacity: 10 },
    });
    const id = (created.payload as { id: string }).id;
    const res = await app.call("DELETE", `/warehouses/${id}`);
    expect(res.statusCode).toBe(204);
  });
});
