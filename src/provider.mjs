import { join } from "node:path";

import { prepareCaseSamples } from "./sample-sources.mjs";
import { buildFingerprint } from "./fingerprint.mjs";
import { pathExists, writeJsonFile } from "./files.mjs";
import { gradeAttempt } from "./grading.mjs";
import { runConversation, startHarness } from "./harness.mjs";
import { loadCase } from "./case.mjs";
import { loadLocalConfig, loadProfile } from "./local-config.mjs";
import { evalPath, repoRelative } from "./paths.mjs";
import { caseHashOf, gitCommit } from "./preflight.mjs";
import { selectScenario } from "./scenarios/index.mjs";
import { createAttemptResult, failAttempt, finishAttempt } from "./scenarios/scenario-support.mjs";
import { toEvaluation } from "./result.mjs";

/** Promptfoo 通过 vars.caseId / vars.profile 选择题目对应的评测场景。 */
export default class HarnessProvider {
  constructor(options = {}) {
    this.providerId = options.id ?? "harness";
  }

  id() {
    return this.providerId;
  }

  async callApi(_prompt, context = {}) {
    const vars = context.vars ?? {};
    const attempt = await createAttempt({ caseId: vars.caseId, profileName: vars.profile });
    try {
      const evaluation = await executeAttempt({
        ...attempt,
        test: context.test,
        options: context.options ?? {},
        abortSignal: context.abortSignal,
      });
      return {
        output: evaluation.persistence.error === undefined
          ? `评测执行完成：outcome=${evaluation.persistence.evaluation.outcome}`
          : `评测执行异常：${evaluation.persistence.error}`,
        metadata: {
          ...(evaluation.persistence.error === undefined
            ? { evaluation: evaluation.persistence.evaluation }
            : { evaluationError: evaluation.persistence.error }),
          attempt: attempt.attemptId,
          resultPath: repoRelative(attempt.resultPath),
        },
      };
    } catch (error) {
      // 意外异常也要留下证据目录，然后以 Provider error 返回。
      const errorPath = join(attempt.directory, "artifacts", "provider-error.json");
      await writeJsonFile(errorPath, {
        message: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : null,
      });
      return {
        error: `评测执行异常：${error instanceof Error ? error.message : String(error)}`,
        metadata: { attempt: attempt.attemptId, errorPath: repoRelative(errorPath) },
      };
    }
  }
}

/**
 * 分配尝试目录：`results/attempt-NNN/`，序号在本进程内递增并跳过已存在目录，
 * 保证重复执行各自从相同 baseCommit 重新开始。
 */
export async function createAttempt({ caseId, profileName, resultsRoot = evalPath("results") }) {
  const attemptId = await nextAttemptId(resultsRoot);
  const directory = join(resultsRoot, attemptId);
  const [caseDefinition, profile, localConfig] = await Promise.all([
    loadCase(caseId),
    loadProfile(profileName),
    loadLocalConfig(),
  ]);
  return {
    attemptId,
    directory,
    resultPath: join(directory, "result.json"),
    caseDefinition,
    profile,
    localConfig,
  };
}

async function nextAttemptId(resultsRoot) {
  for (let index = 1; index < 100_000; index += 1) {
    const candidate = `attempt-${String(index).padStart(3, "0")}`;
    if (!(await pathExists(join(resultsRoot, candidate)))) return candidate;
  }
  throw new Error("No free attempt directory under results/.");
}

/**
 * 一次 Provider 调用最多执行一次验收阶段。所有异常在内部收口，
 * 返回已经落盘的证据摘要（result.json 与 evidence.json），由断言映射成 Promptfoo 评分。
 *
 * 这里只做场景无关的编排：建指纹 → 选场景 → 写 attempt.json 清单 →
 * 交给场景执行 → 持久化结果。具体场景逻辑全部在 src/scenarios/ 下注册。
 */
export async function executeAttempt({
  attemptId,
  directory,
  resultPath,
  caseDefinition,
  profile,
  localConfig,
  test = {},
  options = {},
  abortSignal,
  harnessStarter = startHarness,
  harnessRun = runConversation,
  grader = gradeAttempt,
  memoryHooks = {},
  comparison,
}) {
  const startedAt = Date.now();
  const artifactsDirectory = join(directory, "artifacts");
  const attemptFile = join(directory, "attempt.json");
  const resultFile = join(directory, "evidence.json");
  const caseHash = await caseHashOf(caseDefinition.directory);
  const external = comparison && comparison.harness !== "westie";
  const harnessCheckout = external ? null : localConfig.harnessCheckout ?? "";
  const harnessCommit = !harnessCheckout ? null : await gitCommit(harnessCheckout);
  const evalCommit = await gitCommit(evalPath());
  let preparationError;
  try {
    ({ caseDefinition, localConfig } = await prepareCaseSamples({ caseDefinition, localConfig, directory, evalCommit }));
  } catch (error) {
    preparationError = error;
  }
  const fingerprint = await buildFingerprint({
    evalCommit,
    caseDefinition,
    caseHash,
    harnessCheckout,
    harnessCommit,
    profile,
    nodeVersion: process.version,
    localConfig,
  });

  const scenario = selectScenario(caseDefinition.definition);
  if (comparison) {
    if (scenario.id !== "standard") throw new Error("Harness comparison requires a standard case");
    fingerprint.harness = comparison.harness;
    fingerprint.harnessVersion = comparison.version ?? harnessCommit;
    fingerprint.modelSource = comparison.fetchImpl ? "mock" : "api.deepseek.com";
    fingerprint.deepseekPricePerMillion = comparison.fetchImpl ? null : localConfig.deepseekPricePerMillion ?? null;
    fingerprint.isolatedHome = true;
    fingerprint.skillInventoryDigest = null;
  }
  const manifest = await scenario.buildManifest({
    attemptId,
    caseDefinition,
    profile,
    fingerprint,
    promptfooTimeoutMs: test.timeout ?? null,
  });
  await writeJsonFile(attemptFile, manifest);

  let persistence;
  if (preparationError !== undefined) {
    const result = createAttemptResult({ caseDefinition, attemptId, fingerprint });
    failAttempt(result, preparationError);
    finishAttempt(result, startedAt);
    persistence = { result, evaluation: toEvaluation(result) };
  } else {
    persistence = await scenario.run({
      attemptId,
      directory,
      artifactsDirectory,
      caseDefinition,
      profile,
      localConfig,
      options,
      abortSignal,
      fingerprint,
      harnessStarter,
      harnessRun,
      grader,
      hooks: memoryHooks,
      comparison,
    });
  }
  await writeJsonFile(resultFile, persistence.evaluation);
  await writeJsonFile(resultPath, persistence.result);
  return { persistence, resultFile };
}
