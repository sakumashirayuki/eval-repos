// 注意：本端点的错误响应必须保持 { "err": "..." } 的旧格式。
// 外部对账系统直接解析这个字段，不能并入新的错误码体系。

import { isWindowTooLarge, parseSince } from "../domain/export-window.js";
import type { App } from "../http/types.js";
import type { Storage } from "../storage/index.js";

const SUPPORTED_FORMATS = new Set(["csv", "jsonl"]);
const NOW = new Date("2026-03-01T00:00:00.000Z");

export function registerLegacyExport(app: App, storage: Storage): void {
  app.get("/legacy/export", (req, res) => {
    const since = req.query.since;
    if (!since) {
      return res.status(400).json({ err: "missing since" });
    }
    const parsed = parseSince(since);
    if (!parsed) {
      return res.status(400).json({ err: "invalid since" });
    }
    if (isWindowTooLarge(parsed, NOW)) {
      return res.status(400).json({ err: "window too large" });
    }
    const format = req.query.format ?? "csv";
    if (!SUPPORTED_FORMATS.has(format)) {
      return res.status(400).json({ err: "unsupported format" });
    }
    const rows = storage.orders
      .findAll()
      .filter((order) => new Date(order.createdAt) >= parsed);
    if (rows.length === 0) {
      return res.status(404).json({ err: "no rows in range" });
    }
    res.status(200).json({ format, rows });
  });
}
