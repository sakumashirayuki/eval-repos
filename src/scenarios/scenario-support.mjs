/**
 * 场景共用的尝试外壳：环境组装、result 初始化/错误收口/收尾计时、attempt.json 公共头。
 *
 * 各场景的阶段流程（预检、克隆、多会话编排、验收）差异是本质性的，留在场景文件；
 * 这里只收敛两个场景逐字重复、与具体题型无关的样板，新增场景时不必再抄一遍。
 */
import { profileEnvironment } from "../attempt-env.mjs";

/** 注入 Harness 进程的环境：本机开关 + profile 模型参数 + 可选 npm cache。 */
export function attemptEnvironment(localConfig, profile) {
  return {
    ...localConfig.runtime?.harnessEnvironment,
    ...profileEnvironment(profile),
    ...(localConfig.runtime?.npmCacheDirectory == null
      ? {}
      : { npm_config_cache: localConfig.runtime.npmCacheDirectory }),
  };
}

/**
 * 一次尝试的 result 基础外壳：场景特有字段（如记忆题的 sessions/components）由场景
 * 在外层展开补充；metrics 的场景特有键通过 metrics 参数并入公共键集合。
 */
export function createAttemptResult({ caseDefinition, attemptId, fingerprint, metrics = {} }) {
  return {
    caseId: caseDefinition.caseId,
    attempt: attemptId,
    outcome: null,
    /** 阶段状态：preparation / run / grading / cleanup，取值 ok 或 error。 */
    status: {},
    conversationId: "",
    runId: "",
    checks: [],
    metrics: {
      durationMs: null,
      inputTokens: null,
      cachedInputTokens: null,
      outputTokens: null,
      reasoningTokens: null,
      toolCalls: null,
      ...metrics,
    },
    fingerprint,
    reason: null,
    errors: [],
    artifacts: {},
  };
}

/**
 * 阶段执行抛错后的统一收口：登记错误名/消息/堆栈，补 preparation/run 默认状态，
 * 整次记为 error。归类为评测链路或环境故障，与"模型未通过检查项"区分。
 */
export function failAttempt(result, error) {
  result.errors.push(error?.name ?? "Error");
  result.reason = error instanceof Error ? error.message : String(error);
  if (error instanceof Error && error.stack !== undefined) result.errors.push(error.stack);
  if (result.status.preparation === undefined) result.status.preparation = "error";
  if (result.status.run === undefined) result.status.run = "not_started";
  result.outcome = "error";
}

/**
 * finally 收尾：总耗时与起止时间戳。临时环境/服务进程的清理各场景不同，
 * 由场景自己的 finally 在调用本函数前完成。
 */
export function finishAttempt(result, startedAt) {
  result.metrics.durationMs = Date.now() - startedAt;
  result.startedAt = new Date(startedAt).toISOString();
  result.finishedAt = new Date().toISOString();
}

/** attempt.json 清单公共头；场景特有段（maxSteps / memory 等）在外层展开补充。 */
export function baseManifest({ attemptId, caseDefinition, profile, fingerprint, promptfooTimeoutMs }) {
  return {
    attemptId,
    caseId: caseDefinition.caseId,
    profile: profile.name,
    fingerprint,
    timeoutSeconds: caseDefinition.timeoutSeconds,
    limits: caseDefinition.limits,
    promptfooTimeoutMs: promptfooTimeoutMs ?? null,
  };
}
