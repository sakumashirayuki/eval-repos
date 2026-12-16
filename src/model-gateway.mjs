import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { pipeline } from "node:stream/promises";
import { json } from "node:stream/consumers";
import { StringDecoder } from "node:string_decoder";

const UPSTREAM_URL = "https://api.deepseek.com/chat/completions";

// 三个 Harness 均使用一次性凭据。只记录请求元数据与用量，逐块透传原始 SSE。
export async function startModelGateway({ profile, apiKey, fetchImpl = fetch }) {
  if (!apiKey) throw new Error("Missing DEEPSEEK_API_KEY");
  const token = randomBytes(24).toString("hex");
  const calls = [];
  const rejected = [];
  const shutdown = new AbortController();
  const server = createServer((req, res) => {
    forward(req, res).catch(() => {
      if (res.headersSent) res.destroy();
      else res.writeHead(502).end("Upstream request failed");
    });
  });

  async function forward(req, res) {
    if (req.headers.authorization !== `Bearer ${token}`) return res.writeHead(401).end();
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") return res.writeHead(404).end();
    const body = await json(req).catch(() => null);
    if (body?.model !== profile.model || body.stream !== true) {
      rejected.push("Expected streaming request for " + profile.model);
      return res.writeHead(400).end(rejected.at(-1));
    }
    const call = {
      model: body.model, startMs: Date.now(), endMs: null, status: null,
      thinking: "disabled", maxTokens: profile.modelCapacity.maxOutputTokens,
      requestedMaxTokens: body.max_tokens ?? body.max_completion_tokens ?? null,
      requestedThinking: body.thinking?.type ?? null,
      inputTokens: null, cachedInputTokens: null, outputTokens: null, reasoningTokens: null, tools: [],
    };
    calls.push(call);
    delete body.max_completion_tokens;
    body.max_tokens = call.maxTokens;
    body.thinking = { type: call.thinking };
    body.stream_options = { ...body.stream_options, include_usage: true };
    const controller = new AbortController();
    res.once("close", () => controller.abort());
    try {
      const upstream = await fetchImpl(UPSTREAM_URL, {
        method: "POST", redirect: "error",
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.any([controller.signal, shutdown.signal]),
      });
      call.status = upstream.status;
      res.writeHead(upstream.status, { "content-type": upstream.headers.get("content-type") ?? "text/event-stream" });
      if (!upstream.ok) return res.end(await upstream.text());
      await pipeline(upstream.body, (source) => countUsage(source, call), res);
    } catch (error) {
      call.interrupted = true;
      throw error;
    } finally {
      call.endMs = Date.now();
    }
  }

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    baseURL: `http://127.0.0.1:${server.address().port}/v1`, apiKey: token, calls, rejected,
    async close() {
      shutdown.abort();
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      });
    },
  };
}

async function* countUsage(source, call) {
  const decoder = new StringDecoder();
  let buffer = "";
  for await (const chunk of source) {
    const lines = (buffer + decoder.write(chunk)).split("\n");
    buffer = lines.pop();
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]" || !data) continue;
      const { usage, choices } = JSON.parse(data);
      if (usage) {
        call.inputTokens = usage.prompt_tokens ?? null;
        call.cachedInputTokens = usage.prompt_cache_hit_tokens ?? usage.prompt_tokens_details?.cached_tokens ?? null;
        call.outputTokens = usage.completion_tokens ?? null;
        call.reasoningTokens = usage.completion_tokens_details?.reasoning_tokens ?? null;
      }
      for (const tool of choices?.[0]?.delta?.tool_calls ?? []) {
        if (tool.function?.name) call.tools[tool.index ?? 0] = tool.function.name;
      }
    }
    yield chunk;
  }
}
