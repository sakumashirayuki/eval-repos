import { createHash } from "node:crypto";
import {
  appendFile,
  copyFile,
  mkdir,
  readdir,
  readFile,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join, relative } from "node:path";

/** 写 JSON 并自动建目录，统一带缩进和结尾换行，方便人工比对。 */
export async function writeJsonFile(path, value) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

export async function readJsonFile(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

/** 逐行追加 JSON，用于事件与判分日志。 */
export async function appendJsonLine(path, value) {
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, `${JSON.stringify(value)}\n`, "utf8");
}

export async function readJsonLines(path) {
  let text;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  const lines = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    try {
      lines.push(JSON.parse(line));
    } catch {
      // 中断的写入可能留下半行，记录时忽略，判分依据是 acceptance.json。
    }
  }
  return lines;
}

export async function pathExists(path) {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

/**
 * 复制目录，跳过 root 内匹配 `skip(names, relativePath, isDirectory)` 的条目。
 * 用于把工作副本复制成验收副本：不复制 .git 和 node_modules。
 */
export async function copyDirectory(source, target, skip = () => false) {
  await mkdir(target, { recursive: true });
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const sourcePath = join(source, entry.name);
    const targetPath = join(target, entry.name);
    const relativePath = relative(source, sourcePath).split("\\").join("/");
    if (skip(entry.name, relativePath, entry.isDirectory())) continue;
    if (entry.isDirectory()) {
      await copyDirectory(sourcePath, targetPath, skip);
    } else if (entry.isSymbolicLink()) {
      await copyFile(sourcePath, targetPath);
    } else if (entry.isFile()) {
      await copyFile(sourcePath, targetPath);
    }
  }
}

/** 递归列出目录下所有文件的相对路径（正斜杠），跳过 .git。 */
export async function listFiles(root) {
  const files = [];
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === ".git") continue;
        await walk(path);
      } else if (entry.isFile()) {
        files.push(relative(root, path).split("\\").join("/"));
      }
    }
  }
  await walk(root);
  return files.sort();
}

export function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
}

export async function fileDigest(path) {
  return sha256(await readFile(path));
}
