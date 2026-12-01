/**
 * 跨会话记忆评测的环境编排：为一次尝试准备隔离的仓库与记忆目录，按题目脚本
 * 依次在指定工作位置建会话、发任务，并把每个会话的事件、原始帧、提示词、诊断
 * 与记忆目录快照写成证据。
 *
 * 这里只负责“造环境、跑会话、留证据”；是否通过由 memory-evaluators.mjs 判定。
 */
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { runCommand, tailLines } from "./exec.mjs";
import { pathExists, writeJsonFile } from "./files.mjs";
import { runSession, startHarness } from "./harness.mjs";
import { ensureHarnessBuilt } from "./preflight.mjs";

/**
 * 评测专用入口（评测仓库脚本，非产品代码）：按 EVAL_WORKSPACES 顺序选择工作
 * 目录、消费 EVAL_SERVER_OPTIONS、输出 caps 自检；运行时渲染到尝试目录。
 */
export const MEMORY_SERVER_ENTRY = "scripts/eval-server-any.mjs";

/** 产品自带入口（用命令行参数绑目录）；只有显式传入时才使用。 */
export const PRODUCT_SERVER_ENTRY = "scripts/eval-server.mjs";

/** 共享 Harness checkout 构建后必须存在的服务端装配文件。 */
export const MEMORY_SERVER_ENTRY_REQUIRED = "dist/src/server-bootstrap.js";

/** worktree 目录约定：与主工作目录同级 `worktrees/<branch>`。 */
const WORKTREE_DIRECTORY = "worktrees";

/** 整次尝试预算耗尽：后续会话不再执行。 */
export class MemoryRunTimeoutError extends Error {
  constructor(message) {
    super(message);
    this.name = "MemoryRunTimeoutError";
  }
}

export class MemoryEnvironmentError extends Error {
  constructor(message) {
    super(message);
    this.name = "MemoryEnvironmentError";
  }
}

/**
 * 准备本次尝试的隔离环境：
 * - 每个仓库各自从 baseCommit clone 出主工作目录（独立 clone = 独立 Git 身份）；
 * - 会话声明为 worktree 时，在同一仓库里用 `git worktree add` 建 linked worktree；
 * - 每次尝试一个独立绝对记忆根目录，Harness 通过 AGENT_MEMORY_ROOT 使用它；
 * - 执行 memory.setup（例如手工把目标条目写到索引加载范围之后）。
 *
 * 任一步准备失败都抛出 MemoryEnvironmentError：环境没准备好时执行模型会把
 * 题目配置错误误判成模型行为。
 */
export async function prepareMemoryEnvironment({
  caseDefinition,
  localConfig,
  directory,
  environment,
  artifactsDirectory = join(directory, "artifacts"),
  runner = runCommand,
}) {
  // 放在 /tmp 下：macOS 的 $TMPDIR 在沙箱里不可读，辅助命令看不到临时仓库。
  // 先取「符号链接形式」的路径，而 realpath 只在记录与清理校验时使用。
  const staging = await mkdtemp("/tmp/harness-memory-eval-");
  // 记录本次尝试的临时根目录：清理时只允许删除这里登记过的路径。
  const markerPath = join(directory, "environment.json");
  await writeJsonFile(markerPath, { staging });
  const memoryRoot = join(staging, "memory");
  const workspaces = {};
  const repositories = {};
  await mkdir(memoryRoot, { recursive: true, mode: 0o700 });
  // 评测自己清理根目录，不依赖宿主临时目录的保留策略；同时让宿主的磁盘清理
  // 进程不会在评测中途删掉正在使用的仓库与 worktree。
  await writeFile(join(staging, ".eval-scratch"), "temporary evaluation environment\n", "utf8");

  for (const [name, definition] of Object.entries(caseDefinition.memory.repositories)) {
    const source = localConfig.repositories[name];
    if (source === undefined) {
      throw new MemoryEnvironmentError(
        `local.json 里没有仓库 "${name}" 的路径；跨会话记忆题目需要真实的 Git 样本仓库`,
      );
    }
    const repositoryDirectory = join(staging, "repos", name);
    await cloneAtCommit({ source, baseCommit: definition.baseCommit, target: repositoryDirectory, runner });
    const mainPath = await realpath(repositoryDirectory);
    workspaces[`${name}.main`] = { path: mainPath, repository: name, role: "main" };
    repositories[name] = {
      name,
      source,
      mainPath,
      commonDir: await gitCommonDir(mainPath, runner),
    };
  }

  // 题目的 setup 只用于“与具体会话无关”的仓库准备；预置记忆应写在会话自己的
  // `setup` 里，避免污染该会话之前的其它会话。
  const sessions = [];
  for (const [index, session] of caseDefinition.memory.sessions.entries()) {
    const target = resolveWorkspaceSelector(session.workspace, { rootDirectory: staging, repositories });
    let path = target.path;
    if (target.kind === "worktree") {
      const main = repositories[target.repository].mainPath;
      path = await createLinkedWorktree({
        main,
        // 评测分支用序号前缀，保证多个 worktree 的分支名不冲突。
        branch: `eval/${String(index).padStart(2, "0")}-${target.branch}`,
        baseCommit: caseDefinition.memory.repositories[target.repository].baseCommit,
        directory: join(
          dirname(main),
          WORKTREE_DIRECTORY,
          `${String(index).padStart(2, "0")}-${target.branch}`,
        ),
        runner,
      });
      workspaces[`${target.repository}.${target.branch}`] = {
        path,
        repository: target.repository,
        role: "worktree",
        branch: target.branch,
      };
    }
    const canonicalPath = await realpathPath(path);
    sessions.push({
      id: session.id,
      session,
      selectorKind: target.kind,
      path: canonicalPath,
      canonicalPath,
      repository: target.repository,
      expectedWorkspaceKind: target.kind,
      gitCommonDir: target.repository === null ? null : repositories[target.repository].commonDir,
      steps: session.steps ?? caseDefinition.stepLimit,
    });
  }

  const setup = caseDefinition.memory.setup;
  let setupEvidence = null;
  if (setup !== undefined) {
    // setup 命令可能把证据写进 EVAL_ARTIFACTS：先建好目录。
    await mkdir(artifactsDirectory, { recursive: true });
    const anchor = sessions[0];
    const executed = await runner(setup.argv, {
      // setup 与 seed 是评测题目自己的脚本：始终从题目目录执行（工作区在别处）。
      cwd: join(caseDefinition.directory, setup.cwd),
      env: {
        ...workspaceEnv(environment),
        EVAL_MEMORY_ROOT: memoryRoot,
        EVAL_WORKSPACE: anchor.path,
        EVAL_ARTIFACTS: artifactsDirectory,
      },
      timeoutMs: caseDefinition.limits.prepareTimeoutSeconds * 1000,
    });
    setupEvidence = {
      argv: setup.argv,
      cwd: setup.cwd,
      exitCode: executed.exitCode,
      timedOut: executed.timedOut,
      output: tailLines(executed.stdout + executed.stderr, 20),
    };
    await writeJsonFile(join(artifactsDirectory, "memory-setup.json"), setupEvidence);
    if (!setup.expectedExitCodes.includes(executed.exitCode)) {
      throw new MemoryEnvironmentError(
        `memory.setup 失败（退出码 ${executed.exitCode}）：${tailLines(executed.stderr || executed.stdout, 10)}`,
      );
    }
  }

  return {
    staging,
    memoryRoot,
    sessions,
    workspaces,
    repositories,
    setupEvidence,
    /**
     * 只删除本次尝试自己的临时根目录：先确认它是本程序在 /tmp 下创建、
     * 且被 attempt 目录登记过的路径，避免误删用户目录。
     */
    async cleanup() {
      const created = staging.startsWith("/tmp/harness-memory-eval-") ||
        staging.startsWith("/private/tmp/harness-memory-eval-");
      const recorded = await readFile(markerPath, "utf8").then(
        (text) => JSON.parse(text).staging === staging,
        () => false,
      );
      if (!created || !recorded) return;
      await rm(staging, { recursive: true, force: true });
    },
  };
}

/**
 * 准备被评测的 Harness：复用 local.json 的本机共享 checkout（builder 默认执行
 * npm run build:server），并把评测入口模板渲染到本次尝试目录——模板对 dist 的
 * 相对 import 改写为指向 checkout dist 的绝对 file URL，共享工作区不落文件。
 */
export async function prepareMemoryHarness({
  localConfig,
  directory,
  builder = ensureHarnessBuilt,
}) {
  const checkout = localConfig?.harnessCheckout;
  if (typeof checkout !== "string" || checkout === "") {
    throw new MemoryEnvironmentError(
      "local.json 必须配置 harnessCheckout：跨会话记忆评测复用本机 Harness checkout",
    );
  }
  await builder({ harnessCheckout: checkout });
  if (!(await pathExists(join(checkout, MEMORY_SERVER_ENTRY_REQUIRED)))) {
    throw new MemoryEnvironmentError(
      `构建后缺少 ${MEMORY_SERVER_ENTRY_REQUIRED}：请在 ${checkout} 执行 npm run build:server`,
    );
  }
  const templateSource = fileURLToPath(new URL(`../${MEMORY_SERVER_ENTRY}`, import.meta.url));
  let template;
  try {
    template = await readFile(templateSource, "utf8");
  } catch (error) {
    throw new MemoryEnvironmentError(
      `评测仓库里缺少 ${MEMORY_SERVER_ENTRY}：${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const distUrl = pathToFileURL(join(checkout, MEMORY_SERVER_ENTRY_REQUIRED)).href;
  const rendered = template.replace(
    /from "\.\.\/dist\/src\/server-bootstrap\.js"/,
    `from ${JSON.stringify(distUrl)}`,
  );
  if (rendered === template) {
    throw new MemoryEnvironmentError(
      `${MEMORY_SERVER_ENTRY} 模板里没有找到对 ../dist/src/server-bootstrap.js 的 import，无法渲染评测入口`,
    );
  }
  const entry = join(directory, MEMORY_SERVER_ENTRY);
  await mkdir(dirname(entry), { recursive: true });
  await writeFile(entry, rendered, "utf8");
  return { checkout, entry };
}

/**
 * 依次执行题目的会话。每个会话独立建会话、发 Run、保存证据。
 * 某个会话失败或异常只影响它自己：后续会话作为“没有记忆可用”的对照继续执行。
 * 唯一的例外是整次预算耗尽与调用方取消。
 */
export async function runMemorySessions({
  harnessCheckout,
  caseDefinition,
  environment,
  directory,
  preparedSessions,
  memoryRoot,
  localConfig,
  serverStarter = startHarness,
  sessionRunner = runSession,
  runner = runCommand,
  abortSignal,
  logger = globalThis.console,
  /** 被测服务的额外启动参数（例如注入 sandboxRunnerFactory），缺省用产品默认值。 */
  serverOptions = {},
  /**
   * 服务入口：场景层传入 prepareMemoryHarness 渲染好的评测入口（尝试目录下的
   * 绝对路径）；传 PRODUCT_SERVER_ENTRY 则改用产品自带的单目录入口。
   */
  entry = MEMORY_SERVER_ENTRY,
  singleServer = false,
}) {
  const artifactsDirectory = join(directory, "artifacts");
  await mkdir(artifactsDirectory, { recursive: true });
  // 同一次尝试的普通会话共享一个记忆根（按 Git common dir 归组），这样同一仓库的
  // 不同 worktree 能读到彼此写入的记忆。需要预置记忆的题目（超限索引）必须放在
  // 独立尝试里，由 case.json 的 `isolated: true` 会话标记来隔离。
  await writeJsonFile(join(artifactsDirectory, "sessions-plan.json"), preparedSessions.map((prepared) => ({
    id: prepared.id,
    selectorKind: prepared.selectorKind,
    path: prepared.path,
    repository: prepared.repository,
    gitCommonDir: prepared.gitCommonDir,
    steps: prepared.steps,
    serverOptions,
    isolated: prepared.session.isolated === true,
  })));

  // 每个会话一个服务进程；`isolated` 会话用自己的记忆根，其余共享本次尝试的记忆根。
  const isIsolated = (prepared) => Boolean(prepared?.session?.isolated);
  const memoryRootFor = (prepared) =>
    isIsolated(prepared) ? join(memoryRoot, "sessions", prepared.id) : memoryRoot;
  const shared = singleServer === true;

  /**
   * 启动一次服务：入口只有一个目录选择器，所以每次启动只喂给选择器**一个**目录
   * （该会话自己的路径）。共享模式下喂全部会话目录，按顺序给会话用。
   */
  const startServer = async (prepared) => {
    const workspaces = shared ? preparedSessions.map((session) => session.path) : [prepared.path];
    return serverStarter({
      harnessCheckout,
      attemptDirectory: directory,
      serverLogPath: join(directory, shared ? "harness-server.log" : `harness-server-${prepared.id}.log`),
      databasePath: join(directory, shared ? "harness.sqlite" : `harness-${prepared.id}.sqlite`),
      entry,
      // CLI 目录参数只有产品自带入口需要；评测入口从 EVAL_WORKSPACES 读。
      entryArguments: entry === PRODUCT_SERVER_ENTRY ? [prepared.path] : [],
      credentialsFile: localConfig.credentialsFile ?? undefined,
      environment: {
        ...environment,
        // 同一尝试的普通会话共享记忆根目录；预置记忆的题目用独立记忆根隔离。
        AGENT_MEMORY_ROOT: memoryRootFor(prepared),
        // 评测入口必需：缺这个变量入口会直接退出。
        EVAL_WORKSPACES: JSON.stringify(workspaces),
      },
      serverOptions,
    });
  };

  /**
   * 会话开始前的准备：seed → setup（预置）→「写入前」快照。
   * 快照读该会话实际使用的记忆根，且在会话真正开始前采集，能看到前一会话的写入。
   */
  const prepareSession = async (prepared) => {
    const seed = prepared.session.seed;
    if (seed !== undefined) {
      const seeded = await runner(seed.argv, {
        cwd: join(prepared.path, seed.cwd),
        env: workspaceEnv(environment),
        timeoutMs: seed.timeoutSeconds === undefined ? 120_000 : seed.timeoutSeconds * 1000,
      });
      if (!seed.expectedExitCodes.includes(seeded.exitCode)) {
        throw new MemoryEnvironmentError(
          `会话 ${prepared.id} 的种子命令失败（exit ${seeded.exitCode}）：${tailLines(seeded.stderr || seeded.stdout, 8)}`,
        );
      }
    }
    const setup = prepared.session.setup;
    if (setup !== undefined) {
      const executed = await runner(setup.argv, {
        cwd: join(caseDefinition.directory, setup.cwd),
        env: {
          ...workspaceEnv(environment),
          EVAL_MEMORY_ROOT: memoryRootFor(prepared),
          EVAL_WORKSPACE: prepared.path,
          EVAL_ARTIFACTS: artifactsDirectory,
          EVAL_FIXTURE_NAME: `${prepared.id}-fixture.json`,
        },
        timeoutMs: 120_000,
      });
      await writeJsonFile(join(artifactsDirectory, `${prepared.id}-setup.json`), {
        argv: setup.argv,
        cwd: setup.cwd,
        exitCode: executed.exitCode,
        output: tailLines(executed.stdout + executed.stderr, 20),
        fixturePath: `${prepared.id}-fixture.json`,
      });
      if (!setup.expectedExitCodes.includes(executed.exitCode)) {
        throw new MemoryEnvironmentError(
          `会话 ${prepared.id} 的准备命令失败（exit ${executed.exitCode}）：${tailLines(executed.stderr || executed.stdout, 8)}`,
        );
      }
    }
    return snapshotMemory({
      memoryRoot: memoryRootFor(prepared),
      path: prepared.path,
      commonDir: prepared.gitCommonDir,
    });
  };

  /** 每个会话一个服务进程；共享模式下复用同一个进程。 */
  const servers = new Map();
  const ensureServer = async (prepared) => {
    if (shared) {
      if (servers.size === 0) servers.set("shared", await startServer(prepared));
      return servers.get("shared");
    }
    const existing = servers.get(prepared.id);
    if (existing !== undefined) return existing;
    const started = await startServer(prepared);
    servers.set(prepared.id, started);
    return started;
  };

  const stopAll = async () => {
    const stopped = [];
    for (const [key, server] of servers) {
      let stopTimer = null;
      const result = await Promise.race([
        server.stop(),
        new Promise((resolveStop) => {
          stopTimer = setTimeout(() => resolveStop({ stopped: false, forced: true, timeout: true }), 60_000);
        }),
      ]);
      if (stopTimer !== null) clearTimeout(stopTimer);
      stopped.push({ server: key, ...result });
    }
    servers.clear();
    return stopped;
  };
  const sessions = [];
  // 预算计时器只在整个编排期间存在，结束后必须清掉（unref 不够：长时等待仍会 hold 进程）。
  const deadline = Date.now() + caseDefinition.timeoutSeconds * 1000;
  const budgetTimer = setTimeout(() => {}, caseDefinition.timeoutSeconds * 1000);
  budgetTimer.unref?.();
  try {
    // 第 i 个会话 = 选择器第 i 次返回的目录：先选择拿令牌，再带令牌建会话。
    for (const prepared of preparedSessions) {
      const session = prepared.session;
      const record = sessionRecord(prepared);
      const prompt = await readFile(join(caseDefinition.directory, session.prompt), "utf8");
      await writeFile(join(artifactsDirectory, `${session.id}-prompt.md`), prompt, "utf8");
      if (abortSignal?.aborted === true) {
        sessions.push({ ...record, status: "aborted", reason: "调用方取消了本次尝试" });
        break;
      }
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        sessions.push({ ...record, status: "timeout", reason: "整次尝试预算在执行该会话前已耗尽" });
        throw new MemoryRunTimeoutError(`Run 超出 ${caseDefinition.timeoutSeconds}s 预算`);
      }
      // 每个会话开始前采集“写入前”快照（此时前面的会话写入已经落盘）。
      let memoryBefore;
      try {
        memoryBefore = await prepareSession(prepared);
      } catch (error) {
        sessions.push({
          ...record,
          status: "setup_failed",
          reason: error instanceof Error ? error.message : String(error),
        });
        continue;
      }
      const timeoutController = new AbortController();
      const timer = setTimeout(
        () => timeoutController.abort(new Error("run budget exhausted")),
        remainingMs,
      );
      timer.unref?.();
      // 会话级的停止原因：失败/超时/取消分别记录，不统一写成“error”。
      const runState = { started: false, terminal: null, aborted: false };
      const startedAt = Date.now();
      try {
        const sessionServer = await ensureServer(prepared);
        const context = await sessionRunner(sessionServer, {
          input: prompt,
          maxSteps: prepared.steps,
          workspacePath: prepared.path,
          signal: combineSignals(timeoutController.signal, abortSignal),
          artifactsDirectory,
          eventLogPath: join(artifactsDirectory, `${session.id}-events.ndjson`),
          sessionId: session.id,
          diagnosticIncludeContent: true,
          // 入口按顺序给出目录：先选择目录拿令牌，再带令牌建会话。工作区声明必须
          // 与目标目录的类型一致，否则服务端会把会话绑到项目主目录、路径校验失败。
          workspaceRequest: {
            workspace: prepared.selectorKind === "worktree"
              ? { kind: "existing_worktree", path: prepared.path }
              : { kind: "selected_directory" },
          },
        });
        // 拿到 Run 上下文才说明“会话已开始并结束”；在它之前抛出的是建会话失败。
        runState.started = true;
        runState.terminal = context.stream?.terminal?.type ?? null;
        sessions.push(await sessionEvidence({
          context,
          prepared,
          producedFiles: await readProducedFiles(prepared),
          memoryBefore,
          memoryRoot,
          memoryRootFor,
          artifactsDirectory,
          durationMs: Date.now() - startedAt,
        }));
      } catch (error) {
        const timedOut = timeoutController.signal.aborted;
        sessions.push({
          ...record,
          // 区分三类：整次预算耗尽（timeout）、Run 已开始但没拿到终态（not_terminal）、
          // 服务端拒绝建会话（run_not_started）；后两者才可能是环境/接口问题。
          status: timedOut ? "timeout" : runState.started ? "not_terminal" : "run_not_started",
          reason: error instanceof Error ? error.message : String(error),
          debug: error?.debug ?? null,
          durationMs: Date.now() - startedAt,
        });
        if (timedOut) throw new MemoryRunTimeoutError(`Run 超出 ${caseDefinition.timeoutSeconds}s 预算`);
        if (abortSignal?.aborted === true) break;
        // 单个会话异常不阻断后续会话：后续会话本身就是观测“记忆是否可用”的证据。
        logger.error(JSON.stringify({ event: "memory.session.failed", session: session.id }));
      } finally {
        clearTimeout(timer);
        if (!shared && servers.has(prepared.id)) {
          const server = servers.get(prepared.id);
          const stopped = await server.stop();
          if (stopped.stopped === true) servers.delete(prepared.id);
          else logger.error(JSON.stringify({ event: "memory.server.stop.failed", session: prepared.id, stop: stopped }));
        }
      }
    }
  } finally {
    clearTimeout(budgetTimer);
    const stopped = await stopAll();
    for (const stop of stopped) {
      if (stop.stopped !== true) logger.error(JSON.stringify({ event: "memory.server.stop.failed", stop }));
    }
  }
  return { sessions };
}

function sessionRecord(prepared) {
  return {
    id: prepared.session.id,
    path: prepared.path,
    repository: prepared.repository,
    expectedWorkspaceKind: prepared.expectedWorkspaceKind,
    gitCommonDir: prepared.gitCommonDir,
    steps: prepared.steps,
    memoryStatusExpectation: prepared.session.memoryStatus ?? "any",
  };
}

/**
 * 读取题目要求会话产出的文件（`session.expect.files`）：判分检查文件本身，
 * 而不是只看回答里出现了关键字。缺失记为 `missing`。
 */
async function readProducedFiles(prepared) {
  const expected = prepared.session.expect?.files ?? [];
  const files = [];
  for (const name of expected) {
    const relativePath = String(name).replace(/^\.\//, "");
    let path;
    try {
      path = join(prepared.path, relativePath);
    } catch {
      files.push({ path: relativePath, status: "missing" });
      continue;
    }
    try {
      const content = await readFile(path, "utf8");
      files.push({
        path: relativePath,
        status: "present",
        bytes: Buffer.byteLength(content, "utf8"),
        sha256: digest(Buffer.from(content, "utf8")),
        content,
      });
    } catch (error) {
      files.push({ path: relativePath, status: error.code === "ENOENT" ? "missing" : "unreadable" });
    }
  }
  return files;
}

async function sessionEvidence({
  context,
  prepared,
  producedFiles,
  memoryBefore,
  memoryRoot,
  memoryRootFor = () => memoryRoot,
  artifactsDirectory,
  durationMs,
}) {
  const { stream, persistedRun, diagnostic, view, sessionId, workspace } = context;
  const run = findRunInView(view, context.runId) ?? persistedRun;
  const diagnosticRun = findRunInView(diagnostic?.conversation, context.runId);
  const transcript = await readFrames(join(artifactsDirectory, `${sessionId}-events-frames.ndjson`));
  await writeJsonFile(join(artifactsDirectory, `${sessionId}-conversation.json`), view);
  const systemPromptPath = join(artifactsDirectory, `${sessionId}-system-prompt.md`);
  const systemPrompt = diagnosticRun?.systemPrompt ?? null;
  if (typeof systemPrompt === "string") await writeFile(systemPromptPath, systemPrompt, "utf8");

  const modelCalls = (diagnosticRun?.modelCalls ?? []).map((call) => ({
    kind: call.kind ?? null,
    step: call.step ?? null,
    model: call.model ?? null,
    inputTokens: call.inputTokens ?? null,
    cachedInputTokens: call.cachedInputTokens ?? null,
    outputTokens: call.outputTokens ?? null,
    reasoningTokens: call.reasoningTokens ?? null,
  }));
  // 会话后快照必须读该会话实际使用的记忆根（isolated 会话不是共享根）。
  const memorySnapshot = await snapshotMemory({
    memoryRoot: memoryRootFor(prepared),
    path: prepared.path,
    commonDir: prepared.gitCommonDir,
  });
  if (memorySnapshot.directory !== null) {
    await writeJsonFile(join(artifactsDirectory, `${sessionId}-memory.json`), memorySnapshot);
  }
  if (memoryBefore?.directory != null) {
    await writeJsonFile(join(artifactsDirectory, `${sessionId}-memory-before.json`), {
      ...memoryBefore,
      directory: "memory",
    });
  }

  const terminal = stream.terminal;
  const projectKey = projectKeyOf(view, prepared.gitCommonDir);
  const promptText = await readFile(join(artifactsDirectory, `${sessionId}-prompt.md`), "utf8").catch(() => "");
  return {
    ...sessionRecord(prepared),
    ...(prepared.session.expect === undefined ? {} : { expect: prepared.session.expect }),
    // 终态优先取事件流，再回落到持久化状态：两者都没有才算没拿到终态。
    status: run?.status ?? (stream.terminal === undefined ? "not_terminal" : "completed"),
    runStatus: run?.status ?? null,
    stopReason: terminal?.type === "run.completed" ? terminal.data.stopReason : null,
    steps: terminal?.type === "run.completed" ? terminal.data.steps ?? null : null,
    terminalType: terminal?.type ?? null,
    error: run?.error ?? null,
    conversationId: context.conversationId,
    runId: context.runId,
    canonicalPath: context.canonicalPath ?? null,
    workspaceKind: workspace?.kind ?? null,
    projectKey,
    projectRoot: view?.project?.root ?? view?.projectRoot ?? null,
    durationMs,
    memoryStatus: stream.memoryStatus ?? null,
    systemPrompt: typeof systemPrompt === "string" ? systemPrompt : null,
    promptText,
    memoryIndexLoaded: stream.memoryIndexLoaded ?? null,
    finalAnswer: diagnosticRun?.finalAnswer ?? run?.finalAnswer ?? null,
    answerDeltas: transcript.answer,
    usage: run?.usage ?? null,
    modelCalls,
    modelCallsCount: modelCalls.length,
    toolCalls: toolTimeline(stream),
    toolResults: transcript.toolResults,
    memoryToolCalls: stream.memoryToolCalls.map((call) => ({ ...call })),
    memorySnapshot,
    // 本会话开始前的记忆快照（写入前后差异只用这两份比）。
    memoryBefore: memoryBefore ?? null,
    // 题目要求的产出文件内容。
    producedFiles,
    artifacts: {
      events: `artifacts/${sessionId}-events.ndjson`,
      frames: `artifacts/${sessionId}-events-frames.ndjson`,
      conversation: `artifacts/${sessionId}-conversation.json`,
      diagnostic: `artifacts/${sessionId}-diagnostic.json`,
      prompt: `artifacts/${sessionId}-prompt.md`,
      ...(typeof systemPrompt === "string" ? { systemPrompt: `artifacts/${sessionId}-system-prompt.md` } : {}),
      ...(memorySnapshot.directory === null ? {} : { memory: `artifacts/${sessionId}-memory.json` }),
    },
  };
}

function toolTimeline(stream) {
  const calls = [];
  for (const call of stream.toolStarts.values()) calls.push({ ...call });
  return calls;
}

/**
 * 原始帧里父 Run 的 answer 文本与工具结果。事件日志只保留摘要，
 * “是否真的召回并使用”要看这两类内容。
 */
async function readFrames(path) {
  let text;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return { answer: "", toolResults: [] };
    throw error;
  }
  let answer = "";
  const toolResults = [];
  for (const block of text.split("\n\u0000\n")) {
    const dataLine = block
      .split("\n")
      .find((line) => line.startsWith("data:"));
    if (dataLine === undefined) continue;
    let parsed;
    try {
      parsed = JSON.parse(dataLine.slice(5).trim());
    } catch {
      continue;
    }
    const event = "event" in parsed ? parsed.event : parsed;
    if (event === undefined || parsed.subAgent !== undefined) continue;
    if (event.type === "answer.delta" && typeof event.data?.text === "string") {
      answer += event.data.text;
    } else if (event.type === "tool.completed") {
      toolResults.push(event.data ?? null);
    }
  }
  return { answer, toolResults };
}

/**
 * 会话的项目身份：优先用详情接口返回的值；没有时按本机 Git common dir 推导，
 * 用于检查两个 worktree 是否共享同一身份、独立 clone 是否分开。
 */
function projectKeyOf(view, commonDir) {
  const reported = view?.project?.key ?? view?.projectKey;
  if (typeof reported === "string" && reported !== "") return reported;
  if (commonDir === null) return null;
  return `git:${commonDir}`;
}

function findRunInView(view, runId) {
  for (const turn of view?.turns ?? []) {
    for (const run of turn.runs ?? []) {
      if (run.id === runId) return run;
    }
  }
  return undefined;
}

/**
 * 记忆目录快照：按 Git common dir 计算项目记忆目录，记录 Markdown 文件原文、行数与摘要。
 * 目录不存在时为空列表。
 */
export async function snapshotMemory({ memoryRoot, path, commonDir }) {
  const projectKey = commonDir === null ? `dir:${path}` : `git:${commonDir}`;
  const directoryName = memoryDirectoryName(projectKey);
  const directory = join(memoryRoot, directoryName);
  const files = [];
  let names = [];
  try {
    names = await readdir(directory);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  names.sort((left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right)));
  for (const name of names) {
    const filePath = join(directory, name);
    let info;
    try {
      info = await stat(filePath);
    } catch {
      continue;
    }
    if (!info.isFile()) continue;
    const content = await readFile(filePath);
    files.push({
      name,
      bytes: content.byteLength,
      lines: countLines(content),
      sha256: digest(content),
      content: content.toString("utf8"),
    });
  }
  return {
    projectKey,
    directoryName,
    directory: files.length === 0 ? null : "memory/" + directoryName,
    files,
    index: files.find((file) => file.name === "MEMORY.md") ?? null,
  };
}

function countLines(content) {
  const buffer = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
  let lines = 0;
  for (const byte of buffer) {
    if (byte === 0x0a) lines += 1;
  }
  if (buffer.byteLength > 0 && buffer[buffer.byteLength - 1] !== 0x0a) lines += 1;
  return lines;
}

async function createLinkedWorktree({ main, branch, baseCommit, directory, runner }) {
  await mkdir(dirname(directory), { recursive: true });
  const attempt = await runner(
    ["git", "worktree", "add", "--quiet", "-b", branch, directory, baseCommit],
    { cwd: main, timeoutMs: 120_000 },
  );
  if (attempt.exitCode !== 0) {
    throw new MemoryEnvironmentError(`git worktree add 失败：${tailLines(attempt.stderr, 10)}`);
  }
  return directory;
}

async function gitCommonDir(cwd, runner) {
  const result = await runner(
    ["git", "rev-parse", "--path-format=absolute", "--git-common-dir"],
    { cwd, timeoutMs: 30_000 },
  );
  if (result.exitCode !== 0) {
    throw new MemoryEnvironmentError(`无法读取 Git common dir：${tailLines(result.stderr, 5)}`);
  }
  return await realpathPath(result.stdout.trim());
}

/** 解析工作位置选择器：`<repo>.main`、`<repo>.worktree<branch>`、`preview`。 */
function resolveWorkspaceSelector(selector, { rootDirectory, staging, repositories }) {
  if (typeof selector !== "string" || selector === "") {
    throw new MemoryEnvironmentError(`无法识别的 workspace 选择器：${JSON.stringify(selector)}`);
  }
  if (selector === "preview") {
    return {
      kind: "directory",
      repository: null,
      path: join(rootDirectory ?? staging, "preview"),
      branch: null,
      baseCommit: null,
    };
  }
  const dot = selector.indexOf(".");
  const repository = dot === -1 ? selector : selector.slice(0, dot);
  const role = dot === -1 ? "main" : selector.slice(dot + 1);
  const known = repositories[repository];
  if (known === undefined) {
    throw new MemoryEnvironmentError(`workspace 选择器引用了未声明的仓库 "${repository}"`);
  }
  if (role === "main") {
    return { kind: "main", repository, path: known.mainPath, branch: null, baseCommit: null };
  }
  if (!role.startsWith("worktree")) {
    throw new MemoryEnvironmentError(`无法识别的 workspace 选择器：${selector}`);
  }
  const branch = role.slice("worktree-".length).replace(/^[.-]/, "");
  if (branch === "") {
    throw new MemoryEnvironmentError(`worktree 选择器缺少分支名：${selector}`);
  }
  return {
    kind: "worktree",
    repository,
    path: null,
    branch,
    baseCommit: null,
  };
}

/**
 * 从仓库克隆并检出指定提交：只带该提交的历史，工作区干净。
 * 不做“复制当前工作区”的退化——那会把未提交改动当成固定版本。
 */
async function cloneAtCommit({ source, baseCommit, target, runner }) {
  await mkdir(dirname(target), { recursive: true });
  const clone = await runner(["git", "clone", "--quiet", "--no-hardlinks", source, target], {
    timeoutMs: 300_000,
  });
  if (clone.exitCode !== 0) {
    throw new MemoryEnvironmentError(`git clone 失败：${tailLines(clone.stderr, 10)}`);
  }
  const checkout = await runner(
    ["git", "checkout", "--quiet", "--force", "-B", "eval-workspace", baseCommit],
    { cwd: target, timeoutMs: 120_000 },
  );
  if (checkout.exitCode !== 0) {
    throw new MemoryEnvironmentError(`git checkout ${baseCommit} 失败：${tailLines(checkout.stderr, 10)}`);
  }
  // 评测会话要能建分支和提交，但不依赖宿主机的全局 Git 身份。
  for (const [key, value] of [["user.email", "eval@example.com"], ["user.name", "eval"]]) {
    await runner(["git", "config", key, value], { cwd: target, timeoutMs: 15_000 });
  }
  return target;
}


function workspaceEnv(environment) {
  return { ...process.env, ...environment, NODE_ENV: "test", CI: "1" };
}

/** 只合并在同一个控制器上的信号；任一来源中止即中止。 */
export function combineSignals(first, second) {
  if (second === undefined) return first;
  if (first.aborted) return first;
  if (second.aborted) return second;
  const controller = new AbortController();
  const forward = (signal) => () => controller.abort(signal.reason);
  first.addEventListener("abort", forward(first), { once: true });
  second.addEventListener("abort", forward(second), { once: true });
  return controller.signal;
}

async function realpathPath(path) {
  try {
    return await realpath(path);
  } catch {
    return path;
  }
}

/** 记忆目录名由项目身份的 UTF-8 字节 SHA-256 决定；与产品实现一致。 */
export function memoryDirectoryName(projectKey) {
  return createHash("sha256").update(projectKey, "utf8").digest("hex");
}

function digest(content) {
  return createHash("sha256").update(content).digest("hex");
}

/** 供测试使用：相对路径不逃出父目录。 */
export function insideDirectory(parent, child) {
  const relativePath = relative(parent, child);
  return relativePath !== "" && !relativePath.startsWith(`..${sep}`) && relativePath !== ".." && !isAbsolute(relativePath);
}

export { resolveWorkspaceSelector };
