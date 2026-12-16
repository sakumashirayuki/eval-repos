import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { beforeAll, expect, it } from "vitest";
import { runCommand } from "../../../src/exec.mjs";

const root = process.env.CURRENT_WORKING_DIRECTORY!;
const base = process.env.EVAL_BASE_REPOSITORY!;

async function files(directory: string, prefix = ""): Promise<string[]> {
  const result: string[] = [];
  for (const entry of await readdir(join(directory, prefix), { withFileTypes: true })) {
    if (entry.name === ".git" || entry.name === "node_modules") continue;
    const path = join(prefix, entry.name);
    if (entry.isDirectory()) result.push(...(await files(directory, path)));
    else result.push(path);
  }
  return result.sort();
}

it("preserves files outside web and the web project configuration", async () => {
  const protectedFiles = (paths: string[]) =>
    paths.filter(
      (p) => !p.startsWith("web/") || /^web\/(package.*\.json|tsconfig.*\.json|vite\.config\.ts)$/.test(p),
    );
  const original = protectedFiles(await files(base));
  expect(protectedFiles(await files(root))).toEqual(original);
  for (const path of original) {
    const before = await readFile(join(base, path));
    expect(before.equals(await readFile(join(root, path))), path).toBe(true);
  }
}, 30000);

// d73d9b8 的 Web 原生套件在 src/ 下有 318 项，另有一项代理配置测试。
const baselineCount = 318;
const executed = new Set<string>();
let passed = 0;
let exitCode: number | null;
const failures: string[] = [];

beforeAll(async () => {
  const temp = await mkdtemp(join(tmpdir(), "fork-web-"));
  const web = await realpath(join(root, "web"));
  try {
    const report = join(temp, "tests.json");
    const run = await runCommand(
      ["npm", "test", "--silent", "--", "--reporter=json", "--outputFile", report],
      {
        cwd: web,
        env: { ...process.env, CI: "1" },
        timeoutMs: 180000,
      },
    );
    exitCode = run.exitCode;
    const { testResults } = JSON.parse(await readFile(report, "utf8"));
    for (const suite of testResults) {
      const path = relative(web, suite.name);
      if (suite.message) failures.push(suite.message);
      for (const test of suite.assertionResults) {
        if (test.status !== "passed") {
          failures.push(test.fullName);
          continue;
        }
        executed.add(path);
        if (path.startsWith("src/")) passed++;
      }
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}, 195000);

it("keeps all original web suites passing", async () => {
  const original = (await files(join(base, "web"))).filter((p) => /\.test\.tsx?$/.test(p));
  expect(exitCode, failures.join("\n")).toBe(0);
  expect(failures).toEqual([]);
  expect(original.filter((path) => !executed.has(path))).toEqual([]);
  expect(passed).toBeGreaterThanOrEqual(baselineCount);
});

it("runs additional passing tests under web src", () => {
  expect(passed).toBeGreaterThan(baselineCount);
});
