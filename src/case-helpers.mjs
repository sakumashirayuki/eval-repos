/**
 * case.json 解析与归一化的共享工具。
 * 放在独立模块是为了让 scenarios/* 和 case.mjs 都能导入，避免循环依赖。
 */
import { isAbsolute, resolve } from "node:path";

export const ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
export const COMMIT_PATTERN = /^[0-9a-f]{40}$/;
export const CHECK_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
export const SESSION_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
export const MEMORY_STATUSES = ["ready", "truncated", "unavailable", "any"];

/** 跨会话记忆题目按会话声明步数；没写顶层 maxSteps 时的默认单会话上限。 */
export const DEFAULT_STEP_LIMIT = 20;

export class InvalidConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = "InvalidConfigError";
  }
}

export function validateSampleSource(repository, label, fail) {
  if (repository?.sample !== undefined) {
    if (repository.url !== undefined || repository.baseCommit !== undefined) fail(`${label} must specify only one of sample or url/baseCommit`);
    if (typeof repository.sample !== "string" || !ID_PATTERN.test(repository.sample)) {
      fail(`${label}.sample must be a sample directory name`);
    }
  } else {
    if (typeof repository?.baseCommit !== "string" || !COMMIT_PATTERN.test(repository.baseCommit)) {
      fail(`${label}.baseCommit must be a full 40-character commit hash`);
    }
    if (repository?.url !== undefined && typeof repository.url !== "string") {
      fail(`${label}.url must be an HTTPS Git URL`);
    } else if (typeof repository?.url === "string") {
      try {
        const parsed = new URL(repository.url);
        if (!repository.url.startsWith("https://") || parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash) {
          fail(`${label}.url must be an HTTPS Git URL without credentials or query parameters`);
        }
      } catch {
        fail(`${label}.url must be an HTTPS Git URL`);
      }
    }
  }
}

/** 校验 timeoutSeconds 与 limits.* 四个超时，所有题型共用。 */
export function validateLimits(definition, fail) {
  const timeoutSeconds = definition?.timeoutSeconds;
  if (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds <= 0) {
    fail("timeoutSeconds must be a positive integer");
  }
  for (const [name, value] of [
    ["prepareTimeoutSeconds", definition?.limits?.prepareTimeoutSeconds],
    ["installTimeoutSeconds", definition?.limits?.installTimeoutSeconds],
    ["gradingTimeoutSeconds", definition?.limits?.gradingTimeoutSeconds],
    ["cleanupTimeoutSeconds", definition?.limits?.cleanupTimeoutSeconds],
  ]) {
    if (!Number.isSafeInteger(value) || value <= 0) {
      fail(`limits.${name} must be a positive integer`);
    }
  }
}

/**
 * 校验一组 check（来源可能是 acceptance.checks 或 memory.checks）。
 * 两种题型的 check 结构一致，只是来源标签不同。
 */
export function validateChecks(checks, label, fail) {
  if (!Array.isArray(checks) || checks.length === 0) {
    fail(`${label} must be a non-empty array`);
    return;
  }
  const seenChecks = new Set();
  const seenTests = new Map();
  for (const [index, check] of checks.entries()) {
    const where = `${label}[${index}]`;
    if (typeof check?.id !== "string" || !CHECK_ID_PATTERN.test(check.id)) {
      fail(`${where}.id must be a lower-kebab-case string`);
      continue;
    }
    if (seenChecks.has(check.id)) fail(`duplicate check id: ${check.id}`);
    seenChecks.add(check.id);
    if (!Array.isArray(check.testFiles) || check.testFiles.length === 0) {
      fail(`${where}.testFiles must be a non-empty array`);
    }
    for (const [kind, names] of [
      ["FAIL_TO_PASS", check.FAIL_TO_PASS],
      ["PASS_TO_PASS", check.PASS_TO_PASS],
    ]) {
      if (!Array.isArray(names)) {
        fail(`${where}.${kind} must be an array`);
        continue;
      }
      for (const name of names) {
        if (typeof name !== "string" || name.trim() === "") {
          fail(`${where}.${kind} contains a non-string test name`);
          continue;
        }
        if (seenTests.has(name)) {
          fail(`test name "${name}" is declared in both ${seenTests.get(name)} and ${where}.${kind}`);
          continue;
        }
        seenTests.set(name, `${where}.${kind}`);
      }
    }
    if (
      Array.isArray(check.FAIL_TO_PASS) &&
      Array.isArray(check.PASS_TO_PASS) &&
      check.FAIL_TO_PASS.length + check.PASS_TO_PASS.length === 0
    ) {
      fail(`${where} declares no tests`);
    }
  }
}

/** 校验 acceptance.constraints（仅标准题型支持）。 */
export function validateConstraints(constraints, fail) {
  if (constraints === undefined) return;
  if (!Array.isArray(constraints)) {
    fail("acceptance.constraints must be an array when present");
    return;
  }
  const constraintIds = new Set();
  for (const [index, constraint] of constraints.entries()) {
    const label = `acceptance.constraints[${index}]`;
    if (typeof constraint?.id !== "string" || !CHECK_ID_PATTERN.test(constraint.id)) {
      fail(`${label}.id must be a lower-kebab-case string`);
      continue;
    }
    if (constraintIds.has(constraint.id)) fail(`duplicate constraint id: ${constraint.id}`);
    constraintIds.add(constraint.id);
    if (!["no-new-dependencies", "typecheck"].includes(constraint.type)) {
      fail(`${label}.type must be no-new-dependencies or typecheck`);
    }
    const command = constraint.command;
    if (typeof command?.argv?.[0] !== "string" || command.argv[0] === "") {
      fail(`${label}.command.argv must start with a program name`);
    }
    if (typeof command?.pattern !== "string" || command.pattern === "") {
      fail(`${label}.command.pattern must be a non-empty string`);
    }
    validateCommand(command, `${label}.command`, fail);
  }
}

export function validateCommand(command, label, fail) {
  if (command === undefined) return;
  if (!Array.isArray(command.argv) || command.argv.length === 0) {
    fail(`${label}.argv must be a non-empty array`);
  } else if (command.argv.some((argument) => typeof argument !== "string")) {
    fail(`${label}.argv must contain strings only`);
  }
  if (command.cwd !== undefined && !isRelativePath(command.cwd)) {
    fail(`${label}.cwd must stay inside the workspace`);
  }
  if (
    command.timeoutSeconds !== undefined &&
    (!Number.isSafeInteger(command.timeoutSeconds) || command.timeoutSeconds <= 0)
  ) {
    fail(`${label}.timeoutSeconds must be a positive integer`);
  }
  if (command.expectedExitCodes !== undefined) {
    if (
      !Array.isArray(command.expectedExitCodes) ||
      command.expectedExitCodes.some((code) => !Number.isSafeInteger(code))
    ) {
      fail(`${label}.expectedExitCodes must be an array of integers`);
    }
  }
}

export function normalizeCommand(command) {
  if (command === undefined) return undefined;
  return {
    argv: [...command.argv],
    cwd: normalizeRelative(command.cwd ?? "."),
    timeoutSeconds: command.timeoutSeconds,
    expectedExitCodes: command.expectedExitCodes ?? [0],
  };
}

export function isRelativePath(path) {
  return typeof path === "string" && !isAbsolute(path) && !path.split("/").includes("..");
}

function normalizeRelative(path) {
  const normalized = resolve("/", path).slice(1);
  return normalized === "" ? "." : normalized;
}
