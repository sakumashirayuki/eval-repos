/**
 * 结果摘要（evidence.json / metadata.evaluation）与内部明细分开保存。
 * 各场景 runner 返回的 result 都经此函数收敛成统一外壳，供 assertion.mjs 映射成评分。
 */
export function toEvaluation(result) {
  const outcome = result.outcome ?? "error";
  const checks = result.checks.map((check) => ({
    id: check.id,
    status: check.status,
    score: typeof check.score === "number" ? check.score : null,
    reason: check.reason ?? null,
    details: check.details ?? {},
    evidence: check.evidence ?? [],
  }));
  return {
    caseId: result.caseId,
    attempt: result.attempt,
    outcome,
    status: result.status,
    conversationId: result.conversationId,
    runId: result.runId,
    reason: result.reason,
    errors: result.errors,
    checks,
    metrics: result.metrics,
    fingerprint: result.fingerprint,
    artifacts: result.artifacts,
  };
}
