import { spawn } from "node:child_process";
import { once } from "node:events";
import { open } from "node:fs/promises";
import { createInterface } from "node:readline";

// 逐行消费，避免长会话的事件和文件内容填满 execFile 缓冲区。
export async function runCli(cli, { workspacePath, environment, input, signal, eventLogPath }) {
  signal.throwIfAborted();
  const log = await open(eventLogPath, "w");
  const child = spawn(cli.command, cli.args, {
    cwd: workspacePath, env: { ...environment, ...cli.env }, detached: true,
  });
  function killGroup() {
    if (!child.pid) return;
    try { process.kill(-child.pid, "SIGKILL"); }
    catch (error) { if (error.code !== "ESRCH") throw error; }
  }
  signal.addEventListener("abort", killGroup, { once: true });
  if (signal.aborted) killGroup();
  const lines = createInterface({ input: child.stdout });
  const closed = once(child, "close");
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (data) => { stderr = (stderr + data).slice(-2048); });
  child.stdin.on("error", (error) => { stderr = error.message; });
  child.stdin.end(input);
  let failure;
  let final = false;
  let hasText = false;
  const pending = new Map();
  try {
    const consume = async () => {
      for await (const line of lines) {
        if (!line.trim()) continue;
        const value = JSON.parse(line);
        const event = cli.parse(value);
        if (!event) continue;
        if (event.type === "start") {
          pending.set(event.id, event.input);
          continue;
        }
        if (event.type === "tool") {
          if (event.id) {
            event.input = pending.get(event.id);
            pending.delete(event.id);
          }
          final = false;
          hasText = false;
        }
        if (event.type === "text") hasText = Boolean(event.text?.trim());
        if (event.type === "final") final = hasText || Boolean(event.text?.trim());
        if (event.type === "error") failure = event.message;
        await log.write(JSON.stringify(event) + "\n");
      }
    };
    const [[code]] = await Promise.all([closed, consume()]);
    signal.throwIfAborted();
    if (code !== 0 || failure || !final) {
      return { status: "failed", stopReason: "cli_error",
        reason: failure || stderr || `${cli.command} exited ${code} without a final answer` };
    }
    return { status: "completed", stopReason: "final", reason: `${cli.command} 正常完成` };
  } finally {
    signal.removeEventListener("abort", killGroup);
    killGroup();
    await closed.catch(() => {});
    await log.close();
  }
}
