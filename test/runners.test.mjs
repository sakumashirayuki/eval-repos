import assert from "node:assert/strict";
import { test } from "node:test";

import { runSessionPostprocessors, selectScenario } from "../src/scenarios/index.mjs";

test("selectScenario: 有 memory 段选 memory 场景，否则选 standard 场景", () => {
  assert.equal(selectScenario({ caseId: "a", memory: {} }).id, "memory");
  assert.equal(selectScenario({ caseId: "b" }).id, "standard");
});

function completedSession(id) {
  return { id, status: "completed", runStatus: "completed", stopReason: "final" };
}

const caseDefinition = {
  caseId: "memory-development",
  memory: {
    checks: [
      // 注册了后处理器的 evaluator：应只作用于它声明的 session。
      { id: "development", evaluator: "development", session: "develop" },
      // 未注册后处理器的 evaluator：不应产生任何副作用。
      { id: "written", evaluator: "memory-write", session: "remember" },
    ],
  },
};

test("会话后处理按 evaluator 分发到对应会话，未注册的 evaluator 不处理", async () => {
  let calls = 0;
  const processors = {
    development: async (session, context) => {
      calls += 1;
      return { passed: true, target: session.id, gotContext: context.directory === "dir" };
    },
  };
  const sessions = [completedSession("remember"), completedSession("develop")];

  await runSessionPostprocessors(
    { caseDefinition, sessions, directory: "dir", environment: { X: "1" } },
    processors,
  );

  assert.equal(calls, 1, "只有 development 处理器被调用一次");
  assert.deepEqual(sessions[1].developmentAcceptance, {
    passed: true,
    target: "develop",
    gotContext: true,
  });
  assert.equal(sessions[0].developmentAcceptance, undefined, "remember 会话不被处理");
});

test("会话后处理：同一 (会话, evaluator) 去重，未正常完成的会话跳过", async () => {
  let calls = 0;
  const processors = {
    development: async () => {
      calls += 1;
      return { passed: true };
    },
  };
  // develop 出现两次 check（同 evaluator），只应处理一次；remember 虽声明但未跑完应跳过。
  const definition = {
    caseId: "dup",
    memory: {
      checks: [
        { id: "d1", evaluator: "development", session: "develop" },
        { id: "d2", evaluator: "development", session: "develop" },
        { id: "r1", evaluator: "development", session: "remember" },
      ],
    },
  };
  const sessions = [
    { id: "remember", status: "error", runStatus: "error", stopReason: null },
    completedSession("develop"),
  ];

  await runSessionPostprocessors(
    { caseDefinition: definition, sessions, directory: "dir", environment: {} },
    processors,
  );

  assert.equal(calls, 1);
  assert.deepEqual(sessions[1].developmentAcceptance, { passed: true });
  assert.equal(sessions[0].developmentAcceptance, undefined);
});

test("会话后处理：处理器抛错时收口为 { error }，不影响后续", async () => {
  const processors = {
    development: async () => {
      throw new Error("boom");
    },
  };
  const sessions = [completedSession("develop")];

  await runSessionPostprocessors({ caseDefinition, sessions, directory: "dir", environment: {} }, processors);

  assert.deepEqual(sessions[0].developmentAcceptance, { error: "boom" });
});
