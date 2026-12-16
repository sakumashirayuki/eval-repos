/**
 * 在已启动的 Harness 服务上驱动一次 Run：
 * 建会话、发起 runs:stream、消费 SSE 帧、断线续传、核对持久化终态、导出诊断。
 *
 * 服务的启动与停止在 harness-server.mjs；本模块从那里导入错误类、stopServer、
 * exportDiagnostic 与内部 HTTP 辅助。
 */
import { createWriteStream } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";

import { runCommand } from "./exec.mjs";
import { writeJsonFile } from "./files.mjs";
import {
  HarnessRunError,
  exportDiagnostic,
  framesLogPathFor,
  requestJson,
  safeJson,
  safeText,
  sleep,
  stopServer,
} from "./harness-server.mjs";

/**
 * 一次完整的任务执行：建会话、发 Run、记录事件、核对持久化终态。
 * `options.signal` 由调用方（Provider）控制，用于超时与取消。
 */
export async function runConversation(server, options) {
  return runSession(server, { sessionId: "primary", ...options });
}

/**
 * 多次会话编排时的一次会话执行：`sessionId` 决定证据文件名前缀
 * （`<sessionId>-events.ndjson` 等），互相不覆盖。行为与 `runConversation` 一致。
 * `workspaceRequest.workspace` 声明要打开的工作区类型。
 */
export async function runSession(server, {
  input,
  maxSteps,
  workspacePath,
  signal,
  artifactsDirectory,
  eventLogPath,
  sessionId = "primary",
  disconnectAfterEvents,
  diagnosticRunner = runCommand,
  diagnosticIncludeContent = false,
  fetch: fetchImplementation = globalThis.fetch,
  /** `conversations:open` 的工作区参数，默认为宿主选择器返回的目录。 */
  workspaceRequest,
}) {
  const conversation = await createConversation(server, workspacePath, signal, fetchImplementation, workspaceRequest);
  const response = await fetchImplementation(`${server.origin}/v1/agent/conversations/${conversation.id}/runs:stream`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ input, maxSteps }),
    signal,
  });
  if (response.status !== 200) {
    throw new HarnessRunError(
      `runs:stream returned HTTP ${response.status}: ${await safeText(response)}`,
      { conversationId: conversation.id },
    );
  }
  const runId = response.headers.get("x-run-id");
  if (typeof runId !== "string" || runId === "") {
    throw new HarnessRunError("runs:stream did not return X-Run-Id", {
      conversationId: conversation.id,
    });
  }

  await mkdir(dirname(eventLogPath), { recursive: true });
  const log = createWriteStream(eventLogPath, { flags: "a" });
  // 每一期的完整 SSE 帧：会话证据（回答文本、工具结果）以它为准，事件日志保持原格式。
  const transcriptLog = createWriteStream(framesLogPathFor(eventLogPath), { flags: "a" });
  const stream = {
    /** 已接受的最后一条记录在 Run 内的 streamSeq。 */
    lastSeq: 0,
    acceptedRecords: 0,
    terminal: undefined,
    interactionCount: 0,
    toolCalls: 0,
    modelRetries: 0,
    snapshotTerminal: undefined,
    simulatedDisconnect: false,
    subscriberErrors: [],
    /** 父 Run 的 run.started 数据（例如项目记忆加载状态）。 */
    startedData: undefined,
    memoryStatus: undefined,
    memoryIndexLoaded: undefined,
    /** 父 Run 的工具调用轨迹：toolCallId → { step, name, input, status, errorCode }。 */
    toolStarts: new Map(),
    memoryToolCalls: [],
  };
  const context = {
    signal,
    log,
    transcriptLog,
    stream,
    startSeq: 0,
    disconnectAfterEvents,
    reconnectDelayMs: 250,
  };

  await consumeStream(response, context);

  if (stream.terminal === undefined && stream.snapshotTerminal !== undefined) {
    stream.terminal = stream.snapshotTerminal;
  }

  if (stream.terminal === undefined) {
    // 连接中途结束没有拿到终态：先看持久化状态，活动 Run 继续订阅。
    const resumed = await resumeUntilTerminal(
      server,
      conversation.id,
      runId,
      context,
      fetchImplementation,
    );
    stream.terminal = resumed;
  }
  log.end();
  transcriptLog.end();

  const view = await getConversation(server, conversation.id, fetchImplementation);
  const persistedRun = findRun(view, runId);
  if (persistedRun === undefined) {
    throw new HarnessRunError(`Run ${runId} is not persisted in conversation ${conversation.id}`, {
      conversationId: conversation.id,
      runId,
    });
  }

  const diagnostic = await exportDiagnostic(server, conversation.id, {
    runCommand: diagnosticRunner,
    label: sessionId,
    artifactsDirectory,
    includeContent: diagnosticIncludeContent,
  });
  await writeJsonFile(join(artifactsDirectory, `${sessionId}-conversation.json`), view);

  return {
    sessionId,
    conversation,
    conversationId: conversation.id,
    runId,
    canonicalPath: conversation.workspace?.canonicalPath,
    workspace: conversation.workspace,
    stream,
    view,
    persistedRun,
    diagnostic,
  };
}

async function createConversation(server, workspacePath, signal, fetchImplementation, workspaceRequest) {
  const selection = await requestJson(`${server.origin}/v1/agent/conversations:select-workspace`, {
    method: "POST",
    body: { action: "inspect" },
    signal,
    fetch: fetchImplementation,
  });
  const selectionToken = selection.ok ? selection.body?.selectionToken : undefined;
  if (typeof selectionToken !== "string" || selectionToken === "") {
    throw new HarnessRunError(
      `select-workspace (inspect) returned HTTP ${selection.status}: ${JSON.stringify(selection.body)}`,
      { debug: { workspaceRequest, status: selection.status } },
    );
  }

  const body = {
    selectionToken,
    workspace: { kind: "selected_directory" },
    executionMode: "full_access",
    ...workspaceRequest,
  };
  const response = await requestJson(`${server.origin}/v1/agent/conversations:open`, {
    method: "POST",
    body,
    signal,
    fetch: fetchImplementation,
  });
  const { selectionToken: _token, ...workspaceBody } = body;
  if (process.env.EVAL_DEBUG_PICKER === "1") {
    console.log(JSON.stringify({ event: "eval.open-conversation", status: response.status, body: workspaceBody }));
  }
  if (!response.ok) {
    throw new HarnessRunError(
      `conversations:open returned HTTP ${response.status}: ${JSON.stringify(response.body)}`,
      {
        debug: {
          workspaceRequest,
          body: workspaceBody,
          status: response.status,
          // 服务端错误响应头：用于区分 schema 校验失败与业务拒绝。
          headers: {
            "x-request-id": response.headers?.get?.("x-request-id") ?? null,
          },
        },
      },
    );
  }
  const conversation = response.body;
  if (conversation?.workspace?.canonicalPath !== workspacePath) {
    throw new HarnessRunError(
      `conversations:open bound ${conversation?.workspace?.canonicalPath} instead of ${workspacePath}`,
      { conversationId: conversation?.id },
    );
  }
  if (conversation?.executionMode !== "full_access") {
    throw new HarnessRunError(
      `conversations:open returned executionMode ${conversation?.executionMode}`,
      { conversationId: conversation?.id },
    );
  }
  return conversation;
}

/**
 * 消费 SSE：按 id 记录 streamSeq，写事件日志；命中父 Run 终态后主动断开。
 * 子 Run 的终态经 subagent.event 转发，永远不当作父 Run 完成。
 */
async function consumeStream(response, context, { resumed = false } = {}) {
  const { signal, log, stream, disconnectAfterEvents } = context;
  for await (const frame of iterateSse(response, signal, context.transcriptLog)) {
    const record = classifyFrame(frame, stream);
    if (record === undefined) continue;
    if (record.streamSeq <= context.startSeq) continue;
    context.startSeq = record.streamSeq;
    stream.lastSeq = record.streamSeq;
    if (record.event?.type === "tool.started") record.receivedAtMs = Date.now();
    log.write(`${JSON.stringify(record)}\n`);
    stream.acceptedRecords += 1;
    if (stream.terminal !== undefined) return;
    if (
      disconnectAfterEvents !== undefined && !resumed &&
      stream.acceptedRecords >= disconnectAfterEvents
    ) {
      // 模拟调用方连接断开：Run 在服务端继续执行。
      stream.simulatedDisconnect = true;
      return;
    }
  }
}

/** 把一帧 SSE 解析成 RunStreamRecord，并累计统计信息。无法识别时返回 undefined。 */
export function classifyFrame(frame, stream) {
  const data = frame.data;
  if (data === null || typeof data !== "object") return undefined;
  const streamSeq = parseStreamSeq(frame.id, data);
  if (streamSeq === undefined) {
    stream.subscriberErrors.push(`frame without a usable id: ${String(frame.id)}`);
    return undefined;
  }
  if (frame.type === "run.snapshot" || "snapshot" in data) {
    const snapshot = data.snapshot;
    stream.lastSnapshot = snapshot;
    if (snapshot?.status !== "running" && snapshot?.terminal !== undefined) {
      stream.snapshotTerminal = snapshot.terminal;
    }
    return { streamSeq, snapshot };
  }
  const event = "event" in data ? data.event : data;
  if (event === undefined || typeof event.type !== "string") return undefined;
  const record = data.subAgent === undefined
    ? { streamSeq, event }
    : { streamSeq, event, subAgent: data.subAgent };
  const effective = data.subAgent === undefined ? event : data.subAgent.event ?? event;
  switch (effective.type) {
    case "run.started":
      // 只记录父 Run 的启动数据：项目记忆状态在这里。
      if (data.subAgent === undefined) {
        stream.startedData = effective.data === null || typeof effective.data !== "object"
          ? {}
          : effective.data;
        const memory = stream.startedData.memory;
        if (memory !== undefined && memory !== null) {
          stream.memoryStatus = memory;
          stream.memoryIndexLoaded = memory.status !== "truncated";
        }
      }
      break;
    case "interaction.required":
      stream.interactionCount += 1;
      break;
    case "tool.started":
      stream.toolCalls += 1;
      if (data.subAgent === undefined && typeof effective.data?.name === "string") {
        const call = {
          step: effective.step ?? null,
          toolCallId: effective.data.toolCallId ?? null,
          name: effective.data.name,
          input: effective.data.arguments ?? null,
          status: null,
          errorCode: null,
        };
        if (call.toolCallId !== null) stream.toolStarts.set(call.toolCallId, call);
        if (call.name === "memory") stream.memoryToolCalls.push(call);
      }
      break;
    case "tool.completed": {
      if (data.subAgent !== undefined) break;
      const call = stream.toolStarts.get(effective.data?.toolCallId);
      if (call === undefined) break;
      call.status = effective.data.status ?? null;
      call.errorCode = effective.data.status === "error"
        ? (effective.data.error?.code ?? null)
        : null;
      break;
    }
    case "model.retrying":
      stream.modelRetries += 1;
      break;
    case "run.completed":
    case "run.error":
    case "run.cancelled":
      // 子 Run 的终态经 subagent.event 转发，不作为父 Run 完成依据。
      if (data.subAgent === undefined) stream.terminal = event;
      break;
    default:
      break;
  }
  return record;
}

function parseStreamSeq(id, data) {
  if (typeof id !== "string") return undefined;
  const value = Number(id.slice(id.lastIndexOf(":") + 1));
  if (Number.isSafeInteger(value) && value > 0) return value;
  if (Number.isSafeInteger(data.streamSeq)) return data.streamSeq;
  return undefined;
}

/**
 * 断线续订：先读持久化状态；Run 仍在运行就订阅 events 续传，
 * 410（事件不可回放）时退回持久化状态判断。
 */
async function resumeUntilTerminal(server, conversationId, runId, context, fetchImplementation) {
  const maxReconnects = 8;
  const reconnectDelayMs = context.reconnectDelayMs ?? 250;
  for (let attempt = 0; attempt < maxReconnects; attempt += 1) {
    const view = await getConversation(server, conversationId, fetchImplementation);
    const persisted = findRun(view, runId);
    if (persisted !== undefined && persisted.status !== "running") {
      return undefined;
    }
    const response = await fetchImplementation(
      `${server.origin}/v1/agent/conversations/${conversationId}/runs/${runId}/events?after=${context.startSeq}`,
      { signal: context.signal },
    );
    if (response.status === 410) {
      context.stream.resumeGone = response.status;
      return undefined;
    }
    if (response.status !== 200) {
      throw new HarnessRunError(
        `runs/${runId}/events returned HTTP ${response.status}: ${await safeText(response)}`,
      );
    }
    await consumeStream(response, context, { resumed: true });
    if (context.stream.terminal !== undefined) return context.stream.terminal;
    await sleep(reconnectDelayMs);
  }
  return undefined;
}

async function* iterateSse(response, signal, transcriptLog) {
  const decoder = new TextDecoder();
  let buffer = "";
  let frame = { id: undefined, type: undefined, data: "" };
  const emit = (current) => ({ id: current.id, type: current.type, data: parseData(current.data) });
  try {
    if (response.body === null) return;
    for await (const chunk of response.body) {
      if (signal?.aborted) return;
      buffer += decoder.decode(chunk, { stream: true });
      let index;
      while ((index = buffer.indexOf("\n\n")) !== -1) {
        const raw = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        for (const line of raw.split("\n")) {
          if (line.startsWith("id:")) frame.id = line.slice(3).trim();
          else if (line.startsWith("event:")) frame.type = line.slice(6).trim();
          else if (line.startsWith("data:")) frame.data += line.slice(5).trim();
        }
        if (frame.data !== "" || frame.id !== undefined) {
          if (transcriptLog !== undefined) transcriptLog.write(`${raw}\n\u0000\n`);
          yield emit(frame);
        }
        frame = { id: undefined, type: undefined, data: "" };
      }
    }
    if (buffer.trim() !== "") {
      for (const line of buffer.split("\n")) {
        if (line.startsWith("id:")) frame.id = line.slice(3).trim();
        else if (line.startsWith("event:")) frame.type = line.slice(6).trim();
        else if (line.startsWith("data:")) frame.data += line.slice(5).trim();
      }
      if (frame.data !== "" || frame.id !== undefined) yield emit(frame);
    }
  } catch (error) {
    if (signal?.aborted) return;
    throw error;
  }
}

function parseData(text) {
  if (text === "") return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export async function cancelRun(server, conversationId, runId) {
  const response = await fetch(
    `${server.origin}/v1/agent/conversations/${conversationId}/runs/${runId}:cancel`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" },
  );
  return { status: response.status, body: await safeJson(response) };
}

export async function getConversation(server, conversationId, fetchImplementation) {
  const response = await requestJson(`${server.origin}/v1/agent/conversations/${conversationId}`, {
    fetch: fetchImplementation,
  });
  if (!response.ok) {
    throw new HarnessRunError(
      `conversation ${conversationId} returned HTTP ${response.status}`,
      { conversationId },
    );
  }
  return response.body;
}

export function findRun(view, runId) {
  for (const turn of view?.turns ?? []) {
    for (const run of turn.runs ?? []) {
      if (run.id === runId) return run;
    }
  }
  return undefined;
}

/** 把父 Run 自己的终态解释成状态、stopReason 与原因。 */
export function classifyTerminal(runContext) {
  const { persistedRun, stream } = runContext;
  const terminal = stream.terminal;
  if (persistedRun.status === "completed") {
    const stopReason = terminal?.type === "run.completed" ? terminal.data.stopReason : undefined;
    if (stopReason === "step_limit") {
      return {
        status: "failed",
        stopReason,
        reason: "预算耗尽：Max steps reached before a final answer",
        errorCode: "STEP_LIMIT",
      };
    }
    if (stopReason !== "final") {
      return {
        status: "error",
        stopReason: stopReason ?? null,
        reason: "无法从事件流恢复 stopReason",
        errorCode: "STOP_REASON_UNRECOVERABLE",
      };
    }
    return { status: "completed", stopReason, reason: "父 Run 正常完成" };
  }
  if (persistedRun.status === "failed") {
    return {
      status: "failed",
      stopReason: null,
      reason: `Run 失败：${persistedRun.error?.code ?? "UNKNOWN"} ${persistedRun.error?.message ?? ""}`.trim(),
      errorCode: persistedRun.error?.code ?? "RUN_FAILED",
    };
  }
  if (persistedRun.status === "cancelled") {
    return { status: "cancelled", stopReason: null, reason: "Run 已取消", errorCode: "RUN_CANCELLED" };
  }
  return {
    status: "error",
    stopReason: null,
    reason: `Run 仍处于 ${persistedRun.status} 状态`,
    errorCode: "RUN_NOT_TERMINAL",
  };
}

/** 轮询会话视图，等待指定 Run 在取消后进入终态。 */
export async function waitForTerminal(server, conversationId, runId, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const view = await getConversation(server, conversationId);
    const run = findRun(view, runId);
    if (run !== undefined && run.status !== "running") return run;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new HarnessRunError(`Run ${runId} 在取消后仍未进入终态`);
}

export async function getConversationView(server, conversationId) {
  return getConversation(server, conversationId);
}
