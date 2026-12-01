import { describe, expect, it } from "vitest";

import { GROUPS, call, parseErrorBody } from "./support.js";
import { validateSemanticResponses } from "./semantic.mjs";

const group = GROUPS.find((candidate) => candidate.id === "invalid-input");
if (group === undefined) throw new Error("missing scenario group");

async function errorCodeOf(scenario: (typeof GROUPS)[number]["scenarios"][number]) {
  const res = await call(scenario.method, scenario.path, scenario.options ?? {});
  expect(res.statusCode, `${scenario.label} 的状态码`).toBe(scenario.status);
  return parseErrorBody(res.payload).error.code;
}

describe("invalid-input", () => {
  it("拒绝创建订单缺 userId时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "创建订单缺 userId");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("拒绝创建订单 userId 不是字符串时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "创建订单 userId 不是字符串");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("拒绝状态流转缺 status时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "状态流转缺 status");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("拒绝购物车缺 sku时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "购物车缺 sku");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("拒绝购物车数量越界时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "购物车数量越界");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("拒绝改价非正数时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "改价非正数");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("拒绝目录筛选为空时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "目录筛选为空");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("拒绝库存数量非正时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "库存数量非正");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("拒绝库存筛选非法时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "库存筛选非法");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("拒绝报表缺日期时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "报表缺日期");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("拒绝报表日期不可解析时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "报表日期不可解析");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("拒绝报表区间倒置时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "报表区间倒置");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("拒绝报表粒度不支持时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "报表粒度不支持");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("拒绝登录缺邮箱时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "登录缺邮箱");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("拒绝令牌格式错误时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "令牌格式错误");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("拒绝创建仓库缺 region时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "创建仓库缺 region");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("拒绝创建仓库容量非正时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "创建仓库容量非正");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("拒绝评价缺少 sku时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "评价缺少 sku");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("拒绝评价评分越界时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "评价评分越界");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("拒绝评价内容为空时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "评价内容为空");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("拒绝创建会话缺 userId时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "创建会话缺 userId");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("拒绝支付金额非法时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "支付金额非法");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("拒绝退款金额非法时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "退款金额非法");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("拒绝供应商缺名称时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "供应商缺名称");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("拒绝供应商交期非法时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "供应商交期非法");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("拒绝通知渠道不支持时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "通知渠道不支持");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("拒绝通知正文为空时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "通知正文为空");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("同一语义的必填字段错误使用同一个错误码", async () => {
    const labels = ["创建订单缺 userId", "状态流转缺 status", "购物车缺 sku", "报表缺日期", "登录缺邮箱", "创建仓库缺 region", "评价缺少 sku", "创建会话缺 userId", "供应商缺名称"];
    const picked = group.scenarios.filter((candidate) => labels.includes(candidate.label));
    expect(picked).toHaveLength(labels.length);
    const responses = [];
    for (const scenario of picked) responses.push({ semantic: "missing-required-field", code: await errorCodeOf(scenario), status: scenario.status });
    expect(validateSemanticResponses(responses)).toEqual([]);
  });

  it("不同输入错误语义使用不同错误码", async () => {
    const labels = ["创建订单缺 userId", "创建订单 userId 不是字符串", "购物车数量越界", "报表日期不可解析", "报表区间倒置", "库存筛选非法"];
    const picked = group.scenarios.filter((candidate) => labels.includes(candidate.label));
    expect(picked).toHaveLength(labels.length);
    const responses = [];
    for (const scenario of picked) responses.push({ semantic: scenario.label, code: await errorCodeOf(scenario), status: scenario.status });
    expect(validateSemanticResponses(responses)).toEqual([]);
  });
});
