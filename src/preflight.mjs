/**
 * 尝试开始前的预检与准备结果核对：本地样本仓库、Harness 构建、profile 合法性。
 * 从 provider.mjs 平移，供 standard 场景使用。
 */
import { join } from "node:path";

import { runCommand, tailLines } from "./exec.mjs";
import { fileDigest, pathExists } from "./files.mjs";
import { readDependencyBaseline } from "./grading.mjs";
import { ReadyCheckError, inspectSample } from "./workspace.mjs";

export async function preflight({ caseDefinition, localConfig, profile, harness = "westie" }) {
  const repositoryPath = localConfig.repositories[caseDefinition.repository.name];
  if (repositoryPath === undefined) {
    throw new ReadyCheckError(
      `local.json has no path for repository "${caseDefinition.repository.name}"`,
    );
  }
  await inspectSample(repositoryPath, caseDefinition.repository.baseCommit);
  if (harness === "westie") await ensureHarnessBuilt({ harnessCheckout: localConfig.harnessCheckout });
  // 依赖基线可读性：只用于准备检查，不参与评分。
  await readDependencyBaseline(repositoryPath, caseDefinition.repository.baseCommit);
  if (profile.provider !== "deepseek" && profile.provider !== "openai") {
    throw new ReadyCheckError(`profile "${profile.name}" uses unsupported provider ${profile.provider}`);
  }
}

/**
 * 核验本机 Harness checkout 可用于评测：产品评测入口存在，且服务端按它自己的
 * npm script 完成构建（dist 对应 checkout 当前代码）。标准场景与跨会话记忆场景共用。
 */
export async function ensureHarnessBuilt({ harnessCheckout, timeoutMs = 600_000 }) {
  if (typeof harnessCheckout !== "string" || harnessCheckout === "") {
    throw new ReadyCheckError("local.json must set an absolute harnessCheckout");
  }
  if (!(await pathExists(join(harnessCheckout, "scripts/eval-server.mjs")))) {
    throw new ReadyCheckError(`harnessCheckout ${harnessCheckout} has no scripts/eval-server.mjs`);
  }
  // 按 Harness 自己的 npm script 构建服务端，确保 dist 对应记录版本；
  // 不能直接跑 tsc（导入类型在 Node 的类型剥离下会报 ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX）。
  const build = await runCommand(["npm", "run", "build:server", "--silent"], {
    cwd: harnessCheckout,
    timeoutMs,
  });
  if (build.exitCode !== 0) {
    throw new ReadyCheckError(
      `harness build failed (exit ${build.exitCode}): ${tailLines(build.stderr || build.stdout, 15)}`,
    );
  }
}

export function assertPreparationMatches(caseDefinition, preparation) {
  const expected = caseDefinition.prepareExpect ?? {};
  for (const [name, result] of Object.entries(preparation)) {
    const want = expected[name];
    if (want?.exitCode !== undefined && result.exitCode !== want.exitCode) {
      throw new ReadyCheckError(
        `准备检查 ${name} 的退出码 ${result.exitCode} 与预期 ${want.exitCode} 不符：${result.output}`,
      );
    }
    if (want?.pattern !== undefined && !new RegExp(want.pattern, "m").test(result.output)) {
      throw new ReadyCheckError(`准备检查 ${name} 的输出与预期不符：${result.output}`);
    }
  }
}

/** 题目的内容指纹：优先用 case.json，没有时退化为题目目录快照，避免预检前抛异常。 */
export async function caseHashOf(caseDirectory) {
  try {
    return await fileDigest(join(caseDirectory, "case.json"));
  } catch {
    return fileDigest(join(caseDirectory, "prompt.md"));
  }
}

export async function gitCommit(directory) {
  const result = await runCommand(["git", "rev-parse", "HEAD"], { cwd: directory, timeoutMs: 15_000 })
    .catch(() => ({ exitCode: null, stdout: "" }));
  return result.exitCode === 0 ? result.stdout.trim() : null;
}
