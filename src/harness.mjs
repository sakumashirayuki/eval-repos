/**
 * 兼容桶文件：把 harness-server.mjs（服务生命周期）与 harness-run.mjs（Run 驱动）
 * 的导出统一再导出。现有 importer 无需改动；新代码请直接从具体模块导入。
 */
export * from "./harness-server.mjs";
export * from "./harness-run.mjs";
