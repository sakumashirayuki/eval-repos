import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";

import { resolveWithin, runCommand, tailLines } from "./exec.mjs";
import { readJsonFile, writeJsonFile } from "./files.mjs";
import { evalPath } from "./paths.mjs";

const RUBRIC = "score = 通过的声明测试数 / 声明测试数；全部声明测试通过才判 passed。";
/** 与约束无关的字段允许改动，依赖约束只比较这些字段。 */
const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
];
const LOCKFILES = ["package-lock.json", "npm-shrinkwrap.json"];

/**
 * 对一次产物做完整验收，返回全部检查项（含约束项）的结果。
 *
 * 参与验收的只有题目目录、产物副本和依赖基线：测试配置由本程序拼装，
 * 产物里被改写的 package.json / 测试配置不参与验收。
 */
export async function gradeAttempt({
  caseDefinition,
  attemptDirectory,
  acceptanceWorkspacePath,
  repositoryPath,
  env,
  runner = runCommand,
}) {
  const artifactsDirectory = join(attemptDirectory, "artifacts");
  const vitest = await prepareVitestRun({
    caseDefinition,
    acceptanceWorkspacePath,
    artifactsDirectory,
  });

  const execution = await runner(vitest.argv, {
    cwd: vitest.cwd,
    env: {
      ...env,
      CURRENT_WORKING_DIRECTORY: acceptanceWorkspacePath,
      EVAL_BASE_REPOSITORY: repositoryPath,
      EVAL_BASE_COMMIT: caseDefinition.repository?.baseCommit,
    },
    timeoutMs: caseDefinition.limits.gradingTimeoutSeconds * 1000,
  });
  await writeJsonFile(join(artifactsDirectory, "acceptance.log"), {
    argv: vitest.argv,
    exitCode: execution.exitCode,
    timedOut: execution.timedOut,
    durationMs: execution.durationMs,
    stdout: execution.stdout,
    stderr: execution.stderr,
  });

  const report = await readVitestReport(vitest.reportPath);
  const evidencePath = relative(attemptDirectory, vitest.reportPath).split("\\").join("/");
  const checks = caseDefinition.checks.map((check) =>
    gradeCheck({ check, checks: caseDefinition.checks, report, execution, evidencePath })
  );
  for (const constraint of caseDefinition.constraints) {
    checks.push(
      await gradeConstraint({
        constraint,
        acceptanceWorkspacePath,
        repositoryPath,
        env,
        artifactsDirectory,
        attemptDirectory,
        runner,
      }),
    );
  }
  return { checks };
}

/** 题目持有验收用例和配置，可指定使用验收副本中的 Vitest。 */
export async function prepareVitestRun({
  caseDefinition,
  acceptanceWorkspacePath,
  artifactsDirectory,
}) {
  await mkdir(acceptanceWorkspacePath, { recursive: true });
  await mkdir(artifactsDirectory, { recursive: true });
  const reportPath = join(artifactsDirectory, "vitest-report.json");
  // 传给 Vitest 的文件列表必须与加载后的题目定义一致（按相对路径排序，去重）。
  const testFiles = [...new Set(caseDefinition.checks.flatMap((check) => check.testFiles))].sort();
  let cwd = acceptanceWorkspacePath;
  let root = caseDefinition.directory;
  let configPath = join(cwd, ".eval-vitest.config.mjs");
  let executable = evalPath("node_modules/vitest/vitest.mjs");
  if (caseDefinition.vitestWorkspace !== undefined) {
    cwd = resolveWithin(acceptanceWorkspacePath, caseDefinition.vitestWorkspace);
    root = cwd;
    configPath = join(caseDefinition.directory, "vitest.config.mjs");
    const require = createRequire(join(cwd, "package.json"));
    const manifest = resolveWithin(await realpath(acceptanceWorkspacePath), require.resolve("vitest/package.json"));
    executable = join(dirname(manifest), "vitest.mjs");
  } else {
    await writeFile(configPath, renderVitestConfig(join(cwd, "src")), "utf8");
  }
  const argv = [
    process.execPath,
    executable,
    "run",
    "--root",
    root,
    "--config",
    configPath,
    "--reporter=json",
    `--outputFile=${reportPath}`,
    "--no-color",
    ...testFiles.map((name) => join(caseDefinition.directory, name)),
  ];
  return { argv, cwd, reportPath, testFiles };
}

/** 测试配置由判分程序生成：产物里的 vitest.config.ts 与 package.json scripts 都不参与。 */
export function renderVitestConfig(acceptanceSourcePath) {
  return [
    "// 由评测仓库的共用判分程序生成，每次验收覆盖。",
    "export default {",
    "  test: {",
    '    include: ["**/*.test.ts"],',
    '    environment: "node",',
    "    globals: false,",
    "  },",
    "  resolve: {",
    "    alias: {",
    `      "order-service-src": ${JSON.stringify(acceptanceSourcePath)},`,
    "    },",
    "  },",
    "};",
    "",
  ].join("\n");
}

async function readVitestReport(reportPath) {
  try {
    const report = JSON.parse(await readFile(reportPath, "utf8"));
    if (!Array.isArray(report.testResults)) return { status: "unreadable" };
    return { status: "ok", report };
  } catch (error) {
    return { status: error.code === "ENOENT" ? "missing" : "unreadable" };
  }
}

/** 从 Vitest JSON 报告里取出测试名到状态的映射；同名或重复出现记为 anomaly。 */
export function collectTestOutcomes(report) {
  const outcomes = new Map();
  const anomalies = [];
  for (const suite of report.testResults ?? []) {
    for (const assertion of suite.assertionResults ?? []) {
      const name = assertion.fullName ?? assertion.title;
      const status = assertion.status;
      if (outcomes.has(name)) {
        anomalies.push(`duplicate test name in report: ${name}`);
        continue;
      }
      outcomes.set(name, { status, duration: assertion.duration ?? null });
    }
  }
  return { outcomes, anomalies };
}

/**
 * 单个检查项的判定：声明测试必须全部出现在报告里且状态为 passed。
 * 按整道题的清单检查报告；未声明测试、报告缺失、重复及漏执行均记 error。
 */
export function gradeCheck({ check, checks = [check], report, execution, evidencePath }) {
  const declared = [...check.FAIL_TO_PASS, ...check.PASS_TO_PASS];
  const base = {
    id: check.id,
    reason: null,
    details: {},
    evidence: [{ path: "artifacts/acceptance.log" }, { path: evidencePath }],
  };

  if (report.status !== "ok") {
    return {
      ...base,
      status: "error",
      score: null,
      reason: `测试报告不可用（${report.status}），无法判定 ${declared.length} 个声明测试`,
      details: {
        declared: declared.length,
        exitCode: execution.exitCode,
        timedOut: execution.timedOut,
        output: tailLines(execution.stderr || execution.stdout, 12),
      },
    };
  }

  const { outcomes, anomalies } = collectTestOutcomes(report.report);
  if (anomalies.length > 0) {
    return {
      ...base,
      status: "error",
      score: null,
      reason: anomalies.join("; "),
      details: { declared: declared.length },
    };
  }

  const allDeclared = new Set(checks.flatMap((item) => [...item.FAIL_TO_PASS, ...item.PASS_TO_PASS]));
  const undeclared = [...outcomes.keys()].filter((name) => !allDeclared.has(name));
  if (undeclared.length > 0) {
    return {
      ...base,
      status: "error",
      score: null,
      reason: `报告包含 ${undeclared.length} 个未声明测试：${undeclared.slice(0, 5).join(", ")}`,
      details: { declared: declared.length, undeclared },
    };
  }

  const missing = declared.filter((name) => !outcomes.has(name));
  const skippedDeclared = declared.filter((name) => outcomes.get(name)?.status === "skipped");
  if (missing.length > 0) {
    return {
      ...base,
      status: "error",
      score: null,
      reason: `报告缺少 ${missing.length} 个声明测试：${missing.slice(0, 5).join(", ")}`,
      details: {
        declared: declared.length,
        missing,
        skipped: skippedDeclared,
        exitCode: execution.exitCode,
        output: tailLines(execution.stderr || execution.stdout, 12),
      },
    };
  }
  if (skippedDeclared.length > 0) {
    // 测试框架跳过了声明测试：结果不可信，记 error。
    return {
      ...base,
      status: "error",
      score: null,
      reason: `报告中的声明测试被跳过：${skippedDeclared.slice(0, 5).join(", ")}`,
      details: { declared: declared.length, skipped: skippedDeclared },
    };
  }

  const failed = [];
  const passed = [];
  for (const name of declared) {
    const outcome = outcomes.get(name);
    if (outcome.status === "passed") passed.push(name);
    else failed.push({ name, status: outcome.status });
  }
  const score = passed.length / declared.length;
  const status = score === 1 ? "passed" : "failed";
  return {
    ...base,
    status,
    score,
    reason: status === "passed"
      ? `${declared.length} 个声明测试全部通过`
      : `${declared.length} 个声明测试中 ${passed.length} 个通过，${failed
        .slice(0, 5)
        .map((item) => `${item.name}（${item.status}）`)
        .join("、")}${failed.length > 5 ? " 等" : ""}未通过`,
    details: {
      declared: declared.length,
      passed: passed.length,
      failed,
      exitCode: execution.exitCode,
    },
  };
}

/**
 * 约束项：一条命令加一个退出码规则，分数只能是 0 或 1。
 * 失败原因是产物问题（记 failed）还是命令脚手架问题（记 error）由调用点决定。
 */
export async function gradeConstraint({
  constraint,
  acceptanceWorkspacePath,
  env,
  artifactsDirectory,
  attemptDirectory,
  runner,
}) {
  const { command } = constraint;
  const successExitCodes = command.expectedExitCodes;
  const successExitCode = successExitCodes[0];
  const result = await runner(command.argv, {
    cwd: join(acceptanceWorkspacePath, command.cwd),
    env,
    timeoutMs: command.timeoutSeconds * 1000,
  });
  const logName = `constraint-${constraint.id}.log`;
  await writeJsonFile(join(artifactsDirectory, logName), {
    argv: command.argv,
    cwd: command.cwd,
    exitCode: result.exitCode,
    timedOut: result.timedOut,
    stdout: result.stdout,
    stderr: result.stderr,
  });

  if (result.timedOut) {
    return {
      id: constraint.id,
      status: "error",
      score: null,
      reason: `约束命令超时（${command.timeoutSeconds}s）`,
      details: { exitCode: result.exitCode },
      evidence: [{ path: `artifacts/${logName}` }],
    };
  }
  if (!Number.isSafeInteger(result.exitCode)) {
    return {
      id: constraint.id,
      status: "error",
      score: null,
      reason: `约束命令无法执行：${tailLines(result.stderr, 5)}`,
      details: { exitCode: result.exitCode },
      evidence: [{ path: `artifacts/${logName}` }],
    };
  }

  const matched = RegExp(command.pattern, "m").test(result.stdout);
  const kind = result.exitCode === successExitCode
    ? "accepted"
    : matched
      ? "rejected"
      : "unexpected";
  const reasons = {
    accepted: "约束满足",
    rejected: tailLines(result.stdout, 8) || `命令以退出码 ${result.exitCode} 结束`,
    unexpected: `约束命令结果无法归类（退出码 ${result.exitCode}）：${tailLines(result.stderr || result.stdout, 8)}`,
  };
  const statuses = { accepted: "passed", rejected: "failed", unexpected: "error" };
  return {
    id: constraint.id,
    status: statuses[kind],
    score: kind === "accepted" ? 1 : kind === "rejected" ? 0 : null,
    reason: reasons[kind],
    details: { exitCode: result.exitCode },
    evidence: [{ path: `artifacts/${logName}` }],
  };
}

/**
 * 整次尝试的 outcome：任何检查项 error 即 error；否则有 failed 即 failed；
 * 全部 passed 才算 passed。已确认的产物失败使后续项 skipped 时仍保持 failed。
 */
export function summarizeOutcome(checks) {
  if (checks.some((check) => check.status === "error")) return "error";
  if (checks.some((check) => check.status !== "passed")) return "failed";
  return "passed";
}

/** 依赖约束的比较基线：起始版本里的 manifest 与 lockfile。 */
export async function readDependencyBaseline(repositoryPath, baseCommit) {
  const manifest = await runCommand(["git", "show", `${baseCommit}:package.json`], {
    cwd: repositoryPath,
    timeoutMs: 60_000,
  });
  if (manifest.exitCode !== 0) {
    throw new Error(`cannot read package.json at ${baseCommit}: ${tailLines(manifest.stderr, 5)}`);
  }
  const lockfiles = {};
  for (const name of LOCKFILES) {
    const lock = await runCommand(["git", "show", `${baseCommit}:${name}`], {
      cwd: repositoryPath,
      timeoutMs: 60_000,
    });
    if (lock.exitCode === 0) lockfiles[name] = lock.stdout;
  }
  return { manifest: JSON.parse(manifest.stdout), lockfiles };
}

export { DEPENDENCY_FIELDS, LOCKFILES, RUBRIC, readJsonFile, tailLines };
