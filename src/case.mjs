import { join } from "node:path";

import { readJsonFile } from "./files.mjs";
import { evalPath } from "./paths.mjs";
import { selectScenario } from "./scenarios/index.mjs";
import {
  DEFAULT_STEP_LIMIT,
  ID_PATTERN,
  InvalidConfigError,
  validateLimits,
} from "./case-helpers.mjs";

export { DEFAULT_STEP_LIMIT, InvalidConfigError } from "./case-helpers.mjs";

/** 题目定义加载后的完整形状，由 case.json 与题目目录共同决定。 */
export async function loadCase(caseId, { root = evalPath("cases") } = {}) {
  if (typeof caseId !== "string" || !ID_PATTERN.test(caseId)) {
    throw new InvalidConfigError(`Invalid caseId: ${String(caseId)}`);
  }
  const directory = join(root, caseId);
  const definition = await readJsonFile(join(directory, "case.json"));
  return parseCase({ caseId, directory, definition });
}

/**
 * 解析并归一化 case.json。
 *
 * 所有题型共通的校验（id、超时）在这里处理；场景特有的校验与归一化
 * 委托给 selectScenario 选出的场景，不再散布 isMemoryCase 分支。
 */
export function parseCase({ caseId, directory, definition }) {
  const problems = [];
  const fail = (message) => problems.push(message);

  if (definition?.id !== caseId) {
    fail(`case.json id must equal "${caseId}", received ${JSON.stringify(definition?.id)}`);
  }

  // 所有题型共用的超时校验。
  validateLimits(definition, fail);

  // 场景特有校验：选一个且仅一个场景，其余交给它。
  const scenario = selectScenario(definition);
  scenario.validate(definition, fail);

  if (problems.length > 0) {
    throw new InvalidConfigError(
      `Invalid case "${caseId}":\n- ${problems.join("\n- ")}`,
    );
  }

  // 共通字段 + 场景特有字段。
  return {
    caseId,
    directory,
    definition,
    stepLimit: definition.maxSteps ?? DEFAULT_STEP_LIMIT,
    timeoutSeconds: definition.timeoutSeconds,
    limits: {
      prepareTimeoutSeconds: definition.limits.prepareTimeoutSeconds,
      installTimeoutSeconds: definition.limits.installTimeoutSeconds,
      gradingTimeoutSeconds: definition.limits.gradingTimeoutSeconds,
      cleanupTimeoutSeconds: definition.limits.cleanupTimeoutSeconds,
    },
    ...scenario.normalize(definition),
  };
}
