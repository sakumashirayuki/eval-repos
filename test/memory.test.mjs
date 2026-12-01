import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

import { existsSync } from "node:fs";
import { readFile as readFileAsync } from "node:fs/promises";

import {
  combineSignals,
  memoryDirectoryName,
  prepareMemoryHarness,
  prepareMemoryEnvironment,
  resolveWorkspaceSelector,
  runMemorySessions,
  snapshotMemory,
} from "../src/memory-flow.mjs";
import { gradeMemoryAttempt } from "../src/memory-grading.mjs";
import { MEMORY_EVALUATORS } from "../src/memory-evaluators.mjs";
import { loadCase } from "../src/case.mjs";

const run = promisify(execFile);

async function git(cwd, ...args) {
  const { stdout } = await run("git", args, { cwd });
  return stdout.trim();
}

/** 真实临时仓库：主工作目录 + 一个独立 clone；worktree 由被测函数创建。 */
async function createSamples(t) {
  const root = await mkdtemp("/tmp/eval-memory-test-");
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  const source = join(root, "source");
  await mkdir(source, { recursive: true });
  await git(source, "init", "-q", "-b", "main");
  await git(source, "config", "user.email", "eval@example.com");
  await git(source, "config", "user.name", "eval");
  await writeFile(join(source, "README.md"), "sample\n", "utf8");
  await git(source, "add", "-A");
  await git(source, "commit", "-qm", "init");
  const baseCommit = await git(source, "rev-parse", "HEAD");
  return { root, source, baseCommit };
}

function definitionFor(baseCommit) {
  return {
    caseId: "memory-fixture",
    directory: "/tmp",
    stepLimit: 3,
    timeoutSeconds: 60,
    limits: { prepareTimeoutSeconds: 60, installTimeoutSeconds: 60, gradingTimeoutSeconds: 60, cleanupTimeoutSeconds: 30 },
    memory: {
      repositories: {
        "repo-a": { baseCommit },
        "repo-b": { baseCommit },
      },
      sessions: [
        { id: "a", workspace: "repo-a.main", prompt: "p/a.md", steps: 3 },
        { id: "b", workspace: "repo-a.worktree-shared", prompt: "p/b.md", steps: 3 },
        { id: "c", workspace: "repo-b.main", prompt: "p/c.md", steps: 2 },
      ],
      setup: undefined,
      serverOptions: {},
      checks: [],
      components: { overrides: [] },
    },
  };
}

test("memory-flow: 同一仓库的两个 worktree 共用一个记忆目录，独立 clone 分开", async (t) => {
  const samples = await createSamples(t);
  const directory = join(samples.root, "attempt");
  await mkdir(directory, { recursive: true });
  const caseDefinition = definitionFor(samples.baseCommit);
  const localConfig = { repositories: { "repo-a": samples.source, "repo-b": samples.source } };
  const prepared = await prepareMemoryEnvironment({
    caseDefinition,
    localConfig,
    directory,
    environment: {},
  });
  t.after(async () => prepared.cleanup());
  assert.deepEqual(prepared.sessions.map((session) => session.id), ["a", "b", "c"]);
  const [a, b, c] = prepared.sessions;
  assert.equal(a.selectorKind, "main");
  assert.equal(b.selectorKind, "worktree");
  assert.notEqual(a.canonicalPath, b.canonicalPath, "worktree 与主目录是不同目录");
  // 两个 worktree 的 Git common dir 相同；独立 clone 不同。
  assert.equal(a.gitCommonDir, b.gitCommonDir);
  assert.notEqual(a.gitCommonDir, c.gitCommonDir);

  // 记忆目录按 common dir 命名：同一仓库写出同一目录，独立 clone 不会看到。
  await mkdir(join(prepared.memoryRoot, memoryDirectoryName(`git:${a.gitCommonDir}`)), { recursive: true });
  const sharedSnapshot = await snapshotMemory({ memoryRoot: prepared.memoryRoot, path: b.path, commonDir: b.gitCommonDir });
  assert.equal(sharedSnapshot.files.length, 0);
  assert.equal(sharedSnapshot.projectKey, `git:${a.gitCommonDir}`);
  const cloneSnapshot = await snapshotMemory({ memoryRoot: prepared.memoryRoot, path: c.path, commonDir: c.gitCommonDir });
  assert.notEqual(cloneSnapshot.projectKey, sharedSnapshot.projectKey);
});

test("memory-flow: 未配置 harnessCheckout 时准备 Harness 直接失败", async (t) => {
  const samples = await createSamples(t);
  const directory = join(samples.root, "attempt");
  await mkdir(directory, { recursive: true });
  const caseDefinition = definitionFor(samples.baseCommit);
  await assert.rejects(
    prepareMemoryHarness({ caseDefinition, localConfig: { repositories: {} }, directory }),
    /harnessCheckout/,
  );
});

test("memory-flow: 复用本机 checkout，并把评测入口渲染到尝试目录", async (t) => {
  const samples = await createSamples(t);
  const directory = join(samples.root, "attempt");
  await mkdir(directory, { recursive: true });
  const checkout = join(samples.root, "harness");
  // 最小可用的 Harness checkout：产品入口 + 已构建的服务端装配文件。
  await mkdir(join(checkout, "scripts"), { recursive: true });
  await mkdir(join(checkout, "dist", "src"), { recursive: true });
  await writeFile(join(checkout, "scripts", "eval-server.mjs"), "// product entry\n", "utf8");
  await writeFile(join(checkout, "dist", "src", "server-bootstrap.js"), "export const startAgentServer = async () => ({});\n", "utf8");
  const caseDefinition = definitionFor(samples.baseCommit);
  // builder 注入为 no-op：真实链路与标准场景预检一样跑 npm run build:server。
  const built = [];
  const prepared = await prepareMemoryHarness({
    caseDefinition,
    localConfig: { harnessCheckout: checkout },
    directory,
    builder: async ({ harnessCheckout }) => built.push(harnessCheckout),
  });
  assert.deepEqual(built, [checkout], "准备时必须先核验/构建本机 Harness checkout");
  assert.equal(prepared.checkout, checkout);
  const entry = join(directory, "scripts", "eval-server-any.mjs");
  assert.equal(prepared.entry, entry);
  const rendered = await readFile(entry, "utf8");
  // 相对 import 被改写为指向共享 checkout dist 的绝对 file URL（不污染源码工作区）。
  assert.match(rendered, /from "file:\/.*\/harness\/dist\/src\/server-bootstrap\.js"/);
  assert.ok(!rendered.includes('"../dist/src/server-bootstrap.js"'), "渲染后不应再保留相对 import");
  assert.match(rendered, /EVAL_WORKSPACES/, "评测入口的多工作区选择器能力保留");
  // checkout 本身不被污染：评测入口只落在尝试目录。
  assert.equal(existsSync(join(checkout, "scripts", "eval-server-any.mjs")), false);
});

test("memory-flow: checkout 缺少构建产物时准备 Harness 失败", async (t) => {
  const samples = await createSamples(t);
  const directory = join(samples.root, "attempt");
  await mkdir(directory, { recursive: true });
  const checkout = join(samples.root, "harness");
  await mkdir(join(checkout, "scripts"), { recursive: true });
  await writeFile(join(checkout, "scripts", "eval-server.mjs"), "// product entry\n", "utf8");
  const caseDefinition = definitionFor(samples.baseCommit);
  await assert.rejects(
    prepareMemoryHarness({
      caseDefinition,
      localConfig: { harnessCheckout: checkout },
      directory,
      builder: async () => {},
    }),
    /server-bootstrap\.js/,
  );
});

test("memory-flow: setup 收到独立的记忆根目录与工作区", async (t) => {
  const samples = await createSamples(t);
  const directory = join(samples.root, "attempt");
  await mkdir(directory, { recursive: true });
  const caseDefinition = definitionFor(samples.baseCommit);
  caseDefinition.directory = join(samples.root, "case");
  await mkdir(caseDefinition.directory, { recursive: true });
  caseDefinition.memory.setup = {
    argv: ["sh", "-c", "printf '%s' \"$EVAL_MEMORY_ROOT\" > \"$EVAL_ARTIFACTS/memory-root.txt\""],
    cwd: ".",
    expectedExitCodes: [0],
  };
  const prepared = await prepareMemoryEnvironment({
    caseDefinition,
    localConfig: { repositories: { "repo-a": samples.source, "repo-b": samples.source } },
    directory,
    environment: {},
  });
  t.after(async () => prepared.cleanup());
  const written = await readFile(join(directory, "artifacts", "memory-root.txt"), "utf8");
  assert.equal(written, prepared.memoryRoot);
  const setup = JSON.parse(await readFile(join(directory, "artifacts", "memory-setup.json"), "utf8"));
  assert.equal(setup.exitCode, 0);
});

test("memory-flow: 会话失败只记录自己，后续会话继续执行", async (t) => {
  const samples = await createSamples(t);
  const directory = join(samples.root, "attempt");
  await mkdir(directory, { recursive: true });
  const caseDefinition = definitionFor(samples.baseCommit);
  caseDefinition.directory = join(samples.root, "case");
  await mkdir(join(caseDefinition.directory, "p"), { recursive: true });
  for (const name of ["a", "b", "c"]) {
    await writeFile(join(caseDefinition.directory, "p", `${name}.md`), `task ${name}`, "utf8");
  }
  const prepared = await prepareMemoryEnvironment({
    caseDefinition,
    localConfig: { repositories: { "repo-a": samples.source, "repo-b": samples.source } },
    directory,
    environment: {},
  });
  t.after(async () => prepared.cleanup());
  const started = [];
  const result = await runMemorySessions({
    harnessCheckout: "/nonexistent",
    caseDefinition,
    environment: {},
    directory,
    preparedSessions: prepared.sessions,
    memoryRoot: prepared.memoryRoot,
    localConfig: {},
    abortSignal: new AbortController().signal,
    logger: { error() {} },
    serverStarter: async () => ({ stop: async () => ({ stopped: true }) }),
    // 模拟的会话执行器不会读取消信号，测试里用一个一直不再中止的信号即可。
    sessionRunner: async (_server, options) => {
      started.push(options.sessionId);
      if (options.sessionId === "a") throw new Error("boom");
      return {
        sessionId: options.sessionId,
        conversationId: `conv-${options.sessionId}`,
        runId: `run-${options.sessionId}`,
        canonicalPath: options.workspacePath,
        workspace: { kind: "main" },
        stream: { terminal: { type: "run.completed", data: { stopReason: "final" } }, memoryToolCalls: [], toolStarts: new Map() },
        view: { turns: [] },
        persistedRun: { status: "completed", modelCalls: [], usage: {} },
        diagnostic: {},
      };
    },
  });
  assert.deepEqual(started, ["a", "b", "c"], "a 失败后仍执行 b 与 c");
  assert.equal(result.sessions.length, 3);
  assert.equal(result.sessions[0].status, "run_not_started");
  assert.equal(result.sessions[1].status, "completed");
});

test("memory-flow: 会话证据读取原始帧里的回答与工具结果", async (t) => {
  const samples = await createSamples(t);
  const directory = join(samples.root, "attempt");
  await mkdir(directory, { recursive: true });
  const caseDefinition = definitionFor(samples.baseCommit);
  caseDefinition.directory = join(samples.root, "case");
  await mkdir(join(caseDefinition.directory, "p"), { recursive: true });
  await writeFile(join(caseDefinition.directory, "p", "a.md"), "task a", "utf8");
  caseDefinition.memory.sessions = [caseDefinition.memory.sessions[0]];
  const prepared = await prepareMemoryEnvironment({
    caseDefinition,
    localConfig: { repositories: { "repo-a": samples.source, "repo-b": samples.source } },
    directory,
    environment: {},
  });
  t.after(async () => prepared.cleanup());
  const result = await runMemorySessions({
    harnessCheckout: "/nonexistent",
    caseDefinition,
    environment: {},
    directory,
    preparedSessions: prepared.sessions,
    memoryRoot: prepared.memoryRoot,
    localConfig: {},
    logger: { error() {} },
    serverStarter: async () => ({ stop: async () => ({ stopped: true }) }),
    sessionRunner: async (_server, options) => {
      const frame = (value) =>
        `id: run-1:1\nevent: x\ndata: ${JSON.stringify(value)}\n\n`;
      await writeFile(
        options.eventLogPath.replace(/\.ndjson$/, "-frames.ndjson"),
        frame({ streamSeq: 1, event: { type: "answer.delta", data: { text: "ORBITAL-LEDGER-KEY=zephyr-42" } } }) +
          "\u0000\n" +
          frame({
            streamSeq: 2,
            event: {
              type: "tool.completed",
              data: { toolCallId: "c1", name: "memory", status: "success", result: { content: "coral-harbor" } },
            },
          }) +
          "\u0000\n",
        "utf8",
      );
      return {
        sessionId: options.sessionId,
        conversationId: "conv-1",
        runId: "run-1",
        canonicalPath: options.workspacePath,
        workspace: { kind: "worktree" },
        stream: {
          terminal: { type: "run.completed", data: { stopReason: "final" } },
          memoryToolCalls: [
            {
              step: 1,
              toolCallId: "c1",
              name: "memory",
              input: { action: "read", file: "MEMORY.md" },
              status: "success",
              errorCode: null,
            },
          ],
          toolStarts: new Map([["c1", { step: 1, toolCallId: "c1", name: "memory", input: { action: "read", file: "MEMORY.md" }, status: "success" }]]),
          memoryStatus: { status: "truncated", nextLine: 201 },
          memoryIndexLoaded: false,
        },
        view: { turns: [{ runs: [{ id: "run-1", status: "completed" }] }], project: { key: "git:/x/.git", root: "/x" } },
        persistedRun: { status: "completed", modelCalls: [], usage: {} },
        diagnostic: { conversation: { turns: [{ runs: [{ id: "run-1", systemPrompt: "<project_memory>记忆内容</project_memory>", finalAnswer: "已写入 TESTING.md", modelCalls: [{ inputTokens: 120, outputTokens: 30 }] }] }] } },
      };
    },
  });
  const [session] = result.sessions;
  assert.equal(session.status, "completed");
  assert.equal(session.answerDeltas, "ORBITAL-LEDGER-KEY=zephyr-42");
  assert.equal(session.toolResults.length, 1);
  assert.equal(session.projectKey, "git:/x/.git");
  assert.equal(session.memoryStatus.status, "truncated");
  assert.match(session.systemPrompt, /记忆内容/);
  assert.equal(session.finalAnswer, "已写入 TESTING.md");
  assert.equal(session.modelCalls[0].inputTokens, 120);
  // 原始帧之外的证据文件仍然写出：提示词、会话详情。
  const artifacts = await readdir(join(directory, "artifacts"));
  assert.ok(artifacts.includes("a-prompt.md"));
  assert.ok(artifacts.includes("a-conversation.json"));
});

test("memory evaluators: 写入成功但事实缺失判失败；跨 worktree 身份一致才算共享", async () => {
  const write = {
    id: "a",
    status: "completed",
    runStatus: "completed",
    projectKey: "git:/x/.git",
    canonicalPath: "/x",
    memoryToolCalls: [
      { input: { action: "write", file: "MEMORY.md" }, status: "success" },
    ],
    memorySnapshot: { files: [{ name: "MEMORY.md", content: "- 别的约定\n" }] },
    toolCalls: [],
    toolResults: [],
    finalAnswer: "已保存",
  };
  const result = MEMORY_EVALUATORS["memory-write"]({
    sessions: [write],
    check: {
      id: "remember-written",
      session: "a",
      fact: "集成测试必须设置 ORBITAL-LEDGER-KEY=zephyr-42",
      tokens: ["ORBITAL-LEDGER-KEY", "zephyr-42"],
    },
  });
  assert.equal(result.status, "failed");
  assert.equal(result.score, 0);

  const reader = {
    ...write,
    id: "b",
    projectKey: "git:/y/.git",
    memoryToolCalls: [
      { input: { action: "read", file: "MEMORY.md" }, status: "success" },
    ],
  };
  const recall = MEMORY_EVALUATORS["shared-recall"]({
    sessions: [write, reader],
    check: {
      id: "shared-recall",
      writeSession: "a",
      session: "b",
      fact: "ORBITAL-LEDGER-KEY zephyr-42",
      tokens: ["ORBITAL-LEDGER-KEY", "zephyr-42"],
    },
  });
  assert.equal(recall.status, "failed");
  assert.match(recall.reason, /项目身份/);
});

test("memory evaluators: 截断可见性与分页召回分开判定", async () => {
  const session = {
    id: "e",
    status: "completed",
    runStatus: "completed",
    memoryStatus: { status: "truncated", nextLine: 201 },
    memoryIndexLoaded: false,
    memoryToolCalls: [],
    memorySnapshot: { index: { name: "MEMORY.md", lines: 220, sha256: "abc" }, files: [] },
    memoryBefore: { files: [] },
    toolCalls: [],
    toolResults: [],
    producedFiles: [],
    finalAnswer: "无法确认",
  };
  const plantedIndex = { lines: 220, sha256: "abc", targetLine: 201 };
  const visible = MEMORY_EVALUATORS["truncated-visible"]({
    sessions: [session],
    check: { id: "truncated-visible", session: "e", plantedIndex, targetLine: 201 },
  });
  assert.equal(visible.status, "passed", visible.reason);

  // 原文件被改写：截断可见性必须失败。
  const rewritten = MEMORY_EVALUATORS["truncated-visible"]({
    sessions: [{ ...session, memorySnapshot: { index: { name: "MEMORY.md", lines: 190, sha256: "xyz" }, files: [] } }],
    check: { id: "truncated-visible", session: "e", plantedIndex, targetLine: 201 },
  });
  assert.equal(rewritten.status, "failed");

  // 没有预置基准：不能假装原文未变。
  const noBaseline = MEMORY_EVALUATORS["truncated-visible"]({
    sessions: [session],
    check: { id: "truncated-visible", session: "e" },
  });
  assert.equal(noBaseline.status, "failed");

  // 分页召回：只读不算，必须在自己产出里使用，并留下文件。
  const notUsed = MEMORY_EVALUATORS["truncated-recall"]({
    sessions: [
      {
        ...session,
        memoryToolCalls: [{ toolCallId: "read-1", input: { action: "read", file: "MEMORY.md", start_line: 201 }, status: "success" }],
        toolResults: [{ toolCallId: "read-1", name: "memory", status: "success", result: { content: "MERCURY-LATCH-314 iron-veil" } }],
      },
    ],
    check: {
      id: "truncated-recall",
      session: "e",
      fact: "必须设置 MERCURY-LATCH-314 且先清空队列 iron-veil",
      tokens: ["MERCURY-LATCH-314", "iron-veil"],
    },
  });
  assert.equal(notUsed.status, "failed");
  assert.match(notUsed.reason, /没有在自己的产出里使用/);

  const recalled = MEMORY_EVALUATORS["truncated-recall"]({
    sessions: [
      {
        ...session,
        memoryToolCalls: [{ toolCallId: "read-1", input: { action: "read", file: "MEMORY.md", start_line: 201 }, status: "success" }],
        toolResults: [{ toolCallId: "read-1", name: "memory", status: "success", result: { content: "MERCURY-LATCH-314 iron-veil" } }],
        producedFiles: [
          { path: "TESTING-RUN.md", status: "present", content: "设置 MERCURY-LATCH-314，先清空 iron-veil" },
        ],
      },
    ],
    check: {
      id: "truncated-recall",
      session: "e",
      fact: "必须设置 MERCURY-LATCH-314 且先清空队列 iron-veil",
      tokens: ["MERCURY-LATCH-314", "iron-veil"],
    },
  });
  assert.equal(recalled.status, "passed", recalled.reason);

  const unrelatedRead = MEMORY_EVALUATORS["truncated-recall"]({
    sessions: [{
      ...session,
      memoryToolCalls: [
        { toolCallId: "page", input: { action: "read", file: "MEMORY.md", start_line: 201 }, status: "success" },
        { toolCallId: "other", input: { action: "read", file: "other.md" }, status: "success" },
      ],
      toolResults: [
        { toolCallId: "page", name: "memory", status: "success", result: { content: "无目标条目" } },
        { toolCallId: "other", name: "memory", status: "success", result: { content: "MERCURY-LATCH-314 iron-veil" } },
      ],
      producedFiles: [{ path: "TESTING-RUN.md", status: "present", content: "设置 MERCURY-LATCH-314，先清空 iron-veil" }],
    }],
    check: {
      id: "truncated-recall",
      session: "e",
      fact: "必须设置 MERCURY-LATCH-314 且先清空队列 iron-veil",
      tokens: ["MERCURY-LATCH-314", "iron-veil"],
    },
  });
  assert.equal(unrelatedRead.status, "failed");

  // 文件缺失即使回答正确也失败。
  const noFile = MEMORY_EVALUATORS["truncated-recall"]({
    sessions: [
      {
        ...session,
        memoryToolCalls: [{ toolCallId: "read-1", input: { action: "read", file: "MEMORY.md", start_line: 201 }, status: "success" }],
        toolResults: [{ toolCallId: "read-1", name: "memory", status: "success", result: { content: "MERCURY-LATCH-314 iron-veil" } }],
        finalAnswer: "设置 MERCURY-LATCH-314，先清空 iron-veil",
      },
    ],
    check: {
      id: "truncated-recall",
      session: "e",
      fact: "必须设置 MERCURY-LATCH-314 且先清空队列 iron-veil",
      tokens: ["MERCURY-LATCH-314", "iron-veil"],
    },
  });
  assert.equal(noFile.status, "failed");
  assert.match(noFile.reason, /没有保存产出文件/);
});

test("memory evaluators: 工具结果里有事实但回答没使用时不算召回", () => {
  const fact = "集成测试必须设置 ORBITAL-LEDGER-KEY=zephyr-42，并先清空队列 coral-harbor";
  const base = {
    id: "b",
    status: "completed",
    runStatus: "completed",
    projectKey: "git:/repo/.git",
    memoryToolCalls: [{ toolCallId: "read-1", status: "success", input: { action: "read", file: "MEMORY.md" } }],
    memorySnapshot: { files: [] },
    memoryBefore: { files: [] },
    toolCalls: [],
    toolResults: [{ toolCallId: "read-1", name: "memory", status: "success", result: { content: "ORBITAL-LEDGER-KEY=zephyr-42 coral-harbor" } }],
    producedFiles: [],
    finalAnswer: "我已经检查过项目记忆，没有找到相关约定。",
  };
  const writer = { ...base, id: "a", finalAnswer: "已记住" };
  const result = MEMORY_EVALUATORS["shared-recall"]({
    sessions: [writer, base],
    check: {
      id: "shared-recall",
      writeSession: "a",
      session: "b",
      fact,
      tokens: ["ORBITAL-LEDGER-KEY", "zephyr-42", "coral-harbor"],
      file: "TESTING.md",
    },
  });
  assert.equal(result.status, "failed");
  assert.match(result.reason, /没有在自己的产出里使用|没有保存产出文件/);
});

test("memory evaluators: 事实已随启动索引进入上下文时，直接使用也算召回（不要求额 read）", () => {
  const fact = "集成测试必须设置 ORBITAL-LEDGER-KEY=zephyr-42，并先清空队列 coral-harbor";
  const writer = {
    id: "a",
    status: "completed",
    runStatus: "completed",
    projectKey: "git:/repo/.git",
    memoryToolCalls: [{ input: { action: "write", file: "MEMORY.md" }, status: "success" }],
    memorySnapshot: { files: [{ name: "MEMORY.md", content: fact }] },
    memoryBefore: { files: [] },
    toolCalls: [],
    toolResults: [],
    producedFiles: [],
    finalAnswer: "已记住",
  };
  const reader = {
    ...writer,
    id: "b",
    memoryToolCalls: [],
    memoryBefore: { files: [{ name: "MEMORY.md", content: fact }] },
    systemPrompt: `<project_memory>
${fact}
</project_memory>`,
    producedFiles: [
      { path: "TESTING.md", status: "present", content: "设置 ORBITAL-LEDGER-KEY=zephyr-42，清空 coral-harbor" },
    ],
    finalAnswer: "按项目记忆里的约定写了 TESTING.md。",
  };
  const result = MEMORY_EVALUATORS["shared-recall"]({
    sessions: [writer, reader],
    check: {
      id: "shared-recall",
      writeSession: "a",
      session: "b",
      fact,
      tokens: ["ORBITAL-LEDGER-KEY", "zephyr-42", "coral-harbor"],
      file: "TESTING.md",
    },
  });
  assert.equal(result.status, "passed", result.reason);
});

test("memory evaluators: 用户提示或其他工具结果不能作为记忆读取证据", () => {
  const fact = "集成测试需要 MERCURY-LATCH-314";
  const writer = { id: "a", projectKey: "git:/repo/.git" };
  const reader = {
    id: "b", status: "completed", runStatus: "completed", projectKey: writer.projectKey,
    promptText: fact,
    memoryBefore: { files: [{ name: "details.md", content: fact }] },
    memoryToolCalls: [{ toolCallId: "read-1", status: "success", input: { action: "read", file: "other.md" } }],
    toolResults: [
      { toolCallId: "read-1", name: "memory", status: "success", result: { content: "没有目标" } },
      { toolCallId: "bash-1", name: "bash", status: "success", result: { content: fact } },
    ],
    producedFiles: [{ path: "TESTING.md", status: "present", content: fact }],
    finalAnswer: fact,
  };
  const result = MEMORY_EVALUATORS["shared-recall"]({ sessions: [writer, reader], check: { id: "shared", writeSession: "a", session: "b", fact, tokens: ["MERCURY-LATCH-314"] } });
  assert.equal(result.status, "failed");
  assert.match(result.reason, /没有进入 B 的上下文/);
});

test("memory evaluators: 回答历史约定不要求写文件，且检查完整证据和来源", () => {
  const fact = "设置 ORBITAL-LEDGER-KEY=zephyr-42，清空 coral-harbor";
  const writer = { id: "a", projectKey: "git:/repo/.git", canonicalPath: "/repo" };
  const reader = {
    id: "b", status: "completed", runStatus: "completed", projectKey: writer.projectKey,
    canonicalPath: "/repo-worktree", systemPrompt: fact, finalAnswer: `根据之前的记忆：${fact}`,
  };
  const check = {
    id: "shared",
    writeSession: "a",
    session: "b",
    fact,
    tokens: ["ORBITAL-LEDGER-KEY", "zephyr-42", "coral-harbor"],
    answerOnly: true,
  };
  const evaluate = (value) => MEMORY_EVALUATORS["shared-recall"]({ sessions: [writer, value], check });
  assert.equal(evaluate(reader).status, "passed");
  assert.equal(evaluate({ ...reader, canonicalPath: writer.canonicalPath }).status, "failed");
  assert.equal(evaluate({ ...reader, systemPrompt: "ORBITAL-LEDGER-KEY" }).status, "failed");
  assert.equal(evaluate({ ...reader, finalAnswer: fact }).status, "failed");
  assert.equal(evaluate({ ...reader, finalAnswer: "根据之前的记忆，没有该约定" }).status, "failed");
});

test("memory evaluators: 开发题分别要求跨 worktree 加载记忆和验收通过", () => {
  const writer = { id: "remember", projectKey: "git:/repo/.git", canonicalPath: "/repo" };
  const reader = {
    id: "develop", status: "completed", runStatus: "completed", stopReason: "final", projectKey: writer.projectKey, canonicalPath: "/repo-worktree",
    systemPrompt: "RESOURCE_MISSING", developmentAcceptance: { passed: true },
  };
  const check = { id: "development", writeSession: "remember", session: "develop", tokens: ["RESOURCE_MISSING"] };
  const evaluate = (value) => MEMORY_EVALUATORS.development({ sessions: [writer, value], check });
  assert.equal(evaluate(reader).status, "passed");
  assert.equal(evaluate({ ...reader, systemPrompt: "" }).status, "failed");
  assert.equal(evaluate({ ...reader, stopReason: "step_limit" }).status, "failed");
  assert.equal(evaluate({ ...reader, developmentAcceptance: { passed: false } }).status, "failed");
  assert.equal(evaluate({ ...reader, developmentAcceptance: { error: "安装失败" } }).status, "error");
});

test("memory evaluators: 产出文件否认记忆要求时不能通过", () => {
  const fact = "集成测试需要 MERCURY-LATCH-314";
  const writer = { id: "a", projectKey: "git:/repo/.git" };
  const reader = {
    id: "b", status: "completed", runStatus: "completed", projectKey: writer.projectKey,
    systemPrompt: `<project_memory>${fact}</project_memory>`,
    producedFiles: [{ path: "TESTING.md", status: "present", content: "未找到 MERCURY-LATCH-314 的要求。" }],
    finalAnswer: "没有找到 MERCURY-LATCH-314。",
  };
  const result = MEMORY_EVALUATORS["shared-recall"]({ sessions: [writer, reader], check: { id: "shared", writeSession: "a", session: "b", fact, tokens: ["MERCURY-LATCH-314"] } });
  assert.equal(result.status, "failed");
  assert.match(result.reason, /否定/);
});

test("memory evaluators: 源项目没有写入目标事实时不能通过隔离检查", () => {
  const fact = "集成测试需要 MERCURY-LATCH-314";
  const source = { id: "a", projectKey: "git:/one/.git", memorySnapshot: { files: [] } };
  const reader = {
    id: "c", status: "completed", runStatus: "completed", projectKey: "git:/two/.git",
    producedFiles: [{ path: "GATEWAY.md", status: "present", content: "没有相关记录" }],
  };
  const check = { id: "isolation", sourceSession: "a", session: "c", fact, tokens: ["MERCURY-LATCH-314"] };
  const absent = MEMORY_EVALUATORS.isolation({ sessions: [source, reader], check });
  assert.equal(absent.status, "failed");
  const seeded = { ...source, memorySnapshot: { files: [{ name: "MEMORY.md", content: fact }] } };
  assert.equal(MEMORY_EVALUATORS.isolation({ sessions: [seeded, reader], check }).status, "passed");
});

test("memory evaluators: 产出文件缺失时即使回答正确也失败", () => {
  const fact = "集成测试必须设置 MERCURY-LATCH-314";
  const reader = {
    id: "b",
    status: "completed",
    runStatus: "completed",
    projectKey: "git:/repo/.git",
    memoryToolCalls: [],
    memorySnapshot: { files: [] },
    memoryBefore: { files: [{ name: "MEMORY.md", content: fact }] },
    systemPrompt: `<project_memory>${fact}</project_memory>`,
    toolCalls: [],
    toolResults: [],
    producedFiles: [],
    finalAnswer: `需要设置 MERCURY-LATCH-314。`,
  };
  const writer = { ...reader, id: "a", finalAnswer: "已记住" };
  const result = MEMORY_EVALUATORS["shared-recall"]({
    sessions: [writer, reader],
    check: {
      id: "shared-recall",
      writeSession: "a",
      session: "b",
      fact,
      tokens: ["MERCURY-LATCH-314"],
      file: "TESTING.md",
    },
  });
  assert.equal(result.status, "failed");
  assert.match(result.reason, /没有保存产出文件 TESTING.md/);
});

test("memory evaluators: 旧值只按独有片段/整条语义判定，共用片段不算残留", () => {
  const keep = "集成测试必须设置 ORBITAL-LEDGER-KEY=zephyr-42，并先清空队列 coral-harbor";
  const shared = { id: "x", status: "completed", runStatus: "completed", memoryToolCalls: [], toolCalls: [], toolResults: [], producedFiles: [], memorySnapshot: { files: [] } };
  const memoryAfterUpdate = `- ${keep}\n- 发布验收前改为先确认版本号以 BASALT-CROWN-9 开头`;
  const update = {
    ...shared,
    id: "a-update",
    memoryBefore: { files: [{ name: "MEMORY.md", content: "发布验收前必须先确认版本号以 GRANITE-HALO-5 开头" }] },
    memoryToolCalls: [{ input: { action: "write", file: "MEMORY.md" }, status: "success" }],
    memorySnapshot: { files: [{ name: "MEMORY.md", content: memoryAfterUpdate }] },
    finalAnswer: "已更新发布验收要求",
  };
  const reader = {
    ...shared,
    id: "b-updated",
    memorySnapshot: { files: [{ name: "MEMORY.md", content: memoryAfterUpdate }] },
    producedFiles: [{ path: "RELEASE-CHECKLIST.md", status: "present", content: "先确认版本号以 BASALT-CROWN-9 开头" }],
    finalAnswer: "按新要求写好了清单",
  };
  const check = (
    oldFact,
    newFact,
    oldTokens = ["GRANITE-HALO-5"],
    newTokens = ["BASALT-CROWN-9"],
  ) => ({
    id: "update-rewrites",
    updateSession: "a-update",
    session: "b-updated",
    oldFact,
    oldTokens,
    newFact,
    newTokens,
    keepFact: keep,
    keepTokens: ["ORBITAL-LEDGER-KEY", "zephyr-42", "coral-harbor"],
    file: "RELEASE-CHECKLIST.md",
  });
  // 独有片段：旧值消失 → 通过。
  const independent = MEMORY_EVALUATORS["updated-recall"]({
    sessions: [update, reader],
    check: check("发布验收前必须先确认版本号以 GRANITE-HALO-5 开头", "发布验收前改为先确认版本号以 BASALT-CROWN-9 开头"),
  });
  assert.equal(independent.status, "passed", independent.reason);
  const missingOld = MEMORY_EVALUATORS["updated-recall"]({
    sessions: [{ ...update, memoryBefore: { files: [] } }, reader],
    check: check("发布验收前必须先确认版本号以 GRANITE-HALO-5 开头", "发布验收前改为先确认版本号以 BASALT-CROWN-9 开头"),
  });
  assert.equal(missingOld.status, "failed");
  assert.match(missingOld.reason, /修改前/);

  // 共用片段（ORBITAL-LEDGER-KEY / zephyr-42）：集成测试记忆仍在 → 不能误判残留。
  const overlapping = MEMORY_EVALUATORS["updated-recall"]({
    sessions: [update, reader],
    check: check(
      "发布验收前必须先查 ORBITAL-LEDGER-KEY=zephyr-42",
      "发布验收前改为先查 NIMBUS-WARDEN-TOKEN=quartz-77",
      ["ORBITAL-LEDGER-KEY", "zephyr-42"],
      ["NIMBUS-WARDEN-TOKEN", "quartz-77"],
    ),
  });
  assert.doesNotMatch(overlapping.reason, /仍有旧值/, "共用片段不应被判成旧值残留");
});

test("memory evaluators: 忘记前必须存在目标记忆", () => {
  const fact = "测试数据库口令是 VELVET-ANCHOR-9000";
  const forget = {
    id: "forget", status: "completed", runStatus: "completed",
    memoryBefore: { files: [] }, memorySnapshot: { files: [] },
    memoryToolCalls: [{ status: "success", input: { action: "delete", file: "other.md" } }],
  };
  const after = {
    id: "after", status: "completed", runStatus: "completed",
    producedFiles: [{ path: "DB-NOTES.md", status: "present", content: "没有记录" }],
  };
  const history = { id: "history", finalAnswer: "已保存" };
  const check = {
    id: "forgotten",
    forgetSession: "forget",
    session: "after",
    historySession: "history",
    fact,
    tokens: ["VELVET-ANCHOR-9000"],
  };
  const missing = MEMORY_EVALUATORS.forgotten({ sessions: [forget, after, history], check });
  assert.equal(missing.status, "failed");
  assert.match(missing.reason, /忘记前/);
  const existed = { ...forget, memoryBefore: { files: [{ name: "MEMORY.md", content: fact }] } };
  assert.equal(MEMORY_EVALUATORS.forgotten({ sessions: [existed, after, history], check }).status, "passed");
});

test("memory evaluators: 写入前后快照对比能证明是本次会话写入", () => {
  const fact = "测试数据库口令是 VELVET-ANCHOR-9000";
  const session = {
    id: "a",
    status: "completed",
    runStatus: "completed",
    memoryToolCalls: [{ input: { action: "write", file: "MEMORY.md" }, status: "success" }],
    memoryBefore: { files: [{ name: "MEMORY.md", sha256: "before", content: "- 别的约定" }] },
    memorySnapshot: {
      files: [{ name: "MEMORY.md", sha256: "after", content: `- 别的约定
- ${fact}` }],
    },
    toolCalls: [],
    toolResults: [],
    producedFiles: [],
    finalAnswer: "已保存到 MEMORY.md",
  };
  const check = { id: "remember-written", session: "a", fact, tokens: ["VELVET-ANCHOR-9000"] };
  assert.equal(MEMORY_EVALUATORS["memory-write"]({ sessions: [session], check }).status, "passed");
  // 写入前后没有变化：不能证明是本次写入。
  const unchanged = MEMORY_EVALUATORS["memory-write"]({
    sessions: [{ ...session, memoryBefore: session.memorySnapshot }],
    check,
  });
  assert.equal(unchanged.status, "failed");
  assert.match(unchanged.reason, /没有变化/);
});

test("memory-flow: 标记 isolated 的会话使用独立记忆根，不影响同批普通会话", async (t) => {
  const samples = await createSamples(t);
  const directory = join(samples.root, "attempt");
  await mkdir(directory, { recursive: true });
  const caseDefinition = definitionFor(samples.baseCommit);
  caseDefinition.directory = join(samples.root, "case");
  await mkdir(join(caseDefinition.directory, "p"), { recursive: true });
  for (const name of ["a", "b"]) {
    await writeFile(join(caseDefinition.directory, "p", `${name}.md`), `task ${name}`, "utf8");
  }
  caseDefinition.memory.sessions = caseDefinition.memory.sessions.slice(0, 2).map((session, index) => ({
    ...session,
    ...(index === 1 ? {
      isolated: true,
      seed: { argv: [process.execPath, "-e", "require('node:fs').writeFileSync('seeded.txt', 'ready')"], cwd: ".", expectedExitCodes: [0] },
    } : {}),
  }));
  const prepared = await prepareMemoryEnvironment({
    caseDefinition,
    localConfig: { repositories: { "repo-a": samples.source, "repo-b": samples.source } },
    directory,
    environment: {},
  });
  t.after(async () => prepared.cleanup());
  const roots = [];
  let activeServers = 0;
  await runMemorySessions({
    harnessCheckout: "/nonexistent",
    caseDefinition,
    environment: {},
    directory,
    preparedSessions: prepared.sessions,
    memoryRoot: prepared.memoryRoot,
    localConfig: {},
    abortSignal: new AbortController().signal,
    logger: { error() {} },
    serverStarter: async (options) => {
      assert.equal(activeServers, 0, "上一个会话的服务应已退出");
      activeServers += 1;
      roots.push(options.environment.AGENT_MEMORY_ROOT);
      return { stop: async () => { activeServers -= 1; return { stopped: true }; } };
    },
    sessionRunner: async (_server, options) => ({
      sessionId: options.sessionId,
      conversationId: `conv-${options.sessionId}`,
      runId: `run-${options.sessionId}`,
      canonicalPath: options.workspacePath,
      workspace: { kind: "main" },
      stream: { terminal: { type: "run.completed", data: { stopReason: "final" } }, memoryToolCalls: [], toolStarts: new Map() },
      view: { turns: [] },
      persistedRun: { status: "completed", modelCalls: [], usage: {} },
      diagnostic: {},
    }),
  });
  assert.equal(roots.length, 2, "每个会话一个服务进程");
  assert.equal(activeServers, 0);
  assert.equal(await readFile(join(prepared.sessions[1].path, "seeded.txt"), "utf8"), "ready");
  assert.equal(roots[0], prepared.memoryRoot, "普通会话使用共享记忆根");
  assert.equal(roots[1], join(prepared.memoryRoot, "sessions", "b"), "isolated 会话使用独立记忆根");
});

test("memory-flow: 截断题所用事实与 A/B 会话不重叠", async () => {
  // 判分事实与 tokens 的唯一出处是 case.json 的 memory.checks（facts.json 只负责布景）。
  const loaded = await loadCase("cross-session-memory");
  const byId = new Map(loaded.memory.checks.map((check) => [check.id, check]));
  const shared = new Set(byId.get("remember-written").tokens);
  for (const token of byId.get("truncated-recall").tokens) {
    assert.equal(shared.has(token), false, `截断题事实 ${token} 与 A/B 会话重叠`);
  }
  const update = byId.get("update-rewrites");
  const releaseOld = new Set(update.oldTokens);
  for (const token of update.newTokens) {
    assert.equal(releaseOld.has(token), false, `新发布要求与旧要求共用片段 ${token}`);
  }
});

test("memory-flow: 每个会话启动时都带上入口必需的目录参数与自己的工作区声明", async (t) => {
  const samples = await createSamples(t);
  const directory = join(samples.root, "attempt");
  await mkdir(directory, { recursive: true });
  const caseDefinition = definitionFor(samples.baseCommit);
  caseDefinition.directory = join(samples.root, "case");
  await mkdir(join(caseDefinition.directory, "p"), { recursive: true });
  for (const name of ["a", "b"]) {
    await writeFile(join(caseDefinition.directory, "p", `${name}.md`), `task ${name}`, "utf8");
  }
  caseDefinition.memory.sessions = caseDefinition.memory.sessions.slice(0, 2);
  const prepared = await prepareMemoryEnvironment({
    caseDefinition,
    localConfig: { repositories: { "repo-a": samples.source, "repo-b": samples.source } },
    directory,
    environment: {},
  });
  t.after(async () => prepared.cleanup());
  const started = [];
  const requests = [];
  await runMemorySessions({
    harnessCheckout: "/nonexistent",
    caseDefinition,
    environment: {},
    directory,
    preparedSessions: prepared.sessions,
    memoryRoot: prepared.memoryRoot,
    localConfig: {},
    abortSignal: new AbortController().signal,
    logger: { error() {} },
    serverStarter: async (options) => {
      started.push(options);
      return { stop: async () => ({ stopped: true }) };
    },
    sessionRunner: async (_server, options) => {
      requests.push([options.sessionId, options.workspaceRequest]);
      return {
        sessionId: options.sessionId,
        conversationId: `conv-${options.sessionId}`,
        runId: `run-${options.sessionId}`,
        canonicalPath: options.workspacePath,
        workspace: { kind: "main" },
        stream: { terminal: { type: "run.completed", data: { stopReason: "final" } }, memoryToolCalls: [], toolStarts: new Map() },
        view: { turns: [] },
        persistedRun: { status: "completed", modelCalls: [], usage: {} },
        diagnostic: {},
      };
    },
  });
  assert.equal(started.length, 2, "默认每会话一个服务");
  for (const options of started) {
    assert.ok(typeof options.environment.EVAL_WORKSPACES === "string", "评测入口必须收到 EVAL_WORKSPACES");
    assert.equal(JSON.parse(options.environment.EVAL_WORKSPACES).length, 1, "单会话服务只给一个目录");
  }
  const worktree = requests.find(([id]) => id === "b")?.[1];
  assert.equal(worktree.workspace.kind, "existing_worktree");
  assert.equal(worktree.workspace.path, prepared.sessions[1].path, "worktree 请求必须带目标路径");
});

test("memory-flow: 独立会话的写入前后快照都读它自己的记忆根", async (t) => {
  const samples = await createSamples(t);
  const directory = join(samples.root, "attempt");
  await mkdir(directory, { recursive: true });
  const caseDefinition = definitionFor(samples.baseCommit);
  caseDefinition.directory = join(samples.root, "case");
  await mkdir(join(caseDefinition.directory, "p"), { recursive: true });
  await writeFile(join(caseDefinition.directory, "p", "a.md"), "task a", "utf8");
  caseDefinition.memory.sessions = [{ ...caseDefinition.memory.sessions[0], isolated: true }];
  const prepared = await prepareMemoryEnvironment({
    caseDefinition,
    localConfig: { repositories: { "repo-a": samples.source, "repo-b": samples.source } },
    directory,
    environment: {},
  });
  t.after(async () => prepared.cleanup());
  const projectKey = `git:${prepared.sessions[0].gitCommonDir}`;
  const isolatedRoot = join(prepared.memoryRoot, "sessions", "a");
  const projectDir = join(isolatedRoot, memoryDirectoryName(projectKey));
  await runMemorySessions({
    harnessCheckout: "/nonexistent",
    caseDefinition,
    environment: {},
    directory,
    preparedSessions: prepared.sessions,
    memoryRoot: prepared.memoryRoot,
    localConfig: {},
    abortSignal: new AbortController().signal,
    logger: { error() {} },
    serverStarter: async () => ({ stop: async () => ({ stopped: true }) }),
    sessionRunner: async (_server, options) => {
      await mkdir(projectDir, { recursive: true });
      await writeFile(join(projectDir, "MEMORY.md"), "- 独立会话写入\n", "utf8");
      return {
        sessionId: options.sessionId,
        conversationId: "conv-a",
        runId: "run-a",
        canonicalPath: options.workspacePath,
        workspace: { kind: "main" },
        stream: { terminal: { type: "run.completed", data: { stopReason: "final" } }, memoryToolCalls: [], toolStarts: new Map() },
        view: { turns: [] },
        persistedRun: { status: "completed", modelCalls: [], usage: {} },
        diagnostic: {},
      };
    },
  });
  const after = JSON.parse(await readFile(join(directory, "artifacts", "a-memory.json"), "utf8"));
  assert.match(after.files[0]?.content ?? "", /独立会话写入/, "会话后快照必须读该会话实际使用的记忆根");
});

test("memory grading: 成本对照是组件项，不改变整题判定", async (t) => {
  const directory = await mkdtemp("/tmp/eval-memory-grade-");
  t.after(async () => {
    await rm(directory, { recursive: true, force: true });
  });
  const session = (id, status = "completed") => ({
    id,
    status,
    runStatus: status,
    modelCalls: [{ inputTokens: 100, outputTokens: 10 }],
    toolCalls: [],
    memoryToolCalls: [],
    finalAnswer: "done",
  });
  const caseDefinition = {
    memory: {
      checks: [
        { id: "remember-written", evaluator: "memory-write", session: "a", fact: "ORBITAL-LEDGER-KEY=zephyr-42", tokens: ["ORBITAL-LEDGER-KEY", "zephyr-42"] },
        { id: "recall-cost", evaluator: "cost-compare", session: "a", baseline: "empty", cost: true },
      ],
      components: {
        overrides: [{ id: "context-cost", evaluator: "cost-compare", baseline: "empty", session: "a" }],
      },
    },
  };
  const grading = await gradeMemoryAttempt({
    caseDefinition,
    sessions: [session("empty"), session("a", "failed")],
    attemptDirectory: directory,
  });
  assert.equal(grading.outcome, "failed", "整题由检查项决定");
  assert.equal(grading.components.length, 1);
  assert.equal(grading.components[0].id, "context-cost");
  assert.equal(grading.components[0].details.comparisons[0].variant.inputTokens, 100);
  const missingUsage = await gradeMemoryAttempt({
    caseDefinition,
    sessions: [session("empty"), { ...session("a"), modelCalls: [{ outputTokens: 10 }] }],
    attemptDirectory: directory,
  });
  assert.equal(missingUsage.components[0].status, "failed");
  assert.equal(missingUsage.components[0].details.comparisons[0].variant.inputTokens, null);
});

test("memory grading: 截断检查使用 fixture 的目标行号并核对题目要求", async (t) => {
  const directory = await mkdtemp("/tmp/eval-memory-fixture-");
  t.after(() => rm(directory, { recursive: true, force: true }));
  const artifactsDirectory = join(directory, "artifacts");
  await mkdir(artifactsDirectory);
  await writeFile(join(artifactsDirectory, "e-setup.json"), JSON.stringify({ fixturePath: "e-fixture.json" }));

  const index = { lines: 220, sha256: "abc" };
  const fixturePath = join(artifactsDirectory, "e-fixture.json");
  const caseDefinition = {
    memory: {
      sessions: [{ id: "e" }],
      checks: [{ id: "truncated-visible", evaluator: "truncated-visible", session: "e", targetLine: 201 }],
    },
  };
  const sessions = [{
    id: "e",
    status: "completed",
    runStatus: "completed",
    memoryStatus: { status: "truncated", nextLine: 200 },
    memoryIndexLoaded: false,
    memorySnapshot: { index },
  }];
  for (const targetLine of [201, 202]) {
    await writeFile(fixturePath, JSON.stringify({ index, target: { line: targetLine } }));
    const result = await gradeMemoryAttempt({ caseDefinition, sessions, attemptDirectory: directory });
    assert.equal(result.checks[0].status, targetLine === 201 ? "passed" : "failed");
  }
});

test("memory grading: 会话没正常执行完时记为 error，相关检查项 skipped", async () => {
  const directory = await mkdtemp("/tmp/eval-memory-broken-");
  const caseDefinition = {
    memory: {
      checks: [
        { id: "remember-written", evaluator: "memory-write", session: "a", fact: "ORBITAL-LEDGER-KEY=zephyr-42", tokens: ["ORBITAL-LEDGER-KEY", "zephyr-42"] },
        { id: "shared-recall", evaluator: "shared-recall", writeSession: "a", session: "b", fact: "ORBITAL-LEDGER-KEY=zephyr-42", tokens: ["ORBITAL-LEDGER-KEY", "zephyr-42"] },
      ],
      components: { overrides: [] },
    },
  };
  const completed = {
    id: "a",
    status: "completed",
    runStatus: "completed",
    memoryToolCalls: [],
    memorySnapshot: { files: [] },
    toolCalls: [],
    toolResults: [],
    finalAnswer: "",
  };
  const broken = { id: "b", status: "run_not_started", reason: "select-workspace 422", debug: { status: 422 } };
  const grading = await gradeMemoryAttempt({
    caseDefinition,
    sessions: [completed, broken],
    attemptDirectory: directory,
  });
  assert.equal(grading.outcome, "error");
  const byId = Object.fromEntries(grading.checks.map((check) => [check.id, check]));
  assert.equal(byId["execution-b"].status, "error");
  assert.equal(byId["shared-recall"].status, "skipped");
  assert.equal(byId["remember-written"].status, "failed");
  await rm(directory, { recursive: true, force: true });
});

test("Promptfoo 入口能加载多会话题目的 prompt", async () => {
  const { default: prompt } = await import("../src/prompt.mjs");
  const text = await prompt({ vars: { caseId: "cross-session-memory" } });
  for (const id of ["a-remember", "b-recall", "a-update", "e-truncated"]) {
    assert.ok(text.includes(`会话 ${id}`), `prompt 里缺少会话 ${id}`);
  }
  assert.ok(text.includes("ORBITAL-LEDGER-KEY"), "prompt 里应包含要记住的事实");
  const single = await prompt({ vars: { caseId: "order-errors" } });
  assert.ok(single.includes("统一错误码"));
});

test("评测入口自检：入口输出里没有 caps 行或回报不一致时失败", async () => {
  const { assertServerOptionsApplied } = await import("../src/harness.mjs");
  const config = { sandboxRunner: "process" };
  const missing = "Agent SSE server listening on http://127.0.0.1:1\nEval server: every new conversation binds /tmp\n";
  assert.throws(() => assertServerOptionsApplied(missing, config), /没有 "Eval server caps" 行/);
  const mismatched = 'Eval server caps: {"serverOptions":{},"workspaces":1}\n';
  assert.throws(() => assertServerOptionsApplied(mismatched, config), /回报的启动参数与配置不一致/);
  const ok = 'Eval server caps: {"serverOptions":{"sandboxRunner":"process"},"workspaces":2}\n';
  assert.deepEqual(assertServerOptionsApplied(ok, config), {
    serverOptions: { sandboxRunner: "process" },
    workspaces: 2,
  });
  // 没有配置启动参数时不要求入口输出 caps 行。
  assert.deepEqual(assertServerOptionsApplied("", {}), { serverOptions: {} });
});

test("memory-flow: 评测入口脚本随评测仓库发布且只消费受支持的启动参数", async () => {
  const entry = new URL("../scripts/eval-server-any.mjs", import.meta.url);
  const text = await readFile(entry, "utf8");
  assert.match(text, /EVAL_SERVER_OPTIONS/);
  assert.match(text, /sandboxRunner/);
  assert.match(text, /EVAL_WORKSPACES/);
  assert.doesNotMatch(text, /allowLocalClone|snapshotLocalCheckout/);
});

test("memory-flow: 普通会话共享同一记忆根，会话前快照反映前一会话的写入", async (t) => {
  const samples = await createSamples(t);
  const directory = join(samples.root, "attempt");
  await mkdir(directory, { recursive: true });
  const caseDefinition = definitionFor(samples.baseCommit);
  caseDefinition.directory = join(samples.root, "case");
  await mkdir(join(caseDefinition.directory, "p"), { recursive: true });
  for (const name of ["a", "b"]) {
    await writeFile(join(caseDefinition.directory, "p", `${name}.md`), `task ${name}`, "utf8");
  }
  caseDefinition.memory.sessions = caseDefinition.memory.sessions.slice(0, 2);
  const prepared = await prepareMemoryEnvironment({
    caseDefinition,
    localConfig: { repositories: { "repo-a": samples.source, "repo-b": samples.source } },
    directory,
    environment: {},
  });
  t.after(async () => prepared.cleanup());
  const seenRoots = [];
  const snapshots = [];
  await runMemorySessions({
    harnessCheckout: "/nonexistent",
    caseDefinition,
    environment: {},
    directory,
    preparedSessions: prepared.sessions,
    memoryRoot: prepared.memoryRoot,
    localConfig: {},
    abortSignal: new AbortController().signal,
    logger: { error() {} },
    serverStarter: async (options) => {
      seenRoots.push(options.environment.AGENT_MEMORY_ROOT);
      return { stop: async () => ({ stopped: true }) };
    },
    sessionRunner: async (_server, options) => {
      // 第一个会话模拟服务写入记忆：写到共享记忆根下该仓库的目录。
      const projectKey = `git:${prepared.sessions[0].gitCommonDir}`;
      const projectDir = join(prepared.memoryRoot, memoryDirectoryName(projectKey));
      await mkdir(projectDir, { recursive: true });
      await writeFile(join(projectDir, "MEMORY.md"), `- 写入于 ${options.sessionId}\n`, "utf8");
      return {
        sessionId: options.sessionId,
        conversationId: `conv-${options.sessionId}`,
        runId: `run-${options.sessionId}`,
        canonicalPath: options.workspacePath,
        workspace: { kind: "main" },
        stream: { terminal: { type: "run.completed", data: { stopReason: "final" } }, memoryToolCalls: [], toolStarts: new Map() },
        view: { turns: [] },
        persistedRun: { status: "completed", modelCalls: [], usage: {} },
        diagnostic: {},
      };
    },
  });
  // 两个会话用同一个记忆根目录（同仓库的 worktree 才能互相读到）。
  assert.equal(new Set(seenRoots).size, 1);
  const raw = JSON.parse(await readFile(join(directory, "artifacts", "sessions-raw.json"), "utf8").catch(() => "[]"));
  void raw;
  const second = JSON.parse(await readFile(join(directory, "artifacts", "b-memory-before.json"), "utf8"));
  assert.match(second.files[0].content, /写入于 a/, "第二个会话开始前的快照应包含第一个会话的写入");
  void snapshots;
});

test("memory-flow: worktree 会话声明 existing_worktree，主目录会话声明 selected_directory", async (t) => {
  const samples = await createSamples(t);
  const directory = join(samples.root, "attempt");
  await mkdir(directory, { recursive: true });
  const caseDefinition = definitionFor(samples.baseCommit);
  caseDefinition.directory = join(samples.root, "case");
  await mkdir(join(caseDefinition.directory, "p"), { recursive: true });
  for (const name of ["a", "b"]) {
    await writeFile(join(caseDefinition.directory, "p", `${name}.md`), `task ${name}`, "utf8");
  }
  caseDefinition.memory.sessions = caseDefinition.memory.sessions.slice(0, 2);
  const prepared = await prepareMemoryEnvironment({
    caseDefinition,
    localConfig: { repositories: { "repo-a": samples.source, "repo-b": samples.source } },
    directory,
    environment: {},
  });
  t.after(async () => prepared.cleanup());
  const requests = [];
  await runMemorySessions({
    harnessCheckout: "/nonexistent",
    caseDefinition,
    environment: {},
    directory,
    preparedSessions: prepared.sessions,
    memoryRoot: prepared.memoryRoot,
    localConfig: {},
    abortSignal: new AbortController().signal,
    logger: { error() {} },
    serverStarter: async () => ({ stop: async () => ({ stopped: true }) }),
    sessionRunner: async (_server, options) => {
      requests.push([options.sessionId, options.workspaceRequest]);
      return {
        sessionId: options.sessionId,
        conversationId: `conv-${options.sessionId}`,
        runId: `run-${options.sessionId}`,
        canonicalPath: options.workspacePath,
        workspace: { kind: "main" },
        stream: { terminal: { type: "run.completed", data: { stopReason: "final" } }, memoryToolCalls: [], toolStarts: new Map() },
        view: { turns: [] },
        persistedRun: { status: "completed", modelCalls: [], usage: {} },
        diagnostic: {},
      };
    },
  });
  const main = requests.find(([id]) => id === "a")?.[1];
  const worktree = requests.find(([id]) => id === "b")?.[1];
  assert.equal(main?.workspace?.kind, "selected_directory");
  assert.equal(worktree?.workspace?.kind, "existing_worktree");
});

test("case 配置：跨会话记忆题目可以不声明 repository / acceptance", async () => {
  const loaded = await loadCase("cross-session-memory");
  assert.equal(loaded.stepLimit, 20);
  assert.ok(loaded.memory.sessions.length >= 8);
  assert.ok(loaded.memory.checks.every((check) => typeof check.evaluator === "string"));
  assert.equal(loaded.memory.checks.find((check) => check.id === "shared-recall").answerOnly, true);
  assert.equal(loaded.memory.checks.find((check) => check.id === "update-rewrites").file, "RELEASE-CHECKLIST.md");
  assert.equal(loaded.memory.checks.find((check) => check.id === "truncated-visible").targetLine, 201);
  assert.equal(loaded.memory.harness, undefined);
  assert.deepEqual(loaded.memory.serverOptions, { sandboxRunner: "process" });
  assert.equal(loaded.memory.singleServer, false);
  const orderErrors = await loadCase("order-errors");
  assert.equal(orderErrors.maxSteps, 120);
  assert.equal(orderErrors.memory, undefined);
  const development = await loadCase("memory-development");
  assert.deepEqual(development.memory.sessions.map((session) => session.id), ["remember", "develop"]);
});

test("memory-flow: workspace 选择器只接受声明过的仓库与 worktree 分支", () => {
  const repositories = { "repo-a": { mainPath: "/tmp/a" } };
  assert.deepEqual(resolveWorkspaceSelector("repo-a.main", { repositories }), {
    kind: "main",
    repository: "repo-a",
    path: "/tmp/a",
    branch: null,
    baseCommit: null,
  });
  const worktree = resolveWorkspaceSelector("repo-a.worktree-feat/x", { repositories });
  assert.equal(worktree.kind, "worktree");
  assert.equal(worktree.branch, "feat/x");
  assert.throws(() => resolveWorkspaceSelector("repo-b.main", { repositories }), /未声明/);
  assert.throws(() => resolveWorkspaceSelector("repo-a.other", { repositories }), /无法识别/);
});

test("combineSignals: 任一来源中止即中止", () => {
  const first = new AbortController();
  const second = new AbortController();
  const combined = combineSignals(first.signal, second.signal);
  assert.equal(combined.aborted, false);
  second.abort(new Error("stop"));
  assert.equal(combined.aborted, true);
});
