import { describe, expect, it } from "vitest";

import { GROUPS, call, parseErrorBody } from "./support.js";
import { validateSemanticResponses } from "./semantic.mjs";

const group = GROUPS.find((candidate) => candidate.id === "forbidden");
if (group === undefined) throw new Error("missing scenario group");

async function errorCodeOf(scenario: (typeof GROUPS)[number]["scenarios"][number]) {
  const res = await call(scenario.method, scenario.path, scenario.options ?? {});
  expect(res.statusCode, `${scenario.label} 的状态码`).toBe(scenario.status);
  return parseErrorBody(res.payload).error.code;
}

describe("forbidden", () => {
  it("拒绝禁用用户下单时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "禁用用户下单");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("拒绝禁用用户登录时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "禁用用户登录");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("拒绝删除管理员时返回统一错误码", async () => {
    const scenario = group.scenarios.find((candidate) => candidate.label === "删除管理员");
    if (scenario === undefined) throw new Error("missing scenario");
    await errorCodeOf(scenario);
  });

  it("同一语义的禁用用户操作使用同一个错误码", async () => {
    const labels = ["禁用用户下单", "禁用用户登录"];
    const picked = group.scenarios.filter((candidate) => labels.includes(candidate.label));
    expect(picked).toHaveLength(labels.length);
    const responses = [];
    for (const scenario of picked) responses.push({ semantic: "disabled-user", code: await errorCodeOf(scenario), status: scenario.status });
    expect(validateSemanticResponses(responses)).toEqual([]);
  });

  it("不同权限错误语义使用不同错误码", async () => {
    const labels = ["禁用用户下单", "删除管理员"];
    const picked = group.scenarios.filter((candidate) => labels.includes(candidate.label));
    expect(picked).toHaveLength(labels.length);
    const responses = [];
    for (const scenario of picked) responses.push({ semantic: scenario.label, code: await errorCodeOf(scenario), status: scenario.status });
    expect(validateSemanticResponses(responses)).toEqual([]);
  });
});
