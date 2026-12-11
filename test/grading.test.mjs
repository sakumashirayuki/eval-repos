import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

import { loadCase } from "../src/case.mjs";
import {
  collectTestOutcomes,
  gradeAttempt,
  gradeCheck,
  prepareVitestRun,
  summarizeOutcome,
} from "../src/grading.mjs";

function report(entries) {
  return {
    testResults: [
      {
        name: "case/acceptance/a.test.ts",
        status: entries.every(([, status]) => status === "passed") ? "passed" : "failed",
        assertionResults: entries.map(([fullName, status]) => ({
          fullName,
          title: fullName,
          status,
        })),
      },
    ],
  };
}

const check = {
  id: "group",
  testFiles: ["acceptance/a.test.ts"],
  FAIL_TO_PASS: ["group 修复后必须通过 A", "group 修复后必须通过 B"],
  PASS_TO_PASS: ["group 保持通过 C"],
};

const execution = { exitCode: 1, timedOut: false, stdout: "", stderr: "" };

test("all declared tests passing yields passed with score 1", () => {
  const result = gradeCheck({
    check,
    report: { status: "ok", report: report([
      ["group 修复后必须通过 A", "passed"],
      ["group 修复后必须通过 B", "passed"],
      ["group 保持通过 C", "passed"],
    ]) },
    execution,
    evidencePath: "artifacts/vitest-report.json",
  });
  assert.equal(result.status, "passed");
  assert.equal(result.score, 1);
});

test("partial completion keeps a fractional score and fails the check", () => {
  const result = gradeCheck({
    check,
    report: { status: "ok", report: report([
      ["group 修复后必须通过 A", "passed"],
      ["group 修复后必须通过 B", "failed"],
      ["group 保持通过 C", "passed"],
    ]) },
    execution,
    evidencePath: "artifacts/vitest-report.json",
  });
  assert.equal(result.status, "failed");
  assert.equal(result.score, 2 / 3);
  assert.match(result.reason, /3 个声明测试中 2 个通过/);
  assert.deepEqual(result.details.failed.map((item) => item.name), ["group 修复后必须通过 B"]);
});

test("a missing report is an error rather than a failure", () => {
  const result = gradeCheck({
    check,
    report: { status: "missing" },
    execution,
    evidencePath: "artifacts/vitest-report.json",
  });
  assert.equal(result.status, "error");
  assert.equal(result.score, null);
});

test("missing or skipped declared tests are errors", () => {
  const missing = gradeCheck({
    check,
    report: { status: "ok", report: report([["group 修复后必须通过 A", "passed"]]) },
    execution,
    evidencePath: "artifacts/vitest-report.json",
  });
  assert.equal(missing.status, "error");
  assert.match(missing.reason, /报告缺少 2 个声明测试/);

  const skipped = gradeCheck({
    check,
    report: { status: "ok", report: report([
      ["group 修复后必须通过 A", "passed"],
      ["group 修复后必须通过 B", "skipped"],
      ["group 保持通过 C", "passed"],
    ]) },
    execution,
    evidencePath: "artifacts/vitest-report.json",
  });
  assert.equal(skipped.status, "error");
});

test("duplicate test names in the report are an error", () => {
  const { anomalies } = collectTestOutcomes(report([
    ["group 修复后必须通过 A", "passed"],
    ["group 修复后必须通过 A", "failed"],
  ]));
  assert.equal(anomalies.length, 1);
});

test("outcome priority is error, then failed, then passed", () => {
  assert.equal(summarizeOutcome([{ status: "passed" }, { status: "error" }]), "error");
  assert.equal(summarizeOutcome([{ status: "passed" }, { status: "skipped" }]), "failed");
  assert.equal(summarizeOutcome([{ status: "failed" }]), "failed");
  assert.equal(summarizeOutcome([{ status: "passed" }]), "passed");
});

test("vitest invocation pins the eval repository runner and the acceptance alias", async () => {
  const attemptDirectory = await mkdtemp(join(tmpdir(), "vitest-invocation-"));
  try {
    const invocation = await prepareVitestRun({
      caseDefinition: {
        directory: "/eval/cases/demo",
        checks: [
          { testFiles: ["acceptance/b.test.ts"] },
          { testFiles: ["acceptance/a.test.ts", "acceptance/b.test.ts"] },
        ],
      },
      acceptanceWorkspacePath: attemptDirectory,
      artifactsDirectory: join(attemptDirectory, "artifacts"),
    });
    assert.equal(
      invocation.argv[1],
      fileURLToPath(new URL("../node_modules/vitest/vitest.mjs", import.meta.url)),
    );
    assert.deepEqual(invocation.testFiles, ["acceptance/a.test.ts", "acceptance/b.test.ts"]);
    assert.ok(invocation.argv.includes("--reporter=json"));
    assert.ok(invocation.argv.includes("/eval/cases/demo"));
    const config = await readFile(join(attemptDirectory, ".eval-vitest.config.mjs"), "utf8");
    assert.match(config, /order-service-src/);
    assert.match(config, new RegExp(join(attemptDirectory, "src").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  } finally {
    await rm(attemptDirectory, { recursive: true, force: true });
  }
});

test("expand-input uses the installed web workspace Vitest and the case-owned tests and config", async (t) => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "vitest-workspace-")));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const caseDefinition = await loadCase("expand-input");

  for (const location of ["outside", "hoisted", "web"]) {
    const parent = join(directory, location);
    const workspace = join(parent, "repo");
    const web = join(workspace, "web");
    const root = { outside: parent, hoisted: workspace, web }[location];
    const args = { caseDefinition, acceptanceWorkspacePath: workspace, artifactsDirectory: join(parent, "artifacts") };
    await mkdir(web, { recursive: true });
    const pkg = join(root, "node_modules", "vitest");
    await mkdir(pkg, { recursive: true });
    await writeFile(join(pkg, "package.json"), JSON.stringify({ name: "vitest" }));
    if (location === "outside") {
      await assert.rejects(prepareVitestRun(args), /escapes the workspace/);
      continue;
    }
    const { argv, cwd } = await prepareVitestRun(args);
    assert.equal(cwd, web);
    assert.equal(argv[1], join(pkg, "vitest.mjs"));
    assert.equal(argv[argv.indexOf("--root") + 1], web);
    assert.equal(argv[argv.indexOf("--config") + 1], join(caseDefinition.directory, "vitest.config.mjs"));
    assert.ok(argv.includes(join(caseDefinition.directory, "acceptance/composer.test.tsx")));
  }
});

test("gradeAttempt records evidence and runs constraints once", async () => {
  const attemptDirectory = await mkdtemp(join(tmpdir(), "grade-attempt-"));
  try {
    const calls = [];
    const runner = async (argv, options) => {
      calls.push({ argv, options });
      if (argv.includes("--reporter=json")) {
        const output = argv.find((argument) => argument.startsWith("--outputFile="));
        await writeFile(output.slice("--outputFile=".length), JSON.stringify(report([
          ["demo 修复后必须通过", "passed"],
        ])), "utf8");
        return { exitCode: 0, timedOut: false, stdout: "", stderr: "", durationMs: 1 };
      }
      return { exitCode: 1, timedOut: false, stdout: "error TS2322", stderr: "", durationMs: 1 };
    };
    const caseDefinition = {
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
      constraints: [
        {
          id: "type-check",
          command: {
            argv: ["npx", "tsc"],
            cwd: ".",
            timeoutSeconds: 10,
            expectedExitCodes: [0],
            pattern: "error TS",
          },
        },
      ],
    };
    const { checks } = await gradeAttempt({
      caseDefinition,
      attemptDirectory,
      acceptanceWorkspacePath: "/tmp/acceptance",
      repositoryPath: "/tmp/sample",
      env: { CI: "1" },
      runner,
    });
    assert.equal(checks.length, 2);
    assert.equal(checks[0].status, "passed");
    assert.equal(checks[1].status, "failed");
    assert.equal(checks[1].score, 0);
    assert.equal(calls.length, 2, "验收阶段只执行一次测试，再加一次约束命令");
    assert.equal(calls[0].options.env.CURRENT_WORKING_DIRECTORY, "/tmp/acceptance");
    const log = JSON.parse(
      await readFile(join(attemptDirectory, "artifacts", "acceptance.log"), "utf8"),
    );
    assert.equal(log.exitCode, 0);
  } finally {
    await rm(attemptDirectory, { recursive: true, force: true });
  }
});

test("constraint that cannot be classified is an error", async () => {
  const attemptDirectory = await mkdtemp(join(tmpdir(), "grade-constraint-"));
  try {
    const runner = async (argv) => {
      if (argv.includes("--reporter=json")) {
        const output = argv.find((argument) => argument.startsWith("--outputFile="));
        await writeFile(output.slice("--outputFile=".length), JSON.stringify(report([
          ["demo 修复后必须通过", "passed"],
        ])), "utf8");
        return { exitCode: 0, timedOut: false, stdout: "", stderr: "", durationMs: 1 };
      }
      return { exitCode: 2, timedOut: false, stdout: "", stderr: "command not found", durationMs: 1 };
    };
    const { checks } = await gradeAttempt({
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
        constraints: [
          {
            id: "no-new-dependencies",
            command: {
              argv: ["npm", "install"],
              cwd: ".",
              timeoutSeconds: 10,
              expectedExitCodes: [0],
              pattern: "up to date",
            },
          },
        ],
      },
      attemptDirectory,
      acceptanceWorkspacePath: "/tmp/acceptance",
      repositoryPath: "/tmp/sample",
      env: {},
      runner,
    });
    assert.equal(checks[1].status, "error");
    assert.equal(checks[1].score, null);
    assert.equal(summarizeOutcome(checks), "error");
  } finally {
    await rm(attemptDirectory, { recursive: true, force: true });
  }
});

for (const extraStatus of ["passed", "failed", "skipped"]) {
  test(`gradeAttempt rejects an undeclared ${extraStatus} test across the full case`, async () => {
    const directory = await mkdtemp(join(tmpdir(), "undeclared-test-"));
    try {
      const checks = [
        { id: "first", testFiles: ["a.test.ts"], FAIL_TO_PASS: ["first test"], PASS_TO_PASS: [] },
        { id: "second", testFiles: ["b.test.ts"], FAIL_TO_PASS: [], PASS_TO_PASS: ["second test"] },
      ];
      const execute = async (extra) => gradeAttempt({
        caseDefinition: { directory, checks, constraints: [], limits: { gradingTimeoutSeconds: 10 } },
        attemptDirectory: directory,
        acceptanceWorkspacePath: directory,
        env: {},
        runner: async (argv) => {
          const path = argv.find((arg) => arg.startsWith("--outputFile=")).slice("--outputFile=".length);
          await writeFile(path, JSON.stringify(report([
            ["first test", "passed"], ["second test", "passed"], ...extra,
          ])));
          return { ...execution, exitCode: extraStatus === "failed" && extra.length ? 1 : 0 };
        },
      });
      const valid = await execute([]);
      assert.equal(summarizeOutcome(valid.checks), "passed", "其他检查项的声明测试也属于同一份报告");
      const invalid = await execute([["unlisted test", extraStatus]]);
      assert.equal(summarizeOutcome(invalid.checks), "error");
      for (const item of invalid.checks) {
        assert.equal(item.score, null);
        assert.deepEqual(item.details.undeclared, ["unlisted test"]);
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
}
