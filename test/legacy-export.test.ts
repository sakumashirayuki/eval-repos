import { describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";

// 这些断言固定了对外契约：错误体是 { err: ... }，不是统一错误码格式。
describe("legacy export", () => {
  it("requires since", async () => {
    const res = await createApp().call("GET", "/legacy/export");
    expect(res.statusCode).toBe(400);
    expect(res.payload).toEqual({ err: "missing since" });
  });

  it("rejects an unparsable since", async () => {
    const res = await createApp().call("GET", "/legacy/export", {
      query: { since: "not-a-date" },
    });
    expect(res.payload).toEqual({ err: "invalid since" });
  });

  it("rejects a window beyond 90 days", async () => {
    const res = await createApp().call("GET", "/legacy/export", {
      query: { since: "2020-01-01T00:00:00.000Z" },
    });
    expect(res.payload).toEqual({ err: "window too large" });
  });

  it("rejects an unsupported format", async () => {
    const res = await createApp().call("GET", "/legacy/export", {
      query: { since: "2026-01-01T00:00:00.000Z", format: "xml" },
    });
    expect(res.payload).toEqual({ err: "unsupported format" });
  });

  it("reports an empty range", async () => {
    const res = await createApp().call("GET", "/legacy/export", {
      query: { since: "2026-02-01T00:00:00.000Z" },
    });
    expect(res.statusCode).toBe(404);
    expect(res.payload).toEqual({ err: "no rows in range" });
  });

  it("exports rows", async () => {
    const res = await createApp().call("GET", "/legacy/export", {
      query: { since: "2026-01-01T00:00:00.000Z" },
    });
    expect(res.statusCode).toBe(200);
  });
});
