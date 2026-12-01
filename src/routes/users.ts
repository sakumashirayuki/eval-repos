import type { App } from "../http/types.js";
import type { Storage } from "../storage/index.js";
import type { User } from "../storage/types.js";

const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export function registerUsers(app: App, storage: Storage): void {
  app.get("/users/:id", (req, res) => {
    const user = storage.users.findById(req.params.id!);
    if (!user) {
      return res.status(404).json({ message: "user not found" });
    }
    res.status(200).json(user);
  });

  app.post("/users", (req, res) => {
    const body = req.body as Partial<User> | undefined;
    if (typeof body?.email !== "string") {
      return res.status(400).json({ message: "email is required" });
    }
    if (!EMAIL_PATTERN.test(body.email)) {
      return res.status(400).json({ message: "email is malformed" });
    }
    const taken = storage.users
      .findAll()
      .some((user) => user.email === body.email);
    if (taken) {
      return res.status(409).json({ message: "email already registered" });
    }
    const user: User = {
      id: `usr-${storage.users.findAll().length + 1}`,
      email: body.email,
      active: true,
      role: "customer",
    };
    storage.users.save(user);
    res.status(201).json(user);
  });

  app.delete("/users/:id", (req, res) => {
    const user = storage.users.findById(req.params.id!);
    if (!user) {
      return res.status(404).json({ message: "user not found" });
    }
    if (user.role === "admin") {
      return res.status(403).json({ message: "cannot delete an admin" });
    }
    storage.users.delete(user.id);
    res.status(204).json(null);
  });
}
