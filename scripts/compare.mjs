import { lstat, mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { harnesses } from "../src/comparison.mjs";
import { summaryRow, summarizeRows } from "../src/comparison-metrics.mjs";
import { runCommand } from "../src/exec.mjs";
import { writeJsonFile } from "../src/files.mjs";
import { evalPath } from "../src/paths.mjs";
import { createAttempt, executeAttempt } from "../src/provider.mjs";
import { smokeModel } from "../test/compare-smoke.mjs";

const { values } = parseArgs({ options: {
  smoke: { type: "boolean" }, live: { type: "boolean" }, rounds: { type: "string" },
} });
const rounds = Number(values.rounds ?? (values.smoke ? 1 : 3));
if (Boolean(values.smoke) === Boolean(values.live) || !Number.isSafeInteger(rounds) || rounds < 1) {
  throw new Error("Usage: npm run compare -- (--smoke | --live) [--rounds N]");
}

await mkdir(evalPath("results"), { recursive: true });
const mode = values.smoke ? "smoke" : "live";
const resultsRoot = await mkdtemp(evalPath("results", `conversation-fork-web-${mode}-`));
console.log(resultsRoot);
const versions = {};
for (const name of ["opencode", "pi"]) {
  const version = await runCommand([name, "--version"], { timeoutMs: 15000 });
  if (version.exitCode !== 0) throw new Error(`Cannot run ${name} --version`);
  versions[name] = version.stdout.trim();
}

const controller = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => controller.abort());
const rows = [];
for (let i = 0; i < rounds; i++) {
  const offset = i % harnesses.length;
  for (const harness of [...harnesses.slice(offset), ...harnesses.slice(0, offset)]) {
    controller.signal.throwIfAborted();
    const attempt = await createAttempt({ caseId: "conversation-fork-web", profileName: "baseline", resultsRoot });
    console.log(`Round ${i + 1}, ${harness}, ${attempt.attemptId}`);
    let smoke;
    if (values.smoke) {
      smoke = await smokeModel(attempt, harness);
      // 同一固定提交从本机 Westie 读取，离线校准无需访问 GitHub。
      attempt.caseDefinition.repository.url = attempt.localConfig.harnessCheckout;
      attempt.caseDefinition.timeoutSeconds = 60;
    }
    const { persistence: { result } } = await executeAttempt({
      ...attempt,
      comparison: { harness, version: versions[harness], fetchImpl: smoke?.fetchImpl },
      abortSignal: controller.signal,
    });
    // 仅清理由本次 npm ci 生成的依赖目录，保留代码、验收副本和证据。
    for (const dir of ["workspace", "acceptance-workspace"]) {
      const workspace = join(attempt.directory, dir);
      await rm(join(workspace, "node_modules"), { recursive: true, force: true });
      const web = join(workspace, "web");
      if ((await lstat(web).catch(() => null))?.isDirectory()) {
        await rm(join(web, "node_modules"), { recursive: true, force: true });
      }
    }
    rows.push(summaryRow(result, i + 1));
    await writeJsonFile(join(resultsRoot, "summary.json"), { mode, rows, summary: summarizeRows(rows) });
    console.table(rows);
    if (result.outcome === "error") throw new Error(result.reason ?? "Evaluation error");
    smoke?.verify(result);
  }
}
