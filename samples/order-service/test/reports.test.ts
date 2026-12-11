import { describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";

describe("reports", () => {
  it("summarises sales", async () => {
    const res = await createApp().call("GET", "/reports/sales", {
      query: { from: "2026-01-01T00:00:00.000Z", to: "2026-02-01T00:00:00.000Z" },
    });
    expect(res.statusCode).toBe(200);
  });

  it("requires from and to", async () => {
    const res = await createApp().call("GET", "/reports/sales");
    expect(res.statusCode).toBe(400);
    expect(res.payload).toBe("from and to are required");
  });

  it("rejects an unparsable date", async () => {
    const res = await createApp().call("GET", "/reports/sales", {
      query: { from: "yesterday", to: "2026-02-01T00:00:00.000Z" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.payload).toBe("from or to is unparsable");
  });

  it("rejects an inverted range", async () => {
    const res = await createApp().call("GET", "/reports/sales", {
      query: { from: "2026-02-01T00:00:00.000Z", to: "2026-01-01T00:00:00.000Z" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.payload).toBe("from is after to");
  });

  it("rejects an unsupported granularity", async () => {
    const res = await createApp().call("GET", "/reports/sales", {
      query: {
        from: "2026-01-01T00:00:00.000Z",
        to: "2026-02-01T00:00:00.000Z",
        granularity: "fortnight",
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.payload).toBe("unsupported granularity");
  });
});
