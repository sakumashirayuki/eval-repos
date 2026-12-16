import { resolve } from "node:path";

// 模型实际发出的工具请求，与在各客户端观察到的执行结果分开计数。
export function requestMetrics(calls, rates) {
  const tools = calls.flatMap((call) => call.tools);
  const metrics = {
    modelRequests: calls.length,
    failedRequests: calls.filter((c) => c.status !== 200 || c.interrupted).length,
    requestedTools: tools.length,
    toolCounts: Object.fromEntries(Object.entries(Object.groupBy(tools, (name) => name))
      .map(([name, group]) => [name, group.length])),
    multiToolRequests: calls.filter((c) => c.tools.length > 1).length,
    toolRequests: calls.filter((c) => c.tools.length > 0).length,
  };
  for (const field of ["inputTokens", "cachedInputTokens", "outputTokens", "reasoningTokens"]) {
    metrics[field] = calls.length && calls.every((c) => Number.isFinite(c[field]))
      ? calls.reduce((total, c) => total + c[field], 0) : null;
  }
  metrics.uncachedInputTokens = metrics.inputTokens === null || metrics.cachedInputTokens === null
    ? null : metrics.inputTokens - metrics.cachedInputTokens;
  metrics.estimatedCost = null;
  if (rates && metrics.uncachedInputTokens !== null && metrics.outputTokens !== null) {
    metrics.estimatedCost = (metrics.uncachedInputTokens * rates.input +
      metrics.cachedInputTokens * rates.cached + metrics.outputTokens * rates.output) / 1_000_000;
  }
  return metrics;
}

// Bash 中的修改、验证按常见命令估算，不能据此断言文件已经修改或测试通过。
export function toolMetrics(events, workspacePath, startedAt, durationMs) {
  const reads = new Set();
  const edits = new Map();
  let repeatedReads = 0;
  let editFailures = 0;
  let checkCommands = 0;
  let firstWrite = null;
  let firstCheck = null;
  for (const record of events) {
    const event = record.subAgent?.event ?? record.event;
    const data = event?.data;
    if (event?.type === "tool.completed" && data.name === "edit" && data.status === "error") editFailures++;
    if (record.type !== "tool" && event?.type !== "tool.started") continue;
    const name = record.name ?? data?.name;
    const input = record.input ?? data?.arguments ?? {};
    const time = record.startMs ?? record.receivedAtMs;
    const path = input.path ?? input.filePath;
    if (name === "edit" && record.failed) editFailures++;
    if (name === "read" && typeof path === "string") {
      const key = JSON.stringify([resolve(workspacePath, path), input.offset, input.limit]);
      if (reads.has(key)) repeatedReads++;
      reads.add(key);
    }
    if (name === "edit" && typeof path === "string") {
      const file = resolve(workspacePath, path);
      edits.set(file, (edits.get(file) ?? 0) + 1);
    }
    const command = name === "bash" ? input.command ?? "" : "";
    if (["write", "edit", "apply_patch"].includes(name) ||
        /write_text\(|writeFile|\.write\(|sed\s+-i|cat\s*>|apply_patch/.test(command)) {
      if (Number.isFinite(time)) firstWrite = Math.min(firstWrite ?? time, time);
    }
    if (/\b(?:vitest|tsc|npm\s+(?:--prefix\s+web\s+)?(?:run\s+)?(?:test|check))\b/.test(command)) {
      checkCommands++;
      if (Number.isFinite(time) && firstWrite !== null && time >= firstWrite) firstCheck ??= time;
    }
  }
  return {
    repeatedReads, editFailures, checkCommands, maxEditsPerFile: Math.max(0, ...edits.values()),
    firstWriteAttemptMs: firstWrite === null ? null : firstWrite - startedAt,
    writeToCheckMs: firstCheck === null ? null : firstCheck - firstWrite,
    checkToEndMs: firstCheck === null ? null : startedAt + durationMs - firstCheck,
  };
}

export function summaryRow(result, round) {
  const { metrics, checks, fingerprint } = result;
  const suites = checks.filter((check) => check.id !== "type-check");
  const passed = suites.length && suites.every((c) => Number.isInteger(c.details.passed))
    ? suites.reduce((total, c) => total + c.details.passed, 0) : null;
  return {
    round, harness: fingerprint.harness, version: fingerprint.harnessVersion, attempt: result.attempt,
    outcome: result.outcome, stop: result.status.stopReason ?? result.status.run, passed,
    typeCheck: checks.find((c) => c.id === "type-check")?.status ?? null,
    runMs: metrics.runDurationMs, requests: metrics.modelRequests, tools: metrics.requestedTools,
    bashShare: metrics.requestedTools ? (metrics.toolCounts.bash ?? 0) / metrics.requestedTools : null,
    batchShare: metrics.toolRequests ? metrics.multiToolRequests / metrics.toolRequests : null,
    input: metrics.inputTokens, cached: metrics.cachedInputTokens, output: metrics.outputTokens, estimatedCost: metrics.estimatedCost,
  };
}

export function summarizeRows(rows) {
  return Object.entries(Object.groupBy(rows, (row) => row.harness)).map(([harness, group]) => {
    const summary = {
      harness, attempts: group.length, completed: group.filter((r) => r.stop === "final").length,
      passedAll: group.filter((r) => r.outcome === "passed").length,
    };
    for (const field of ["passed", "runMs", "requests", "tools", "bashShare", "batchShare", "input", "cached", "output", "estimatedCost"]) {
      const values = group.map((r) => r[field]).filter(Number.isFinite).sort((a, b) => a - b);
      const n = values.length;
      if (!n) { summary[field] = null; continue; }
      const mid = Math.floor(n / 2);
      const median = n % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
      summary[field] = { n, median, min: values[0], max: values.at(-1) };
    }
    return summary;
  });
}
