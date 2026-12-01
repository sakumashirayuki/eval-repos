import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { tmpdir } from "node:os";

import { evaluate } from "promptfoo";

/**
 * 用 Promptfoo 自带的 evaluate() 跑一次完全离线的评测：
 * Provider 直接返回固定 metadata，断言通过文件加载，和 promptfooconfig.yaml 的接线一致。
 * 这里验证的是“锁定版本下 Provider metadata 结构、组件展示与 null 分数处理”这一层。
 */

const assertionModule = new URL("../src/assertion.mjs", import.meta.url).href;

function evaluation(overrides = {}) {
  return {
    caseId: "order-errors",
    outcome: "passed",
    conversationId: "conv-1",
    runId: "run-1",
    checks: [
      {
        id: "error-code-consistency",
        status: "passed",
        score: 1,
        reason: "10 个声明测试全部通过",
        details: { declared: 10, passed: 10 },
        evidence: [{ path: "artifacts/vitest-report.json" }],
      },
    ],
    metrics: { durationMs: 1000, inputTokens: 10, outputTokens: 5 },
    ...overrides,
  };
}

async function runOnce(metadata) {
  const directory = await mkdtemp(join(tmpdir(), "promptfoo-"));
  const outputPath = join(directory, "out.json");
  const record = await evaluate(
    {
      prompts: ["run the task"],
      providers: [
        {
          // 固定 Provider：只回放给定 metadata，结果全部来自本地判分摘要。
          id: "static",
          callApi: async (_prompt, context) => {
            assert.equal(context.vars.profile, "baseline");
            return { output: "static", metadata };
          },
          id: () => "static",
        },
      ],
      tests: [
        {
          vars: { caseId: "order-errors", profile: "baseline" },
          assert: [{ type: "javascript", value: `file://${assertionModule.slice("file://".length)}` }],
        },
      ],
    },
    { cache: false, maxConcurrency: 1, writeLatestResults: false, outputPath },
  );
  const summary = await record.toEvaluateSummary();
  const persisted = JSON.parse(await readFile(outputPath, "utf8").catch(() => "null"));
  return { summary, persisted, directory };
}

test("promptfoo evaluates the file assertion against provider metadata", async () => {
  const { summary } = await runOnce({ evaluation: evaluation() });
  const result = summary.results[0];
  assertResultPassed(result);
  assert.equal(summary.results[0].response.metadata.evaluation.outcome, "passed");
});

test("promptfoo marks a failed evaluation as failed with named scores", async () => {
  const { summary } = await runOnce({
    evaluation: evaluation({
      outcome: "failed",
      checks: [
        {
          id: "error-code-consistency",
          status: "failed",
          score: 0.8,
          reason: "10 组同义错误场景中，2 组返回了不同错误码",
          details: { passed: 8, total: 10 },
          evidence: [],
        },
        { id: "type-check", status: "skipped", score: null, reason: "未执行", details: {}, evidence: [] },
      ],
    }),
  });
  const result = summary.results[0];
  assert.equal(result.success, false);
  assert.equal(result.score, 0);
  const assertion = result.gradingResult.componentResults[0];
  assert.equal(assertion.pass, false);
  assert.equal(assertion.score, 0);
  assert.ok(result.namedScores["error-code-consistency"] === 0.8);
  assert.equal(result.namedScores["type-check"], undefined);
});

test("promptfoo surfaces provider errors without inventing a pass", async () => {
  const { summary } = await runOnce({ evaluationError: "Run 超出 1800s 预算" });
  const result = summary.results[0];
  assert.equal(result.success, false);
  assert.equal(result.score, 0);
  const failureReason = typeof result.failureReason === "string"
    ? result.failureReason
    : result.gradingResult.reason;
  assert.match(failureReason, /Run 超出/);
});

function assertResultPassed(result) {
  if (result.error !== undefined && result.error !== null) {
    throw new Error(`provider error: ${result.error}`);
  }
  if (result.success !== true) {
    throw new Error(`expected pass, got ${JSON.stringify({
      score: result.score,
      reason: result.failureReason ?? result.gradingResult?.reason,
      componentResults: result.gradingResult?.componentResults,
    })}`);
  }
}
