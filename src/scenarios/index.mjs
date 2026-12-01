/**
 * 评测场景注册表。
 *
 * 每个场景同时声明：
 * - matches(definition)：判断题目是否属于该场景；
 * - validate(definition, fail)：该场景特有的 schema 校验；
 * - normalize(definition)：该场景特有的归一化，返回 case-specific 字段；
 * - buildManifest(ctx)：生成 attempt.json 清单；
 * - run(ctx)：执行一次尝试，返回 { evaluation, result }。
 *
 * case.mjs 用 selectScenario 选校验/归一化，provider.mjs 用 selectScenario 选执行。
 * 新增场景 = 新建一个场景模块并在此数组注册，两处都无需改动。
 * 顺序即匹配优先级：更特化的场景放在前面（memory 先于兜底的 standard）。
 */
import { memoryScenario } from "./memory.mjs";
import { standardScenario } from "./standard.mjs";

export const SCENARIOS = [memoryScenario, standardScenario];

/** 选出唯一匹配的场景；无匹配或多个匹配都是配置错误，直接抛出。 */
export function selectScenario(definition) {
  const matched = SCENARIOS.filter((scenario) => scenario.matches(definition));
  if (matched.length === 0) {
    throw new Error(`没有匹配的评测场景：${JSON.stringify(definition?.id ?? definition)}`);
  }
  if (matched.length > 1) {
    throw new Error(
      `多个场景同时匹配：${matched.map((scenario) => scenario.id).join(", ")}`,
    );
  }
  return matched[0];
}

export { memoryScenario, standardScenario };
export { runSessionPostprocessors, toMemoryEvaluation } from "./memory.mjs";
