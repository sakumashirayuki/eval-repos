/**
 * 跨会话记忆题目的判分入口：把会话证据与题目的检查项声明交给判分函数，
 * 生成与本地判分相同形状的检查项结果，再由 summarizeOutcome 归纳整题结果。
 */
import { join } from "node:path";
import { existsSync, readFileSync } from "node:fs";

import { writeJsonFile } from "./files.mjs";
import { MEMORY_EVALUATORS, summarizeCostComponents, summarizeMemoryOutcome } from "./memory-evaluators.mjs";

const TEST_FILE_LIST = "memory (multi-session)";

/** 会话级 setup 产出的预置快照文件名：会话 id → 文件名。 */
const FIXTURE_FILES = {
  "e-truncated": "memory-fixture.json",
};

/** 会话没有正常执行完的状态：不是模型行为，按执行链路异常归类。 */
export const BROKEN_SESSION_STATUSES = new Set(["error", "timeout", "not_terminal", "run_not_started", "aborted", "setup_failed"]);

/**
 * 返回 { checks, components, outcome, notes }：
 * - checks：题目声明的检查项（配置里的 testFiles/FAIL_TO_PASS/PASS_TO_PASS 同步）
 * - components：成本对照等组件项，只展示分数，不参与整题判定
 * - notes：便于人读的成本对照行
 */
export async function gradeMemoryAttempt({
  caseDefinition,
  sessions,
  attemptDirectory,
  artifactsDirectory = join(attemptDirectory, "artifacts"),
  evaluators = MEMORY_EVALUATORS,
}) {
  const memory = {
    checks: [],
    components: { overrides: [] },
    ...caseDefinition.memory,
  };
  // 会话级 setup 写下的预置快照（例如超限索引题）：作为判分基准，证明原文未被改写。
  // 查找顺序：题目声明的会话 setup（`<会话 id>-setup.json` → fixture 快照）→ 历史固定文件名。
  const fixtures = {};
  for (const session of memory.sessions ?? []) {
    const setupPath = join(artifactsDirectory, `${session.id}-setup.json`);
    if (!existsSync(setupPath)) continue;
    const setup = JSON.parse(readFileSync(setupPath, "utf8"));
    const fixturePath = setup.fixturePath === undefined
      ? join(artifactsDirectory, FIXTURE_FILES[session.id] ?? "")
      : join(artifactsDirectory, setup.fixturePath);
    if (fixturePath !== "" && existsSync(fixturePath)) {
      fixtures[session.id] = JSON.parse(readFileSync(fixturePath, "utf8"));
    }
  }
  const checks = [];
  // 带 cost 标记的检查项只进入成本对照，不单独判定整题。
  for (const check of memory.checks.filter((entry) => entry.cost === undefined)) {
    const evaluator = Object.prototype.hasOwnProperty.call(evaluators, check.evaluator)
      ? evaluators[check.evaluator]
      : undefined;
    if (evaluator === undefined) {
      checks.push({
        id: check.id,
        status: "error",
        score: null,
        reason: `未知判分函数：${check.evaluator}`,
        details: {},
        evidence: [],
      });
      continue;
    }
    let result;
    try {
      result = evaluator({
        // 已失败的会话（没有 runStatus）按“未完成”处理，判分函数据此给出失败而不是抛异常。
        sessions: sessions.map((session) => ({
          ...session,
          status: session.status ?? "not_started",
          runStatus: session.runStatus ?? session.status ?? "not_started",
          memoryToolCalls: session.memoryToolCalls ?? [],
          memorySnapshot: session.memorySnapshot ?? { files: [] },
          toolCalls: session.toolCalls ?? [],
          toolResults: session.toolResults ?? [],
          producedFiles: session.producedFiles ?? [],
        })),
        check: {
          ...check,
          ...(fixtures[check.session]?.index === undefined || check.evaluator !== "truncated-visible"
            ? {}
            : {
                plantedIndex: {
                  ...fixtures[check.session].index,
                  targetLine: fixtures[check.session].target?.line,
                },
              }),
        },
        caseDefinition,
        fixtures,
      });
    } catch (error) {
      result = {
        id: check.id,
        status: "error",
        score: null,
        reason: `判分程序异常：${error instanceof Error ? error.message : String(error)}`,
        details: { evaluator: check.evaluator, code: error?.code ?? null },
        evidence: [],
      };
    }
    checks.push({
      ...result,
      // 与本地判分保持同一外壳：testFiles / FAIL_TO_PASS / PASS_TO_PASS 由题目声明。
      testFiles: check.testFiles ?? [],
      FAIL_TO_PASS: check.FAIL_TO_PASS ?? [],
      PASS_TO_PASS: check.PASS_TO_PASS ?? [],
      declaredVia: TEST_FILE_LIST,
    });
  }

  const cost = summarizeCostComponents({
    sessions,
    components: memory.components.overrides,
    checks: memory.checks,
  });
  // 组件项（成本对照）只展示分数：不计入整题判定，但带上 components 标记供映射区分。
  // 执行链路异常（服务端拒绝建会话、Run 没拿到终态）与记忆行为无关：任何此类会话
  // 都让整题记为 error，而不是把“环境/接口问题”判成模型能力失败。
  const brokenSessions = sessions.filter((session) => BROKEN_SESSION_STATUSES.has(session.status));
  for (const session of brokenSessions) {
    checks.push({
      id: `execution-${session.id}`,
      status: "error",
      score: null,
      reason: `会话 ${session.id} 没有正常开始或结束（${session.status}）：${session.reason ?? ""}${
        session.debug === undefined ? "" : ` [${JSON.stringify(session.debug)}]`
      }`,
      details: { session: session.id, status: session.status, debug: session.debug ?? null },
      evidence: [{ path: session.artifacts?.events ?? null }],
      testFiles: [],
      FAIL_TO_PASS: [],
      PASS_TO_PASS: [],
    });
  }
  // 记忆能力类检查项在会话没有正常执行完时统一记为 skipped（不是模型行为失败）：
  // 执行链路异常已经单独记为 error，同一会话不再重复扣分。
  const broken = new Set(brokenSessions.map((session) => session.id));
  // 精简后的检查项只保留声明字段，依赖的会话 id 在这里再读一次原始声明。
  const declared = new Map(memory.checks.map((entry) => [entry.id, entry]));
  for (const check of checks) {
    if (check.status === "error") continue;
    const source = declared.get(check.id) ?? {};
    const involved = [
      source.session,
      source.writeSession,
      source.updateSession,
      source.forgetSession,
      source.historySession,
      source.sourceSession,
      source.summarySession,
    ].filter((id) => typeof id === "string");
    if (involved.some((id) => broken.has(id))) {
      check.status = "skipped";
      check.score = null;
      check.reason = `依赖的会话 ${involved.filter((id) => broken.has(id)).join(", ")} 没有正常执行完，未判分`;
    }
  }
  const outcome = summarizeMemoryOutcome(checks.filter((check) => check.cost === undefined));
  const componentChecks = cost.components.map((component) => ({
    ...component,
    components: true,
    testFiles: [],
    FAIL_TO_PASS: [],
    PASS_TO_PASS: [],
    declaredVia: "components",
  }));
  await writeJsonFile(join(artifactsDirectory, "memory-sessions.json"), sessions);
  await writeJsonFile(join(artifactsDirectory, "memory-checks.json"), { checks, cost });
  return {
    checks,
    componentChecks,
    components: cost.components,
    notes: cost.notes,
    outcome,
  };
}

export { summarizeMemoryOutcome };
