import { createRequire } from "node:module";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

import { runCommand } from "../../../src/exec.mjs";

type Assertion = { fullName: string; status: string };

const suite = "src/components/ConversationComposer.test.tsx";

it("submitted tests pass on the implementation and detect the original component", async () => {
  const web = join(process.env.CURRENT_WORKING_DIRECTORY!, "web");
  await expect(access(join(web, suite)), `Missing submitted test: web/${suite}`).resolves.toBeUndefined();
  const original = await runCommand(["git", "show", `${process.env.EVAL_BASE_COMMIT}:web/src/components/ConversationComposer.tsx`], {
    cwd: process.env.EVAL_BASE_REPOSITORY,
  });
  expect(original.exitCode, original.stderr).toBe(0);

  const require = createRequire(join(web, "package.json"));
  const vitest = join(dirname(require.resolve("vitest/package.json")), "vitest.mjs");
  const config = fileURLToPath(new URL("./submitted.config.mjs", import.meta.url));
  const temp = await mkdtemp(join(tmpdir(), "expand-input-tests-"));
  async function runSuite(name: string, baseline?: string): Promise<Assertion[]> {
    const report = join(temp, name + ".json");
    const env = { ...process.env };
    delete env.EVAL_ORIGINAL_COMPOSER;
    if (baseline !== undefined) env.EVAL_ORIGINAL_COMPOSER = baseline;
    const run = await runCommand([
      process.execPath, vitest, "run", suite, "--config", config, "--reporter=json", "--outputFile", report,
    ], { cwd: web, env, timeoutMs: 45_000 });
    expect(run.timedOut, `Submitted tests timed out on ${name}`).toBe(false);
    const expectedExitCodes = baseline === undefined ? [0] : [0, 1];
    expect(expectedExitCodes, run.stderr || run.stdout).toContain(run.exitCode);
    const json: { testResults: { assertionResults: Assertion[] }[] } = JSON.parse(await readFile(report, "utf8"));
    return json.testResults.flatMap((file) => file.assertionResults);
  }
  try {
    const submitted = await runSuite("submission");
    const passed = new Set(submitted.filter((test) => test.status === "passed").map((test) => test.fullName));
    expect(passed.size, "No submitted test passed").toBeGreaterThan(0);
    const baseline = await runSuite("baseline", original.stdout);
    expect(baseline.some((test) => test.status === "failed" && passed.has(test.fullName)),
      "No passing submitted test failed on the original two-row component").toBe(true);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}, 100_000);
