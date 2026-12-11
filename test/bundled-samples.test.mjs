import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";

import { loadCase } from "../src/case.mjs";
import { prepareCaseSamples } from "../src/bundled-samples.mjs";
import { prepareMemoryEnvironment } from "../src/memory-flow.mjs";
import { createWorkspace } from "../src/workspace.mjs";
import { runCommand } from "../src/exec.mjs";

async function temporaryDirectory(t, prefix) {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test("内置订单样本可以直接从评测仓库准备独立工作目录", async (t) => {
  const caseDefinition = await loadCase("order-errors");
  const directory = await temporaryDirectory(t, "eval-bundled-order-");
  const prepared = await prepareCaseSamples({
    caseDefinition,
    localConfig: {},
    directory,
    evalCommit: "HEAD",
  });
  const workspacePath = join(directory, "workspace");

  await createWorkspace({
    repositoryPath: prepared.localConfig.repositories["order-service"],
    baseCommit: prepared.caseDefinition.repository.baseCommit,
    workspacePath,
  });

  const head = await runCommand(["git", "rev-parse", "HEAD"], { cwd: workspacePath });
  const root = await runCommand(["git", "rev-parse", "--show-toplevel"], { cwd: workspacePath });
  const tree = await runCommand(["git", "rev-parse", "HEAD^{tree}"], { cwd: workspacePath });
  const expected = await runCommand(["git", "rev-parse", "HEAD:samples/order-service"], { cwd: caseDefinition.directory });
  const history = await runCommand(["git", "rev-list", "--count", "--all"], { cwd: workspacePath });
  assert.equal(head.exitCode, 0);
  assert.equal(root.stdout.trim(), await realpath(workspacePath));
  assert.equal(tree.exitCode, 0);
  assert.equal(tree.stdout, expected.stdout);
  assert.equal(history.stdout.trim(), "1");
  assert.equal(head.stdout.trim(), prepared.caseDefinition.repository.baseCommit);
  assert.equal(prepared.caseDefinition.repository.sample, "order-service");
});

test("内置记忆样本保留同仓库 worktree 和独立 clone 的隔离语义", async (t) => {
  const caseDefinition = await loadCase("cross-session-memory");
  const directory = await temporaryDirectory(t, "eval-bundled-memory-");
  const prepared = await prepareCaseSamples({
    caseDefinition,
    localConfig: {},
    directory,
    evalCommit: "HEAD",
  });

  const environment = await prepareMemoryEnvironment({
    caseDefinition: prepared.caseDefinition,
    localConfig: prepared.localConfig,
    directory,
    environment: {},
  });
  try {
    const main = environment.sessions.find((session) => session.id === "a-remember");
    const worktree = environment.sessions.find((session) => session.id === "b-recall");
    const clone = environment.sessions.find((session) => session.id === "c-isolation");
    assert.ok(main && worktree && clone);
    assert.equal(main.gitCommonDir, worktree.gitCommonDir);
    assert.notEqual(main.gitCommonDir, clone.gitCommonDir);
    assert.equal(prepared.caseDefinition.memory.repositories["memory-shared"].sample, "memory-sample");
    assert.equal(prepared.caseDefinition.memory.repositories["memory-clone"].sample, "memory-sample");
  } finally {
    await environment.cleanup();
  }
});

test("记忆开发题能在开发 worktree 中读取基线订单测试", async (t) => {
  const directory = await temporaryDirectory(t, "eval-bundled-development-");
  const prepared = await prepareCaseSamples({
    caseDefinition: await loadCase("memory-development"), localConfig: {}, directory,
  });
  const environment = await prepareMemoryEnvironment({ ...prepared, directory, environment: {} });
  t.after(() => environment.cleanup());
  const [remember, develop] = environment.sessions;
  assert.equal(remember.gitCommonDir, develop.gitCommonDir);
  const { baseCommit } = prepared.caseDefinition.memory.repositories["order-service"];
  const original = await runCommand(["git", "show", `${baseCommit}:test/orders.test.ts`], { cwd: develop.path });
  assert.equal(original.exitCode, 0);
  assert.match(original.stdout, /order not found/);
});
