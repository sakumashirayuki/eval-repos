import { join } from "node:path";
import { writeJsonFile } from "./files.mjs";

export async function pi({ home, baseURL, apiKey, profile }) {
  const { model, modelCapacity } = profile;
  const agentDirectory = join(home, ".pi/agent");
  await writeJsonFile(join(agentDirectory, "models.json"), {
    providers: {
      deepseek: {
        baseUrl: baseURL, api: "openai-completions", apiKey,
        models: [{
          id: model, name: model, reasoning: false, input: ["text"],
          contextWindow: modelCapacity.contextWindowTokens,
          maxTokens: modelCapacity.maxOutputTokens,
          samplingParams: { thinking: { type: "disabled" } },
        }],
      },
    },
  });
  return {
    command: "pi",
    args: ["--print", "--mode", "json", "--no-session", "--no-extensions", "--offline",
      "--approve", "--provider", "deepseek", "--model", model, "--thinking", "off"],
    env: { PI_OFFLINE: "1", PI_CODING_AGENT_DIR: agentDirectory },
    parse: parsePiEvent,
  };
}

export function parsePiEvent({ type, message, args, toolCallId, toolName, isError, result, durationMs }) {
  if (type === "tool_execution_start") return { type: "start", id: toolCallId, input: args };
  if (type === "tool_execution_end") {
    const endMs = Date.now();
    return { type: "tool", name: toolName, id: toolCallId, failed: isError, endMs,
      startMs: Number.isFinite(durationMs) ? endMs - durationMs : null };
  }
  if (type === "compaction_end" && result) return { type: "compaction" };
  if (type !== "message_end" || message.role !== "assistant") return;
  if (message.stopReason === "stop") {
    return { type: "final", text: message.content.filter((c) => c.type === "text").map((c) => c.text).join("") };
  }
  if (message.stopReason !== "toolUse") return { type: "error", message: message.errorMessage ?? message.stopReason };
}
