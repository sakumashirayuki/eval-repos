import assert from "node:assert/strict";
import { test } from "node:test";
import { startModelGateway } from "../src/model-gateway.mjs";

const profile = { model: "deepseek-flash", modelCapacity: { maxOutputTokens: 128, contextWindowTokens: 1024 } };

test("validates, normalizes and accounts for a streamed completion", async () => {
  const upstream = async (_url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(body.model, profile.model);
    assert.deepEqual(body.thinking, { type: "disabled" });
    assert.equal(body.max_tokens, 128);
    assert.equal(body.stream_options.include_usage, true);
    const payload = [
      `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ function: { name: "read" } }] } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 11, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 3 } } })}\n\n`,
      "data: [DONE]\n\n",
    ].join("");
    return new Response(payload, { headers: { "content-type": "text/event-stream" } });
  };
  const gateway = await startModelGateway({ profile, apiKey: "upstream", fetchImpl: upstream });
  try {
    const response = await fetch(`${gateway.baseURL}/chat/completions`, {
      method: "POST", headers: { authorization: `Bearer ${gateway.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ model: profile.model, stream: true, tools: [{ function: { name: "bash" } }] }),
    });
    assert.equal(response.status, 200);
    assert.match(await response.text(), /\[DONE\]/);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(gateway.calls.length, 1);
    assert.deepEqual(gateway.calls[0].tools, ["read"]);
    assert.equal(gateway.calls[0].cachedInputTokens, 3);
  } finally { await gateway.close(); }
});

test("rejects invalid gateway requests without contacting upstream", async () => {
  let contacted = false;
  const gateway = await startModelGateway({ profile, apiKey: "upstream", fetchImpl: async () => { contacted = true; throw new Error("unexpected"); } });
  try {
    const response = await fetch(`${gateway.baseURL}/chat/completions`, { method: "POST", body: JSON.stringify({ model: profile.model, stream: true }) });
    assert.equal(response.status, 401);
    assert.equal(contacted, false);
    assert.equal(gateway.calls.length, 0);
  } finally { await gateway.close(); }
});

test("blocks a different model, preserves tool payload and counts two same-name calls across SSE chunks", async (t) => {
  let upstream;
  const gateway = await startModelGateway({ profile, apiKey: "secret", fetchImpl: async (url, init) => {
    upstream = { url, body: JSON.parse(init.body), authorization: init.headers.authorization };
    const data = { choices: [{ delta: { tool_calls: [0, 1].map((index) => ({ index, function: { name: "read" } })) } }] };
    const bytes = Buffer.from(`data: ${JSON.stringify(data)}\r\n\r\ndata: [DONE]\r\n\r\n`);
    return new Response(new ReadableStream({ start(controller) {
      controller.enqueue(bytes.subarray(0, 10));
      controller.enqueue(bytes.subarray(10));
      controller.close();
    } }));
  } });
  t.after(() => gateway.close());
  const post = (model) => fetch(gateway.baseURL + "/chat/completions", {
    method: "POST", headers: { authorization: "Bearer " + gateway.apiKey },
    body: JSON.stringify({ model, stream: true, messages: [{ role: "user", content: "private" }],
      max_completion_tokens: 9, thinking: { type: "enabled" }, tools: [{ function: { name: "read" } }] }),
  });
  assert.equal((await post("other")).status, 400);
  assert.equal(upstream, undefined);
  assert.equal(gateway.rejected.length, 1);
  await (await post(profile.model)).text();
  assert.equal(upstream.authorization, "Bearer secret");
  assert.equal(upstream.url, "https://api.deepseek.com/chat/completions");
  assert.equal(upstream.body.messages[0].content, "private");
  assert.equal(upstream.body.tools[0].function.name, "read");
  assert.equal(upstream.body.max_completion_tokens, undefined);
  assert.equal(upstream.body.max_tokens, 128);
  assert.equal(upstream.body.thinking.type, "disabled");
  assert.deepEqual(gateway.calls[0].tools, ["read", "read"]);
  assert.doesNotMatch(JSON.stringify(gateway.calls), /private|secret/);
});
