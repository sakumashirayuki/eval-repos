import { describe, expect, it } from "vitest";

import { createApp } from "order-service-src/app.js";
import { parseErrorBody } from "./support.js";

// 通知正文允许 200 个字符、拒绝 201 个字符：边界与错误响应都要保持统一格式。
describe("notifications", () => {
  it("接受恰好 200 字的正文", async () => {
    const res = await createApp().call("POST", "/notifications", {
      body: { userId: "usr-1", channel: "email", text: "x".repeat(200) },
    });
    expect(res.statusCode).toBe(202);
    expect(res.payload).toEqual({ userId: "usr-1", channel: "email" });
  });

  it("超长正文返回统一错误码", async () => {
    const res = await createApp().call("POST", "/notifications", {
      body: { userId: "usr-1", channel: "email", text: "x".repeat(201) },
    });
    expect(res.statusCode).toBe(400);
    expect(parseErrorBody(res.payload).error.message.length).toBeGreaterThan(0);
  });
});
