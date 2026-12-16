import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "node:util";

import { requestMetrics, toolMetrics } from "./comparison-metrics.mjs";
import { readJsonLines, writeJsonFile } from "./files.mjs";
import { startModelGateway } from "./model-gateway.mjs";
import { opencode } from "./opencode.mjs";
import { pi } from "./pi.mjs";

export const harnesses = ["westie", "opencode", "pi"];

export async function startComparison({ comparison, localConfig, profile, workspacePath }) {
  const { harness, fetchImpl } = comparison;
  if (!harnesses.includes(harness) || profile.provider !== "deepseek" || profile.model !== "deepseek-flash") {
    throw new Error("Expected Westie, OpenCode or Pi with deepseek-flash");
  }
  const rates = fetchImpl ? null : localConfig.deepseekPricePerMillion;
  if (rates != null && (typeof rates.currency !== "string" || !rates.currency ||
      ![rates.input, rates.cached, rates.output].every((x) => Number.isFinite(x) && x >= 0))) {
    throw new Error("deepseekPricePerMillion requires currency, input, cached and output");
  }
  const credentials = fetchImpl
    ? { DEEPSEEK_API_KEY: "offline", TAVILY_API_KEY: "offline" }
    : parseEnv(await readFile(localConfig.credentialsFile, "utf8"));
  const home = await mkdtemp(join(tmpdir(), "compare-"));
  let gateway;
  async function close() {
    try { await gateway?.close(); }
    finally { await rm(home, { recursive: true, force: true }); }
  }
  try {
    gateway = await startModelGateway({ profile, apiKey: credentials.DEEPSEEK_API_KEY, fetchImpl });
    const environment = {
      HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_CACHE_HOME: join(home, ".cache"),
      XDG_DATA_HOME: join(home, ".local/share"), XDG_STATE_HOME: join(home, ".local/state"),
      PATH: process.env.PATH.split(":").filter((dir) => !dir.endsWith("/node_modules/.bin")).join(":"),
      LANG: process.env.LANG ?? "en_US.UTF-8",
    };
    let cli;
    if (harness === "westie") {
      if (!credentials.TAVILY_API_KEY) throw new Error("Missing TAVILY_API_KEY for Westie");
      environment.TAVILY_API_KEY = credentials.TAVILY_API_KEY;
      environment.DEEPSEEK_BASE_URL = gateway.baseURL;
      environment.DEEPSEEK_API_KEY = gateway.apiKey;
    } else {
      const configure = harness === "pi" ? pi : opencode;
      cli = await configure({ home, workspacePath, profile, baseURL: gateway.baseURL, apiKey: gateway.apiKey });
    }
    return { gateway, environment, cli, close, workspacePath, rates };
  } catch (error) {
    await close();
    throw error;
  }
}

export async function finishComparison(runtime, artifactsDirectory, result, startedAt) {
  await runtime.close();
  const { calls, rejected } = runtime.gateway;
  await writeJsonFile(join(artifactsDirectory, "model-calls.json"), { calls, rejected, rates: runtime.rates ?? null });
  result.artifacts.modelCalls = "artifacts/model-calls.json";
  const events = await readJsonLines(join(artifactsDirectory, "harness-events.ndjson"));
  const metrics = result.metrics;
  Object.assign(metrics, requestMetrics(calls, runtime.rates), toolMetrics(events, runtime.workspacePath, startedAt, metrics.runDurationMs));
  if (runtime.cli) {
    metrics.toolCalls = events.filter((e) => e.type === "tool").length;
    if (runtime.cli.command === "pi") metrics.compactions = events.filter((e) => e.type === "compaction").length;
  }
  if (rejected.length) throw new Error(rejected[0]);
}
