/**
 * 已保存的 evidence.json（证据摘要）到 Promptfoo 评分结果的映射。
 * 这里只读摘要，不再执行任务或测试。
 *
 * 返回：
 * - pass：整题是否通过（outcome === "passed"）；
 * - score：1 或 0；
 * - componentResults：每个有效检查项的 pass/score/reason；
 * - namedScores：各项分数，供 Promptfoo 展示部分完成。
 */
export default function assertEvaluation(output, context) {
  // Promptfoo 以 (output, context) 调用断言文件；也兼容直接传 context 的调用方式。
  const callContext = context ?? output;
  const metadata = readMetadata(callContext);
  if (metadata?.evaluationError !== undefined) {
    return {
      pass: false,
      score: 0,
      reason: `执行异常：${metadata.evaluationError}`,
    };
  }
  const evaluation = metadata?.evaluation;
  if (evaluation === undefined || evaluation === null) {
    return { pass: false, score: 0, reason: "结果摘要缺失，无法判定" };
  }

  const checks = Array.isArray(evaluation.checks) ? evaluation.checks : [];
  const componentResults = [];
  const namedScores = {};
  const nullScores = [];
  for (const check of checks) {
    if (typeof check.score === "number") {
      componentResults.push({
        pass: check.status === "passed",
        score: check.score,
        reason: `${check.id}: ${check.reason ?? ""}`.trim(),
      });
      namedScores[check.id] = check.score;
    } else {
      nullScores.push({ id: check.id, status: check.status, reason: check.reason ?? null });
    }
  }

  const passed = evaluation.outcome === "passed";
  const reasonParts = [`outcome=${evaluation.outcome}`];
  if (evaluation.reason !== undefined) reasonParts.push(evaluation.reason);
  const failedChecks = checks.filter((check) => check.status !== "passed").map((check) => check.id);
  if (failedChecks.length > 0) reasonParts.push(`未通过检查项：${failedChecks.join(", ")}`);

  // 组件项（跨会话记忆的成本对照）只展示分数。
  const components = [];
  for (const component of Array.isArray(evaluation.components) ? evaluation.components : []) {
    components.push({
      id: component.id,
      status: component.status,
      score: typeof component.score === "number" ? component.score : null,
      reason: component.reason ?? null,
      details: component.details ?? {},
    });
    if (typeof component.score === "number") namedScores[component.id] = component.score;
  }
  if (Array.isArray(evaluation.costNotes) && evaluation.costNotes.length > 0) {
    reasonParts.push(`成本对照：${evaluation.costNotes.join("；")}`);
  }
  if (Array.isArray(evaluation.warnings) && evaluation.warnings.length > 0) {
    reasonParts.push(`提示：${evaluation.warnings.join("；")}`);
  }

  return {
    pass: passed,
    score: passed ? 1 : 0,
    reason: reasonParts.join("；"),
    componentResults: [
      ...componentResults,
      ...components.map((component) => ({
        pass: component.status === "passed",
        score: component.score,
        reason: `${component.id}（组件项，不计入整题）：${component.reason ?? ""}`.trim(),
      })),
    ],
    namedScores,
    metadata: {
      ...(nullScores.length === 0 ? {} : { unscoredChecks: nullScores }),
      metrics: evaluation.metrics ?? null,
      evidence: checks.flatMap((check) =>
        (check.evidence ?? []).map((item) => ({ check: check.id, ...item }))
      ),
    },
  };
}

/**
 * Promptfoo 把响应 metadata 放在 context.response.metadata；
 * 部分调用方式直接传 metadata。两者都读，优先 response 上的。
 */
function readMetadata(context) {
  const nested = context?.response?.metadata;
  if (nested !== undefined) return nested;
  return context?.metadata;
}
