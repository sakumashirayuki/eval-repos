import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { tmpdir } from "node:os";

import { InvalidConfigError, loadCase } from "../src/case.mjs";
import { runCommand } from "../src/exec.mjs";
import { gradeAttempt, summarizeOutcome } from "../src/grading.mjs";
import {
  ReadyCheckError,
  collectArtifacts,
  createAcceptanceWorkspace,
  createWorkspace,
  inspectSample,
  installDependencies,
} from "../src/workspace.mjs";
import { executeAttempt } from "../src/provider.mjs";
import { anySignal, profileEnvironment } from "../src/attempt-env.mjs";
import { event, runCompleted } from "./fake-harness.mjs";

const execFileAsync = promisify(execFile);

const SAMPLE_FILES = {
  "package.json": JSON.stringify({
    name: "sample",
    version: "0.0.0",
    type: "module",
    scripts: { test: "node run.mjs" },
    dependencies: {},
  }),
  "package-lock.json": JSON.stringify({
    name: "sample",
    lockfileVersion: 3,
    requires: true,
    packages: { "": { name: "sample", version: "0.0.0" } },
  }),
  "run.mjs": [
    "import { readdirSync } from 'node:fs';",
    "const entries = readdirSync('.');",
    "process.stdout.write(entries.includes('src') ? 'ready\\n' : 'missing src\\n');",
    "process.exit(entries.includes('src') ? 0 : 3);",
    "",
  ].join("\n"),
  "src/index.js": "export const value = 1;\n",
};

/** 建一个样本仓库：一次初始提交，工作区干净。 */
async function createSampleRepository() {
  const directory = await mkdtemp(join(tmpdir(), "sample-repo-"));
  await execFileAsync("git", ["init", "-q", "-b", "main"], { cwd: directory });
  await execFileAsync("git", ["config", "user.email", "eval@example.com"], { cwd: directory });
  await execFileAsync("git", ["config", "user.name", "eval"], { cwd: directory });
  for (const [name, content] of Object.entries(SAMPLE_FILES)) {
    await mkdir(dirname(join(directory, name)), { recursive: true });
    await writeFile(join(directory, name), content, "utf8");
  }
  await writeFile(join(directory, ".gitignore"), "node_modules\n", "utf8");
  await mkdir(join(directory, "node_modules"), { recursive: true });
  await writeFile(join(directory, "node_modules", "leftover.txt"), "not tracked", "utf8");
  await execFileAsync("git", ["add", "-A"], { cwd: directory });
  await execFileAsync("git", ["commit", "-q", "-m", "init"], { cwd: directory });
  const { stdout } = await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: directory });
  return { directory, baseCommit: stdout.trim() };
}

function caseDefinitionFor(sample, caseDirectory) {
  return {
    caseId: "demo",
    directory: caseDirectory,
    limits: {
      prepareTimeoutSeconds: 60,
      installTimeoutSeconds: 60,
      gradingTimeoutSeconds: 60,
      cleanupTimeoutSeconds: 30,
    },
    repository: {
      name: "sample",
      baseCommit: sample.baseCommit,
      install: { argv: [process.execPath, "-e", "process.exit(0)"], cwd: ".", expectedExitCodes: [0] },
      prepare: {
        argv: [process.execPath, "run.mjs"],
        cwd: ".",
        timeoutSeconds: 30,
        expectedExitCodes: [0],
      },
      run: undefined,
    },
    maxSteps: 5,
    timeoutSeconds: 30,
    checks: [
      {
        id: "behaviour",
        testFiles: ["acceptance/a.test.ts"],
        FAIL_TO_PASS: ["demo 修复后必须通过"],
        PASS_TO_PASS: [],
      },
    ],
    constraints: [],
  };
}

test("prepare/clone: workspace starts from baseCommit without untracked changes or node_modules", async () => {
  const sample = await createSampleRepository();
  const directory = await mkdtemp(join(tmpdir(), "workspace-"));
  try {
    await writeFile(join(sample.directory, "src/index.js"), "export const value = 2;\n", "utf8");
    const workspacePath = join(directory, "workspace");
    await createWorkspace({
      repositoryPath: sample.directory,
      baseCommit: sample.baseCommit,
      workspacePath,
    });
    const head = await runCommand(["git", "rev-parse", "HEAD"], { cwd: workspacePath });
    assert.equal(head.stdout.trim(), sample.baseCommit);
    const content = await readFile(join(workspacePath, "src/index.js"), "utf8");
    assert.equal(content, "export const value = 1;\n", "源仓库未提交改动不会被复制");
    await assert.rejects(readFile(join(workspacePath, "node_modules", "leftover.txt")));

    await writeFile(join(workspacePath, "src/extra.js"), "export const extra = 1;\n", "utf8");
    await writeFile(join(workspacePath, "src/index.js"), "export const value = 3;\n", "utf8");
    const artifacts = await collectArtifacts(workspacePath);
    assert.deepEqual(artifacts.changedFiles.map((item) => item.path).sort(), [
      "src/extra.js",
      "src/index.js",
    ]);
    assert.match(artifacts.diff, /src\/index\.js/, "diff 覆盖已跟踪文件");
    assert.ok(artifacts.manifests["package.json"].digest.length === 64);
    assert.ok(artifacts.lockfiles["package-lock.json"].length === 64);
  } finally {
    await rm(sample.directory, { recursive: true, force: true });
    await rm(directory, { recursive: true, force: true });
  }
});

test("prepare/check: ready check rejects a dirty sample and a missing commit", async () => {
  const sample = await createSampleRepository();
  try {
    await inspectSample(sample.directory, sample.baseCommit);
    await writeFile(join(sample.directory, "src/index.js"), "dirty\n", "utf8");
    await assert.rejects(
      inspectSample(sample.directory, sample.baseCommit),
      (error) => error instanceof ReadyCheckError && /uncommitted changes/.test(error.message),
    );
    await assert.rejects(
      inspectSample(sample.directory, "0".repeat(40)),
      (error) => error instanceof ReadyCheckError && /baseCommit/.test(error.message),
    );
  } finally {
    await rm(sample.directory, { recursive: true, force: true });
  }
});

test("prepare/check: preparation exit codes must match the expectation", async () => {
  const sample = await createSampleRepository();
  const directory = await mkdtemp(join(tmpdir(), "workspace-"));
  try {
    const workspacePath = join(directory, "workspace");
    await createWorkspace({
      repositoryPath: sample.directory,
      baseCommit: sample.baseCommit,
      workspacePath,
    });
    await rm(join(workspacePath, "src"), { recursive: true, force: true });
    const result = await runCommand([process.execPath, "run.mjs"], {
      cwd: workspacePath,
      timeoutMs: 10_000,
    });
    assert.equal(result.exitCode, 3, "准备命令返回真实退出码，供预期结果核对");
  } finally {
    await rm(sample.directory, { recursive: true, force: true });
    await rm(directory, { recursive: true, force: true });
  }
});

test("acceptance copy keeps untracked files but drops .git and node_modules", async () => {
  const sample = await createSampleRepository();
  const directory = await mkdtemp(join(tmpdir(), "copy-"));
  try {
    const workspacePath = join(directory, "workspace");
    await createWorkspace({
      repositoryPath: sample.directory,
      baseCommit: sample.baseCommit,
      workspacePath,
    });
    await writeFile(join(workspacePath, "src/new.js"), "export const added = true;\n", "utf8");
    await mkdir(join(workspacePath, "node_modules"), { recursive: true });
    await writeFile(join(workspacePath, "node_modules", "x.js"), "", "utf8");
    const acceptance = join(directory, "acceptance");
    await createAcceptanceWorkspace(workspacePath, acceptance);
    assert.equal(
      await readFile(join(acceptance, "src/new.js"), "utf8"),
      "export const added = true;\n",
    );
    await assert.rejects(readFile(join(acceptance, ".git", "HEAD")));
    await assert.rejects(readFile(join(acceptance, "node_modules", "x.js")));
  } finally {
    await rm(sample.directory, { recursive: true, force: true });
    await rm(directory, { recursive: true, force: true });
  }
});

test("install failures are reported with the command output", async () => {
  const directory = await mkdtemp(join(tmpdir(), "install-"));
  try {
    await assert.rejects(
      installDependencies({
        workspacePath: directory,
        installCommand: {
          argv: [process.execPath, "-e", "process.stderr.write('boom'); process.exit(1)"],
          cwd: ".",
          expectedExitCodes: [0],
        },
        env: process.env,
        timeoutMs: 10_000,
      }),
      /dependency install failed/,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("case.json problems are reported together", async () => {
  const root = await mkdtemp(join(tmpdir(), "case-"));
  const directory = join(root, "demo");
  try {
    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, "case.json"),
      JSON.stringify({
        id: "wrong",
        repository: { name: "", baseCommit: "abc" },
        maxSteps: 0,
        timeoutSeconds: -1,
        limits: {},
        acceptance: {
          checks: [
            { id: "dup", testFiles: ["a.test.ts"], FAIL_TO_PASS: ["t1"], PASS_TO_PASS: [] },
            { id: "dup", testFiles: [], FAIL_TO_PASS: ["t1"], PASS_TO_PASS: [] },
          ],
        },
      }),
      "utf8",
    );
    await assert.rejects(
      loadCase("demo", { root }),
      (error) => error instanceof InvalidConfigError,
    );
    const { parseCase } = await import("../src/case.mjs");
    const definition = JSON.parse(await readFile(join(directory, "case.json"), "utf8"));
    assert.throws(
      () => parseCase({ caseId: "demo", directory, definition }),
      (error) =>
        error instanceof InvalidConfigError &&
        /id must equal "demo"/.test(error.message) &&
        /duplicate check id/.test(error.message) &&
        /baseCommit/.test(error.message),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

/**
 * 端到端编排：预检→clone→准备检查→启动 Harness→发任务→留证→验收→清理。
 * Harness 用本地假服务替代，验收用假的 gradeAttempt 替换（真实判分见 grading.test.mjs）。
 */
test("provider orchestration: run, acceptance and cleanup reuse one attempt directory", async () => {
  const sample = await createSampleRepository();
  const caseDirectory = await createCaseDirectory();
  const resultsRoot = await mkdtemp(join(tmpdir(), "results-"));
  const events = [event("run.started"), event("step.started", {}, { step: 1 }), runCompleted("final")];
  try {
    let workspacePath;
    let stopped = false;
    const harnessStarter = async ({ workspacePath: path }) => {
      workspacePath = path;
      return {
        origin: "http://harness.invalid",
        databasePath: "/tmp/harness.sqlite",
        harnessCheckout: "/tmp/harness-checkout",
        async stop() {
          stopped = true;
          return { stopped: true, forced: false };
        },
      };
    };
    const harnessRun = async (server, options) => {
      assert.equal(options.workspacePath, workspacePath);
      assert.equal(options.maxSteps, 5);
      assert.match(options.input, /订单服务的任务/);
      await mkdir(options.artifactsDirectory, { recursive: true });
      await writeFile(
        options.eventLogPath,
        events.map((item) => JSON.stringify({ streamSeq: item.seq, event: item })).join("\n"),
        "utf8",
      );
      return {
        conversationId: "conv-1",
        runId: "run-1",
        canonicalPath: workspacePath,
        stream: {
          terminal: events.at(-1),
          interactionCount: 0,
          toolCalls: 0,
          modelRetries: 0,
          subscriberErrors: [],
          lastSeq: events.length,
        },
        view: { turns: [{ runs: [{ id: "run-1", status: "completed" }] }] },
        persistedRun: { id: "run-1", status: "completed" },
        diagnostic: {
          conversation: {
            turns: [
              {
                runs: [
                  {
                    id: "run-1",
                    usage: { inputTokens: 10, cachedInputTokens: 2, outputTokens: 5, reasoningTokens: 1 },
                  },
                ],
              },
            ],
            contextCompactions: [],
          },
        },
      };
    };
    const grader = async () => ({
      checks: [
        {
          id: "behaviour",
          status: "passed",
          score: 1,
          reason: "1 个声明测试全部通过",
          details: { declared: 1, passed: 1 },
          evidence: [{ path: "artifacts/vitest-report.json" }],
        },
      ],
    });
    const caseDefinition = caseDefinitionFor(sample, caseDirectory);
    const directory = join(resultsRoot, "attempt-001");
    const persistence = await executeAttempt({
      attemptId: "attempt-001",
      directory,
      resultPath: join(directory, "result.json"),
      caseDefinition,
      profile: {
        name: "baseline",
        provider: "deepseek",
        model: "deepseek-flash",
        modelCapacity: { contextWindowTokens: 1000, maxOutputTokens: 100 },
        compaction: {},
      },
      localConfig: {
        harnessCheckout: await fakeHarnessCheckout(),
        repositories: { sample: sample.directory },
        runtime: { harnessEnvironment: {} },
      },
      harnessStarter,
      harnessRun,
      grader,
      options: {},
    });
    const evaluation = persistence.persistence.evaluation;
    assert.equal(evaluation.outcome, "passed");
    assert.equal(stopped, true, "清理动作关闭了本次服务");
    assert.equal(evaluation.status.preparation, "ok");
    assert.equal(evaluation.status.run, "completed");
    assert.equal(evaluation.checks[0].status, "passed");
    assert.equal(evaluation.conversationId, "conv-1");
    assert.equal(evaluation.runId, "run-1");
    assert.equal(evaluation.metrics.steps, 3);
    assert.ok(evaluation.metrics.inputTokens === 10);
    const attempt = JSON.parse(await readFile(join(directory, "attempt.json"), "utf8"));
    assert.equal(attempt.caseId, "demo");
    assert.equal(attempt.fingerprint.baseCommit, sample.baseCommit);
    const persisted = JSON.parse(await readFile(join(directory, "result.json"), "utf8"));
    assert.equal(persisted.outcome, evaluation.outcome);
    const evidence = JSON.parse(await readFile(join(directory, "evidence.json"), "utf8"));
    assert.equal(evidence.outcome, evaluation.outcome);
    assert.ok(workspacePath.startsWith(directory));
    const changes = JSON.parse(await readFile(join(directory, "artifacts", "changes.json"), "utf8"));
    assert.ok(Array.isArray(changes.changedFiles));
  } finally {
    await rm(sample.directory, { recursive: true, force: true });
    await rm(resultsRoot, { recursive: true, force: true });
  }
});

test("provider orchestration: a failing ready check stops before the model runs", async () => {
  const sample = await createSampleRepository();
  const caseDirectory = await createCaseDirectory();
  const resultsRoot = await mkdtemp(join(tmpdir(), "results-"));
  try {
    await writeFile(join(sample.directory, "src/index.js"), "dirty\n", "utf8");
    const directory = join(resultsRoot, "attempt-001");
    const persistence = await executeAttempt({
      attemptId: "attempt-001",
      directory,
      resultPath: join(directory, "result.json"),
      caseDefinition: caseDefinitionFor(sample, caseDirectory),
      profile: {
        name: "baseline",
        provider: "deepseek",
        model: "deepseek-flash",
        modelCapacity: { contextWindowTokens: 1000, maxOutputTokens: 100 },
        compaction: {},
      },
      localConfig: {
        harnessCheckout: await fakeHarnessCheckout(),
        repositories: { sample: sample.directory },
        runtime: { harnessEnvironment: {} },
      },
      harnessStarter: async () => {
        throw new Error("harness must not start when the ready check fails");
      },
    });
    assert.equal(persistence.persistence.evaluation.outcome, "error");
    assert.match(persistence.persistence.evaluation.reason, /uncommitted changes/);
  } finally {
    await rm(sample.directory, { recursive: true, force: true });
    await rm(resultsRoot, { recursive: true, force: true });
  }
});

test("provider orchestration: grading runs once and cleans up its server", async () => {
  let graded = 0;
  const grading = await gradeAttempt({
    caseDefinition: {
      directory: "/eval/cases/demo",
      limits: { gradingTimeoutSeconds: 60 },
      checks: [
        {
          id: "behaviour",
          testFiles: ["acceptance/a.test.ts"],
          FAIL_TO_PASS: ["demo 修复后必须通过"],
          PASS_TO_PASS: [],
        },
      ],
      constraints: [],
    },
    attemptDirectory: await mkdtemp(join(tmpdir(), "grade-once-")),
    acceptanceWorkspacePath: await mkdtemp(join(tmpdir(), "grade-once-acceptance-")),
    repositoryPath: "/tmp/sample",
    env: {},
    runner: async (argv) => {
      graded += 1;
      const output = argv.find((argument) => argument.startsWith("--outputFile="));
      await writeFile(output.slice("--outputFile=".length), JSON.stringify({
        testResults: [
          { assertionResults: [{ fullName: "demo 修复后必须通过", status: "passed" }] },
        ],
      }), "utf8");
      return { exitCode: 0, timedOut: false, stdout: "", stderr: "", durationMs: 1 };
    },
  });
  assert.equal(graded, 1, "一次 Provider 调用最多执行一次验收");
  assert.equal(summarizeOutcome(grading.checks), "passed");
});

test("anySignal and profileEnvironment are exported for the orchestrator", () => {
  const controller = new AbortController();
  assert.equal(anySignal([controller.signal]).aborted, false);
  assert.equal(
    profileEnvironment({
      provider: "openai",
      model: "gpt-x",
      modelCapacity: { contextWindowTokens: 1, maxOutputTokens: 1 },
      compaction: {},
    }).OPENAI_MODEL,
    "gpt-x",
  );
});

async function createCaseDirectory() {
  const directory = await mkdtemp(join(tmpdir(), "case-dir-"));
  await writeFile(join(directory, "prompt.md"), "完成订单服务的任务\n", "utf8");
  await writeFile(join(directory, "case.json"), "{}\n", "utf8");
  return directory;
}

async function fakeHarnessCheckout() {
  const directory = await mkdtemp(join(tmpdir(), "harness-checkout-"));
  await mkdir(join(directory, "scripts"), { recursive: true });
  await writeFile(join(directory, "scripts", "eval-server.mjs"), "process.exit(0);\n", "utf8");
  await writeFile(join(directory, "package-lock.json"), "{}", "utf8");
  await writeFile(join(directory, "package.json"), JSON.stringify({
    name: "harness-checkout",
    private: true,
    scripts: { "build:server": "node -e \"process.exit(0)\"" },
  }), "utf8");
  return directory;
}
