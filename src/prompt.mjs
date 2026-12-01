import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { loadCase } from "./case.mjs";
import { evalPath } from "./paths.mjs";

/**
 * 按用例生成任务原文。Promptfoo 在加载配置阶段解析 prompt 文件路径，
 * 那时还没有 vars，所以 prompt 统一指向本文件，再由 caseId 定位题目原文：
 * - 单会话题：cases/<caseId>/prompt.md；
 * - 多会话题（case.json 里有 memory.sessions）：逐个会话的 prompt 拼成一份，
 *   标注会话 id 与工作位置，供 Promptfoo 预览与实际 Provider 共用同一份文本。
 */
export default async function prompt({ vars }) {
  const caseId = vars.caseId;
  if (typeof caseId !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(caseId)) {
    throw new Error(`vars.caseId is required, received ${String(caseId)}`);
  }
  const singleSessionPrompt = join(evalPath("cases"), caseId, "prompt.md");
  try {
    return await readFile(singleSessionPrompt, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const caseDefinition = await loadCase(caseId);
  if (caseDefinition.memory === undefined) throw new Error(`cases/${caseId}/prompt.md is missing`);
  const sections = [];
  for (const session of caseDefinition.memory.sessions) {
    const text = await readFile(join(caseDefinition.directory, session.prompt), "utf8");
    sections.push(
      [
        `## 会话 ${session.id}（工作位置：${session.workspace}，步数上限：${session.steps ?? caseDefinition.stepLimit}）`,
        "",
        text.trim(),
      ].join("\n"),
    );
  }
  return [
    `# ${caseDefinition.definition.title ?? caseId}`,
    "",
    "这是跨会话记忆题：以下会话按顺序在各自的隔离工作目录里执行，记忆按 Git 仓库共享。",
    "",
    sections.join("\n\n"),
    "",
  ].join("\n");
}
