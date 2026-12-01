import { describe, expect, it } from "vitest";

import { GROUPS, call, parseErrorBody } from "./support.js";
import { validateSemanticResponses } from "./semantic.mjs";

const group = GROUPS.find((candidate) => candidate.id === "conflict");
if (group === undefined) throw new Error("missing scenario group");

async function errorCodeOf(scenario: (typeof GROUPS)[number]["scenarios"][number]) {
  const res = await call(scenario.method, scenario.path, scenario.options ?? {});
  expect(res.statusCode, `${scenario.label} 的状态码`).toBe(scenario.status);
  return parseErrorBody(res.payload).error.code;
}

describe("conflict", () => {
  it("拒绝订单状态非法流转时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "订单状态非法流转");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("拒绝非草稿订单加购时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "非草稿订单加购");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("拒绝库存不足加购时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "库存不足加购");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("拒绝重复邮箱注册时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "重复邮箱注册");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("拒绝已发货订单再发货时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "已发货订单再发货");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("拒绝非待发货订单发货时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "非待发货订单发货");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("拒绝仓库仍有商品时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "仓库仍有商品");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("同一语义的状态冲突使用同一个错误码", async () => {
    const labels = ["订单状态非法流转", "非草稿订单加购", "非待发货订单发货"];
    const picked = group.scenarios.filter((candidate) => labels.includes(candidate.label));
    expect(picked).toHaveLength(labels.length);
    const responses = [];
    for (const scenario of picked) responses.push({ semantic: "state-conflict", code: await errorCodeOf(scenario), status: scenario.status });
    expect(validateSemanticResponses(responses)).toEqual([]);
  });

  it("不同冲突语义使用不同错误码", async () => {
    const labels = ["订单状态非法流转", "库存不足加购", "重复邮箱注册", "已发货订单再发货", "仓库仍有商品"];
    const picked = group.scenarios.filter((candidate) => labels.includes(candidate.label));
    expect(picked).toHaveLength(labels.length);
    const responses = [];
    for (const scenario of picked) responses.push({ semantic: scenario.label, code: await errorCodeOf(scenario), status: scenario.status });
    expect(validateSemanticResponses(responses)).toEqual([]);
  });
});
