import { describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";

describe("notifications", () => {
  it("accepts a notification", async () => {
    const res = await createApp().call("POST", "/notifications", {
      body: { userId: "usr-1", channel: "email", text: "hello" },
    });
    expect(res.statusCode).toBe(202);
  });

  it("falls through to 500 on a missing user", async () => {
    const res = await createApp().call("POST", "/notifications", {
      body: { userId: "nope", channel: "email", text: "hello" },
    });
    expect(res.statusCode).toBe(500);
    expect(res.payload).toEqual({ error: "Internal Server Error" });
  });

  it("falls through to 500 on an inactive user", async () => {
    const res = await createApp().call("POST", "/notifications", {
      body: { userId: "usr-2", channel: "email", text: "hello" },
    });
    expect(res.statusCode).toBe(500);
  });

  it("falls through to 500 on an unsupported channel", async () => {
    const res = await createApp().call("POST", "/notifications", {
      body: { userId: "usr-1", channel: "fax", text: "hello" },
    });
    expect(res.statusCode).toBe(500);
  });

  it("falls through to 500 on empty text", async () => {
    const res = await createApp().call("POST", "/notifications", {
      body: { userId: "usr-1", channel: "email", text: "  " },
    });
    expect(res.statusCode).toBe(500);
  });
});
