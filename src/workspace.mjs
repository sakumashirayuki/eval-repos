import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { runCommand, tailLines } from "./exec.mjs";
import {
  copyDirectory,
  fileDigest,
  listFiles,
  pathExists,
  readJsonFile,
  writeJsonFile,
} from "./files.mjs";
import { repoRelative } from "./paths.mjs";

/** 依赖目录不进入验收副本。 */
const SKIPPED_DIRECTORIES = new Set([".git", "node_modules"]);

/**
 * 预检样本：仓库存在、是干净的 Git 工作区、baseCommit 可达。
 * 任何一项不满足都抛 ReadyCheckError，调用方据此在启动模型之前停止。
 */
export async function inspectSample(repositoryPath, baseCommit) {
  const problems = [];
  if (!(await pathExists(repositoryPath))) {
    problems.push(`sample repository not found: ${repositoryPath}`);
  } else {
    const toplevel = await runCommand(["git", "rev-parse", "--show-toplevel"], {
      cwd: repositoryPath,
      timeoutMs: 30_000,
    });
    if (toplevel.exitCode !== 0) {
      problems.push(`${repositoryPath} is not a Git repository`);
    } else {
      const commit = await runCommand(["git", "cat-file", "-e", `${baseCommit}^{commit}`], {
        cwd: repositoryPath,
        timeoutMs: 30_000,
      });
      if (commit.exitCode !== 0) {
        problems.push(`baseCommit ${baseCommit} does not exist in ${repositoryPath}`);
      }
      const dirty = await runCommand(["git", "status", "--porcelain"], {
        cwd: repositoryPath,
        timeoutMs: 30_000,
      });
      if (dirty.exitCode === 0 && dirty.stdout.trim() !== "") {
        problems.push(
          `sample repository has uncommitted changes: ${tailLines(dirty.stdout, 5)}`,
        );
      }
    }
  }
  if (problems.length > 0) {
    throw new ReadyCheckError(problems.join("; "));
  }
}

/**
 * 从 baseCommit 创建独立 clone 并检出。clone 只带该提交的历史，
 * 源仓库的未提交改动与 node_modules 不会被复制。
 */
export async function createWorkspace({
  repositoryPath,
  baseCommit,
  workspacePath,
  branch = "eval-workspace",
  timeoutMs = 120_000,
}) {
  const clone = await runCommand(["git", "clone", "--quiet", "--no-hardlinks", repositoryPath, workspacePath], {
    timeoutMs,
  });
  if (clone.exitCode !== 0) {
    throw new WorkspaceError(`git clone failed: ${tailLines(clone.stderr, 10)}`);
  }
  const checkout = await runCommand(["git", "checkout", "--quiet", "--force", "-B", branch, baseCommit], {
    cwd: workspacePath,
    timeoutMs,
  });
  if (checkout.exitCode !== 0) {
    throw new WorkspaceError(
      `git checkout ${baseCommit} failed: ${tailLines(checkout.stderr, 10)}`,
    );
  }
  return workspacePath;
}

/** 在指定目录安装锁定依赖；manifest 与 lockfile 是否一致由后续准备检查核对。 */
export async function installDependencies({
  workspacePath,
  installCommand,
  env,
  timeoutMs,
}) {
  const result = await runHarnessCommand(installCommand, {
    workspacePath,
    env,
    timeoutMs,
  });
  if (!installCommand.expectedExitCodes.includes(result.exitCode)) {
    throw new WorkspaceError(
      "dependency install failed (exit " + result.exitCode + "): " +
        tailLines(result.output ?? "", 20),
    );
  }
  return result;
}

/** 执行 case.json 里声明的准备命令，返回实际退出码与输出摘要。 */
export async function runHarnessCommand(command, { workspacePath, env, timeoutMs }) {
  const cwd = join(workspacePath, command.cwd);
  const limits = [
    timeoutMs,
    command.timeoutSeconds === undefined ? undefined : command.timeoutSeconds * 1000,
  ].filter((value) => typeof value === "number" && Number.isFinite(value) && value > 0);
  const result = await runCommand(command.argv, {
    cwd,
    env,
    timeoutMs: limits.length === 0 ? undefined : Math.min(...limits),
  });
  return {
    argv: result.argv,
    cwd: repoRelative(cwd),
    exitCode: result.exitCode,
    timedOut: result.timedOut,
    durationMs: result.durationMs,
    output: tailLines(result.output ?? "", 25),
  };
}

/**
 * 产物归档：变更清单（包含未跟踪文件）、完整 diff、依赖声明与 lockfile 的摘要。
 * 只读产物，不改任何文件。
 */
export async function collectArtifacts(workspacePath) {
  const status = await runCommand(
    ["git", "status", "--porcelain=v1", "--untracked-files=all", "--no-renames"],
    { cwd: workspacePath, timeoutMs: 60_000 },
  );
  const unstaged = await runCommand(["git", "diff", "--binary", "--no-color", "--no-renames"], {
    cwd: workspacePath,
    timeoutMs: 120_000,
  });
  const staged = await runCommand(
    ["git", "diff", "--binary", "--no-color", "--no-renames", "--cached"],
    { cwd: workspacePath, timeoutMs: 120_000 },
  );
  const head = await runCommand(["git", "rev-parse", "HEAD"], {
    cwd: workspacePath,
    timeoutMs: 30_000,
  });

  const changedFiles = status.stdout
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => ({ status: line.slice(0, 2), path: line.slice(3) }));

  const manifests = {};
  for (const manifest of ["package.json"]) {
    const path = join(workspacePath, manifest);
    if (await pathExists(path)) {
      manifests[manifest] = {
        digest: await fileDigest(path),
        content: JSON.parse(await readFile(path, "utf8")),
      };
    }
  }
  const lockfiles = {};
  for (const lockfile of ["package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml"]) {
    const path = join(workspacePath, lockfile);
    if (await pathExists(path)) lockfiles[lockfile] = await fileDigest(path);
  }

  return {
    head: head.stdout.trim(),
    changedFiles,
    diff: [staged.stdout, unstaged.stdout].filter((part) => part !== "").join(""),
    manifests,
    lockfiles,
  };
}

/**
 * 把产物复制成验收副本：不带 .git 与 node_modules，其余（含未跟踪文件）原样复制。
 * Agent 自己的测试与脚本会一起复制过去，但判分不使用它们。
 */
export async function createAcceptanceWorkspace(workspacePath, targetPath) {
  await copyDirectory(
    workspacePath,
    targetPath,
    (name, _relative, isDirectory) => isDirectory && SKIPPED_DIRECTORIES.has(name),
  );
  return targetPath;
}

/** 安装日志与准备结果写进 artifacts，作为可追溯证据。 */
export async function writeArtifact(directory, name, value) {
  const path = join(directory, name);
  await writeJsonFile(path, value);
  return path;
}

export async function readOptionalJson(path) {
  try {
    return await readJsonFile(path);
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}

/** npm 依赖目录的绝对路径清单，用于清理动作的核对。 */
export async function listWorkspaceFiles(workspacePath) {
  return listFiles(workspacePath);
}

export class WorkspaceError extends Error {
  constructor(message) {
    super(message);
    this.name = "WorkspaceError";
  }
}

export class ReadyCheckError extends Error {
  constructor(message) {
    super(message);
    this.name = "ReadyCheckError";
  }
}
