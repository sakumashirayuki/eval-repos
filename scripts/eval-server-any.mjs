#!/usr/bin/env node
// 跨会话记忆评测的无人值守服务入口（评测侧脚本，不属于产品代码）。
//
// 与 server-main 共用同一份装配，只做三件事，其余行为与产品完全一致：
// 1. 目录选择器按 `EVAL_WORKSPACES`（JSON 数组）顺序返回目录，评测按会话顺序建会话；
// 2. 消费 `EVAL_SERVER_OPTIONS`（JSON），只支持 `{ "sandboxRunner": "process" }`：
//    宿主不允许嵌套 Seatbelt（评测自身在受限沙箱里，`sandbox-exec` 返回
//    Operation not permitted）时，用普通子进程执行 bash 工具；
// 3. 启动后输出一行 `Eval server caps: {...}`，回报实际生效的启动参数，
//    供评测做握手自检（产品代码不需要任何改动）。
//
//   EVAL_WORKSPACES='["/abs/repo","/abs/repo/worktrees/b"]' \
//   EVAL_SERVER_OPTIONS='{"sandboxRunner":"process"}' \
//     node --env-file=<credentials> scripts/eval-server-any.mjs
import { isAbsolute } from "node:path";

import { startAgentServer } from "../dist/src/server-bootstrap.js";

const workspaces = readWorkspaces();
const serverOptions = readServerOptions();
let next = 0;

const server = await startAgentServer({
  ...(serverOptions.sandboxRunner === "process"
    ? { sandboxRunnerFactory: async () => createProcessSandboxRunner() }
    : {}),
  hostDirectoryPicker: {
    async pickDirectory(signal) {
      signal?.throwIfAborted();
      const path = workspaces[Math.min(next, workspaces.length - 1)];
      next += 1;
      return { status: "selected", path };
    },
  },
});

const shutdown = () => {
  void server.close().catch((error) => {
    console.error("Eval server shutdown failed.", error);
    process.exitCode = 1;
  });
};
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
console.log(`Eval server: directory picker serves ${workspaces.length} workspace(s) in order.`);
// 入口自检（评测侧职责，不依赖产品端点）：把实际生效的启动参数与目录列表回出来，
// 评测据此确认 “配置了 sandboxRunner” 真的被这个入口消费，而不是被静默忽略。
console.log(`Eval server caps: ${JSON.stringify({ serverOptions, workspaces: workspaces.length })}`);

/** 只接受评测需要的启动参数；其他字段一律拒绝，避免把入口变成放宽产品策略的开关。 */
function readServerOptions() {
  const raw = process.env.EVAL_SERVER_OPTIONS;
  if (raw === undefined || raw === "") return {};
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    fail("EVAL_SERVER_OPTIONS must be a JSON object.");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    fail("EVAL_SERVER_OPTIONS must be a JSON object.");
  }
  const options = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (key !== "sandboxRunner") fail(`EVAL_SERVER_OPTIONS.${key} is not supported.`);
    if (value !== "process") fail('EVAL_SERVER_OPTIONS.sandboxRunner supports only "process".');
    options.sandboxRunner = "process";
  }
  return options;
}

function readWorkspaces() {
  const raw = process.env.EVAL_WORKSPACES;
  if (raw === undefined || raw === "") {
    fail("usage: EVAL_WORKSPACES='[\"/abs/workspace\", ...]' node scripts/eval-server-any.mjs");
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    fail("EVAL_WORKSPACES must be a JSON array of absolute paths.");
  }
  if (
    !Array.isArray(parsed) ||
    parsed.length === 0 ||
    parsed.some((path) => typeof path !== "string" || !isAbsolute(path))
  ) {
    fail("EVAL_WORKSPACES must be a non-empty JSON array of absolute paths.");
  }
  return parsed;
}

function fail(message) {
  console.error(message);
  process.exit(2);
}

/**
 * 不套 Seatbelt 的普通子进程执行器，接口与 `SandboxRunner` 一致
 * （executable / args / cwd / timeoutMs / maxOutputBytes / stdin / signal）。
 */
async function createProcessSandboxRunner() {
  const { spawn } = await import("node:child_process");
  const { HOME, TMPDIR, PATH, SHELL, LANG, LC_ALL, TERM } = process.env;
  const env = { HOME, TMPDIR, PATH, SHELL, LANG, LC_ALL, TERM };
  return {
    async run(command) {
      return await new Promise((resolve) => {
        let child;
        try {
          child = spawn(command.executable, command.args, {
            cwd: command.cwd,
            env,
            stdio: [command.stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"],
          });
        } catch (error) {
          resolve({ exitCode: 127, stdout: "", stderr: error.message });
          return;
        }
        let stdout = "";
        let stderr = "";
        let timedOut = false;
        const timer = setTimeout(() => {
          timedOut = true;
          child.kill("SIGKILL");
        }, command.timeoutMs);
        const abort = () => child.kill("SIGKILL");
        command.signal?.addEventListener("abort", abort, { once: true });
        child.stdout.on("data", (chunk) => {
          if (stdout.length < command.maxOutputBytes) stdout += chunk;
        });
        child.stderr.on("data", (chunk) => {
          if (stderr.length < command.maxOutputBytes) stderr += chunk;
        });
        if (command.stdin !== undefined) child.stdin.end(command.stdin);
        child.once("close", (code, signal) => {
          clearTimeout(timer);
          command.signal?.removeEventListener("abort", abort);
          resolve({
            exitCode: code ?? (signal === "SIGKILL" ? 137 : 1),
            stdout,
            stderr: timedOut ? `${stderr}\ncommand timed out after ${command.timeoutMs} ms` : stderr,
          });
        });
        child.once("error", (error) => {
          clearTimeout(timer);
          resolve({ exitCode: 127, stdout, stderr: `${stderr}${error.message}` });
        });
      });
    },
    async close() {},
  };
}
