export interface Req {
  readonly params: Readonly<Record<string, string>>;
  readonly query: Readonly<Record<string, string | undefined>>;
  readonly body: unknown;
}

export interface Res {
  statusCode: number;
  payload: unknown;
  status(code: number): Res;
  json(value: unknown): Res;
  send(value: string): Res;
}

// 处理函数的返回值一律忽略，因此允许 `return res.status(...).json(...)` 的写法。
export type Handler = (req: Req, res: Res) => unknown;

export type Method = "GET" | "POST" | "PATCH" | "DELETE";

export interface App {
  route(method: Method, path: string, handler: Handler): void;
  get(path: string, handler: Handler): void;
  post(path: string, handler: Handler): void;
  patch(path: string, handler: Handler): void;
  delete(path: string, handler: Handler): void;
}
