import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import test from "node:test";

import { loadCase, parseCase } from "../src/case.mjs";
import { prepareCaseSamples } from "../src/sample-sources.mjs";
import { createWorkspace } from "../src/workspace.mjs";
import { runCommand } from "../src/exec.mjs";

async function command(argv, cwd) {
  const result = await runCommand(argv, { cwd, timeoutMs: 30_000 });
  assert.equal(result.exitCode, 0, `${argv.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

async function makeRemoteRepository(root) {
  const source = join(root, "remote");
  await command(["git", "init", "--quiet", "--initial-branch=main", source], root);
  await command(["git", "config", "user.name", "Evaluation"], source);
  await command(["git", "config", "user.email", "eval@example.invalid"], source);
  await writeFile(join(source, "package.json"), '{"name":"remote-sample","version":"1.0.0"}\n');
  await command(["git", "add", "package.json"], source);
  await command(["git", "commit", "--quiet", "-m", "first"], source);
  const firstSha = await command(["git", "rev-parse", "HEAD"], source);
  await writeFile(join(source, "marker.txt"), "second\n");
  await command(["git", "add", "marker.txt"], source);
  await command(["git", "commit", "--quiet", "-m", "second"], source);
  const secondSha = await command(["git", "rev-parse", "HEAD"], source);
  return { source, firstSha, secondSha };
}

test("从题目 URL 取固定提交，与 Harness checkout 和本机样本映射独立", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "remote-source-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const remote = await makeRemoteRepository(root);
  const url = "https://source.invalid/project.git";
  const config = join(root, "gitconfig");
  await command(["git", "config", "--file", config, `url.${pathToFileURL(remote.source).href}.insteadOf`, url], root);
  const previous = process.env.GIT_CONFIG_GLOBAL;
  process.env.GIT_CONFIG_GLOBAL = config;
  t.after(() => {
    if (previous === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = previous;
  });
  const loaded = await loadCase("expand-input");
  const definition = structuredClone(loaded.definition);
  definition.repository.url = url;
  definition.repository.baseCommit = remote.firstSha;
  const caseDefinition = parseCase({ ...loaded, definition });
  const prepared = await prepareCaseSamples({
    caseDefinition,
    localConfig: { harnessCheckout: remote.source, repositories: { westie: join(root, "missing") } },
    directory: join(root, "attempt"),
  });
  const workspace = join(root, "workspace");
  await createWorkspace({
    repositoryPath: prepared.localConfig.repositories.westie,
    baseCommit: prepared.caseDefinition.repository.baseCommit,
    workspacePath: workspace,
  });
  assert.equal(await command(["git", "rev-parse", "HEAD"], workspace), remote.firstSha);
  assert.equal(await command(["git", "rev-parse", "HEAD"], prepared.localConfig.harnessCheckout), remote.secondSha);
  const laterCommit = await runCommand(["git", "cat-file", "-e", remote.secondSha], { cwd: workspace });
  assert.notEqual(laterCommit.exitCode, 0);
  await assert.rejects(readFile(join(workspace, "marker.txt")), { code: "ENOENT" });
});

test("URL 来源要求固定提交，且与内置样本互斥", async () => {
  const loaded = await loadCase("expand-input");
  for (const fields of [
    { baseCommit: "main" },
    { baseCommit: undefined },
    { sample: "some-sample" },
    { url: "ext::local-command" },
  ]) {
    const definition = structuredClone(loaded.definition);
    Object.assign(definition.repository, fields);
    assert.throws(() => parseCase({ ...loaded, definition }), /Invalid case/);
  }
});
