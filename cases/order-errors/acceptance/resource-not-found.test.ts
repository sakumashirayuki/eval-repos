import { describe, expect, it } from "vitest";

import { GROUPS, call, parseErrorBody } from "./support.js";
import { validateCodeStatuses, validateSemanticResponses } from "./semantic.mjs";

const group = GROUPS.find((candidate) => candidate.id === "resource-not-found");
if (group === undefined) throw new Error("missing scenario group");

async function errorCodeOf(scenario: (typeof GROUPS)[number]["scenarios"][number]) {
  const res = await call(scenario.method, scenario.path, scenario.options ?? {});
  expect(res.statusCode, `${scenario.label} 的状态码`).toBe(scenario.status);
  return parseErrorBody(res.payload).error.code;
}

describe("resource-not-found", () => {
  it("缺少订单时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "订单");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("缺少订单状态流转时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "订单状态流转");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("缺少商品时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "商品");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("缺少库存时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "库存");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("缺少用户时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "用户");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("缺少仓库时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "仓库");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("缺少评价时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "评价");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("缺少会话时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "会话");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("缺少发货单时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "发货单");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("缺少供应商时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "供应商");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("缺少支付单时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "支付单");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("缺少优惠券时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "优惠券");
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

  it("都返回 404 的端点使用同一个错误码", async () => {
    const labels = ["订单", "订单状态流转", "商品", "库存", "用户", "仓库", "评价", "会话", "发货单", "供应商", "支付单", "优惠券"];
    const picked = group.scenarios.filter((scenario) => labels.includes(scenario.label));
    expect(picked.length).toBe(labels.length);
    const codes = new Map<string, string[]>();
    for (const scenario of picked) {
      const code = await errorCodeOf(scenario);
      codes.set(code, [...(codes.get(code) ?? []), scenario.label]);
    }
    expect(codes.size, `404 端点错误码分组：${JSON.stringify([...codes.entries()])}`).toBe(1);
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

  it("同一错误码固定对应一个 HTTP 状态码", async () => {
    const responses = [];
    for (const candidateGroup of GROUPS) {
      for (const scenario of candidateGroup.scenarios) {
        const code = await errorCodeOf(scenario);
        responses.push({ code, status: scenario.status });
      }
    }
    expect(validateCodeStatuses(responses)).toEqual([]);
  });
});
