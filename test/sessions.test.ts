import { describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";

describe("sessions", () => {
  it("returns a live session", async () => {
    const res = await createApp().call("GET", "/sessions/ses-1");
    expect(res.statusCode).toBe(200);
  });

  it("reports a missing session", async () => {
    const res = await createApp().call("GET", "/sessions/ses-404");
    expect(res.statusCode).toBe(404);
    expect(res.payload).toBe("session not found");
  });

  it("reports an expired session", async () => {
    const res = await createApp().call("GET", "/sessions/ses-2");
    expect(res.statusCode).toBe(410);
    expect(res.payload).toBe("session expired");
  });

  it("requires a userId", async () => {
    const res = await createApp().call("POST", "/sessions", { body: {} });
    expect(res.statusCode).toBe(400);
    expect(res.payload).toBe("userId is required");
  });

  it("reports a missing user", async () => {
    const res = await createApp().call("POST", "/sessions", {
      body: { userId: "usr-404" },
    });
    expect(res.statusCode).toBe(404);
    expect(res.payload).toBe("user not found");
  });

  it("deletes a session", async () => {
    const res = await createApp().call("DELETE", "/sessions/ses-1");
    expect(res.statusCode).toBe(204);
  });
});
