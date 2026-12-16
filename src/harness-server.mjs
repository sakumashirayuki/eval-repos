/**
 * Harness 服务进程生命周期与环境：
 * 启动服务、准备服务运行环境、读取凭据、校验启动参数、申请端口、停止服务、导出诊断。
 *
 * 这些函数都直接操作 startHarness 返回的 server 对象；驱动 Run 的逻辑在
 * harness-run.mjs 中（它从本模块导入错误类、stopServer、exportDiagnostic 等）。
 */
import { spawn } from "node:child_process";
import { createWriteStream, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { mkdir } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";

import { runCommand, tailLines } from "./exec.mjs";
import { writeJsonFile } from "./files.mjs";
import { repoRelative } from "./paths.mjs";

const READY_TIMEOUT_MS = 30_000;
const READY_POLL_MS = 250;

/**
 * 内部采集到的完整信息：父 Run 的终态、持久化视图、诊断导出。
 * 与结果摘要分开保存，摘要只引用它需要的字段。
 */
export class HarnessRunError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "HarnessRunError";
    Object.assign(this, details);
  }
}

export class RunTimeoutError extends HarnessRunError {
  constructor(message, details) {
    super(message, details);
    this.name = "RunTimeoutError";
  }
}

/** 启动一次独立的 Harness 服务进程，绑定到给定工作副本。 */
export async function startHarness({
  harnessCheckout,
  workspacePath,
  attemptDirectory,
  databasePath = join(attemptDirectory, "harness.sqlite"),
  serverLogPath = join(attemptDirectory, "harness-server.log"),
  entry = "scripts/eval-server.mjs",
  entryArguments = workspacePath === undefined ? [] : [workspacePath],
  credentialsFile,
  environment = {},
  /**
   * 交给服务入口的启动参数（JSON 进 `EVAL_SERVER_OPTIONS`）。必须是入口真正消费的
   * 参数：非空时会做一次握手自检，入口没有确认收到就直接失败，避免"配置了但没生效"。
   */
  serverOptions = {},
  serverOptionsHandshake = Object.keys(serverOptions).length > 0,
  disconnectAfterEvents,
}) {
  const logPath = serverLogPath;
  // 服务日志可能被放到还没创建的尝试目录（例如自定义 serverLogPath）。
  await mkdir(dirname(logPath), { recursive: true });
  const log = createWriteStream(logPath, { flags: "a" });
  // 入口既可以是 checkout 内的相对路径（产品自带入口），也可以是尝试目录下的绝对
  // 路径（记忆场景渲染的评测入口）；path.join 遇到绝对路径不会重置，故此处显式判断。
  const entryPath = isAbsolute(entry) ? entry : join(harnessCheckout, entry);
  const args = [
    "--no-warnings",
    ...(credentialsFile === undefined || credentialsFile === null
      ? []
      : ["--env-file", credentialsFile]),
    entryPath,
    ...entryArguments,
  ];
  // Harness 的 PORT 校验要求 1–65535，0 不被接受；先在 loopback 上挑一个空闲端口。
  const port = await reservePort();
  const child = spawn(process.execPath, args, {
    cwd: harnessCheckout,
    env: {
      // 服务自己还要加载 --env-file；这里再显式叠加同一份文件，保证 provider 参数
      // 一定来自凭据文件；`environment` 是本次尝试的显式参数（含被测服务需要的
      // 启动开关），优先级最高。
      ...serverEnvironment({
        credentialsFile,
        base: { ...process.env, ...environment },
        essentialsOnly: true,
      }),
      ...(Object.keys(serverOptions).length === 0
        ? {}
        : { EVAL_SERVER_OPTIONS: JSON.stringify(serverOptions) }),
      HOST: "127.0.0.1",
      PORT: String(port),
      AGENT_DATABASE_PATH: databasePath,
      ...environment,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = new Promise((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
    log.write(chunk);
  });
  child.stderr.on("data", (chunk) => {
    output += chunk;
    log.write(chunk);
  });

  const server = {
    origin: undefined,
    databasePath,
    logPath,
    harnessCheckout,
    pid: child.pid,
    get output() {
      return output;
    },
    exited,
  };
  try {
    server.origin = await waitForReady(
      {
        get output() {
          return output;
        },
      },
      () => child.exitCode !== null,
    );
  } catch (error) {
    await stopChild(child, 5_000);
    log.end();
    throw error;
  }

  if (serverOptionsHandshake) {
    try {
      assertServerOptionsApplied(server.output, serverOptions);
    } catch (error) {
      await stopChild(child, 5_000);
      log.end();
      throw error;
    }
  }

  return {
    ...server,
    async stop() {
      const result = await stopChild(child, 15_000);
      log.end();
      return { ...result, log: repoRelative(logPath) };
    },
  };
}

/**
 * 构造 Harness 服务进程的运行环境：凭据文件变量 + 显式传入的变量，默认不继承
 * 评测进程的完整环境。
 *
 * 为什么不直接继承：
 * 1. PATH 污染：评测进程若通过 `npm run` 启动，PATH 里会带着本项目的
 *    `node_modules/.bin`。npm 安装依赖时，会把每个包 `package.json` 的 `bin`
 *    字段声明的可执行文件做成同名 shim（包装脚本）放到 `node_modules/.bin`。
 *    如果某个依赖把命令名起成 `git` 或 `node`，它就会顶替系统真正的 git/node
 *    被执行。Harness 服务进程及其派生的 Git 子进程（跨会话记忆的 worktree 操
 *    作依赖）会因此调用错误的可执行文件。`stripBinDirectories` 把所有
 *    `node_modules/.bin` 从 PATH 中移除。
 * 2. 环境变量污染：评测进程携带的 npm / CI / IDE 变量（`npm_config_*`、
 *    `npm_lifecycle_event`、VSCode 相关变量等）会影响 Harness 服务进程的行为。
 *    `essentialsOnly` 只保留 PATH、HOME、TMPDIR 等基础变量。
 * 3. 对齐 Harness 安全边界：Harness 自身规定子进程不继承 Provider API Key 等
 *    敏感变量（见 harness 仓库 `docs/runtime-boundaries.md`），评测框架对
 *    Harness 服务进程也遵循同样的最小环境原则。
 */
export function serverEnvironment({ credentialsFile, environment = {}, base = process.env, essentialsOnly = false }) {
  const credentials = readCredentialsFile(credentialsFile);
  // 两种用途：
  // - 启动服务进程（essentialsOnly=true）：从空环境开始，叠加基础变量白名单 +
  //   凭据 + 显式参数，确保服务进程拿到的是干净的环境；
  // - 查询自身环境（essentialsOnly=false）：在完整环境上叠加显式参数（只增不减）。
  const essentials = essentialsOnly ? {} : { ...base };
  for (const key of ESSENTIAL_ENVIRONMENT_KEYS) {
    if (base[key] !== undefined) essentials[key] = base[key];
  }
  essentials.PATH = stripBinDirectories(base.PATH);
  // `--env-file` 里提到但没赋值的键（例如被注释掉的 OpenAI 配置）会以空串进入
  // process.env；这类空值不能覆盖凭据文件里的真实值，也不该带进服务进程。
  for (const [key, value] of Object.entries(base)) {
    if (value === "") delete base[key];
  }
  return {
    ...essentials,
    ...credentials,
    ...environment,
  };
}

/** 服务运行必须继承的宿主变量：可执行文件位置、家目录与临时目录。 */
const ESSENTIAL_ENVIRONMENT_KEYS = [
  "PATH",
  "HOME",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LANG",
  "LC_ALL",
  "SHELL",
  "USER",
  "LOGNAME",
  "SYSTEMROOT",
  "COMSPEC",
  "PATHEXT",
  "OS",
  "PROCESSOR_ARCHITECTURE",
];

function stripBinDirectories(pathValue) {
  if (typeof pathValue !== "string") return pathValue;
  return pathValue
    .split(":")
    .filter((entry) => entry !== "" && !entry.endsWith("/node_modules/.bin"))
    .join(":");
}

/** 读取 `KEY=VALUE` 行格式的 env 文件；空行与 `#` 注释跳过，值不加引号。 */
export function readCredentialsFile(path) {
  const values = {};
  if (path === undefined || path === null) return values;
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return values;
  }
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const separator = trimmed.indexOf("=");
    if (separator <= 0) continue;
    const key = trimmed.slice(0, separator).trim();
    const value = trimmed.slice(separator + 1).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    values[key] = value;
  }
  return values;
}

/**
 * 启动参数自检：评测入口启动后会输出一行 `Eval server caps: {...}`，回报它实际
 * 生效的启动参数。评测比对配置与回报，不一致或没有这一行就判定"配置没被消费"。
 *
 * 这是评测入口的职责，产品代码无需新增端点：产品入口不会输出这一行，因此
 * "把 sandboxRunner 配给一个不消费它的入口"会在这里被抓住。
 */
export function assertServerOptionsApplied(serverOutput, serverOptions) {
  const requested = Object.keys(serverOptions);
  if (requested.length === 0) return { serverOptions: {} };
  const caps = parseEvalServerCaps(serverOutput);
  if (caps === null) {
    throw new HarnessRunError(
      `服务入口没有确认启动参数（${requested.join(", ")}）：启动输出里没有 "Eval server caps" 行`,
    );
  }
  if (JSON.stringify(caps.serverOptions ?? null) !== JSON.stringify(serverOptions)) {
    throw new HarnessRunError(
      `服务入口回报的启动参数与配置不一致：配置 ${JSON.stringify(serverOptions)}，回报 ${JSON.stringify(
        caps.serverOptions ?? null,
      )}`,
    );
  }
  return caps;
}

/** 从服务输出里取最后一条 `Eval server caps: {...}`。 */
export function parseEvalServerCaps(output) {
  const lines = String(output ?? "").split("\n");
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const match = /^Eval server caps: (\{.*\})\s*$/.exec(lines[index]);
    if (match === null) continue;
    try {
      return JSON.parse(match[1]);
    } catch {
      return null;
    }
  }
  return null;
}

/** 与事件日志同目录的原始帧日志：`x-events.ndjson` → `x-frames.ndjson`。 */
export function framesLogPathFor(eventLogPath) {
  const suffix = ".ndjson";
  return eventLogPath.endsWith(suffix)
    ? `${eventLogPath.slice(0, -suffix.length)}-frames${suffix}`
    : `${eventLogPath}-frames.ndjson`;
}

/**
 * 向内核"预订"一个空闲端口：临时 listener 用端口 0 监听，让内核分配一个当前
 * 空闲的端口，读出号码后立即关闭，真正绑定该端口的是随后 spawn 的 Harness
 * 子进程（端口经 PORT 环境变量传入——启动子进程前就必须知道端口，且 Harness
 * 拒绝 PORT=0，不能让它自己选；写死端口又会在并发尝试时互相冲突）。
 * 关闭后到子进程绑定前存在小概率抢占窗口，真被抢占时子进程监听失败，
 * 由 waitForReady 就绪检查超时报出。
 */
export async function reservePort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function waitForReady(server, hasExited) {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  void server;
  while (Date.now() < deadline) {
    if (hasExited()) {
      throw new HarnessRunError(
        `Harness exited before becoming ready: ${tailLines(server.output, 15)}`,
      );
    }
    const match = /Agent SSE server listening on (http:\/\/[^\s]+)/.exec(server.output);
    if (match !== null) {
      const response = await requestJson(`${match[1]}/v1/agent/conversations`);
      if (response.ok && Array.isArray(response.body?.items)) {
        return match[1];
      }
    }
    await sleep(READY_POLL_MS);
  }
  throw new HarnessRunError(
    `Harness did not become ready within ${READY_TIMEOUT_MS} ms: ${tailLines(server.output, 15)}`,
  );
}

async function stopChild(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return { stopped: true, forced: false };
  }
  child.kill("SIGTERM");
  const result = await Promise.race([
    new Promise((resolve) => child.once("exit", () => resolve("exited"))),
    sleep(timeoutMs).then(() => "timeout"),
  ]);
  if (result === "exited") return { stopped: true, forced: false };
  child.kill("SIGKILL");
  const killed = await Promise.race([
    new Promise((resolve) => child.once("exit", () => resolve("exited"))),
    sleep(5_000).then(() => "timeout"),
  ]);
  return { stopped: killed === "exited", forced: true };
}

/** 关闭本次服务：与清理超时竞速，超时则返回 forced 标记而不是无限等待。 */
export async function stopServer(server, directory, cleanupTimeoutSeconds) {
  void directory;
  const stop = server.stop();
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ stopped: false, forced: true, timeout: true }), cleanupTimeoutSeconds * 1000);
  });
  return Promise.race([stop, timeout]).finally(() => clearTimeout(timer));
}

/** 复用 Harness 自己的诊断入口，跑在仓库构建产物上；只能用与服务一致的数据库路径。 */
export async function exportDiagnostic(server, conversationId, {
  timeoutMs = 120_000,
  runCommand: run = runCommand,
  label = "conversation",
  artifactsDirectory,
  includeContent = false,
} = {}) {
  const result = await run(
    [
      process.execPath,
      "--no-warnings",
      "dist/src/cli/diagnose-conversation.js",
      conversationId,
      ...(includeContent ? ["--include-content"] : []),
    ],
    {
      cwd: server.harnessCheckout,
      env: { ...process.env, AGENT_DATABASE_PATH: server.databasePath },
      timeoutMs,
    },
  );
  if (result.exitCode !== 0) {
    throw new HarnessRunError(
      `diagnose:conversation failed (exit ${result.exitCode}): ${tailLines(result.stderr, 10)}`,
      { conversationId },
    );
  }
  const diagnostic = JSON.parse(result.stdout);
  if (artifactsDirectory !== undefined) {
    // 每次会话各自留一份诊断；多会话编排时不能互相覆盖。
    await writeJsonFile(join(artifactsDirectory, `${label}-diagnostic.json`), diagnostic);
  }
  return diagnostic;
}

// 内部 HTTP/异步辅助：waitForReady 与 runSession 共用，导出供 harness-run.mjs 使用。
export async function requestJson(url, options = {}) {
  const fetchImplementation = options.fetch ?? globalThis.fetch;
  const response = await fetchImplementation(url, {
    method: options.method ?? "GET",
    headers: { "Content-Type": "application/json" },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  return { ok: response.ok, status: response.status, body: await safeJson(response) };
}

export async function safeJson(response) {
  const text = await response.text();
  if (text === "") return null;
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}

export async function safeText(response) {
  try {
    return await response.text();
  } catch {
    return "";
  }
}

/** 计时器要参与等待，不能 unref：否则进程可能在等待中直接退出（unsettled top-level await）。 */
export function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
