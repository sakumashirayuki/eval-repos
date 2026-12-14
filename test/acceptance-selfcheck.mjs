#!/usr/bin/env node
/**
 * 题目自检：从每道题声明的 baseCommit 重新克隆一份副本，安装依赖，跑一遍判分。
 * 断言每个 FAIL_TO_PASS 在起始版本失败、每个 PASS_TO_PASS 在起始版本通过，
 * 并核对 case.json 声明的准备检查结果。
 *
 *   node test/acceptance-selfcheck.mjs [caseId ...]
 */
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";

import { prepareCaseSamples } from "../src/sample-sources.mjs";
import { loadCase } from "../src/case.mjs";
import { runCommand } from "../src/exec.mjs";
import { gradeAttempt, collectTestOutcomes } from "../src/grading.mjs";
import { loadLocalConfig } from "../src/local-config.mjs";
import {
  createAcceptanceWorkspace,
  createWorkspace,
  inspectSample,
  installDependencies,
} from "../src/workspace.mjs";

const caseIds = process.argv.slice(2);
const localConfig = await loadLocalConfig({ required: false });
const cases = caseIds.length > 0
  ? await Promise.all(caseIds.map((caseId) => loadCase(caseId)))
  : [await loadCase("order-errors")];

let failures = 0;
const record = (ok, message) => {
  if (!ok) failures += 1;
  process.stdout.write(`   ${ok ? "ok  " : "FAIL"} ${message}\n`);
};

for (const definition of cases) {
  const scratch = process.env.EVAL_SELFCHECK_DIR ?? await mkdtemp(
    join(tmpdir(), `eval-selfcheck-${definition.caseId}-`),
  );
  try {
    await mkdir(scratch, { recursive: true });
    const { caseDefinition, localConfig: preparedConfig } = await prepareCaseSamples({
      caseDefinition: definition, localConfig, directory: scratch,
    });
    const repositoryPath = preparedConfig.repositories[caseDefinition.repository.name];
    process.stdout.write(`\n== ${caseDefinition.caseId} @ ${caseDefinition.repository.baseCommit}\n`);
    await inspectSample(repositoryPath, caseDefinition.repository.baseCommit);
    const workspacePath = join(scratch, "workspace");
    const acceptanceWorkspacePath = join(scratch, "acceptance-workspace");
    const env = { ...process.env, CI: "1" };

    await createWorkspace({
      repositoryPath,
      baseCommit: caseDefinition.repository.baseCommit,
      workspacePath,
    });
    await installDependencies({
      workspacePath,
      installCommand: caseDefinition.repository.install,
      env,
      timeoutMs: caseDefinition.repository.install.timeoutSeconds * 1000,
    });
    for (const name of ["prepare", "run"]) {
      const command = caseDefinition.repository[name];
      if (command === undefined) continue;
      const result = await runCommand(command.argv, {
        cwd: join(workspacePath, command.cwd),
        env,
        timeoutMs: command.timeoutSeconds * 1000,
      });
      const expected = caseDefinition.prepareExpect?.[name]?.exitCode ?? 0;
      record(
        result.exitCode === expected,
        `准备检查 ${name} exit=${result.exitCode}（预期 ${expected}）`,
      );
    }

    // 起始版本本身就是“产物”：复制成验收副本并安装依赖后判分。
    await createAcceptanceWorkspace(workspacePath, acceptanceWorkspacePath);
    await installDependencies({
      workspacePath: acceptanceWorkspacePath,
      installCommand: caseDefinition.repository.install,
      env,
      timeoutMs: caseDefinition.limits.installTimeoutSeconds * 1000,
    });
    const attemptDirectory = join(scratch, "attempt");
    const grading = await gradeAttempt({
      caseDefinition,
      attemptDirectory,
      acceptanceWorkspacePath,
      repositoryPath,
      env,
    });
    const report = JSON.parse(
      await readFile(join(attemptDirectory, "artifacts", "vitest-report.json"), "utf8"),
    );
    const { outcomes, anomalies } = collectTestOutcomes(report);
    for (const anomaly of anomalies) record(false, anomaly);

    for (const check of grading.checks) {
      const declared = caseDefinition.checks.find((item) => item.id === check.id);
      const constraint = caseDefinition.constraints.find((item) => item.id === check.id);
      if (constraint !== undefined) {
        record(
          check.status === "passed",
          `约束项 ${check.id} 在起始版本满足（${check.reason}）`,
        );
        continue;
      }
      record(check.status !== "error", `检查项 ${check.id} 报告有效（${check.reason}）`);
      for (const name of declared.FAIL_TO_PASS) {
        const status = outcomes.get(name)?.status;
        record(status === "failed", `FAIL_TO_PASS ${name} -> ${status}`);
      }
      for (const name of declared.PASS_TO_PASS) {
        const status = outcomes.get(name)?.status;
        record(status === "passed", `PASS_TO_PASS ${name} -> ${status}`);
      }
    }
  } finally {
    if (process.env.EVAL_SELFCHECK_DIR === undefined) {
      await rm(scratch, { recursive: true, force: true });
    }
  }
}

process.stdout.write(failures === 0 ? "\n自检通过\n" : `\n自检失败：${failures} 项不符合预期\n`);
process.exitCode = failures === 0 ? 0 : 1;
