import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * 依赖约束：起始版本的依赖声明保持不变，lockfile 与 package.json 保持一致。
 * 允许 scripts 等与依赖无关的字段修改。
 *
 * 判分时本文件从题目目录加载，所以不能靠相对路径找产物根目录：
 * 依次查找 CURRENT_WORKING_DIRECTORY 环境变量、进程工作目录，再向上找最近的 package.json。
 * 基线取自本目录的 package.baseline.json（起始版本的 package.json）。
 */

const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
] as const;

type Manifest = Record<string, unknown>;

function findWorkspaceRoot(): string {
  const candidates = [process.env.CURRENT_WORKING_DIRECTORY, process.cwd()];
  for (const candidate of candidates) {
    const root = candidate === undefined ? undefined : walkUp(candidate);
    if (root !== undefined) return root;
  }
  throw new Error("cannot locate the workspace root that holds package.json");
}

function walkUp(start: string): string | undefined {
  let directory = start;
  for (let depth = 0; depth < 8; depth += 1) {
    try {
      readFileSync(join(directory, "package.json"));
      return directory;
    } catch {
      const parent = dirname(directory);
      if (parent === directory) return undefined;
      directory = parent;
    }
  }
  return undefined;
}

function readJson(path: string): Manifest {
  return JSON.parse(readFileSync(path, "utf8")) as Manifest;
}

function dependencySnapshot(manifest: Manifest): Record<string, unknown> {
  const snapshot: Record<string, unknown> = {};
  for (const field of DEPENDENCY_FIELDS) snapshot[field] = manifest[field] ?? {};
  return snapshot;
}

function run(command: string, args: readonly string[], cwd: string) {
  return new Promise<{ code: number | null; output: string }>((resolve) => {
    const child = spawn(command, [...args], { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    child.once("error", (error) => resolve({ code: null, output: String(error) }));
    child.once("close", (code) => resolve({ code, output }));
  });
}

describe("constraint: no new dependencies", () => {
  it("keep dependency declarations unchanged", () => {
    const root = findWorkspaceRoot();
    const baseline = dependencySnapshot(
      JSON.parse(readFileSync(new URL("./package.baseline.json", import.meta.url), "utf8")) as Manifest,
    );
    const current = dependencySnapshot(readJson(join(root, "package.json")));
    expect(current).toEqual(baseline);
  });

  it("keep package.json and the lockfile consistent", async () => {
    const root = findWorkspaceRoot();
    const check = await run("npm", ["install", "--package-lock-only", "--dry-run"], root);
    expect(check.code, check.output).toBe(0);
    expect(check.output).toContain("up to date");
  });
});
