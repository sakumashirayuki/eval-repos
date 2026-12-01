/**
 * 跨会话记忆评测场景：一次尝试内按 case.json 的 memory.sessions 跑多会话编排。
 *
 * 一个场景同时声明 schema 校验（validate/normalize）与执行流程（buildManifest/run），
 * 由 scenarios/index.mjs 的 selectScenario 统一选择。
 */
import { join } from "node:path";

import {
  COMMIT_PATTERN,
  MEMORY_STATUSES,
  SESSION_ID_PATTERN,
  validateChecks,
  validateCommand,
  normalizeCommand,
} from "../case-helpers.mjs";
import { writeJsonFile } from "../files.mjs";
import { gradeDevelopmentSession } from "../memory-development.mjs";
import {
  prepareMemoryEnvironment,
  prepareMemoryHarness,
  runMemorySessions,
} from "../memory-flow.mjs";
import { gradeMemoryAttempt } from "../memory-grading.mjs";
import { caseHashOf } from "../preflight.mjs";
import { toEvaluation } from "../result.mjs";
import {
  attemptEnvironment,
  baseManifest,
  createAttemptResult,
  failAttempt,
  finishAttempt,
} from "./scenario-support.mjs";

/**
 * 各判分器要求显式声明的判分 token 字段。判分器直接用这些 token 做文本匹配，
 * 漏配会得到空数组并静默通过，因此在解析期按 evaluator 强制非空。
 * 未列出的 evaluator（truncated-visible / cost-compare 等）不使用 token。
 */
const REQUIRED_TOKEN_FIELDS = {
  "memory-write": ["tokens"],
  "shared-recall": ["tokens"],
  development: ["tokens"],
  forgotten: ["tokens"],
  isolation: ["tokens"],
  "truncated-recall": ["tokens"],
  "job-completed": ["tokens"],
  "updated-recall": ["oldTokens", "newTokens"],
};

export const memoryScenario = {
  id: "memory",

  /** 有 memory 段的题目走记忆场景。 */
  matches: (definition) => definition?.memory !== undefined,

  validate(definition, fail) {
    validateMemorySection(definition.memory, fail);
    // 记忆题用 memory.checks，与 acceptance.checks 互斥。
    if (definition?.acceptance?.checks !== undefined) {
      fail("acceptance.checks and memory.checks are mutually exclusive");
    }
    // 记忆题不支持 acceptance.constraints。
    if (definition?.acceptance?.constraints !== undefined) {
      fail("acceptance.constraints are not supported for memory cases");
    }
    // maxSteps 可选（按会话声明步数），但若提供必须为正整数。
    if (definition?.maxSteps !== undefined && (!Number.isSafeInteger(definition.maxSteps) || definition.maxSteps <= 0)) {
      fail("maxSteps must be a positive integer when present");
    }
    validateChecks(definition?.memory?.checks, "memory.checks", fail);
  },

  normalize(definition) {
    const memory = definition.memory;
    return {
      memory: {
        evaluator: memory.evaluator,
        repositories: memory.repositories ?? {},
        sessions: memory.sessions.map((session) => ({
          id: session.id,
          workspace: session.workspace,
          steps: session.steps,
          seed: normalizeCommand(session.seed),
          setup: normalizeCommand(session.setup),
          isolated: session.isolated === true,
          prompt: session.prompt,
          memoryStatus: session.memoryStatus,
          expect: session.expect === undefined
            ? undefined
            : { files: session.expect.files ?? [] },
        })),
        setup: normalizeCommand(memory.setup),
        serverOptions: memory.serverOptions ?? {},
        singleServer: memory.singleServer === true,
        checks: (memory.checks ?? []).map((check) => ({
          id: check.id,
          evaluator: check.evaluator,
          testFiles: check.testFiles ?? [],
          FAIL_TO_PASS: check.FAIL_TO_PASS ?? [],
          PASS_TO_PASS: check.PASS_TO_PASS ?? [],
          runStarted: check.runStarted,
          facts: check.facts,
          session: check.session,
          writeSession: check.writeSession,
          updateSession: check.updateSession,
          forgetSession: check.forgetSession,
          historySession: check.historySession,
          sourceSession: check.sourceSession,
          summarySession: check.summarySession,
          fact: check.fact,
          tokens: check.tokens,
          file: check.file,
          answerOnly: check.answerOnly,
          targetLine: check.targetLine,
          keepFact: check.keepFact,
          keepTokens: check.keepTokens,
          oldFact: check.oldFact,
          oldTokens: check.oldTokens,
          newFact: check.newFact,
          newTokens: check.newTokens,
          summaryFact: check.summaryFact,
          summaryTokens: check.summaryTokens,
          expectSummary: check.expectSummary,
          base: check.base,
          expectIndexLines: check.expectIndexLines,
          expectIndexSha256: check.expectIndexSha256,
          baseline: check.baseline,
          cost: check.cost,
          unrelatedTask: check.unrelatedTask,
        })),
        components: {
          overrides: (memory.components?.overrides ?? []).map((component) => ({
            id: component.id,
            evaluator: component.evaluator,
            baseline: component.baseline,
            session: component.session,
          })),
        },
      },
    };
  },

  buildManifest: buildMemoryManifest,

  run: runMemoryAttempt,
};

/**
 * 会话后处理器注册表：key 必须与 check.evaluator 同名。
 *
 * 注意后处理器**不打分**，只在会话跑完后补采判分所需的证据——例如 development
 * 要拿 Agent 的代码产物实际跑一遍独立验收测试，结果在会话进行中还不存在。
 * 处理结果挂到会话的 `<evaluator>Acceptance` 属性上；真正打分的是
 * memory-evaluators.mjs 的 MEMORY_EVALUATORS 表里同名判分器
 * （development → evaluateDevelopment），由它读取该属性给 check 定论。
 * 哪种 check 需要会后取证由 case.json 的 evaluator 声明驱动，不按 caseId 硬编码。
 */
const SESSION_POSTPROCESSORS = {
  development: async (session, context) =>
    gradeDevelopmentSession({
      session,
      caseDefinition: context.caseDefinition,
      attemptDirectory: context.directory,
      env: { ...process.env, ...context.environment },
    }),
};

/**
 * 按 memory.checks 的 evaluator 找到需要后处理的会话并执行。
 * 同一 (会话, evaluator) 只执行一次；仅对正常跑完的会话处理，异常收口到属性里，
 * 交由判分函数按 error 处理。
 */
export async function runSessionPostprocessors(
  { caseDefinition, sessions, directory, environment },
  processors = SESSION_POSTPROCESSORS,
) {
  const targets = new Map();
  for (const check of caseDefinition.memory?.checks ?? []) {
    if (typeof check.evaluator !== "string" || typeof check.session !== "string") continue;
    // 多数判分器（写入/召回/忘记…）只靠会话过程证据，没有注册后处理器。
    if (processors[check.evaluator] === undefined) continue;
    const key = `${check.session}\u0000${check.evaluator}`;
    if (!targets.has(key)) targets.set(key, { sessionId: check.session, evaluator: check.evaluator });
  }
  for (const { sessionId, evaluator } of targets.values()) {
    const session = sessions.find((item) => item.id === sessionId);
    if (session?.status !== "completed" || session.runStatus !== "completed" || session.stopReason !== "final") {
      continue;
    }
    try {
      // 属性名约定：`<evaluator>Acceptance`，同名判分器按这个名字读取。
      session[`${evaluator}Acceptance`] = await processors[evaluator](session, {
        caseDefinition,
        directory,
        environment,
      });
    } catch (error) {
      session[`${evaluator}Acceptance`] = {
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
}

/**
 * memory 段 schema 校验，在题目解析期（任何 attempt 之前）执行：配置是出题人手写的，
 * 写错属于配置错误，不能拖到克隆仓库、调用模型之后才以执行错误暴露。问题通过 fail
 * 收集、一次性报出（不遇错即抛），避免改一处跑一次昂贵的评测。
 * 覆盖：sessions / repositories / serverOptions / singleServer / checks / components / setup。
 */
function validateMemorySection(section, fail) {
  const label = "memory";
  const sessions = section.sessions;
  const seenSessions = new Set();
  if (!Array.isArray(sessions) || sessions.length === 0) {
    fail(`${label}.sessions must be a non-empty array`);
  } else {
    for (const [index, session] of sessions.entries()) {
      const where = `${label}.sessions[${index}]`;
      if (typeof session?.id !== "string" || !SESSION_ID_PATTERN.test(session.id)) {
        fail(`${where}.id must be a lower-kebab-case string`);
        continue;
      }
      if (seenSessions.has(session.id)) fail(`duplicate session id: ${session.id}`);
      seenSessions.add(session.id);
      if (typeof session.workspace !== "string" || session.workspace.trim() === "") {
        fail(`${where}.workspace must be a non-empty string`);
      }
      // prompt 与产出文件路径都限制在题目目录 / 工作区内：禁止 .. 与绝对路径，
      // 防止 case 配置（或被改名的题目）读到工作区之外的文件。
      if (
        typeof session.prompt !== "string" ||
        !/^[\w./-]+\.md$/.test(session.prompt) ||
        session.prompt.split("/").includes("..")
      ) {
        fail(`${where}.prompt must be a Markdown file inside the case directory`);
      }
      if (session.steps !== undefined && (!Number.isSafeInteger(session.steps) || session.steps <= 0)) {
        fail(`${where}.steps must be a positive integer`);
      }
      validateCommand(session.seed, `${where}.seed`, fail);
      validateCommand(session.setup, `${where}.setup`, fail);
      if (session.isolated !== undefined && typeof session.isolated !== "boolean") {
        fail(`${where}.isolated must be a boolean when present`);
      }
      // 同上：产出文件路径不得逃出会话工作区。
      for (const [index, file] of (session.expect?.files ?? []).entries()) {
        if (typeof file !== "string" || file.startsWith("/") || file.split("/").includes("..")) {
          fail(`${where}.expect.files[${index}] must be a relative path inside the workspace`);
        }
      }
    }
  }
  const repositories = section.repositories ?? {};
  if (typeof repositories !== "object" || Array.isArray(repositories)) {
    fail(`${label}.repositories must be an object`);
  } else {
    for (const [name, repository] of Object.entries(repositories)) {
      if (!SESSION_ID_PATTERN.test(name)) fail(`${label}.repositories.${name} key must be lower-kebab-case`);
      // 必须是完整 40 位 hash：短 hash/分支名会随仓库更新漂移，破坏基线可复现性，
      // 且非法值要等 git checkout 才暴露（几分钟的克隆白跑）。
      if (typeof repository?.baseCommit !== "string" || !COMMIT_PATTERN.test(repository.baseCommit)) {
        fail(`${label}.repositories.${name}.baseCommit must be a full 40-character commit hash`);
      }
    }
  }
  validateCommand(section.setup, `${label}.setup`, fail);
  if (section.serverOptions !== undefined
    && (typeof section.serverOptions !== "object" || Array.isArray(section.serverOptions) || section.serverOptions === null)) {
    fail(`${label}.serverOptions must be an object when present`);
  } else if (section.serverOptions !== undefined) {
    // 白名单与评测入口 eval-server-any.mjs 保持一致：只允许 process 沙箱执行器。
    // 未知键必须报错而不是忽略——否则拼错的键静默失效，服务按默认沙箱启动后
    // 会以难定位的 Operation not permitted 失败。
    for (const [key, value] of Object.entries(section.serverOptions)) {
      if (key !== "sandboxRunner") fail(`${label}.serverOptions.${key} is not supported`);
      if (value !== "process") fail(`${label}.serverOptions.sandboxRunner supports only "process"`);
    }
  }
  if (section.singleServer !== undefined && typeof section.singleServer !== "boolean") {
    fail(`${label}.singleServer must be a boolean when present`);
  }
  const checks = section.checks;
  if (Array.isArray(checks)) {
    for (const [index, check] of checks.entries()) {
      const where = `${label}.checks[${index}]`;
      if (typeof check?.evaluator !== "string" || check.evaluator.trim() === "") {
        fail(`${where}.evaluator must be a non-empty string`);
      }
      const status = check?.runStarted?.memory?.status;
      if (status !== undefined && !MEMORY_STATUSES.includes(status)) {
        fail(`${where}.runStarted.memory.status must be one of ${MEMORY_STATUSES.join("/")}`);
      }
      // 判分 token 强制非空：判分器直接拿它做文本匹配，漏配时空数组与任何文本
      // 比较都会"通过"（vacuum pass），等于题目静默放水。
      for (const field of REQUIRED_TOKEN_FIELDS[check?.evaluator] ?? []) {
        const value = check?.[field];
        if (!Array.isArray(value) || value.length === 0
          || value.some((token) => typeof token !== "string" || token.trim() === "")) {
          fail(`${where}.${field} must be a non-empty array of non-empty strings`);
        }
      }
    }
  }
  const components = section.components;
  if (components !== undefined) {
    if (typeof components !== "object" || Array.isArray(components)) {
      fail(`${label}.components must be an object`);
    } else {
      for (const [index, component] of (components.overrides ?? []).entries()) {
        const where = `${label}.components.overrides[${index}]`;
        if (typeof component?.evaluator !== "string" || component.evaluator.trim() === "") {
          fail(`${where}.evaluator must be a non-empty string`);
        }
        if (typeof component?.baseline !== "string" || component.baseline.trim() === "") {
          fail(`${where}.baseline must be a non-empty string`);
        }
      }
    }
  }
}

async function runMemoryAttempt({
  attemptId,
  directory,
  artifactsDirectory,
  caseDefinition,
  profile,
  localConfig,
  abortSignal,
  fingerprint,
  hooks = {},
}) {
  const {
    prepareHarness = prepareMemoryHarness,
    prepareEnvironment = prepareMemoryEnvironment,
    runSessions = runMemorySessions,
    gradeMemory = gradeMemoryAttempt,
    cleanup,
    harnessStarter,
    sessionRunner,
  } = hooks;
  const startedAt = Date.now();
  const result = {
    ...createAttemptResult({
      caseDefinition,
      attemptId,
      fingerprint,
      metrics: { sessions: null, memoryToolCalls: null, modelCalls: null },
    }),
    components: [],
    costNotes: [],
    warnings: [],
    sessions: [],
  };
  const environment = attemptEnvironment(localConfig, profile);
  let harness = null;
  let prepared = null;
  try {
    // 1. 本机共享 Harness checkout：核验构建并在尝试目录渲染评测专用入口。
    harness = await prepareHarness({
      caseDefinition,
      localConfig,
      directory,
      environment,
      artifactsDirectory,
      abortSignal,
    });
    result.status.preparation = "ok";

    // 2. 隔离环境：独立 clone、linked worktree、每次尝试独立的记忆根目录。
    prepared = await prepareEnvironment({
      caseDefinition,
      localConfig,
      directory,
      environment,
      artifactsDirectory,
      abortSignal,
    });
    result.artifacts.memorySetup = caseDefinition.memory.setup === undefined
      ? null
      : "artifacts/memory-setup.json";

    // 3. 依次执行会话：每个会话的事件、原始帧、提示词与记忆快照都留证。
    const execution = await runSessions({
      harnessCheckout: harness.checkout,
      // prepareMemoryHarness 渲染好的评测入口（尝试目录下的绝对路径）。
      entry: harness.entry,
      serverOptions: caseDefinition.memory.serverOptions ?? {},
      // 默认每个会话一个服务进程，一个进程只绑一个目录。
      ...(caseDefinition.memory.singleServer === true ? { singleServer: true } : {}),
      caseDefinition,
      environment,
      directory,
      preparedSessions: prepared.sessions,
      memoryRoot: prepared.memoryRoot,
      localConfig,
      abortSignal,
      ...(harnessStarter === undefined ? {} : { serverStarter: harnessStarter }),
      ...(sessionRunner === undefined ? {} : { sessionRunner }),
    });
    const sessions = execution.sessions ?? [];
    // 会话后处理：由 check 的 evaluator 驱动（例如 development 的独立验收），与具体 caseId 无关。
    await runSessionPostprocessors({ caseDefinition, sessions, directory, environment });
    await writeJsonFile(join(artifactsDirectory, "sessions-raw.json"), sessions);
    result.sessions = sessions;
    result.artifacts.sessions = "artifacts/memory-sessions.json";
    result.artifacts.events = sessions.map((session) => session.artifacts?.events).filter(Boolean);
    const first = sessions.find(
      (session) => typeof session.conversationId === "string" && session.conversationId !== "",
    );
    result.conversationId = first?.conversationId ?? "";
    result.runId = first?.runId ?? "";
    const notCompleted = sessions.filter((session) => session.status !== "completed");
    if (notCompleted.length > 0) {
      result.status.run = "error";
      result.reason = `会话未全部正常完成：${
        notCompleted.map((session) => `${session.id}=${session.status}`).join(", ")
      }`;
      for (const session of notCompleted) {
        result.errors.push(`SESSION_${session.id.toUpperCase().replace(/-/g, "_")}_${String(session.status).toUpperCase()}`);
      }
    } else {
      result.status.run = "ok";
    }
    result.metrics = { ...result.metrics, ...memoryMetrics(sessions) };

    // 4. 判分：检查项决定整题结果；成本对照只作为组件项展示。
    const grading = await gradeMemory({
      caseDefinition,
      sessions,
      attemptDirectory: directory,
      artifactsDirectory,
    });
    result.checks = grading.checks;
    result.components = grading.components ?? [];
    result.costNotes = grading.notes ?? [];
    result.artifacts.memoryChecks = "artifacts/memory-checks.json";
    result.outcome = grading.outcome === "error"
      ? "error"
      : grading.outcome === "passed" && result.status.run === "ok"
        ? "passed"
        : "failed";
    result.status.grading = "ok";
    result.reason = result.reason ?? summarizeMemoryReasons(grading.checks);
  } catch (error) {
    failAttempt(result, error);
  } finally {
    try {
      if (prepared !== null) await (cleanup === undefined ? prepared.cleanup() : cleanup(prepared));
    } catch (error) {
      result.errors.push(`CLEANUP_FAILED: ${error instanceof Error ? error.message : String(error)}`);
    }
    finishAttempt(result, startedAt);
  }
  return { evaluation: toMemoryEvaluation(result), result };
}

/** 记忆场景的 attempt.json 清单：被测 Harness 复用本机 checkout，指纹与标准场景一致。 */
async function buildMemoryManifest({
  attemptId,
  caseDefinition,
  profile,
  fingerprint,
  promptfooTimeoutMs,
}) {
  return {
    ...baseManifest({
      attemptId,
      caseDefinition,
      profile,
      fingerprint: { ...fingerprint, caseHash: await caseHashOf(caseDefinition.directory) },
      promptfooTimeoutMs,
    }),
    stepLimit: caseDefinition.stepLimit,
    memory: {
      sessions: caseDefinition.memory.sessions.map((session) => ({
        id: session.id,
        workspace: session.workspace,
        prompt: session.prompt,
        steps: session.steps ?? caseDefinition.stepLimit,
      })),
      checks: caseDefinition.memory.checks.map((check) => ({
        id: check.id,
        evaluator: check.evaluator,
      })),
      serverOptions: caseDefinition.memory.serverOptions ?? {},
      singleServer: caseDefinition.memory.singleServer === true,
    },
  };
}

/** 结果摘要：与本地判分同一外壳，额外带组件项与成本对照说明。 */
export function toMemoryEvaluation(result) {
  const base = toEvaluation(result);
  const checkSummary = base.checks.map(
    (check) => `${check.id}=${check.status}${check.reason === null ? "" : `（${check.reason}）`}`,
  );
  return {
    ...base,
    checkSummary,
    ...(result.components === undefined || result.components.length === 0
      ? {}
      : { components: result.components }),
    ...(result.costNotes === undefined || result.costNotes.length === 0
      ? {}
      : { costNotes: result.costNotes }),
    ...(result.warnings === undefined || result.warnings.length === 0
      ? {}
      : { warnings: result.warnings }),
    ...(result.sessions === undefined || result.sessions.length === 0
      ? {}
      : { sessions: result.sessions.map(summarizeSession) }),
  };
}

/** 会话级摘要：够判断发生了什么，不带原始大文本。 */
function summarizeSession(session) {
  return {
    id: session.id,
    status: session.status,
    workspaceKind: session.workspaceKind,
    canonicalPath: session.canonicalPath,
    projectKey: session.projectKey,
    conversationId: session.conversationId ?? null,
    runId: session.runId ?? null,
    stopReason: session.stopReason ?? null,
    steps: session.steps ?? null,
    durationMs: session.durationMs ?? null,
    memoryStatus: session.memoryStatus ?? null,
    memoryToolCalls: (session.memoryToolCalls ?? []).map((call) => ({
      action: call.input?.action ?? null,
      file: call.input?.file ?? null,
      start_line: call.input?.start_line ?? null,
      status: call.status ?? null,
      errorCode: call.errorCode ?? null,
    })),
    inputTokens: sumOrNull(session.modelCalls?.map((call) => call.inputTokens) ?? []),
    toolCalls: Array.isArray(session.toolCalls) ? session.toolCalls.length : null,
    memoryFiles: (session.memorySnapshot?.files ?? []).map((file) => ({
      name: file.name,
      bytes: file.bytes,
      lines: file.lines,
      sha256: file.sha256,
    })),
    error: session.reason ?? session.error ?? null,
  };
}

function sumOrNull(values) {
  if (!Array.isArray(values) || values.length === 0) return null;
  let total = 0;
  for (const value of values) {
    if (!Number.isSafeInteger(value)) return null;
    total += value;
  }
  return total;
}

function memoryMetrics(sessions) {
  const completed = sessions.filter((session) => session.status === "completed");
  const allCalls = completed.flatMap((session) => session.modelCalls ?? []);
  return {
    sessions: sessions.length,
    inputTokens: sumOrNull(allCalls.map((call) => call.inputTokens)),
    cachedInputTokens: sumOrNull(allCalls.map((call) => call.cachedInputTokens ?? 0)),
    outputTokens: sumOrNull(allCalls.map((call) => call.outputTokens ?? 0)),
    reasoningTokens: sumOrNull(allCalls.map((call) => call.reasoningTokens ?? 0)),
    toolCalls: completed.reduce((total, session) => total + (session.toolCalls?.length ?? 0), 0),
    memoryToolCalls: completed.reduce((total, session) => total + (session.memoryToolCalls?.length ?? 0), 0),
    modelCalls: completed.reduce((total, session) => total + (session.modelCallsCount ?? 0), 0),
  };
}

function summarizeMemoryReasons(checks) {
  const failed = checks.filter((check) => check.status !== "passed");
  if (failed.length === 0) return null;
  return failed.map((check) => `${check.id}: ${check.reason ?? check.status}`).join("；");
}
