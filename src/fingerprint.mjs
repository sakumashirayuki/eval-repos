import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { readJsonLines, sha256 } from "./files.mjs";

const EVAL_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * 一次尝试的环境指纹：决定“两批结果能不能直接比较”的版本信息。
 * 只记录非敏感内容；凭据值记成指纹，不落原文。
 */
export async function buildFingerprint({
  caseDefinition,
  caseHash,
  harnessCheckout,
  harnessCommit,
  profile,
  nodeVersion,
  localConfig,
}) {
  return {
    caseId: caseDefinition.caseId,
    caseHash,
    evalCommit: await gitHead(EVAL_ROOT),
    harnessCommit,
    harnessCheckout,
    // 跨会话记忆题目在 memory.repositories 里按仓库声明基线提交。
    baseCommit: caseDefinition.repository?.baseCommit ?? caseDefinition.memory?.harness?.baseCommit ?? null,
    sampleRepository: caseDefinition.repository?.name ??
      Object.keys(caseDefinition.memory?.repositories ?? {}).sort().join(","),
    profile: profile.name,
    profileDigest: sha256(JSON.stringify(profile)),
    nodeVersion,
    harnessLockDigest: harnessCheckout === undefined || harnessCheckout === null
      ? null
      : await optionalDigest(join(harnessCheckout, "package-lock.json")),
    harnessEnvironmentDigest: sha256(
      JSON.stringify(sortedEntries(localConfig?.runtime?.harnessEnvironment ?? {})),
    ),
    skillInventoryDigest: await skillInventoryDigest(),
  };
}

export async function gitHead(directory) {
  const { runCommand } = await import("./exec.mjs");
  // 评测仓库本身可能还没初始化 Git（例如第一次运行），此时把版本号记为空。
  const result = await runCommand(["git", "rev-parse", "HEAD"], {
    cwd: directory,
    timeoutMs: 15_000,
  }).catch(() => ({ exitCode: null, stdout: "" }));
  return result.exitCode === 0 ? result.stdout.trim() : null;
}

async function optionalDigest(path) {
  try {
    return sha256(await readFile(path));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

/**
 * 用户级 Skill / MCP 配置只记录文件列表与非敏感字段，不读取凭据值。
 * 变化时结果标记为不可直接比较。
 */
async function skillInventoryDigest() {
  const { homedir } = await import("node:os");
  const { readdir } = await import("node:fs/promises");
  const home = homedir();
  const entries = [];
  for (const directory of [join(home, ".agents", "skills"), join(home, ".claude", "skills")]) {
    try {
      for (const name of await readdir(directory)) entries.push(`${directory}/${name}`);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  let mcp = null;
  try {
    mcp = JSON.parse(await readFile(join(home, ".agents", "mcp.json"), "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const mcpSummary = mcp === null
    ? null
    : Object.keys(mcp.mcpServers ?? mcp.servers ?? {}).sort();
  return sha256(JSON.stringify({ entries: entries.sort(), mcpServers: mcpSummary }));
}

function sortedEntries(object) {
  return Object.keys(object).sort().map((key) => [key, object[key]]);
}

/** 从诊断导出里取父 Run 的用量，子 Run 不重复累加。 */
export function usageFromDiagnostic(diagnostic, runId) {
  for (const turn of diagnostic?.conversation?.turns ?? []) {
    for (const run of turn.runs ?? []) {
      if (run.id !== runId) continue;
      const usage = run.usage ?? {};
      return {
        inputTokens: usage.inputTokens ?? null,
        cachedInputTokens: usage.cachedInputTokens ?? null,
        outputTokens: usage.outputTokens ?? null,
        reasoningTokens: usage.reasoningTokens ?? null,
      };
    }
  }
  return { inputTokens: null, cachedInputTokens: null, outputTokens: null, reasoningTokens: null };
}

/** 从事件日志统计过程指标；缺失时返回 null，不按 0 记。 */
export async function processMetrics(eventLogPath) {
  const records = await readJsonLines(eventLogPath);
  if (records.length === 0) {
    return { toolCalls: null, modelRetries: null, interactions: null, events: null };
  }
  let toolCalls = 0;
  let modelRetries = 0;
  let interactions = 0;
  let events = 0;
  for (const record of records) {
    if (record.event === undefined) continue;
    events += 1;
    if (record.subAgent !== undefined) continue;
    if (record.event.type === "tool.started") toolCalls += 1;
    else if (record.event.type === "interaction.required") interactions += 1;
    else if (record.event.type === "model.retrying") modelRetries += 1;
  }
  return { toolCalls, modelRetries, interactions, events };
}

/** 压缩次数取自诊断导出。 */
export function compactionCount(diagnostic) {
  const compactions = diagnostic?.conversation?.contextCompactions;
  return Array.isArray(compactions) ? compactions.length : null;
}
