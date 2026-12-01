import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** 评测仓库根目录（src/ 与 cases/、results/ 的父目录）。 */
export const EVAL_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function evalPath(...segments) {
  return resolve(EVAL_ROOT, ...segments);
}

export function repoRelative(absolutePath) {
  const relative = resolve(absolutePath).slice(EVAL_ROOT.length);
  return relative.startsWith("/") ? relative.slice(1) : relative;
}
