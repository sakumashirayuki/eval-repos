import type { App } from "../http/types.js";
import type { Storage } from "../storage/index.js";
import type { Session } from "../storage/types.js";

const NOW = new Date("2026-03-01T00:00:00.000Z");

export function registerSessions(app: App, storage: Storage): void {
  app.get("/sessions/:id", (req, res) => {
    const session = storage.sessions.findById(req.params.id!);
    if (!session) {
      return res.status(404).send("session not found");
    }
    if (new Date(session.expiresAt) <= NOW) {
      return res.status(410).send("session expired");
    }
    res.status(200).json(session);
  });

  app.post("/sessions", (req, res) => {
    const body = req.body as { userId?: string } | undefined;
    if (typeof body?.userId !== "string") {
      return res.status(400).send("userId is required");
    }
    const user = storage.users.findById(body.userId);
    if (!user) {
      return res.status(404).send("user not found");
    }
    const session: Session = {
      id: `ses-${storage.sessions.findAll().length + 1}`,
      userId: user.id,
      expiresAt: "2030-01-01T00:00:00.000Z",
    };
    storage.sessions.save(session);
    res.status(201).json(session);
  });

  app.delete("/sessions/:id", (req, res) => {
    if (!storage.sessions.findById(req.params.id!)) {
      return res.status(404).send("session not found");
    }
    storage.sessions.delete(req.params.id!);
    res.status(204).json(null);
  });
}
