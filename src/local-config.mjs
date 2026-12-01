import { readFile } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";

import { readJsonFile } from "./files.mjs";
import { evalPath } from "./paths.mjs";
import { InvalidConfigError } from "./case.mjs";

/**
 * 本机配置：Harness checkout、样本路径映射、凭据文件位置。
 * 只在这里读取本机路径，其他模块拿到的是解引用后的绝对路径。
 */
export async function loadLocalConfig({
  path = evalPath("local.json"),
  required = true,
} = {}) {
  let raw;
  try {
    raw = await readJsonFile(path);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    if (!required) {
      return { repositories: {} };
    }
    throw new InvalidConfigError(
      `Missing ${path}. Copy local.example.json to local.json and fill in local paths.`,
    );
  }
  const problems = [];
  // 两种场景都需要本机 Harness checkout（标准场景预检、记忆场景服务启动）。
  if (raw.harnessCheckout !== undefined && (typeof raw.harnessCheckout !== "string" || !isAbsolute(raw.harnessCheckout))) {
    problems.push("harnessCheckout must be an absolute path");
  }
  const repositories = raw.repositories ?? {};
  for (const [name, path_] of Object.entries(repositories)) {
    if (typeof path_ !== "string" || !isAbsolute(path_)) {
      problems.push(`repositories.${name} must be an absolute path`);
    }
  }
  if (
    raw.credentialsFile !== undefined && raw.credentialsFile !== null &&
    !isAbsolute(raw.credentialsFile)
  ) {
    problems.push("credentialsFile must be an absolute path");
  }
  if (problems.length > 0) {
    throw new InvalidConfigError(`Invalid local.json:\n- ${problems.join("\n- ")}`);
  }
  return raw;
}

export async function loadProfile(name, { root = evalPath("profiles") } = {}) {
  if (typeof name !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(name)) {
    throw new InvalidConfigError(`Invalid profile name: ${String(name)}`);
  }
  const profile = await readJsonFile(resolve(root, `${name}.json`));
  const problems = [];
  if (typeof profile.provider !== "string" || profile.provider === "") {
    problems.push("provider must be a non-empty string");
  }
  if (typeof profile.model !== "string" || profile.model === "") {
    problems.push("model must be a non-empty string");
  }
  for (const key of ["contextWindowTokens", "maxOutputTokens"]) {
    const value = profile.modelCapacity?.[key];
    if (!Number.isSafeInteger(value) || value <= 0) {
      problems.push(`modelCapacity.${key} must be a positive integer`);
    }
  }
  const compaction = profile.compaction ?? {};
  for (const key of ["bytesPerToken", "summaryBudgetRatio", "compactionRecentPairs"]) {
    if (compaction[key] === undefined) continue;
    if (typeof compaction[key] !== "number" || !Number.isFinite(compaction[key])) {
      problems.push(`compaction.${key} must be a number`);
    }
  }
  if (problems.length > 0) {
    throw new InvalidConfigError(`Invalid profile "${name}":\n- ${problems.join("\n- ")}`);
  }
  return { name, ...profile, compaction };
}

/** 凭据文件是 --env-file 格式；适配器只检查可读性，内容由 Harness 进程自己加载。 */
export async function assertCredentialsReadable(path) {
  if (path === undefined || path === null) return;
  try {
    await readFile(path);
  } catch (error) {
    throw new InvalidConfigError(`Cannot read credentialsFile ${path}: ${error.message}`);
  }
}
