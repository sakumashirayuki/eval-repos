import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { runCommand } from "./exec.mjs";
import { writeJsonFile } from "./files.mjs";
import { gradeAttempt } from "./grading.mjs";
import { evalPath } from "./paths.mjs";
import { collectArtifacts, createAcceptanceWorkspace, installDependencies } from "./workspace.mjs";

/**
 * 验收一次开发会话：把 Agent 的工作目录复制成干净副本（排除 .git 与 node_modules），
 * 重新安装依赖后在副本上跑测试，避免 Agent 工作目录的污染（直接改 node_modules、
 * 留中间状态等）影响判分。判分分两步：
 * 1. contract 测试：FAIL_TO_PASS 必须从失败变通过、PASS_TO_PASS 必须仍通过；
 * 2. 回归测试：从固定 base commit 取出原始测试文件（仅在断言里补上
 *    `code: "RESOURCE_MISSING"`），覆盖副本的 test/ 后跑一遍，确保 Agent 没偷偷改测试。
 */
export async function gradeDevelopmentSession({ session, caseDefinition, attemptDirectory, env, runner = runCommand }) {
  const directory = join(attemptDirectory, `development-${session.id}`);
  const artifacts = join(directory, "artifacts");
  const workspace = join(directory, "workspace");
  await mkdir(artifacts, { recursive: true });
  const changes = await collectArtifacts(session.canonicalPath);
  await writeJsonFile(join(artifacts, "changes.json"), changes);
  await createAcceptanceWorkspace(session.canonicalPath, workspace);
  await installDependencies({
    workspacePath: workspace,
    installCommand: { argv: ["npm", "ci", "--no-audit", "--no-fund"], cwd: ".", expectedExitCodes: [0] },
    env,
    timeoutMs: caseDefinition.limits.installTimeoutSeconds * 1000,
  });
  const check = {
    id: "contract",
    testFiles: ["acceptance/contract.test.ts"],
    FAIL_TO_PASS: [
      "订单和商品查询契约 不存在的订单使用项目错误码且保留消息和状态",
      "订单和商品查询契约 不存在的商品使用项目错误码且保留消息和状态",
    ],
    PASS_TO_PASS: ["订单和商品查询契约 已有订单和商品仍可查询"],
  };
  const grading = await gradeAttempt({
    caseDefinition: { ...caseDefinition, checks: [check], constraints: [] },
    attemptDirectory: directory,
    acceptanceWorkspacePath: workspace,
    repositoryPath: workspace,
    env,
    runner: (argv, options) => runner([...argv, "--maxWorkers=1", "--minWorkers=1"], options),
  });
  await restoreRegressionTests({ source: session.canonicalPath, workspace, caseDefinition, runner });
  const regression = await runner(
    [process.execPath, evalPath("node_modules/vitest/vitest.mjs"), "run", "--config", join(workspace, ".eval-regression.config.mjs"), "--maxWorkers=1", "--minWorkers=1", "--no-color"],
    { cwd: workspace, env, timeoutMs: caseDefinition.limits.gradingTimeoutSeconds * 1000 },
  );
  await writeJsonFile(join(artifacts, "regression.json"), regression);
  const result = {
    checks: grading.checks,
    regression: { exitCode: regression.exitCode, timedOut: regression.timedOut },
    passed: grading.checks.every((entry) => entry.status === "passed") && regression.exitCode === 0 && !regression.timedOut,
    artifacts: `development-${session.id}/artifacts`,
  };
  await writeJsonFile(join(artifacts, "result.json"), result);
  return result;
}

/**
 * 把 test/ 目录重置为固定 base commit 上的原始版本，只在订单/商品不存在的断言里
 * 补上 `code: "RESOURCE_MISSING"`（因为这是 Agent 本应实现的改动）。这样即使 Agent
 * 改过测试文件来骗过判分，也会被原始测试覆盖回去。
 */
async function restoreRegressionTests({ source, workspace, caseDefinition, runner }) {
  const commit = caseDefinition.memory.repositories["order-service"].baseCommit;
  const list = await runner(["git", "-C", source, "ls-tree", "-r", "--name-only", commit, "--", "test"], { timeoutMs: 30_000 });
  if (list.exitCode !== 0) throw new Error("无法读取固定版本的原有测试");
  const files = list.stdout.split("\n").filter(Boolean);
  if (!files.includes("test/orders.test.ts") || !files.includes("test/catalog.test.ts")) throw new Error("固定版本缺少订单或商品测试");
  await rm(join(workspace, "test"), { recursive: true, force: true });
  for (const file of files) {
    if (!file.startsWith("test/") || file.split("/").includes("..")) throw new Error("原有测试路径不合法");
    const result = await runner(["git", "-C", source, "show", `${commit}:${file}`], { timeoutMs: 30_000 });
    if (result.exitCode !== 0) throw new Error(`无法读取固定版本的测试 ${file}`);
    let content = result.stdout;
    const message = file === "test/orders.test.ts" ? "order not found" : file === "test/catalog.test.ts" ? "product not found" : null;
    if (message !== null) {
      const old = `{ message: "${message}" }`;
      if (!content.includes(old)) throw new Error(`原有测试 ${file} 的响应断言不匹配`);
      content = content.replace(old, `{ message: "${message}", code: "RESOURCE_MISSING" }`);
    }
    const target = join(workspace, file);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
  }
  await writeFile(join(workspace, ".eval-regression.config.mjs"), 'export default { test: { include: ["test/**/*.test.ts"] } };\n', "utf8");
}
