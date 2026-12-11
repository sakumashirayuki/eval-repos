import { issueToken, isWellFormed, userIdFromToken } from "../domain/auth-tokens.js";
import type { App } from "../http/types.js";
import type { Storage } from "../storage/index.js";

export function registerAuth(app: App, storage: Storage): void {
  app.post("/auth/login", (req, res) => {
    const body = req.body as { email?: string } | undefined;
    if (typeof body?.email !== "string" || body.email.trim() === "") {
      return res.status(400).send("email is required");
    }
    const user = storage.users
      .findAll()
      .find((candidate) => candidate.email === body.email);
    if (!user) {
      return res.status(401).send("unknown credentials");
    }
    if (!user.active) {
      return res.status(403).send("account is disabled");
    }
    res.status(200).json({ token: issueToken(user.id) });
  });

  app.post("/auth/verify", (req, res) => {
    const body = req.body as { token?: unknown } | undefined;
    if (!isWellFormed(body?.token)) {
      return res.status(400).send("malformed token");
    }
    const userId = userIdFromToken(body!.token as string);
    if (userId === undefined || !storage.users.findById(userId)) {
      return res.status(401).send("token does not resolve to a user");
    }
    res.status(200).json({ userId });
  });
}
