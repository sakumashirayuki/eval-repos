/**
 * 标准评测场景：单工作副本上的一次尝试。
 *
 * 一个场景同时声明 schema 校验（validate/normalize）与执行流程（buildManifest/run），
 * 由 scenarios/index.mjs 的 selectScenario 统一选择。
 */
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { anySignal, workspaceEnv } from "../attempt-env.mjs";
import {
  isRelativePath,
  validateSampleSource,
  validateChecks,
  validateCommand,
  validateConstraints,
  normalizeCommand,
} from "../case-helpers.mjs";
import { compactionCount, processMetrics, usageFromDiagnostic } from "../fingerprint.mjs";
import { gradeAttempt, summarizeOutcome } from "../grading.mjs";
import {
  HarnessRunError,
  RunTimeoutError,
  cancelRun,
  classifyTerminal,
  runConversation,
  startHarness,
  stopServer,
  waitForTerminal,
} from "../harness.mjs";
import { assertPreparationMatches, preflight } from "../preflight.mjs";
import { toEvaluation } from "../result.mjs";
import { writeJsonFile } from "../files.mjs";
import {
  attemptEnvironment,
  baseManifest,
  createAttemptResult,
  failAttempt,
  finishAttempt,
} from "./scenario-support.mjs";
import {
  collectArtifacts,
  createAcceptanceWorkspace,
  createWorkspace,
  installDependencies,
  runHarnessCommand,
} from "../workspace.mjs";

export const standardScenario = {
  id: "standard",

  /** 没有 memory 段的题目都走标准场景。 */
  matches: (definition) => definition?.memory === undefined,

  validate(definition, fail) {
    const repository = definition?.repository;
    if (typeof repository?.name !== "string" || repository.name.trim() === "") {
      fail("repository.name must be a non-empty string");
    }
    validateSampleSource(repository, "repository", fail);
    for (const command of ["prepare", "install", "run"]) {
      validateCommand(repository?.[command], `repository.${command}`, fail);
    }
    if (
      repository?.install !== undefined &&
      (!Array.isArray(repository.install.argv) || repository.install.argv.length === 0)
    ) {
      fail("repository.install.argv must be a non-empty argv array");
    }
    if (!Number.isSafeInteger(definition?.maxSteps) || definition.maxSteps <= 0) {
      fail("maxSteps must be a positive integer");
    }
    const workspace = definition?.acceptance?.vitestWorkspace;
    if (workspace !== undefined && (!workspace || !isRelativePath(workspace))) {
      fail("acceptance.vitestWorkspace must be a relative directory inside the workspace");
    }
    validateChecks(definition?.acceptance?.checks, "acceptance.checks", fail);
    validateConstraints(definition?.acceptance?.constraints, fail);
  },

  normalize(definition) {
    const repository = definition.repository;
    const checks = definition.acceptance.checks;
    const constraints = definition.acceptance.constraints ?? [];
    return {
      repository: {
        name: repository.name,
        ...(repository.sample === undefined
          ? { url: repository.url, baseCommit: repository.baseCommit }
          : { sample: repository.sample }),
        prepare: normalizeCommand(repository.prepare),
        install: normalizeCommand(repository.install),
        run: normalizeCommand(repository.run),
      },
      maxSteps: definition.maxSteps,
      vitestWorkspace: definition.acceptance.vitestWorkspace,
      checks: checks.map((check) => ({
        id: check.id,
        testFiles: check.testFiles,
        FAIL_TO_PASS: check.FAIL_TO_PASS,
        PASS_TO_PASS: check.PASS_TO_PASS,
      })),
      constraints: constraints.map((constraint) => ({
        id: constraint.id,
        type: constraint.type,
        command: normalizeCommand(constraint.command),
      })),
      prepareExpect: definition.prepareExpect,
    };
  },

  buildManifest({ attemptId, caseDefinition, profile, fingerprint, promptfooTimeoutMs }) {
    return {
      ...baseManifest({ attemptId, caseDefinition, profile, fingerprint, promptfooTimeoutMs }),
      maxSteps: caseDefinition.maxSteps,
    };
  },

  run: runStandardAttempt,
};

/**
 * 执行体：预检 → 克隆独立副本并装依赖 → 起独立 Harness 跑单会话任务 →
 * 停服留证 → 在验收副本跑题目声明的测试与约束 → 汇总结果。
 */
async function runStandardAttempt({
  attemptId,
  directory,
  artifactsDirectory,
  caseDefinition,
  profile,
  localConfig,
  options = {},
  abortSignal,
  fingerprint,
  harnessStarter = startHarness,
  harnessRun = runConversation,
  grader = gradeAttempt,
}) {
  const startedAt = Date.now();
  const result = createAttemptResult({
    caseDefinition,
    attemptId,
    fingerprint,
    metrics: { runDurationMs: null, modelRetries: null, compactions: null },
  });

  let server;
  let runContext;
  // 本次尝试的 Harness 环境：profile 决定模型与窗口，local.json 提供凭据位置。
  const harnessEnvironment = attemptEnvironment(localConfig, profile);
  try {
    // 1. 预检：配置、样本、Harness 构建。失败在任何模型调用之前停止。
    await preflight({ caseDefinition, localConfig, profile });

    // 2. 准备代码：从 baseCommit 创建独立 clone，安装锁定依赖，核对准备检查。
    const workspacePath = join(directory, "workspace");
    await createWorkspace({
      repositoryPath: localConfig.repositories[caseDefinition.repository.name],
      baseCommit: caseDefinition.repository.baseCommit,
      workspacePath,
      timeoutMs: 300_000,
    });
    const env = workspaceEnv(localConfig, profile);
    await installDependencies({
      workspacePath,
      installCommand: caseDefinition.repository.install,
      env,
      timeoutMs: caseDefinition.limits.installTimeoutSeconds * 1000,
    });
    const preparation = {};
    for (const name of ["prepare", "run"]) {
      const command = caseDefinition.repository[name];
      if (command === undefined) continue;
      preparation[name] = await runHarnessCommand(command, { workspacePath, env });
    }
    await writeJsonFile(join(artifactsDirectory, "preparation.json"), preparation);
    assertPreparationMatches(caseDefinition, preparation);
    result.status.preparation = "ok";

    // 3. 执行任务：独立服务与数据库，创建会话、发任务、记录事件。
    server = await harnessStarter({
      harnessCheckout: localConfig.harnessCheckout,
      workspacePath,
      attemptDirectory: directory,
      credentialsFile: localConfig.credentialsFile ?? undefined,
      environment: harnessEnvironment,
      ...(options.disconnectAfterEvents === undefined
        ? {}
        : { disconnectAfterEvents: options.disconnectAfterEvents }),
    });
    const runTimeoutMs = caseDefinition.timeoutSeconds * 1000;
    const timeoutController = new AbortController();
    const timer = setTimeout(() => timeoutController.abort(new Error("run budget exhausted")), runTimeoutMs);

    const signal = anySignal([timeoutController.signal, abortSignal]);
    const runStartedAt = Date.now();
    try {
      runContext = await harnessRun(server, {
        input: await readFile(join(caseDefinition.directory, "prompt.md"), "utf8"),
        maxSteps: caseDefinition.maxSteps,
        workspacePath,
        signal,
        artifactsDirectory,
        eventLogPath: join(artifactsDirectory, "harness-events.ndjson"),
        ...(options.disconnectAfterEvents === undefined
          ? {}
          : { disconnectAfterEvents: options.disconnectAfterEvents }),
      });
    } catch (error) {
      if (timeoutController.signal.aborted) {
        throw new RunTimeoutError(`Run 超出 ${caseDefinition.timeoutSeconds}s 预算`, {});
      }
      throw error;
    } finally {
      clearTimeout(timer);
      result.metrics.runDurationMs = Date.now() - runStartedAt;
      result.artifacts.events = "artifacts/harness-events.ndjson";
    }

    result.conversationId = runContext.conversationId;
    result.runId = runContext.runId;
    result.artifacts.conversation = "artifacts/conversation.json";

    if (runContext.persistedRun.status === "running") {
      // 预算耗尽：取消并正常清理，记任务失败。
      await cancelRun(server, runContext.conversationId, runContext.runId);
      await waitForTerminal(server, runContext.conversationId, runContext.runId, 30_000);
    }
    const terminal = classifyTerminal(runContext);
    result.status.run = terminal.status;
    result.status.stopReason = terminal.stopReason;
    if (terminal.errorCode !== undefined) result.errors.push(terminal.errorCode);
    result.reason = terminal.reason;
    result.metrics = {
      ...result.metrics,
      ...usageFromDiagnostic(runContext.diagnostic, runContext.runId),
      ...(await processMetrics(join(artifactsDirectory, "harness-events.ndjson"))),
      compactions: compactionCount(runContext.diagnostic),
      steps: runContext.persistedRun.status === "completed"
        ? (runContext.stream.terminal?.data?.steps ?? null)
        : null,
    };

    // 4. 停止与留证：关闭服务，保存诊断、完整工作副本、变更清单与 diff。
    const stop = await stopServer(server, directory, caseDefinition.limits.cleanupTimeoutSeconds);
    server = undefined;
    result.status.cleanup = stop.stopped ? "ok" : "error";
    if (!stop.stopped) throw new HarnessRunError(`Harness 未能停止：${JSON.stringify(stop)}`);
    await writeJsonFile(join(artifactsDirectory, "diagnostic.json"), runContext.diagnostic);

    const artifacts = await collectArtifacts(workspacePath);
    await writeJsonFile(join(artifactsDirectory, "changes.json"), {
      head: artifacts.head,
      changedFiles: artifacts.changedFiles,
    });
    await writeFile(join(artifactsDirectory, "changes.diff"), artifacts.diff, "utf8");
    result.artifacts.changes = "artifacts/changes.json";
    result.artifacts.diff = "artifacts/changes.diff";
    result.artifacts.diagnostic = "artifacts/diagnostic.json";

    // 5. 验收：复制产物到验收副本后执行题目声明的测试与约束。
    if (terminal.status !== "completed" || terminal.stopReason !== "final") {
      // 任务没有正常完成：评分不产生有效判定，检查项记 skipped，整次记 failed。
      result.checks = caseDefinition.checks.concat(
        caseDefinition.constraints.map((constraint) => ({ id: constraint.id })),
      ).map((check) => ({
        id: check.id,
        status: "skipped",
        score: null,
        reason: `Run 未正常完成（${terminal.reason}），未执行验收`,
        details: {},
        evidence: [{ path: "artifacts/harness-events.ndjson" }],
      }));
    } else {
      const acceptanceWorkspacePath = join(directory, "acceptance-workspace");
      await createAcceptanceWorkspace(workspacePath, acceptanceWorkspacePath);
      await installDependencies({
        workspacePath: acceptanceWorkspacePath,
        installCommand: caseDefinition.repository.install,
        env,
        timeoutMs: caseDefinition.limits.installTimeoutSeconds * 1000,
      });
      const grading = await grader({
        caseDefinition,
        attemptDirectory: directory,
        acceptanceWorkspacePath,
        repositoryPath: localConfig.repositories[caseDefinition.repository.name],
        env,
      });
      result.checks = grading.checks;
    }

    result.outcome = summarizeOutcome(result.checks);
    result.status.grading = "ok";
  } catch (error) {
    failAttempt(result, error);
  } finally {
    if (server !== undefined) {
      const stop = await stopServer(server, directory, caseDefinition.limits.cleanupTimeoutSeconds);
      result.status.cleanup = stop.stopped ? "ok" : "error";
    }
    finishAttempt(result, startedAt);
  }

  const evaluation = toEvaluation(result);
  return { evaluation, result };
}
