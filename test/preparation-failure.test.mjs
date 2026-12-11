import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import { evalPath } from "../src/paths.mjs";

test("provider returns the persisted result when the case repository cannot be fetched", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "eval-fetch-error-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const path of ["src", "profiles/baseline.json", "cases/expand-input"]) {
    await cp(evalPath(path), join(root, path), { recursive: true });
  }
  await writeFile(join(root, "local.json"), JSON.stringify({ harnessCheckout: root }));

  // Git 在连接远端前拒绝该协议，测试可以离线运行。
  const protocols = process.env.GIT_ALLOW_PROTOCOL;
  process.env.GIT_ALLOW_PROTOCOL = "file";
  t.after(() => {
    if (protocols === undefined) delete process.env.GIT_ALLOW_PROTOCOL;
    else process.env.GIT_ALLOW_PROTOCOL = protocols;
  });

  const { default: Provider } = await import(pathToFileURL(join(root, "src/provider.mjs")).href);
  const { metadata } = await new Provider().callApi("", { vars: { caseId: "expand-input", profile: "baseline" } });
  const resultFile = join(root, metadata.resultPath);
  const readJson = async (file) => JSON.parse(await readFile(file, "utf8"));
  const result = await readJson(resultFile);
  const evidence = await readJson(join(dirname(resultFile), "evidence.json"));
  const attempt = await readJson(join(dirname(resultFile), "attempt.json"));
  const { repository } = await readJson(join(root, "cases/expand-input/case.json"));

  assert.equal(result.outcome, "error");
  assert.equal(result.status.preparation, "error");
  assert.equal(result.status.run, "not_started");
  assert.equal(result.runId, "");
  assert.match(result.reason, /git fetch/);
  assert.equal(result.fingerprint.baseCommit, repository.baseCommit);
  assert.equal(result.fingerprint.profile, "baseline");
  assert.deepEqual(attempt.fingerprint, result.fingerprint);
  assert.deepEqual(evidence, metadata.evaluation);
  assert.equal(result.attempt, metadata.attempt);
});
