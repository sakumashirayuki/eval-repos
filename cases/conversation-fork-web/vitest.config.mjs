import { resolve } from "node:path";

const web = process.cwd();
const caseDirectory = import.meta.dirname;

export default {
  esbuild: { jsx: "automatic" },
  test: { dir: caseDirectory },
  server: { fs: { allow: [web, caseDirectory] } },
  resolve: {
    dedupe: ["vitest", "react", "react-dom", "react-router-dom", "@testing-library/react", "lucide-react"],
    alias: { "sample-root": resolve(web, "..") },
  },
};
