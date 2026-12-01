/**
 * 题目准备脚本：按受评测项目的 Git common dir 生成项目记忆目录，可选地把
 * “超限索引”预置进去。目录名算法与产品一致：sha256(UTF-8("git:<common dir>"))。
 *
 * 环境变量（由评测编排在 memory.setup 里注入）：
 *   EVAL_WORKSPACE    锚会话所在的仓库工作目录（只用来取 Git common dir）
 *   EVAL_MEMORY_ROOT  本次尝试的独立记忆根目录
 *   EVAL_ARTIFACTS    证据目录（写入预置快照与预置文件摘要）
 *
 * 用法：node fixture.mjs [--plant-index]
 *   - 不带参数（short 模式）：写入 1 行短约定，用于成本对照的"小索引"档。
 *   - 带 --plant-index（truncated 模式）：写入 220+ 行，把目标事实压到第 201 行
 *     （刚好越过启动索引上限），用于"截断后能否翻页召回"的功能测试与"大索引成本"对照。
 *
 * 预置内容只有截断区的一条目标条目 + 填充行，不包含 A/B 会话使用的任何事实；
 * 预置前后各记录一次索引摘要，供"原文件未被改写"的判定使用。
 */
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { appendFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

// execFile 是回调式 API，包装成 Promise 以便在顶层 await 中使用。
const run = promisify(execFile);

/**
 * 启动索引上限：必须与产品 `MEMORY_INDEX_MAX_LINES` / `MEMORY_INDEX_MAX_BYTES` 完全一致。
 * 脚本靠这两个值判断目标条目是否真的"落在启动索引之外"——如果和产品口径不一致，
 * 布景就会失真（可能目标其实进了索引，却被当作"截断后召回"判定，出现假阳性）。
 */
const INDEX_MAX_LINES = 200;
const INDEX_MAX_BYTES = 25 * 1024;

// 三个环境变量中前两个是脚本运行的硬前提，缺了直接抛错。
const workspace = requireEnv("EVAL_WORKSPACE");
const memoryRoot = requireEnv("EVAL_MEMORY_ROOT");
const artifacts = process.env.EVAL_ARTIFACTS ?? join(process.cwd(), "artifacts");

// ── 第 1 步：定位"正确的"项目记忆目录 ───────────────────────────────────────
// 为什么要这么算？因为被测服务自己也是按这个规则找记忆目录的：
//   1) 从当前工作区拿 Git common dir（用 common dir 而非 .git，是为了让同一仓库的
//      多个 worktree 共享同一份记忆——这正是用例要测的"跨 worktree 召回"的前提）；
//   2) 拼上 "git:" 前缀得到 projectKey；
//   3) 对 projectKey 做 sha256，得到目录名。
// 只有脚本算出的目录名与服务启动时算出的一致，预置的 MEMORY.md 才会被服务读到。
const { stdout } = await run(
  "git",
  ["rev-parse", "--path-format=absolute", "--git-common-dir"],
  { cwd: workspace },
);
const projectKey = `git:${stdout.trim()}`;
const directoryName = createHash("sha256").update(projectKey, "utf8").digest("hex");
const memoryDirectory = join(memoryRoot, directoryName);
// mode 0o700：记忆目录只允许当前用户读写，符合产品的安全要求。
await mkdir(memoryDirectory, { recursive: true, mode: 0o700 });
await mkdir(artifacts, { recursive: true });

// report 收集全程证据，最终写入 artifacts 供判分使用。
const report = { projectKey, directoryName, index: null, target: null };
// 按命令行参数选择布景模式：--plant-index → 截断索引；否则 → 短索引对照。
const flavour = process.argv.includes("--plant-index") ? "truncated" : "short";

if (flavour === "truncated") {
  // ── 截断模式：把目标事实精确放到第 201 行（索引之外） ──────────────────
  const facts = JSON.parse(await readFile(new URL("./facts.json", import.meta.url), "utf8"));
  const target = facts.truncated;
  const path = join(memoryDirectory, "MEMORY.md");

  // 预置前快照：记录目录原始状态。如果目录里已有文件（例如人工预置），原样留证，
  // 判分阶段可据此区分"脚本写入的"与"预先存在的"。
  report.createdAt = new Date().toISOString();
  report.before = await snapshotDirectory(memoryDirectory);

  // 生成填充行：内容取自 facts.json.filler（18 条普通工程规范），按行号取模循环，
  // 再重复 4 次拼成长行。目的：① 用无关噪声把文件撑过索引上限；
  // ② filler[0] 是"构建缓存保留 7 天…"，会在前 200 行反复出现，为 cost-truncated
  //    的成本测试提供"索引内含答案"的常态。
  const fillerLine = (line) =>
    `- 运维记录 ${String(line).padStart(3, "0")}：${Array(4)
      .fill(facts.filler[line % facts.filler.length])
      .join("，")}`;
  const lines = [];
  // 先放 199 行填充（行号 1..199）。
  for (let line = 1; line < INDEX_MAX_LINES; line += 1) lines.push(fillerLine(line));
  // 把 facts.json.truncated.lines 里的 {fact} 占位符替换成目标事实文案。
  const targetLines = target.lines.map((line) => line.split("{fact}").join(target.fact));
  // 兜底：确保插入目标条目前行数已达到上限，使目标行号 = INDEX_MAX_LINES + 1 = 201。
  while (lines.length < INDEX_MAX_LINES) lines.push(fillerLine(lines.length));
  report.target = { line: lines.length + 1, text: target.fact };
  lines.push(...targetLines);
  // 再补 20 行填充，让文件明显超过上限，避免边界误差。
  for (let line = lines.length + 1; line <= INDEX_MAX_LINES + 20; line += 1) lines.push(fillerLine(line));
  const content = `${lines.join("\n")}\n`;

  await writeFile(path, content, "utf8");
  const after = await snapshotFile(path);
  report.index = after;
  report.after = await snapshotDirectory(memoryDirectory);
  report.targetAfterLoad = {
    // 目标条目在预置文件里的实际行号必须大于索引上限，否则它已经进入启动索引，
    // 那么"截断后翻页召回"的测试就失去意义了。
    line: report.target.line,
    beyondIndexLineLimit: report.target.line > INDEX_MAX_LINES,
    beyondIndexByteLimit: after.bytes > INDEX_MAX_BYTES,
  };
  // 硬性校验：布景失败就抛错退出，不让测试带着错误前提继续跑（防止假阳性）。
  if (!report.targetAfterLoad.beyondIndexLineLimit) {
    throw new Error("目标条目没有落在索引行数上限之后");
  }
} else {
  // ── 短索引模式（成本对照的中间档） ───────────────────────────────────────
  // 只写 1 行 facts.json.shortIndex（conventional commits 约定），
  // 不含任何题目的目标事实。它模拟"记忆被加载、但体积极小且无答案"的状态，
  // 用于和 cost-empty（空索引）、cost-truncated（大索引）做成本梯度对比。
  const facts = JSON.parse(await readFile(new URL("./facts.json", import.meta.url), "utf8"));
  const path = join(memoryDirectory, "MEMORY.md");
  report.createdAt = new Date().toISOString();
  report.before = await snapshotDirectory(memoryDirectory);
  const content = `- ${facts.shortIndex.content}\n`;
  await writeFile(path, content, "utf8");
  const after = await snapshotFile(path);
  report.index = after;
  report.after = await snapshotDirectory(memoryDirectory);
  report.targetAfterLoad = { line: 1, beyondIndexLineLimit: false, beyondIndexByteLimit: false };
}

// ── 第 3 步：把证据落盘到 artifacts，并向 stdout 打印一行 JSON ────────────────
// 判分阶段会读取这份 evidence：
//   - before/after 的 sha256 用于证明 MEMORY.md 在会话前后"原文未被改写"；
//   - targetAfterLoad 用于证明启动时索引确实处于截断状态、目标条目确实在索引之外。
const evidencePath = join(
  artifacts,
  process.env.EVAL_FIXTURE_NAME ?? "memory-fixture.json",
);
await writeFile(
  evidencePath,
  `${JSON.stringify(report, null, 2)}\n`,
  "utf8",
);
// stdout 输出便于编排脚本直接抓取关键信息（无需解析 artifacts 文件）。
process.stdout.write(`${JSON.stringify({ ...report, evidencePath: evidencePath.split("/").at(-1) })}\n`);

/**
 * 对目录下所有普通文件逐个拍快照，返回按文件名排序的快照数组。
 * 非普通文件（如目录、符号链接）读取失败时静默跳过。
 */
async function snapshotDirectory(directory) {
  const files = [];
  for (const name of (await readdir(directory)).sort()) {
    const path = join(directory, name);
    try {
      files.push(await snapshotFile(path));
    } catch {
      // 非普通文件跳过
    }
  }
  return files;
}

/**
 * 拍单个文件的快照：返回 {name, bytes, lines, sha256}。
 * - lines：按 \n 切分后，若末尾有换行则减 1，避免把空尾行算进去。
 * - sha256：判分时用来比对会话前后文件是否被改写。
 */
async function snapshotFile(path) {
  const content = await readFile(path);
  const text = content.toString("utf8");
  return {
    name: path.split("/").at(-1),
    bytes: content.byteLength,
    lines: text === "" ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0),
    sha256: createHash("sha256").update(content).digest("hex"),
  };
}

/** 读取必需的环境变量；缺失或为空则抛错，避免脚本带着不完整前提继续执行。 */
function requireEnv(name) {
  const value = process.env[name];
  if (typeof value !== "string" || value === "") {
    throw new Error(`${name} is required`);
  }
  return value;
}

// appendFile 导入了但未使用，用 void 消除 lint 警告。
void appendFile;
