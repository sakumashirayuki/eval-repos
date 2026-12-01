import {
  isSupportedGranularity,
  isValidRange,
  parseDate,
} from "../domain/report-window.js";
import type { App } from "../http/types.js";
import type { Storage } from "../storage/index.js";

export function registerReports(app: App, storage: Storage): void {
  app.get("/reports/sales", (req, res) => {
    const from = req.query.from;
    const to = req.query.to;
    if (!from || !to) {
      return res.status(400).send("from and to are required");
    }
    const parsedFrom = parseDate(from);
    const parsedTo = parseDate(to);
    if (!parsedFrom || !parsedTo) {
      return res.status(400).send("from or to is unparsable");
    }
    if (!isValidRange(parsedFrom, parsedTo)) {
      return res.status(400).send("from is after to");
    }
    const granularity = req.query.granularity ?? "day";
    if (!isSupportedGranularity(granularity)) {
      return res.status(400).send("unsupported granularity");
    }
    const orders = storage.orders.findAll().filter((order) => {
      const createdAt = new Date(order.createdAt);
      return createdAt >= parsedFrom && createdAt <= parsedTo;
    });
    const totalCents = orders.reduce((sum, order) => sum + order.totalCents, 0);
    res.status(200).json({ granularity, orders: orders.length, totalCents });
  });
}
