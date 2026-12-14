import { resolve } from "node:path";

const composer = resolve("src/components/ConversationComposer.tsx");
const baseline = process.env.EVAL_ORIGINAL_COMPOSER;

export default {
  esbuild: { jsx: "automatic" },
  test: { environment: "jsdom", include: ["src/components/ConversationComposer.test.tsx"] },
  plugins: [{
    name: "original-composer",
    enforce: "pre",
    transform(_code, id) {
      if (baseline !== undefined && id === composer) return { code: baseline, map: null };
    },
  }],
};
