import { execFile } from "node:child_process";
import { mkdir, mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

import { EVAL_ROOT } from "./paths.mjs";

const execute = promisify(execFile);

async function createRemoteBaseline({ url, baseCommit }, directory) {
  const parent = join(directory, "sample-baselines");
  await mkdir(parent, { recursive: true });
  const path = await mkdtemp(join(parent, "git-"));
  const options = { cwd: path };
  await execute("git", ["init", "--quiet", "--initial-branch=main"], options);
  await execute("git", ["fetch", "--quiet", "--no-tags", "--depth=1", "--", url, baseCommit], {
    ...options,
    timeout: 120_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  await execute("git", ["reset", "--quiet", "--hard", "FETCH_HEAD"], options);
  const { stdout } = await execute("git", ["rev-parse", "HEAD"], options);
  if (stdout.trim() !== baseCommit) throw new Error(`Expected ${baseCommit} from ${url}, got ${stdout.trim()}`);
  return path;
}

/** 从评测提交中取出样本子树，创建仅含样本文件的独立根提交。 */
async function createSampleBaseline(sample, directory, evalCommit) {
  const path = join(directory, "sample-baselines", sample);
  const { stdout: tree } = await execute("git", ["rev-parse", "--verify", `${evalCommit}:samples/${sample}`], { cwd: EVAL_ROOT });
  await mkdir(path, { recursive: true });
  const options = { cwd: path };
  await execute("git", ["init", "--quiet", "--initial-branch=main"], options);
  await execute("git", ["fetch", "--no-tags", "--no-write-fetch-head", EVAL_ROOT, tree.trim()], options);
  // 固定作者和时间，使相同的样本内容在不同机器上得到同一个基线提交。
  const identity = {
    GIT_AUTHOR_NAME: "Evaluation", GIT_COMMITTER_NAME: "Evaluation",
    GIT_AUTHOR_EMAIL: "eval@example.invalid", GIT_COMMITTER_EMAIL: "eval@example.invalid",
    GIT_AUTHOR_DATE: "2000-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2000-01-01T00:00:00Z",
  };
  const { stdout } = await execute("git", ["-c", "commit.gpgSign=false", "commit-tree", tree.trim(), "-m", sample], {
    ...options, env: { ...process.env, ...identity },
  });
  const baseCommit = stdout.trim();
  await execute("git", ["reset", "--hard", baseCommit], options);
  return { path, baseCommit };
}

/** 根据题目指定的来源准备基线仓库，供工作区克隆和验收使用。 */
export async function prepareCaseSamples({ caseDefinition, localConfig, directory, evalCommit = "HEAD" }) {
  const paths = { ...localConfig.repositories };
  const samples = new Map();
  async function resolveRepository(name, repository) {
    if (repository.url !== undefined) {
      paths[name] = await createRemoteBaseline(repository, directory);
      return repository;
    }
    if (repository.sample === undefined) return repository;
    if (!samples.has(repository.sample)) {
      const baseline = await createSampleBaseline(repository.sample, directory, evalCommit);
      samples.set(repository.sample, baseline);
    }
    const { path, baseCommit } = samples.get(repository.sample);
    paths[name] = path;
    return { ...repository, baseCommit };
  }

  let resolved;
  if (caseDefinition.memory) {
    const repositories = {};
    for (const [name, repository] of Object.entries(caseDefinition.memory.repositories)) {
      repositories[name] = await resolveRepository(name, repository);
    }
    resolved = { ...caseDefinition, memory: { ...caseDefinition.memory, repositories } };
  } else {
    const repository = await resolveRepository(caseDefinition.repository.name, caseDefinition.repository);
    resolved = { ...caseDefinition, repository };
  }
  return { caseDefinition: resolved, localConfig: { ...localConfig, repositories: paths } };
}
