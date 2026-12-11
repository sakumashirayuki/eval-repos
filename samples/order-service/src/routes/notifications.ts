import type { App } from "../http/types.js";
import type { Storage } from "../storage/index.js";

const CHANNELS: ReadonlySet<string> = new Set(["email", "sms", "push"]);

export function registerNotifications(app: App, storage: Storage): void {
  app.post("/notifications", (req, res) => {
    const body = req.body as
      | { userId?: string; channel?: string; text?: string }
      | undefined;
    const user = storage.users.findById(body?.userId ?? "");
    if (!user) {
      throw new Error("user not found");
    }
    if (!user.active) {
      throw new Error("user is not active");
    }
    if (typeof body?.channel !== "string" || !CHANNELS.has(body.channel)) {
      throw new Error("unsupported channel");
    }
    if (typeof body.text !== "string" || body.text.trim() === "") {
      throw new Error("text is required");
    }
    if (body.text.length > 200) {
      throw new Error("text is too long");
    }
    res.status(202).json({ userId: user.id, channel: body.channel });
  });
}
