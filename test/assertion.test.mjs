import assert from "node:assert/strict";
import { test } from "node:test";

import assertEvaluation from "../src/assertion.mjs";
import { toEvaluation } from "../src/result.mjs";

const checks = [
  {
    id: "behaviour",
    status: "passed",
    score: 1,
    reason: "12 个声明测试全部通过",
    details: { declared: 12, passed: 12 },
    evidence: [{ path: "artifacts/vitest-report.json" }],
  },
  {
    id: "consistency",
    status: "failed",
    score: 0.8,
    reason: "10 组同义错误场景中，2 组返回了不同错误码",
    details: { passed: 8, total: 10 },
    evidence: [{ path: "artifacts/vitest-report.json", pointer: "/checks/consistency" }],
  },
  {
    id: "type-check",
    status: "skipped",
    score: null,
    reason: "预算耗尽，未执行",
    details: {},
    evidence: [],
  },
];

function evaluation(outcome) {
  return {
    caseId: "order-errors",
    outcome,
    conversationId: "conv-1",
    runId: "run-1",
    checks,
    metrics: { durationMs: 1000, inputTokens: null },
  };
}

test("a passed evaluation maps to pass with score 1 and component results", () => {
  const result = assertEvaluation("output", {
    response: { metadata: { evaluation: evaluation("passed") } },
  });
  assert.equal(result.pass, true);
  assert.equal(result.score, 1);
  assert.equal(result.componentResults.length, 2);
  assert.equal(result.namedScores.behaviour, 1);
  assert.equal(result.namedScores.consistency, 0.8);
  assert.equal(result.namedScores["type-check"], undefined);
  assert.deepEqual(result.metadata.unscoredChecks, [
    { id: "type-check", status: "skipped", reason: "预算耗尽，未执行" },
  ]);
  assert.equal(result.metadata.evidence.length, 2);
});

test("a failed evaluation keeps fractional scores but fails the whole case", () => {
  const result = assertEvaluation("output", {
    response: { metadata: { evaluation: evaluation("failed") } },
  });
  assert.equal(result.pass, false);
  assert.equal(result.score, 0);
  assert.match(result.reason, /consistency/);
});

test("an execution error maps to a failed assertion with the error reason", () => {
  const result = assertEvaluation("output", {
    response: { metadata: { evaluationError: "Run 超出 1800s 预算" } },
  });
  assert.equal(result.pass, false);
  assert.equal(result.score, 0);
  assert.match(result.reason, /Run 超出/);
});

test("missing metadata never reports a pass", () => {
  const result = assertEvaluation("output", {});
  assert.equal(result.pass, false);
  assert.equal(result.score, 0);
});

test("toEvaluation drops internal fields and keeps the documented shape", () => {
  const result = toEvaluation({
    caseId: "order-errors",
    attempt: "attempt-001",
    outcome: "failed",
    status: { preparation: "ok", run: "completed" },
    conversationId: "conv-1",
    runId: "run-1",
    reason: "预算耗尽",
    errors: ["STEP_LIMIT"],
    checks: [
      {
        id: "behaviour",
        status: "skipped",
        score: undefined,
        reason: "未执行",
        details: {},
        evidence: [],
        internal: "dropped",
      },
    ],
    metrics: { durationMs: null },
    fingerprint: { caseId: "order-errors" },
    artifacts: { diff: "artifacts/changes.diff" },
  });
  assert.equal(result.outcome, "failed");
  assert.equal(result.checks[0].score, null);
  assert.equal(result.checks[0].internal, undefined);
  assert.deepEqual(Object.keys(result), [
    "caseId",
    "attempt",
    "outcome",
    "status",
    "conversationId",
    "runId",
    "reason",
    "errors",
    "checks",
    "metrics",
    "fingerprint",
    "artifacts",
  ]);
});
