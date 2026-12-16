import { join } from "node:path";
import { writeJsonFile } from "./files.mjs";

export async function opencode({ home, workspacePath, baseURL, apiKey, profile }) {
  const { model, modelCapacity } = profile;
  await writeJsonFile(join(home, ".config/opencode/opencode.json"), {
    model: `deepseek/${model}`,
    small_model: `deepseek/${model}`,
    enabled_providers: ["deepseek"],
    provider: {
      deepseek: {
        npm: "@ai-sdk/openai-compatible",
        options: { baseURL, apiKey },
        models: {
          [model]: {
            name: model,
            reasoning: false,
            limit: { context: modelCapacity.contextWindowTokens, output: modelCapacity.maxOutputTokens },
          },
        },
      },
    },
  });
  return {
    command: "opencode",
    args: ["run", "--format", "json", "--pure", "--dangerously-skip-permissions",
      "--model", `deepseek/${model}`, "--dir", workspacePath],
    env: {
      OPENCODE_DISABLE_AUTOUPDATE: "1",
      OPENCODE_DISABLE_MODELS_FETCH: "1",
      OPENCODE_DISABLE_TELEMETRY: "1",
    },
    parse: parseOpenCodeEvent,
  };
}

export function parseOpenCodeEvent({ type, part, error }) {
  if (type === "error") return { type: "error", message: error?.data?.message ?? error?.name ?? "OpenCode error" };
  if (type === "tool_use") {
    const { state, tool } = part;
    return { type: "tool", name: tool, input: state.input, failed: state.status === "error",
      startMs: state.time?.start, endMs: state.time?.end };
  }
  if (type === "text") return { type: "text", text: part.text };
  if (type === "step_finish" && part.reason === "stop") return { type: "final" };
}
