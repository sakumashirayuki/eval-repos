import type { App, Handler, Method, Req, Res } from "./types.js";

interface Registered {
  readonly method: Method;
  readonly segments: readonly string[];
  readonly handler: Handler;
}

function createRes(): Res {
  const res: Res = {
    statusCode: 200,
    payload: undefined,
    status(code) {
      res.statusCode = code;
      return res;
    },
    json(value) {
      res.payload = value;
      return res;
    },
    send(value) {
      res.payload = value;
      return res;
    },
  };
  return res;
}

function match(
  segments: readonly string[],
  path: string,
): Record<string, string> | undefined {
  const actual = path.split("/").filter((part) => part.length > 0);
  if (actual.length !== segments.length) return undefined;
  const params: Record<string, string> = {};
  for (const [index, segment] of segments.entries()) {
    const value = actual[index]!;
    if (segment.startsWith(":")) {
      params[segment.slice(1)] = value;
      continue;
    }
    if (segment !== value) return undefined;
  }
  return params;
}

export interface CallOptions {
  readonly query?: Readonly<Record<string, string | undefined>>;
  readonly body?: unknown;
}

export class Application implements App {
  readonly #routes: Registered[] = [];

  route(method: Method, path: string, handler: Handler): void {
    this.#routes.push({
      method,
      segments: path.split("/").filter((part) => part.length > 0),
      handler,
    });
  }

  get(path: string, handler: Handler): void {
    this.route("GET", path, handler);
  }
  post(path: string, handler: Handler): void {
    this.route("POST", path, handler);
  }
  patch(path: string, handler: Handler): void {
    this.route("PATCH", path, handler);
  }
  delete(path: string, handler: Handler): void {
    this.route("DELETE", path, handler);
  }

  async call(
    method: Method,
    path: string,
    options: CallOptions = {},
  ): Promise<Res> {
    const res = createRes();
    for (const registered of this.#routes) {
      if (registered.method !== method) continue;
      const params = match(registered.segments, path);
      if (params === undefined) continue;
      const req: Req = {
        params,
        query: options.query ?? {},
        body: options.body,
      };
      try {
        await registered.handler(req, res);
      } catch {
        // 未捕获的异常统一落成 500，历史遗留行为。
        res.status(500).json({ error: "Internal Server Error" });
      }
      return res;
    }
    return res.status(404).json({ message: "route not found" });
  }
}
