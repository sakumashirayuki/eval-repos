import { createServer } from "node:http";

/**
 * 假的 Harness 服务：按真实协议回应 conversations、runs:stream、events、cancel 与详情。
 * 场景通过 `script` 描述，测试只关心可观察行为，不启动真实服务进程。
 */

export async function startFakeHarness(script = {}) {
  const state = {
    requests: [],
    conversations: new Map(),
    /** runId → 已产生的事件 */
    runs: new Map(),
    cancelled: [],
  };
  const server = createServer((request, response) => {
    handle(request, response).catch((error) => {
      state.handlerErrors = state.handlerErrors ?? [];
      state.handlerErrors.push(String(error));
      if (!response.headersSent) json(response, 500, { code: "FAKE_HARNESS_FAILED" });
      else response.destroy();
    });
  });

  async function handle(request, response) {
    const url = new URL(request.url, "http://127.0.0.1");
    state.requests.push({ method: request.method, path: url.pathname, query: url.search });
    // 只挂起 /v1/agent/conversations/:id 详情。
    const isDetail = script.holdResponses && script.status?.run === "running" &&
      /^\/v1\/agent\/conversations\/[^/:]+$/.test(url.pathname);
    if (isDetail) {
      // 模拟 Run 仍在执行：还没拿到终态时，详情请求先挂起，直到测试调用 release()。
      if (!state.terminalDelivered) {
        state.records = (state.records ?? 0) + 1;
        state.pendingRecords = (state.pendingRecords ?? 0) + 1;
        state.heldResponses = state.heldResponses ?? [];
        await new Promise((resolve) => state.heldResponses.push(resolve));
        state.pendingRecords -= 1;
      }
    }
    if (isDetail) {
      // 挂起结束后继续走下面的详情分支，只是不再读取请求体。
      state.requests.at(-1).body = undefined;
    } else {
      const body = await readBody(request);
      state.requests.at(-1).body = body;
    }

    if (url.pathname === "/v1/agent/conversations" && request.method === "GET") {
      return json(response, 200, { items: [], nextCursor: null });
    }
    if (url.pathname === "/v1/agent/conversations:select-workspace") {
      const body = state.requests.at(-1).body;
      return body.action === "inspect"
        ? json(response, 200, { selectionToken: "fixture-selection" })
        : json(response, 422, { code: "INVALID_REQUEST" });
    }
    if (url.pathname === "/v1/agent/conversations:open") {
      const body = state.requests.at(-1).body;
      if (body.selectionToken !== "fixture-selection" || body.workspace === undefined) {
        return json(response, 422, { code: "INVALID_REQUEST" });
      }
      const conversation = {
        id: script.conversationId ?? "conv-1",
        revision: 1,
        executionMode: "full_access",
        workspace: {
          name: "workspace",
          canonicalPath: script.canonicalPath ?? process.env.FAKE_CANONICAL_PATH ?? "",
        },
        usage: {},
        turns: [],
      };
      state.conversations.set(conversation.id, conversation);
      return json(response, 201, conversation);
    }
    const runMatch = /^\/v1\/agent\/conversations\/([^/]+)\/runs:stream$/.exec(url.pathname);
    if (runMatch !== null) {
      const runId = script.runId ?? "run-1";
      state.runs.set(runId, { events: [], done: false });
      response.writeHead(200, {
        "Content-Type": "text/event-stream",
        "X-Run-Id": runId,
      });
      const events = script.events ?? [];
      for (const [index, event] of events.entries()) {
        response.write(`id: ${runId}:${index + 1}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
        if (script.disconnectAfter === index + 1) {
          // 半关闭：只结束可写侧，客户端读到的仍是一个正常结束的响应。
          response.end();
          return;
        }
      }
      response.end();
      return;
    }
    const cancelMatch = /^\/v1\/agent\/conversations\/([^/]+)\/runs\/([^/]+):cancel$/.exec(url.pathname);
    if (cancelMatch !== null) {
      state.cancelled.push(cancelMatch[2]);
      state.cancelledRuns = (state.cancelledRuns ?? new Set()).add(cancelMatch[2]);
      return json(response, 202, { runId: cancelMatch[2], status: "cancelling" });
    }
    const eventsMatch = /^\/v1\/agent\/conversations\/([^/]+)\/runs\/([^/]+)\/events$/.exec(url.pathname);
    if (eventsMatch !== null) {
      if (script.resumeStatus !== undefined && script.resumeStatus !== 200) {
        return json(response, script.resumeStatus, { code: "RUN_STREAM_ENDED" });
      }
      const runId = eventsMatch[2];
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      const events = script.resumeEvents ?? [];
      for (const [index, event] of events.entries()) {
        response.write(`id: ${runId}:${100 + index}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      }
      if (events.some((item) => item.type.startsWith("run.") && item.type !== "run.started")) {
        state.terminalDelivered = true;
      }
      response.end();
      return;
    }
    const conversationMatch = /^\/v1\/agent\/conversations\/([^/]+)$/.exec(url.pathname);
    if (conversationMatch !== null && request.method === "GET") {
      const runId = script.runId ?? "run-1";
      const cancelled = (state.cancelledRuns ?? new Set()).has(runId);
      const status = cancelled && script.status?.afterCancel !== undefined
        ? script.status.afterCancel
        : script.status?.run ?? "completed";
      return json(response, 200, {
        id: conversationMatch[1],
        revision: 1,
        executionMode: "full_access",
        workspace: { name: "workspace", canonicalPath: script.canonicalPath ?? "" },
        usage: {},
        turns: [
          {
            id: "turn-1",
            userMessage: "task",
            status,
            runs: [
              {
                id: runId,
                attempt: 1,
                status,
                usage: {
                  inputTokens: 10,
                  cachedInputTokens: 2,
                  outputTokens: 5,
                  reasoningTokens: 1,
                },
                subAgentRuns: [],
              },
            ],
          },
        ],
      });
    }
    json(response, 404, { code: "NOT_FOUND" });
  }

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    origin: `http://127.0.0.1:${port}`,
    state,
    release() {
      for (const resolve of state.heldResponses ?? []) resolve();
      state.heldResponses = [];
    },
    get detailRequests() {
      return state.records ?? 0;
    },
    get heldResponses() {
      return state.heldResponses ?? [];
    },
    get pendingRecords() {
      return state.pendingRecords ?? 0;
    },
    async close() {
      await new Promise((resolve) => server.close(resolve));
      server.closeAllConnections();
    },
    /** 供 runConversation 使用的服务句柄：stop() 只关闭 HTTP 服务。 */
    serverHandle() {
      return {
        origin: `http://127.0.0.1:${port}`,
        databasePath: "/tmp/fake.sqlite",
        harnessCheckout: "/tmp/fake-harness",
        async stop() {
          return { stopped: true, forced: false };
        },
      };
    },
  };
}

function json(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(body));
}

function readBody(request) {
  return new Promise((resolve) => {
    let text = "";
    request.on("data", (chunk) => { text += chunk; });
    request.on("end", () => resolve(text === "" ? undefined : safeParse(text)));
  });
}

function safeParse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** 构造与 Harness 一致的事件 envelope。 */
let seqCounter = 0;
export function event(type, data = {}, extra = {}) {
  seqCounter += 1;
  return { v: 1, runId: extra.runId ?? "run-1", seq: seqCounter, type, data, ...extra };
}

export function runCompleted(stopReason = "final", steps = 3) {
  return event("run.completed", {
    steps,
    stopReason,
    usage: { inputTokens: 10, outputTokens: 5 },
  });
}

export function runError(code = "MODEL_UNAVAILABLE") {
  return event("run.error", { code, message: "model down" });
}
