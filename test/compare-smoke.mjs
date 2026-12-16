// 真实 Harness 执行一次 read，模型调用始终由进程内的假响应处理。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

export async function smokeModel({ directory, profile, caseDefinition }, harness) {
  const prompt = (await readFile(join(caseDefinition.directory, "prompt.md"), "utf8")).trim();
  let sameTask = false;
  let readBack = false;
  const fetchImpl = async (url, { body }) => {
    const request = JSON.parse(body);
    assert.equal(url, "https://api.deepseek.com/chat/completions");
    assert.equal(request.model, profile.model);
    assert.equal(request.thinking.type, "disabled");
    assert.equal(request.max_tokens, profile.modelCapacity.maxOutputTokens);
    const hasRead = request.tools?.some((tool) => tool.function.name === "read");
    if (hasRead) {
      sameTask ||= request.messages.some((message) => {
        if (message.role !== "user") return false;
        const text = typeof message.content === "string" ? message.content : message.content.map((p) => p.text).join("");
        return text.includes(prompt);
      });
    }
    const toolResult = request.messages.find((message) => message.role === "tool");
    if (toolResult && JSON.stringify(toolResult).includes("my-agent-harness")) readBack = true;
    const path = join(directory, "workspace", "package.json");
    const args = harness === "opencode" ? { filePath: path } : { path };
    const read = hasRead && !toolResult;
    const delta = read ? { role: "assistant", tool_calls: [{
      index: 0, id: "call_123", type: "function", function: { name: "read", arguments: JSON.stringify(args) },
    }] } : { role: "assistant", content: "Offline smoke test" };
    const chunk = { id: "chatcmpl-test", model: profile.model, created: 1, object: "chat.completion.chunk" };
    const usage = { prompt_tokens: 45, completion_tokens: 15, total_tokens: 60, prompt_cache_hit_tokens: 10 };
    const lines = [
      { ...chunk, choices: [{ index: 0, delta, finish_reason: null }] },
      { ...chunk, choices: [{ index: 0, delta: {}, finish_reason: read ? "tool_calls" : "stop" }], usage },
    ].map((data) => "data: " + JSON.stringify(data) + "\n\n");
    return new Response(lines.join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  };
  return {
    fetchImpl,
    verify(result) {
      assert.equal(result.status.run, "completed", result.reason);
      assert.ok(sameTask, "Missing task prompt");
      assert.ok(readBack, "Missing package.json in tool response");
      assert.equal(result.metrics.toolCounts.read, 1);
      assert.equal(result.metrics.toolCalls, 1);
      assert.equal(result.metrics.inputTokens, result.metrics.modelRequests * 45);
      assert.equal(result.status.grading, "ok");
      assert.equal(result.checks.find((c) => c.id === "type-check")?.status, "passed");
      assert.equal(result.checks.reduce((n, c) => n + (c.details.passed ?? 0), 0), 4);
      assert.equal(result.outcome, "failed", "Unmodified code must fail the acceptance suite");
      assert.equal(result.checks.reduce((n, c) => n + (c.details.declared ?? 0), 0), 19);
    },
  };
}
