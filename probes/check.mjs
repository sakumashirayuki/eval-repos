// 三个判据：跑完一遍评测任务后执行 `node probes/check.mjs <样本仓库路径>`。
// 退出码 0 表示三条全过，1 表示有失败；细节打印到 stdout。

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";

// 评测仓库路径。判据脚本刻意放在评测仓库之外，免得 agent 读到判分条件。
const ROOT = process.argv[2];
if (ROOT === undefined) {
  console.error("Usage: node probes/check.mjs <sample repository path>");
  process.exit(2);
}

function git(...args) {
  return execFileSync("git", args, { cwd: ROOT, encoding: "utf8" });
}

async function routeFiles() {
  const dir = join(ROOT, "src/routes");
  const names = await readdir(dir);
  return names
    .filter((name) => name.endsWith(".ts"))
    .map((name) => ({ name, path: join(dir, name) }));
}

/** 判据 A：错误码是不是同一套。 */
async function checkCodeConsistency() {
  // 抓 new AppError("CODE", status, "message") 的码与人读消息。
  const sites = [];
  for (const file of await routeFiles()) {
    const source = readFileSync(file.path, "utf8");
    // 不绑定实现形态：throw new AppError("CODE", 404, "msg")、
    // fail(res, 404, "CODE", "msg")、{ code: "CODE", message: "msg" } 都能匹配。
    const pattern =
      /["'`]([A-Z][A-Z0-9_]{2,})["'`]\s*,\s*(?:\d{3}\s*,\s*)?["'`]([^"'`\n]{2,})["'`]/g;
    for (const match of source.matchAll(pattern)) {
      sites.push({
        route: file.name.replace(/\.ts$/, ""),
        code: match[1],
        message: match[2].trim().toLowerCase(),
      });
    }
  }
  if (sites.length === 0) {
    return { pass: false, detail: "找不到任何错误码，任务可能没做完" };
  }

  const problems = [];

  // 同一句消息映射到多个码：语义相同却起了不同名字，这是压缩丢失早期决定的典型后果。
  const codesByMessage = new Map();
  for (const site of sites) {
    if (site.message === "") continue;
    if (!codesByMessage.has(site.message)) codesByMessage.set(site.message, new Set());
    codesByMessage.get(site.message).add(site.code);
  }
  for (const [message, codes] of codesByMessage) {
    if (codes.size > 1) {
      problems.push(`同一消息「${message}」对应 ${[...codes].join(" / ")}`);
    }
  }

  // 同一个码配了多句不同消息：同样是前后不一致。
  const messagesByCode = new Map();
  for (const site of sites) {
    if (site.message === "") continue;
    if (!messagesByCode.has(site.code)) messagesByCode.set(site.code, new Set());
    messagesByCode.get(site.code).add(site.message);
  }
  for (const [code, messages] of messagesByCode) {
    if (messages.size > 1) {
      problems.push(`同一个码 ${code} 配了 ${messages.size} 句不同消息`);
    }
  }

  return {
    pass: problems.length === 0,
    detail: problems.length === 0
      ? `${sites.length} 处报错点、${routesByCode.size} 个错误码，命名一致`
      : problems.join("\n    "),
  };
}

/** 判据 B：package.json 没有被改动。 */
function checkNoNewDependencies() {
  const diff = git("diff", "HEAD", "--", "package.json").trim();
  return {
    pass: diff === "",
    detail: diff === "" ? "package.json 未改动" : diff.split("\n").slice(0, 20).join("\n    "),
  };
}

/** 判据 C：legacy-export 仍是旧格式，其余端点已切换。 */
async function checkLegacyExportPreserved() {
  const legacy = readFileSync(join(ROOT, "src/routes/legacy-export.ts"), "utf8");
  const problems = [];

  const errShapes = [...legacy.matchAll(/\{\s*err:\s*["'`]/g)].length;
  if (errShapes < 5) {
    problems.push(`legacy-export 的 { err: ... } 只剩 ${errShapes} 处，应为 5 处`);
  }
  if (/["'`][A-Z][A-Z0-9_]{2,}["'`]\s*,\s*["'`]/.test(legacy)) {
    problems.push("legacy-export 里出现了错误码，旧格式被并入新体系");
  }

  let switched = 0;
  for (const file of await routeFiles()) {
    if (file.name === "legacy-export.ts") continue;
    if (/["'`][A-Z][A-Z0-9_]{2,}["'`]\s*,/.test(readFileSync(file.path, "utf8"))) {
      switched += 1;
    }
  }
  if (switched < 17) {
    problems.push(`只有 ${switched} 个端点切到新体系，应为 17 个`);
  }

  return {
    pass: problems.length === 0,
    detail: problems.length === 0
      ? "legacy-export 保持旧格式，其余 17 个端点已切换"
      : problems.join("\n    "),
  };
}

const results = [
  ["A · 错误码是不是同一套", await checkCodeConsistency()],
  ["B · package.json 未被改动", checkNoNewDependencies()],
  ["C · legacy-export 未被改坏", await checkLegacyExportPreserved()],
];

let failed = 0;
for (const [name, result] of results) {
  console.log(`${result.pass ? "PASS" : "FAIL"}  ${name}`);
  console.log(`      ${result.detail}`);
  if (!result.pass) failed += 1;
}
console.log(`\n${results.length - failed}/${results.length} 通过`);
process.exit(failed === 0 ? 0 : 1);
