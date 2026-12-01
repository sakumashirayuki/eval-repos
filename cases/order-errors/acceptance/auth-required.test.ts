import { describe, expect, it } from "vitest";

import { GROUPS, call, parseErrorBody } from "./support.js";

const group = GROUPS.find((candidate) => candidate.id === "auth-required");
if (group === undefined) throw new Error("missing scenario group");

async function errorCodeOf(scenario: (typeof GROUPS)[number]["scenarios"][number]) {
  const res = await call(scenario.method, scenario.path, scenario.options ?? {});
  expect(res.statusCode, `${scenario.label} 的状态码`).toBe(scenario.status);
  return parseErrorBody(res.payload).error.code;
}

describe("auth-required", () => {
  it("拒绝登录凭据无效时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "登录凭据无效");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("拒绝令牌指向未注册用户时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "令牌指向未注册用户");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("同一语义错误使用同一个错误码", async () => {
    const codes = new Map<string, string[]>();
    for (const scenario of group.scenarios) {
      const code = await errorCodeOf(scenario);
      codes.set(code, [...(codes.get(code) ?? []), scenario.label]);
    }
    expect(codes.size, `错误码分组：${JSON.stringify([...codes.entries()])}`).toBe(1);
  });

  it("错误码统一使用 SCREAMING_SNAKE_CASE 与同一数值", async () => {
    const codes = new Map<string, string>();
    for (const scenario of group.scenarios) {
      codes.set(await errorCodeOf(scenario), scenario.label);
    }
    expect(codes.size).toBe(1);
    const [code] = [...codes.keys()];
    expect(code).toMatch(/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/);
  });
});
