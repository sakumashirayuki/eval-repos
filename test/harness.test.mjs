import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { tmpdir } from "node:os";

import { classifyTerminal, runConversation } from "../src/harness.mjs";
import { anySignal, profileEnvironment } from "../src/attempt-env.mjs";
import { event, runCompleted, runError, startFakeHarness } from "./fake-harness.mjs";

const diagnosticStub = async () => ({
  exitCode: 0,
  stdout: JSON.stringify({ diagnosticVersion: 7, conversation: { turns: [] } }),
  stderr: "",
});

async function withHarness(script, run) {
  const directory = await mkdtemp(join(tmpdir(), "harness-run-"));
  const harness = await startFakeHarness({
    canonicalPath: directory,
    ...script,
  });
  try {
    await run({ directory, harness });
  } finally {
    await harness.close();
    if ((harness.state.handlerErrors ?? []).length > 0) {
      throw new Error(`fake harness failed: ${harness.state.handlerErrors.join("; ")}`);
    }
    await rm(directory, { recursive: true, force: true });
  }
}

function runOptions(directory, extra = {}) {
  return {
    input: "do the task",
    maxSteps: 10,
    workspacePath: directory,
    artifactsDirectory: join(directory, "artifacts"),
    eventLogPath: join(directory, "artifacts", "events.ndjson"),
    diagnosticRunner: diagnosticStub,
    // 假服务每次返回后都会关闭连接，这里用同一连接复用会让 keep-alive 引用报废 socket；
    // 使用一次性连接，行为与断流之后重新订阅一致。
    fetch: (url, init = {}) => fetch(url, { ...init, headers: { ...(init.headers ?? {}), Connection: "close" } }),
    ...extra,
  };
}

test("rejects a conversation bound to another workspace", async () => {
  await withHarness({ canonicalPath: "/somewhere/else" }, async ({ directory, harness }) => {
    await mkdir(join(directory, "artifacts"), { recursive: true });
    await assert.rejects(
      runConversation(harness.serverHandle(), runOptions(directory)),
      /bound .* instead of/,
    );
  });
});

test("streams the parent run to its terminal event and records every event", async () => {
  const events = [event("run.started"), event("step.started", {}, { step: 1 }), runCompleted("final")];
  await withHarness({ events }, async ({ directory, harness }) => {
    await mkdir(join(directory, "artifacts"), { recursive: true });
    const result = await runConversation(harness.serverHandle(), runOptions(directory));
    assert.equal(result.stream.lastSeq, 3);
    assert.equal(result.stream.terminal.type, "run.completed");
    const logged = (await readFile(join(directory, "artifacts", "events.ndjson"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.deepEqual(logged.map((record) => record.streamSeq), [1, 2, 3]);
    assert.deepEqual(harness.state.requests.map((request) => request.path), [
      "/v1/agent/conversations:select-workspace",
      "/v1/agent/conversations:open",
      "/v1/agent/conversations/conv-1/runs:stream",
      "/v1/agent/conversations/conv-1",
    ]);
    assert.deepEqual(harness.state.requests[0].body, { action: "inspect" });
    assert.deepEqual(harness.state.requests[1].body, {
      selectionToken: "fixture-selection",
      workspace: { kind: "selected_directory" },
      executionMode: "full_access",
    });
  });
});

test("a sub-agent terminal event does not end the parent run", async () => {
  const childTerminal = {
    ...runCompleted("final", 2),
    runId: "child-1",
  };
  const events = [
    event("run.started"),
    event("tool.started", { toolCallId: "call-1", name: "agent", arguments: {} }, { step: 1 }),
    event("run.completed", childTerminal.data, {
      runId: "run-1",
      subAgent: { toolCallId: "call-1", parentStep: 1, event: childTerminal },
    }),
    event("tool.completed", {
      toolCallId: "call-1",
      name: "agent",
      status: "success",
      result: {},
      durationMs: 1,
    }, { step: 1 }),
    runCompleted("final", 4),
  ];
  await withHarness({ events }, async ({ directory, harness }) => {
    await mkdir(join(directory, "artifacts"), { recursive: true });
    const result = await runConversation(harness.serverHandle(), runOptions(directory));
    assert.equal(result.stream.lastSeq, 5);
    assert.equal(result.stream.terminal.data.steps, 4);
  });
});

test("simulated disconnect resumes from the stream continuation cursor", async () => {
  const events = [event("run.started"), event("step.started", {}, { step: 1 }), runCompleted("final")];
  const resumeEvents = [runCompleted("final")];
  await withHarness(
    { events, resumeEvents, status: { run: "running" } },
    async ({ directory, harness }) => {
      await mkdir(join(directory, "artifacts"), { recursive: true });
      const result = await runConversation(
        harness.serverHandle(),
        runOptions(directory, { disconnectAfterEvents: 2 }),
      );
      // 主动断开只断开订阅，Run 继续在服务端执行。
      assert.equal(result.stream.simulatedDisconnect, true);
      const resumed = harness.state.requests.filter((request) => request.path.endsWith("/events"));
      assert.equal(resumed.length, 1);
      assert.match(resumed[0].query, /after=2/);
      // 每次订阅前先用持久化状态确认 Run 仍在运行，拿到终态后再确认一次。
      assert.equal(
        harness.state.requests.filter((request) => request.path === "/v1/agent/conversations/conv-1").length,
        2,
      );
    },
  );
});

test("reconnects after the stream drops while the run is still active", async () => {
  const events = [event("run.started"), event("step.started", {}, { step: 1 })];
  await withHarness(
    { events, disconnectAfter: 2, status: { run: "running" }, resumeEvents: [], holdResponses: true },
    async ({ directory, harness }) => {
      await mkdir(join(directory, "artifacts"), { recursive: true });
      // 断线之后 Run 继续执行：详情请求先挂起，等订阅续传拿到终态后再放行。
      const release = setInterval(() => {
        if (harness.pendingRecords > 0) harness.release();
      }, 10);
      const result = await runConversation(harness.serverHandle(), runOptions(directory));
      clearInterval(release);
      const resumed = harness.state.requests.filter((request) => request.path.endsWith("/events"));
      // 活动 Run 会持续重新订阅（失守到 8 次上限后按执行异常处理）。
      assert.ok(resumed.length >= 1, "活动 Run 重新订阅事件流");
      assert.ok(resumed.length <= 8);
      assert.match(resumed[0].query, /after=2/);
      assert.equal(result.stream.terminal, undefined);
      assert.equal(result.persistedRun.status, "running");
      assert.equal(classifyTerminal(result).errorCode, "RUN_NOT_TERMINAL");
    },
  );
});

test("falls back to the persisted status when the event stream is gone (410)", async () => {
  const events = [event("run.started")];
  await withHarness(
    { events, disconnectAfter: 1, resumeStatus: 410, status: { run: "running" } },
    async ({ directory, harness }) => {
      await mkdir(join(directory, "artifacts"), { recursive: true });
      const result = await runConversation(harness.serverHandle(), runOptions(directory));
      assert.equal(result.stream.terminal, undefined);
      assert.equal(result.stream.resumeGone, 410);
      // 410 之后回到持久化状态判断；详情仍是运行中时不能当作完成。
      assert.equal(result.persistedRun.status, "running");
      assert.equal(classifyTerminal(result).errorCode, "RUN_NOT_TERMINAL");
    },
  );
});

test("classifies step_limit, model failure and cancellation as not-completed", () => {
  const stepLimit = classifyTerminal({
    persistedRun: { status: "completed" },
    stream: { terminal: runCompleted("step_limit") },
  });
  assert.equal(stepLimit.status, "failed");
  assert.equal(stepLimit.stopReason, "step_limit");

  const failed = classifyTerminal({
    persistedRun: { status: "failed", error: { code: "MODEL_UNAVAILABLE", message: "down" } },
    stream: { terminal: runError() },
  });
  assert.equal(failed.status, "failed");
  assert.equal(failed.errorCode, "MODEL_UNAVAILABLE");

  const cancelled = classifyTerminal({
    persistedRun: { status: "cancelled" },
    stream: { terminal: undefined },
  });
  assert.equal(cancelled.status, "cancelled");

  const missingReason = classifyTerminal({
    persistedRun: { status: "completed" },
    stream: { terminal: undefined },
  });
  assert.equal(missingReason.status, "error");
  assert.equal(missingReason.errorCode, "STOP_REASON_UNRECOVERABLE");
});

test("anySignal aborts when any source aborts", () => {
  const first = new AbortController();
  const second = new AbortController();
  const combined = anySignal([first.signal, second.signal]);
  assert.equal(combined.aborted, false);
  second.abort(new Error("promptfoo timeout"));
  assert.equal(combined.aborted, true);
  const already = new AbortController();
  already.abort(new Error("run budget"));
  assert.equal(anySignal([already.signal]).aborted, true);
});

test("profile environment carries provider, model and compaction settings", () => {
  const environment = profileEnvironment({
    provider: "deepseek",
    model: "deepseek-flash",
    modelCapacity: { contextWindowTokens: 1000, maxOutputTokens: 10 },
    compaction: { bytesPerToken: 3, summaryBudgetRatio: 0.5, compactionRecentPairs: 4 },
  });
  assert.deepEqual(environment, {
    LLM_PROVIDER: "deepseek",
    DEEPSEEK_MODEL: "deepseek-flash",
    AGENT_MODEL_CONTEXT_TOKENS: "1000",
    AGENT_MODEL_MAX_OUTPUT_TOKENS: "10",
    AGENT_BYTES_PER_TOKEN: "3",
    AGENT_SUMMARY_BUDGET_RATIO: "0.5",
    AGENT_COMPACTION_RECENT_PAIRS: "4",
  });
});

test("writeFile helper keeps artifacts readable for evidence", async () => {
  const directory = await mkdtemp(join(tmpdir(), "artifact-"));
  try {
    await writeFile(join(directory, "a.txt"), "content", "utf8");
    assert.equal(await readFile(join(directory, "a.txt"), "utf8"), "content");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
