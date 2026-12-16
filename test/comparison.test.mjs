import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runCli } from "../src/cli-run.mjs";
import { requestMetrics, summarizeRows, toolMetrics } from "../src/comparison-metrics.mjs";
import { readJsonLines } from "../src/files.mjs";
import { parsePiEvent } from "../src/pi.mjs";
import { parseOpenCodeEvent } from "../src/opencode.mjs";

async function fakeCli(t, script, parse, signal = new AbortController().signal) {
  const workspacePath = await mkdtemp(join(tmpdir(), "compare-cli-"));
  t.after(() => rm(workspacePath, { recursive: true, force: true }));
  const eventLogPath = join(workspacePath, "events.ndjson");
  const terminal = await runCli({ command: process.execPath, args: ["-e", script], parse },
    { workspacePath, environment: {}, input: "task", signal, eventLogPath });
  return { terminal, events: await readJsonLines(eventLogPath) };
}

test("CLI failure, intermediate text and truncated turns never count as final", async (t) => {
  for (const script of [
    'console.log(JSON.stringify({ type: "text", part: { text: "working" } }))',
    'console.log(JSON.stringify({ type: "error", error: { name: "Timeout" } }))',
    'process.exit(2)',
  ]) {
    const { terminal } = await fakeCli(t, script, parseOpenCodeEvent);
    assert.equal(terminal.status, "failed");
  }
  assert.equal(parsePiEvent({ type: "message_end", message: { role: "assistant", stopReason: "length" } }).type, "error");
});

test("CLI cancellation interrupts a running process", async (t) => {
  await assert.rejects(fakeCli(t, "setInterval(() => {}, 5000)", parsePiEvent, AbortSignal.timeout(120)),
    { name: "TimeoutError" });
});

test("Pi trace associates tools by ID even when they complete in reverse order", async (t) => {
  const data = [
    { type: "tool_execution_start", toolCallId: "a", toolName: "read", args: { path: "a" } },
    { type: "tool_execution_start", toolCallId: "b", toolName: "read", args: { path: "b" } },
    { type: "tool_execution_end", toolCallId: "b", toolName: "read", isError: false },
    { type: "tool_execution_end", toolCallId: "a", toolName: "read", isError: false },
    { type: "message_end", message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "ok" }] } },
  ];
  const { terminal, events } = await fakeCli(t, `for (const e of ${JSON.stringify(data)}) console.log(JSON.stringify(e))`, parsePiEvent);
  assert.equal(terminal.status, "completed");
  assert.deepEqual(events.slice(0, 2).map((e) => e.input.path), ["b", "a"]);
});

test("request metrics include auxiliary calls and distinguish missing usage from zero", () => {
  const calls = [
    { status: 200, tools: ["edit", "edit"], inputTokens: 20, cachedInputTokens: 5, outputTokens: 1 },
    { status: 200, tools: [], inputTokens: 10, cachedInputTokens: 0 },
  ];
  const metrics = requestMetrics(calls);
  assert.equal(metrics.modelRequests, 2);
  assert.equal(metrics.multiToolRequests, 1);
  assert.equal(metrics.toolCounts.edit, 2);
  assert.equal(metrics.uncachedInputTokens, 25);
  assert.equal(metrics.outputTokens, null);
  const rates = { input: 3, cached: 1, output: 10 };
  assert.equal(requestMetrics(calls, rates).estimatedCost, null);
  assert.equal(requestMetrics(calls.slice(0, 1), rates).estimatedCost, 60 / 1_000_000);
  const [group] = summarizeRows([{ harness: "pi", passed: 12 }, { harness: "pi", passed: null }, { harness: "pi", passed: 14 }]);
  assert.deepEqual(group.passed, { n: 2, median: 13, min: 12, max: 14 });
});

test("phase estimates use checks after a write attempt and preserve missing boundaries", () => {
  const events = [
    { type: "tool", name: "bash", input: { command: "npm test" }, startMs: 102 },
    { type: "tool", name: "edit", input: { path: "a" }, startMs: 110, failed: true },
    { event: { type: "tool.started", data: { name: "edit", arguments: { path: "/w/a" } } }, receivedAtMs: 120 },
    { type: "tool", name: "bash", input: { command: "npm --prefix web run check" }, startMs: 140 },
  ];
  assert.equal(toolMetrics(events.slice(0, 2), "/w", 100, 70).writeToCheckMs, null);
  assert.deepEqual(toolMetrics(events, "/w", 100, 70), {
    repeatedReads: 0, editFailures: 1, maxEditsPerFile: 2, checkCommands: 2,
    firstWriteAttemptMs: 10, writeToCheckMs: 30, checkToEndMs: 30,
  });
});
