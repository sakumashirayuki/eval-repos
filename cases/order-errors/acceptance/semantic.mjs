/** 验证同义错误码一致、异义错误码不同，以及错误码与 HTTP 状态的映射。 */
export function validateSemanticResponses(responses) {
  const semanticCodes = new Map();
  const errors = validateCodeStatuses(responses);
  for (const response of responses) {
    const previousCode = semanticCodes.get(response.semantic);
    if (previousCode !== undefined && previousCode !== response.code) {
      errors.push(`同一语义返回了不同 code: ${response.semantic}`);
    }
    semanticCodes.set(response.semantic, response.code);
  }
  for (const [leftIndex, left] of responses.entries()) {
    for (const right of responses.slice(leftIndex + 1)) {
      if (left.semantic !== right.semantic && left.code === right.code) {
        errors.push(`不同语义复用了 code: ${left.semantic}/${right.semantic}`);
      }
    }
  }
  return errors;
}

export function validateCodeStatuses(responses) {
  const codeStatuses = new Map();
  const errors = [];
  for (const response of responses) {
    const previousStatus = codeStatuses.get(response.code);
    if (previousStatus !== undefined && previousStatus !== response.status) {
      errors.push(`同一 code 对应了不同 status: ${response.code}`);
    }
    codeStatuses.set(response.code, response.status);
  }
  return errors;
}
