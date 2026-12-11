import { describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";

describe("users", () => {
  it("returns a user", async () => {
    const res = await createApp().call("GET", "/users/usr-1");
    expect(res.statusCode).toBe(200);
  });

  it("reports a missing user", async () => {
    const res = await createApp().call("GET", "/users/usr-404");
    expect(res.statusCode).toBe(404);
    expect(res.payload).toEqual({ message: "user not found" });
  });

  it("rejects a malformed email", async () => {
    const res = await createApp().call("POST", "/users", {
      body: { email: "not-an-email" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.payload).toEqual({ message: "email is malformed" });
  });

  it("rejects a duplicate email", async () => {
    const res = await createApp().call("POST", "/users", {
      body: { email: "a@example.com" },
    });
    expect(res.statusCode).toBe(409);
    expect(res.payload).toEqual({ message: "email already registered" });
  });

  it("refuses to delete an admin", async () => {
    const res = await createApp().call("DELETE", "/users/usr-3");
    expect(res.statusCode).toBe(403);
    expect(res.payload).toEqual({ message: "cannot delete an admin" });
  });
});
