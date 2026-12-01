/**
 * 尝试执行期共用的环境变量构造与 AbortSignal 合并工具。
 * 从 provider.mjs 平移，供各场景共用，避免场景反向依赖编排入口。
 */

/** 工作副本安装/验收命令使用的环境：继承本机环境并锁定测试态变量。 */
export function workspaceEnv(localConfig, profile) {
  void profile;
  return {
    ...process.env,
    ...(localConfig.runtime?.npmCacheDirectory == null
      ? {}
      : { npm_config_cache: localConfig.runtime.npmCacheDirectory }),
    NODE_ENV: "test",
    CI: "1",
  };
}

/** profile 里的模型与窗口参数通过环境变量交给 Harness。 */
export function profileEnvironment(profile) {
  const environment = {
    LLM_PROVIDER: profile.provider,
    AGENT_MODEL_CONTEXT_TOKENS: String(profile.modelCapacity.contextWindowTokens),
    AGENT_MODEL_MAX_OUTPUT_TOKENS: String(profile.modelCapacity.maxOutputTokens),
  };
  if (profile.provider === "deepseek") environment.DEEPSEEK_MODEL = profile.model;
  if (profile.provider === "openai") environment.OPENAI_MODEL = profile.model;
  const compaction = profile.compaction ?? {};
  if (compaction.bytesPerToken !== undefined) {
    environment.AGENT_BYTES_PER_TOKEN = String(compaction.bytesPerToken);
  }
  if (compaction.summaryBudgetRatio !== undefined) {
    environment.AGENT_SUMMARY_BUDGET_RATIO = String(compaction.summaryBudgetRatio);
  }
  if (compaction.compactionRecentPairs !== undefined) {
    environment.AGENT_COMPACTION_RECENT_PAIRS = String(compaction.compactionRecentPairs);
  }
  return environment;
}

/**
 * 合并多个 AbortSignal：任一 signal 中止就中止。
 * 取消来源分别是 Run 预算（超时）与 Promptfoo 中止信号。
 */
export function anySignal(signals) {
  const controllers = [];
  const controller = new AbortController();
  for (const signal of signals) {
    if (signal === undefined) continue;
    if (signal.aborted) {
      controller.abort(signal.reason);
      break;
    }
    const listener = () => controller.abort(signal.reason);
    signal.addEventListener("abort", listener, { once: true });
    controllers.push(() => signal.removeEventListener("abort", listener));
  }
  return controller.signal;
}
