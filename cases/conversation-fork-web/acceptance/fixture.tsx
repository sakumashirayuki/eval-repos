import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, vi } from "vitest";
import App from "sample-root/web/src/App";

export const root = "parent",
  child = "branch",
  leaf = "nested";
export const api = "/v1/agent/conversations";
export const chain = [
  { id: root, title: "排查支付失败", forkSeq: null },
  { id: child, title: "核对重试策略", forkSeq: 1 },
  { id: leaf, title: "检查幂等键", forkSeq: 3 },
];
const at = "2026-12-14T01:00:00.000Z";
const usage = {
  calls: 0,
  unmeasuredCalls: 0,
  inputTokens: 0,
  cachedInputTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
};

export function turn(seq: number, question: string, reply?: string) {
  const status = reply === undefined ? "running" : "completed";
  return {
    id: "turn-" + seq,
    userMessage: question,
    assistantMessage: reply,
    status,
    openingSeq: seq,
    createdAt: at,
    updatedAt: at,
    runs: [
      {
        id: "run-" + seq,
        attempt: 1,
        firstSeq: seq,
        status,
        createdAt: at,
        updatedAt: at,
        usage,
        steeringMessages: [],
        subAgentRuns: [],
      },
    ],
  };
}
export const first = turn(0, "先查网关", "网关请求超时");
export const answer = turn(2, "能重试吗", "复用原幂等键");
const summary = {
  id: root,
  title: chain[0].title,
  revision: 2,
  executionMode: "workspace_sandbox",
  project: { key: "git:/work/payments/.git", name: "payments", root: "/work/payments" },
  workspace: { name: "payments" },
  archived: false,
  larkBound: false,
  createdAt: at,
  updatedAt: at,
};

export function detail(id: string, overrides: Record<string, unknown> = {}) {
  const index = chain.findIndex((item) => item.id === id);
  const turns = id === root ? [first] : [];
  const inherited = [first, answer].slice(0, index).flatMap((t) => [
    { seq: t.openingSeq, message: { role: "user", content: t.userMessage } },
    { seq: t.openingSeq + 1, message: { role: "assistant", content: t.assistantMessage } },
  ]);
  return {
    ...summary,
    id,
    title: chain[index].title,
    workspace: { name: "payments", canonicalPath: "/work/payments" },
    workspaceStatus: { kind: "main", branch: { status: "unknown" }, availability: { status: "available" } },
    usage,
    turns,
    inherited,
    chain: chain.slice(0, index + 1),
    returns: [],
    anchors: turns.map((t) => ({ seq: t.openingSeq + 1, text: t.assistantMessage, turnId: t.id })),
    defaultForkSeq: id === root ? 1 : null,
    ...overrides,
  };
}
export const json = (data: unknown, status = 200) => Response.json(data, { status });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Route() {
  return (
    <span hidden data-testid="current-route">
      {useLocation().pathname}
    </span>
  );
}

export async function openApp({
  initial = root,
  details,
  handle,
}: {
  initial?: string;
  details: ReturnType<typeof detail>[];
  handle?: (path: string, body: unknown, init: RequestInit) => Response | Promise<Response> | undefined;
}) {
  const requests: { path: string; method: string; body: unknown }[] = [];
  const runs = details.flatMap((d) =>
    d.turns
      .filter((t) => t.status === "running")
      .map((t) => ({
        conversationId: d.id,
        runId: t.runs[0].id,
        state: "running",
        startedAt: at,
      })),
  );
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const request = input instanceof Request ? input : undefined;
    const path = new URL(request?.url ?? String(input), location.href).pathname;
    const method = init.method ?? request?.method ?? "GET";
    const raw = init.body ?? (await request?.text());
    const body = raw ? JSON.parse(String(raw)) : undefined;
    requests.push({ path, body, method });
    const response = handle?.(path, body, { ...init, method });
    if (response) return response;
    if (path === api) return json({ items: [summary], nextCursor: null });
    if (path === "/v1/agent/runs:watch" || path.endsWith("/events")) {
      return new Response(
        new ReadableStream({
          start(controller) {
            if (path.endsWith(":watch")) {
              controller.enqueue(
                new TextEncoder().encode("event: snapshot\ndata: " + JSON.stringify({ runs }) + "\n\n"),
              );
            }
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    }
    const found = details.find((d) => path === api + "/" + d.id);
    return found && method === "GET" ? json(found) : json({}, 404);
  });
  render(
    <MemoryRouter initialEntries={["/conversations/" + initial]}>
      <Route />
      <App />
    </MemoryRouter>,
  );
  await screen.findAllByText(summary.title);
  return requests;
}
