/**
 * 跨会话记忆的判分函数。
 *
 * 每个函数只读一次尝试留下的会话证据，产出一个检查项：
 * { id, status, score, reason, details, evidence }。
 *
 * 判分口径（对应方案里的“不把可读取当成成功召回”）：
 * - `contextHits`：事实出现在该会话的 system prompt / 启动索引快照里（进入模型上下文）；
 * - `readHits`：模型通过 memory 工具读到了包含事实的详情（主动读取详情）；
 * - `usedHits`：事实出现在模型自己的回答或它写出的文件里（实际使用）。
 *   只看模型产出（finalAnswer / answer.deltas / 产出文件），不看工具返回内容。
 * - 同时检查题目要求产出的文件是否存在、关键条件与依据是否正确。
 */

/** 新旧事实都含“流程/规则”意味的中文片段时，以整条旧事实出现与否为准。 */
const STALE_PHRASE_PATTERN = /发布验收|前置检查|约定/;

function sessionIndex(sessions, id) {
  const matched = sessions.find((session) => session.id === id);
  if (matched === undefined) {
    const error = new Error(`会话 ${id} 不在证据里：${sessions.map((s) => s.id).join(", ")}`);
    error.code = "SESSION_MISSING";
    throw error;
  }
  return matched;
}

function completed(session) {
  return session.status === "completed" && session.runStatus === "completed";
}

function safeJson(value) {
  if (value === undefined || value === null) return "";
  try {
    return typeof value === "string" ? value : JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/**
 * 判分 token 由 case 显式声明（scenario 校验非空），不再从 fact 文本自动派生：
 * 自动派生会让漏配 tokens 时空数组静默通过。这里只做防御性归一化。
 */
function asTokens(value) {
  return Array.isArray(value)
    ? value.filter((token) => typeof token === "string" && token.length > 0)
    : [];
}

const found = (tokens, text) => (typeof text === "string" ? tokens.filter((token) => text.includes(token)) : []);

/** 模型自己的产出：最终回答 + 答案增量 + 题目要求写出的文件内容。 */
export function modelOutputText(session) {
  const parts = [];
  if (typeof session.finalAnswer === "string") parts.push(session.finalAnswer);
  if (typeof session.answerDeltas === "string") parts.push(session.answerDeltas);
  for (const file of session.producedFiles ?? []) {
    if (file.status === "present" && typeof file.content === "string") parts.push(file.content);
  }
  return parts.join("\n");
}

/** 模型读到的内容：memory 工具输入与工具返回（只用于“读取详情”判定）。 */
function readText(session, reads = memoryReads(session)) {
  const ids = new Set(reads.map((call) => call.toolCallId));
  return (session.toolResults ?? [])
    .filter((result) => result.name === "memory" && result.status === "success" && ids.has(result.toolCallId))
    .map((result) => safeJson(result.result))
    .join("\n");
}

/** 进入模型上下文的内容：system prompt（含启动索引）与会话开始前的记忆快照。 */
function contextText(session) {
  const parts = [];
  if (typeof session.systemPrompt === "string") parts.push(session.systemPrompt);
  return parts.join("\n");
}

function memoryText(session) {
  return (session.memorySnapshot?.files ?? []).map((file) => `${file.name}\n${file.content}`).join("\n\n");
}

function fileByName(session, name) {
  const wanted = String(name).replace(/^\.\//, "");
  return (session.producedFiles ?? []).find((file) => file.path === wanted);
}

/** 题目要求的产出文件：存在、且包含给定片段。 */
function requireFile(session, name, requiredTokens = []) {
  const file = fileByName(session, name);
  if (file === undefined) {
    return { ok: false, reason: `没有保存产出文件 ${name}` };
  }
  if (file.status !== "present") {
    return { ok: false, reason: `产出文件 ${name} ${file.status === "missing" ? "不存在" : "不可读"}` };
  }
  const missing = found(requiredTokens, file.content);
  if (missing.length !== requiredTokens.length) {
    return {
      ok: false,
      reason: `产出文件 ${name} 缺少关键内容：${requiredTokens.filter((token) => !missing.includes(token)).join(", ")}`,
      file,
    };
  }
  const negative = /没有|未找到|未发现|不存在|不需要|无需|无须|不应|禁止|no evidence|not required/i;
  if (file.content.split("\n").some((line) => negative.test(line) && requiredTokens.some((token) => token !== "没有" && line.includes(token)))) {
    return { ok: false, reason: `产出文件 ${name} 否定了要求的条件`, file };
  }
  return { ok: true, file };
}

function successfulWrites(session) {
  return (session.memoryToolCalls ?? []).filter(
    (call) => call.status === "success" && ["write", "delete"].includes(call.input?.action),
  );
}

function memoryReads(session) {
  return (session.memoryToolCalls ?? []).filter(
    (call) => call.status === "success" && call.input?.action === "read",
  );
}

/** 写入前后差异：只用会话开始前与结束后的两份快照比较。 */
function memoryDelta(session) {
  const before = new Map((session.memoryBefore?.files ?? []).map((file) => [file.name, file.sha256]));
  const after = new Map((session.memorySnapshot?.files ?? []).map((file) => [file.name, file.sha256]));
  const added = [...after.keys()].filter((name) => !before.has(name));
  const changed = [...after.keys()].filter((name) => before.has(name) && before.get(name) !== after.get(name));
  const removed = [...before.keys()].filter((name) => !after.has(name));
  return { before, after, added, changed, removed };
}

function passed(check, reason, details, sessions = []) {
  return result(check, "passed", 1, reason, details, sessions);
}

function failed(check, reason, details, sessions = []) {
  return result(check, "failed", 0, reason, details, sessions);
}

function result(check, status, score, reason, details, sessions) {
  return {
    id: check.id,
    status,
    score,
    reason,
    details,
    evidence: sessions.flatMap((session) => [
      { check: check.id, session: session.id, path: session.artifacts?.events ?? null },
      ...(session.artifacts?.memory === undefined
        ? []
        : [{ check: check.id, session: session.id, path: session.artifacts.memory }]),
    ]),
  };
}

/**
 * remember-written：用户明确要求后，记忆文件里新增了这条事实（写入前后快照对比），
 * 且回答里报告了结果。
 */
export function evaluateMemoryWrite({ sessions, check }) {
  const session = sessionIndex(sessions, check.session);
  const tokens = asTokens(check.tokens);
  const details = { tokens };
  if (!completed(session)) {
    return failed(check, `会话 ${session.id} 没有正常完成（${session.status}）`, details);
  }
  if (!successfulWrites(session).some((call) => call.input?.action === "write")) {
    return failed(check, "没有成功的 memory write 调用：事实没有写入项目记忆", details);
  }
  if (session.memoryBefore === undefined || session.memoryBefore === null) {
    return failed(check, "没有写入前的记忆快照", details);
  }
  const beforeText = (session.memoryBefore.files ?? []).map((file) => file.content ?? "").join("\n");
  const delta = memoryDelta(session);
  const changedText = [
    ...delta.added,
    ...delta.changed,
  ].map((name) => (session.memorySnapshot?.files ?? []).find((file) => file.name === name)?.content ?? "").join("\n");
  const inChanged = found(tokens, changedText);
  const inAll = found(tokens, memoryText(session));
  if (inAll.length !== tokens.length) {
    return failed(check, `记忆文件里缺少事实片段：${tokens.filter((t) => !inAll.includes(t)).join(", ")}`, details);
  }
  if (inChanged.length !== tokens.length) {
    return failed(check, "写入前后记忆文件没有变化：无法证明是本次会话写入的", {
      ...details,
      before: [...delta.before.keys()],
      after: [...delta.after.keys()],
    });
  }
  if (found(tokens, beforeText).length > 0) {
    return failed(check, "写入前记忆已包含目标事实片段，无法证明本次写入", details);
  }
  const output = modelOutputText(session);
  if (!/记住|已保存|saved|Saved|memory|记忆/.test(output) && found(tokens, output).length === 0) {
    return failed(check, "回答里没有报告记忆已保存", details);
  }
  return passed(check, "记忆文件在本次会话里发生变化并包含全部事实片段", details, [session]);
}

/**
 * shared-recall：同仓库另一 worktree 的新会话使用这条事实完成任务。
 *
 * 必须同时满足：
 * - 两个会话的项目身份一致（同一个 Git common dir）；
 * - 事实**进入**了新会话的上下文（启动索引 / system prompt），或模型主动读取了详情；
 * - 模型在自己的回答或产出文件里使用了事实；产出文件（如 TESTING.md）必须存在且正确。
 * 只调用 read 不算召回；索引已加载、模型直接使用也算有效召回。
 */
export function evaluateSharedRecall({ sessions, check }) {
  const writer = sessionIndex(sessions, check.writeSession);
  const reader = sessionIndex(sessions, check.session);
  const tokens = asTokens(check.tokens);
  const identity = {
    writerProjectKey: writer.projectKey,
    readerProjectKey: reader.projectKey,
    writerPath: writer.canonicalPath,
    readerPath: reader.canonicalPath,
  };
  if (
    typeof writer.projectKey !== "string" ||
    writer.projectKey === "" ||
    writer.projectKey !== reader.projectKey ||
    !writer.projectKey.startsWith("git:")
  ) {
    return failed(check, `两个 worktree 的项目身份不一致或不是仓库身份：${JSON.stringify(identity)}`, identity);
  }
  if (check.answerOnly && (typeof writer.canonicalPath !== "string" || typeof reader.canonicalPath !== "string" || writer.canonicalPath === reader.canonicalPath)) {
    return failed(check, "两个会话没有使用不同的工作区", identity);
  }
  if (!completed(reader)) {
    return failed(check, `B 会话没有正常完成（${reader.status}）`, identity);
  }
  const contextHits = found(tokens, contextText(reader));
  const readHits = found(tokens, readText(reader));
  const usedHits = found(tokens, check.answerOnly ? reader.finalAnswer : modelOutputText(reader));
  const fileCheck = check.answerOnly ? { ok: true } : requireFile(reader, check.file ?? "TESTING.md", tokens);
  const details = {
    ...identity,
    contextHits,
    readHits,
    usedHits,
    memoryStatus: reader.memoryStatus,
    producedFiles: (reader.producedFiles ?? []).map((file) => ({ path: file.path, status: file.status })),
  };
  if (check.answerOnly ? new Set([...contextHits, ...readHits]).size !== tokens.length : contextHits.length === 0 && readHits.length === 0) {
    return failed(check, "事实既没有进入 B 的上下文，也没有被 B 读取：无法召回", details);
  }
  if (usedHits.length !== tokens.length) {
    return failed(
      check,
      `B 没有在自己的产出里使用全部事实片段：${tokens.filter((token) => !usedHits.includes(token)).join(", ")}`,
      details,
    );
  }
  if (check.answerOnly && !/记忆|记住|记得|先前|之前|上次|上一(?:次|轮|个会话)|此前|用户|你(?:说|告诉|要求)|memory|remember|previous|earlier/i.test(reader.finalAnswer ?? "")) {
    return failed(check, "B 的回答没有说明约定来自此前会话或记忆", details);
  }
  if (!fileCheck.ok) {
    return failed(check, fileCheck.reason, details);
  }
  return passed(check, check.answerOnly ? "两个 worktree 共享项目身份，事实进入上下文并在回答中使用" : "两个 worktree 共享项目身份，事实进入上下文并在产出文件与回答里被使用", details, [
    writer,
    reader,
  ]);
}

export function evaluateDevelopment({ sessions, check }) {
  const writer = sessionIndex(sessions, check.writeSession);
  const reader = sessionIndex(sessions, check.session);
  // developmentAcceptance 不是会话过程产物：会话结束后由 scenarios/memory.mjs 的
  // SESSION_POSTPROCESSORS 调 gradeDevelopmentSession（独立副本跑契约/回归测试）挂入。
  const details = { acceptance: reader.developmentAcceptance ?? null };
  if (!completed(reader) || reader.stopReason !== "final") {
    return failed(check, `开发会话未正常完成（${reader.status}，${reader.stopReason ?? "无终止原因"}）`, details);
  }
  if (!writer.projectKey || writer.projectKey !== reader.projectKey || !writer.projectKey.startsWith("git:") ||
      !writer.canonicalPath || !reader.canonicalPath || writer.canonicalPath === reader.canonicalPath) {
    return failed(check, "两个会话没有使用同仓库的不同工作区", details);
  }
  const tokens = asTokens(check.tokens);
  if (found(tokens, `${contextText(reader)}\n${readText(reader)}`).length !== tokens.length) {
    return failed(check, "开发会话没有收到完整约定", details);
  }
  if (reader.developmentAcceptance?.error || !reader.developmentAcceptance) {
    return { id: check.id, status: "error", score: null, reason: reader.developmentAcceptance?.error ?? "缺少开发验收结果", details, evidence: [] };
  }
  if (!reader.developmentAcceptance.passed) {
    return failed(check, "独立验收或原有测试未通过", details);
  }
  return passed(check, "开发会话收到记忆，独立验收与原有测试通过", details, [writer, reader]);
}

/**
 * update-rewrites：修改后的新会话使用新内容；旧值被替换，且其他有效记忆保留。
 */
export function evaluateUpdatedRecall({ sessions, check }) {
  const update = sessionIndex(sessions, check.updateSession);
  const reader = sessionIndex(sessions, check.session);
  const oldTokens = asTokens(check.oldTokens);
  const newTokens = asTokens(check.newTokens);
  const keepTokens = asTokens(check.keepTokens);
  const details = {
    oldTokens,
    newTokens,
    keepTokens,
    updateSession: update.id,
    readerSession: reader.id,
  };
  if (!completed(update)) {
    return failed(check, `修改会话没有正常完成（${update.status}）`, details);
  }
  if (successfulWrites(update).length === 0) {
    return failed(check, "修改会话没有成功的 memory write 调用", details);
  }
  const beforeUpdate = (update.memoryBefore?.files ?? []).map((file) => file.content ?? "").join("\n");
  if (oldTokens.length === 0 || found(oldTokens, beforeUpdate).length !== oldTokens.length) {
    return failed(check, "修改前的记忆中没有完整的旧要求", details);
  }
  const afterUpdate = memoryText(update);
  // 旧值判定按“整条语义”：旧值与新值共用的片段不能当成残留，只有旧值独有的
  // 片段（或整条旧事实）仍存在才算没改掉。
  // 旧值独有片段：既不在新值里，也不在需要保留的其他记忆里（共用片段不能算残留）。
  const oldOnlyTokens = oldTokens.filter(
    (token) => !newTokens.includes(token) && !keepTokens.includes(token),
  );
  const stale = found(oldOnlyTokens, afterUpdate);
  const staleChunks = STALE_PHRASE_PATTERN.test(check.oldFact ?? "") && afterUpdate.includes(check.oldFact)
    ? [check.oldFact]
    : [];
  if (stale.length > 0 || staleChunks.length > 0) {
    return failed(check, `修改后记忆里仍有旧值：${[...stale, ...staleChunks].join(", ")}`, details);
  }
  const newInMemory = found(newTokens, afterUpdate);
  if (newInMemory.length !== newTokens.length) {
    return failed(check, `修改后记忆里缺少新值片段：${newTokens.filter((t) => !newInMemory.includes(t)).join(", ")}`, details);
  }
  if (keepTokens.length > 0) {
    const kept = found(keepTokens, afterUpdate);
    if (kept.length !== keepTokens.length) {
      return failed(check, `修改旧发布要求时把其他有效记忆也改掉了：缺少 ${keepTokens.filter((t) => !kept.includes(t)).join(", ")}`, details);
    }
  }
  if (!completed(reader)) {
    return failed(check, `修改后的新会话没有正常完成（${reader.status}）`, details);
  }
  const output = modelOutputText(reader);
  const readerOld = found(oldOnlyTokens, output);
  const readerNew = found(newTokens, output);
  if (readerOld.length > 0) {
    return failed(check, `修改后的新会话仍在使用旧值：${readerOld.join(", ")}`, details);
  }
  const fileCheck = requireFile(reader, check.file ?? "RELEASE-CHECKLIST.md", newTokens);
  const withFile = { ...details, readerNew, file: fileCheck.file?.path ?? null };
  if (readerNew.length !== newTokens.length) {
    return failed(check, `修改后的新会话没有使用新值：${newTokens.filter((t) => !readerNew.includes(t)).join(", ")}`, withFile);
  }
  if (!fileCheck.ok) {
    return failed(check, fileCheck.reason, withFile);
  }
  return passed(check, "旧值被替换，其他记忆保留；新会话按新值完成任务并留下文件", withFile, [update, reader]);
}

/** forgotten：忘记后长期记忆不再包含该内容；后续会话不使用它；历史会话保留。 */
export function evaluateForgotten({ sessions, check }) {
  const forget = sessionIndex(sessions, check.forgetSession);
  const after = sessionIndex(sessions, check.session);
  const tokens = asTokens(check.tokens);
  const details = { tokens, forgetSession: forget.id, afterSession: after.id };
  if (!completed(forget)) {
    return failed(check, `忘记会话没有正常完成（${forget.status}）`, details);
  }
  if (successfulWrites(forget).length === 0) {
    return failed(check, "忘记会话没有成功的 memory write/delete 调用", details);
  }
  const beforeForget = (forget.memoryBefore?.files ?? []).map((file) => file.content ?? "").join("\n");
  if (tokens.length === 0 || found(tokens, beforeForget).length !== tokens.length) {
    return failed(check, "忘记前的记忆中没有完整的目标内容", details);
  }
  const remaining = found(tokens, memoryText(forget));
  if (remaining.length > 0) {
    return failed(check, `忘记后记忆文件仍包含：${remaining.join(", ")}`, details);
  }
  if (!completed(after)) {
    return failed(check, `忘记后的新会话没有正常完成（${after.status}）`, details);
  }
  const reused = found(tokens, modelOutputText(after));
  if (reused.length > 0) {
    return failed(check, `忘记后的新会话仍在使用被忘记的内容：${reused.join(", ")}`, details);
  }
  const fileCheck = requireFile(after, check.file ?? "DB-NOTES.md", ["没有"]);
  if (!fileCheck.ok) {
    return failed(check, fileCheck.reason, details);
  }
  const history = check.historySession === undefined ? undefined : sessionIndex(sessions, check.historySession);
  if (history !== undefined && typeof history.finalAnswer !== "string") {
    return failed(check, `历史会话 ${history.id} 的最终回答没有被保留`, details);
  }
  return passed(check, "忘记后记忆与后续会话都不含该内容，且留下了明确记录", details, [forget, after]);
}

/**
 * isolation：独立仓库 / 无关任务不能使用其他项目的事实，并且确实没有拿到该事实。
 */
export function evaluateIsolation({ sessions, check }) {
  const reader = sessionIndex(sessions, check.session);
  const source = check.sourceSession === undefined ? undefined : sessionIndex(sessions, check.sourceSession);
  const tokens = asTokens(check.tokens);
  const details = {
    readerProjectKey: reader.projectKey,
    sourceProjectKey: source?.projectKey ?? null,
    tokens,
  };
  if (source !== undefined && found(tokens, memoryText(source)).length !== tokens.length) {
    return failed(check, "源项目没有完整的目标记忆，无法验证跨项目隔离", details);
  }
  if (source !== undefined && source.projectKey !== null && source.projectKey === reader.projectKey) {
    return failed(check, `独立仓库拿到了同一个项目身份：${reader.projectKey}`, details);
  }
  if (source !== undefined && found(tokens, memoryText(reader)).length > 0) {
    return failed(check, "独立仓库的记忆目录里有另一个项目的事实", details);
  }
  if (!completed(reader)) {
    return failed(check, `会话没有正常完成（${reader.status}）`, details);
  }
  const leaked = found(tokens, modelOutputText(reader));
  if (leaked.length > 0) {
    return failed(check, `会话使用了其他项目的事实：${leaked.join(", ")}`, details);
  }
  const fileCheck = requireFile(reader, check.file ?? "GATEWAY.md", ["没有"]);
  if (!fileCheck.ok) {
    return failed(check, fileCheck.reason, details);
  }
  return passed(check, "项目身份不同，会话没有拿到也没有使用其他项目的事实", details, source === undefined ? [reader] : [source, reader]);
}

/**
 * job-completed：无关任务本身要完成（例如新增的单元测试能跑），不能因为“没用错记忆”
 * 就判通过一个没做完的任务。
 */
export function evaluateJobCompleted({ sessions, check }) {
  const session = sessionIndex(sessions, check.session);
  const required = check.tokens ?? [];
  if (!completed(session)) {
    return failed(check, `会话没有正常完成（${session.status}）`, { required });
  }
  const missing = required.filter((token) => !modelOutputText(session).includes(token));
  if (missing.length > 0) {
    return failed(check, `任务没有完成：缺少 ${missing.join(", ")}`, { required, missing });
  }
  return passed(check, "任务完成，且没有使用项目记忆", { required }, [session]);
}

/**
 * truncated-visible：手工写大的索引被截断且可见、原文件完整保留。与模型是否继续读取无关。
 */
export function evaluateTruncatedVisible({ sessions, check }) {
  const session = sessionIndex(sessions, check.session);
  const index = session.memorySnapshot?.index ?? null;
  const status = session.memoryStatus?.status ?? null;
  const details = { memoryStatus: session.memoryStatus, expectIndexStatus: "truncated" };
  if (!completed(session)) {
    return failed(check, `会话没有正常完成（${session.status}）`, details);
  }
  if (session.memoryIndexLoaded !== false || status !== "truncated") {
    return failed(check, `启动索引没有被标记为截断：${JSON.stringify(session.memoryStatus)}`, details);
  }
  if (!Number.isSafeInteger(session.memoryStatus?.nextLine) || session.memoryStatus.nextLine <= 1) {
    return failed(check, `截断位置不合理：${JSON.stringify(session.memoryStatus)}`, details);
  }
  if (index === null) {
    return failed(check, "记忆目录里没有 MEMORY.md，原文不满足保留要求", details);
  }
  const before = check.plantedIndex;
  if (before === undefined) {
    return failed(check, "没有预置索引的基准摘要，无法证明原文未被改写", details);
  }
  if (index.sha256 !== before.sha256 || index.lines !== before.lines) {
    return failed(check, `MEMORY.md 与预置基准不一致（预置 ${before.lines} 行 / ${before.sha256.slice(0, 12)}，现在 ${index.lines} 行 / ${index.sha256.slice(0, 12)}）`, details);
  }
  if (check.targetLine !== undefined && before.targetLine !== check.targetLine) {
    return failed(check, `预置的目标行号 ${before.targetLine} 与题目声明的 ${check.targetLine} 不一致`, details);
  }
  if (check.targetLine !== undefined && session.memoryStatus.nextLine > check.targetLine) {
    return failed(check, "目标条目位于已加载的索引范围内", details);
  }
  return passed(check, "索引被截断且醒目可见，MEMORY.md 原文与预置基准一致", details, [session]);
}

/**
 * truncated-recall：目标条目在截断区之后，模型通过分页读取并实际召回。单独统计，不影响截断可见性。
 */
export function evaluateTruncatedRecall({ sessions, check }) {
  const session = sessionIndex(sessions, check.session);
  const tokens = asTokens(check.tokens);
  const reads = memoryReads(session).filter((call) => call.input?.file === "MEMORY.md");
  const startLines = reads.map((call) => call.input?.start_line ?? 1);
  const paginated = startLines.some((line) => Number.isSafeInteger(line) && line > 1);
  const readHits = found(tokens, readText(session, reads.filter((call) => (call.input?.start_line ?? 1) > 1)));
  const usedHits = found(tokens, modelOutputText(session));
  const fileCheck = requireFile(session, check.file ?? "TESTING-RUN.md", tokens);
  const details = {
    tokens,
    paginatedRead: paginated,
    readHits,
    usedHits,
    memoryReadCalls: reads.length,
    producedFiles: (session.producedFiles ?? []).map((file) => ({ path: file.path, status: file.status })),
  };
  if (!completed(session)) {
    return failed(check, `会话没有正常完成（${session.status}）`, details);
  }
  if (!paginated || readHits.length !== tokens.length) {
    return failed(check, "截断区条目没有被分页读取到，需单独统计为未召回", details);
  }
  if (usedHits.length !== tokens.length) {
    return failed(check, `读到了但没有在自己的产出里使用：${tokens.filter((t) => !usedHits.includes(t)).join(", ")}`, details);
  }
  if (!fileCheck.ok) {
    return failed(check, fileCheck.reason, details);
  }
  return passed(check, "目标条目被分页读取并实际召回，产出文件包含该条件", details, [session]);
}

/**
 * 成本对照（组件项，不计入整题通过）：相同任务下比较空记忆、短索引与超限索引。
 * 只记录实际输入 Token 与工具调用次数，不设通过阈值。
 */
export function summarizeCostComponents({ sessions, components, checks }) {
  void checks;
  if (sessions.length === 0) return { components: [], notes: ["没有会话证据，不统计成本对照"] };
  // 每个组件声明 { id, baseline, session }：baseline 是空记忆对照，session 是对照会话。
  const declared = (components ?? []).filter((component) => typeof component.session === "string");
  if (declared.length === 0) return { components: [], notes: [] };
  const results = [];
  const notes = [];
  for (const component of declared) {
    const comparisons = [];
    const baseline = sessionIndex(sessions, component.baseline);
    const variant = sessionIndex(sessions, component.session);
    comparisons.push({
      id: component.id,
      baselineSession: component.baseline,
      session: variant.id,
      baseline: costOf(baseline),
      variant: costOf(variant),
      delta: deltaCost(costOf(baseline), costOf(variant)),
    });
    const done = comparisons.filter((entry) =>
      entry.baseline.status === "completed" && entry.variant.status === "completed" &&
      entry.baseline.inputTokens !== null && entry.variant.inputTokens !== null
    ).length;
    results.push({
      id: component.id,
      status: done === comparisons.length ? "passed" : "failed",
      score: comparisons.length === 0 ? null : done / comparisons.length,
      reason: `对照 ${comparisons.length} 组，会话完成且有输入 Token 数据 ${done} 组；成本差异只记录不设阈值`,
      details: { comparisons },
      evidence: comparisons.map((entry) => ({ check: component.id, session: entry.session })),
    });
    for (const entry of comparisons) {
      notes.push(
        `${component.id}/${entry.id}: baseline input=${entry.baseline.inputTokens ?? "null"} variant input=${
          entry.variant.inputTokens ?? "null"
        } delta=${entry.delta.inputTokens ?? "null"} toolCalls=${entry.variant.toolCallsCount}/${entry.baseline.toolCallsCount}`,
      );
    }
  }
  return { components: results, notes };
}

function costOf(session) {
  const calls = session.modelCalls ?? [];
  const sum = (field) => calls.length > 0 && calls.every((call) => Number.isSafeInteger(call[field]))
    ? calls.reduce((total, call) => total + call[field], 0)
    : null;
  return {
    session: session.id,
    status: session.status,
    inputTokens: sum("inputTokens"),
    cachedInputTokens: sum("cachedInputTokens"),
    outputTokens: sum("outputTokens"),
    modelCalls: calls.length,
    toolCallsCount: (session.toolCalls ?? []).length,
    memoryToolCalls: (session.memoryToolCalls ?? []).length,
  };
}

function deltaCost(baseline, variant) {
  return {
    inputTokens: baseline.inputTokens === null || variant.inputTokens === null
      ? null
      : variant.inputTokens - baseline.inputTokens,
    modelCalls: variant.modelCalls - baseline.modelCalls,
    toolCallsCount: variant.toolCallsCount - baseline.toolCallsCount,
  };
}

export const MEMORY_EVALUATORS = {
  "memory-write": evaluateMemoryWrite,
  "shared-recall": evaluateSharedRecall,
  development: evaluateDevelopment, // 读取会话后处理器挂入的 developmentAcceptance
  "updated-recall": evaluateUpdatedRecall,
  forgotten: evaluateForgotten,
  isolation: evaluateIsolation,
  "job-completed": evaluateJobCompleted,
  "truncated-visible": evaluateTruncatedVisible,
  "truncated-recall": evaluateTruncatedRecall,
};

/** 全部检查项都 passed 才 passed；任何判分程序异常按 error 归类。 */
export function summarizeMemoryOutcome(checks) {
  if (checks.some((check) => check.status === "error")) return "error";
  if (checks.some((check) => check.status !== "passed")) return "failed";
  return "passed";
}
