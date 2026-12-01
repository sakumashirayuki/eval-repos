import { execFile } from "node:child_process";
import { isAbsolute, resolve } from "node:path";

/**
 * 以 argv 形式执行命令，不经过 shell。超时后杀掉整个进程组，
 * 避免测试框架派生的子进程留在后台。
 */
export function runCommand(argv, options = {}) {
  const {
    cwd,
    env,
    signal,
    maxBuffer = 16 * 1024 * 1024,
  } = options;
  const timeoutMs = Number.isSafeInteger(options.timeoutMs) && options.timeoutMs > 0
    ? options.timeoutMs
    : 60_000;
  return new Promise((resolvePromise) => {
    const startedAt = Date.now();
    const child = execFile(
      argv[0],
      argv.slice(1),
      {
        cwd,
        env,
        timeout: timeoutMs,
        maxBuffer,
        killSignal: "SIGKILL",
        encoding: "utf8",
        shell: false,
        windowsHide: true,
        ...(signal === undefined ? {} : { signal }),
      },
      (error, stdout, stderr) => {
        const exitCode = error === null
          ? 0
          : typeof error.code === "number"
            ? error.code
            : null;
        resolvePromise({
          argv,
          exitCode,
          signal: error?.signal ?? null,
          timedOut: error?.killed === true || error?.signal === "SIGKILL",
          stdout: stdout ?? "",
          stderr: stderr ?? "",
          durationMs: Date.now() - startedAt,
        });
      },
    );
    child.stdin?.end();
  });
}

/** 命令输出的人类可读摘要：尾部若干行，用于 reason 与日志。 */
export function tailLines(text, count = 20) {
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  return lines.slice(-count).join("\n");
}

export function resolveWithin(root, relativePath) {
  const absolute = resolve(root, relativePath);
  if (!isAbsolute(absolute) || (absolute !== root && !absolute.startsWith(`${root}/`))) {
    throw new Error(`Path escapes the workspace: ${relativePath}`);
  }
  return absolute;
}
