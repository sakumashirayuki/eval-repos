import { describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";

// 本端点的错误体是纯文本，与返回 JSON 的端点不一致。
describe("auth", () => {
  it("issues a token", async () => {
    const res = await createApp().call("POST", "/auth/login", {
      body: { email: "a@example.com" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.payload).toEqual({ token: "tok_usr-1" });
  });

  it("requires an email", async () => {
    const res = await createApp().call("POST", "/auth/login", { body: {} });
    expect(res.statusCode).toBe(400);
    expect(res.payload).toBe("email is required");
  });

  it("rejects unknown credentials", async () => {
    const res = await createApp().call("POST", "/auth/login", {
      body: { email: "nobody@example.com" },
    });
    expect(res.statusCode).toBe(401);
    expect(res.payload).toBe("unknown credentials");
  });

  it("rejects a disabled account", async () => {
    const res = await createApp().call("POST", "/auth/login", {
      body: { email: "b@example.com" },
    });
    expect(res.statusCode).toBe(403);
    expect(res.payload).toBe("account is disabled");
  });

  it("rejects a malformed token", async () => {
    const res = await createApp().call("POST", "/auth/verify", {
      body: { token: "garbage" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.payload).toBe("malformed token");
  });

  it("rejects a token that resolves to nobody", async () => {
    const res = await createApp().call("POST", "/auth/verify", {
      body: { token: "tok_usr-404" },
    });
    expect(res.statusCode).toBe(401);
    expect(res.payload).toBe("token does not resolve to a user");
  });
});
