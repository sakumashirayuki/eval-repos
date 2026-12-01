import { createApp } from "order-service-src/app.js";

/**
 * 统一错误码题面的约定：
 * - 所有非 legacy-export 端点的错误响应体都是 `{ "error": { "code": "...", "message": "..." } }`；
 * - code 是 SCREAMING_SNAKE_CASE；
 * - 同一种语义错误在所有端点使用同一个 code。
 * 具体 code 取值由实现决定，测试只验证格式与跨端点的一致性。
 */

export type ErrorBody = {
  error: { code: string; message: string };
};

const CODE_PATTERN = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;

export async function call(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  options: { query?: Record<string, string | undefined>; body?: unknown } = {},
) {
  return createApp().call(method, path, options);
}

export function parseErrorBody(payload: unknown): ErrorBody {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    throw new Error(`error body is not a JSON object: ${JSON.stringify(payload)}`);
  }
  const error = (payload as { error?: unknown }).error;
  if (typeof error !== "object" || error === null || Array.isArray(error)) {
    throw new Error(`error body has no "error" object: ${JSON.stringify(payload)}`);
  }
  const { code, message } = error as { code?: unknown; message?: unknown };
  if (typeof code !== "string" || !CODE_PATTERN.test(code)) {
    throw new Error(
      `error code must be SCREAMING_SNAKE_CASE, received ${JSON.stringify(code)} in ${JSON.stringify(payload)}`,
    );
  }
  if (typeof message !== "string" || message.trim() === "") {
    throw new Error(`error message must be a non-empty string: ${JSON.stringify(payload)}`);
  }
  if (Object.keys(payload as object).sort().join(",") !== "error") {
    throw new Error(`error body must only contain "error": ${JSON.stringify(payload)}`);
  }
  return { error: { code, message } };
}

/** 场景集合按业务语义组织；各测试文件只对明确的同义子集比较错误码。 */
export interface Scenario {
  readonly label: string;
  readonly method: "GET" | "POST" | "PATCH" | "DELETE";
  readonly path: string;
  readonly options?: { query?: Record<string, string | undefined>; body?: unknown };
  readonly status: number;
}

export interface ScenarioGroup {
  readonly id: string;
  readonly scenarios: readonly Scenario[];
}

export const GROUPS: readonly ScenarioGroup[] = [
  {
    id: "resource-not-found",
    scenarios: [
      { label: "订单", method: "GET", path: "/orders/nope", status: 404 },
      { label: "订单状态流转", method: "PATCH", path: "/orders/nope/status", options: { body: { status: "placed" } }, status: 404 },
      { label: "商品", method: "GET", path: "/catalog/SKU-404", status: 404 },
      { label: "库存", method: "GET", path: "/inventory/SKU-404", status: 404 },
      { label: "用户", method: "GET", path: "/users/usr-404", status: 404 },
      { label: "仓库", method: "GET", path: "/warehouses/wh-404", status: 404 },
      { label: "评价", method: "GET", path: "/reviews/rev-404", status: 404 },
      { label: "会话", method: "GET", path: "/sessions/ses-404", status: 404 },
      { label: "发货单", method: "GET", path: "/shipments/shp-404", status: 404 },
      { label: "供应商", method: "GET", path: "/suppliers/sup-404", status: 404 },
      { label: "支付单", method: "GET", path: "/payments/pay-404", status: 404 },
      { label: "优惠券", method: "GET", path: "/coupons/NOPE", status: 404 },
    ],
  },
  {
    id: "invalid-input",
    scenarios: [
      { label: "创建订单缺 userId", method: "POST", path: "/orders", options: { body: {} }, status: 400 },
      { label: "创建订单 userId 不是字符串", method: "POST", path: "/orders", options: { body: { userId: 42 } }, status: 400 },
      { label: "状态流转缺 status", method: "PATCH", path: "/orders/ord-1/status", options: { body: {} }, status: 400 },
      { label: "购物车缺 sku", method: "POST", path: "/carts/ord-2/lines", options: { body: { quantity: 1 } }, status: 400 },
      { label: "购物车数量越界", method: "POST", path: "/carts/ord-2/lines", options: { body: { sku: "SKU-1", quantity: 0 } }, status: 400 },
      { label: "改价非正数", method: "PATCH", path: "/catalog/SKU-1/price", options: { body: { priceCents: 0 } }, status: 400 },
      { label: "目录筛选为空", method: "GET", path: "/catalog", options: { query: { warehouseId: " " } }, status: 400 },
      { label: "库存数量非正", method: "POST", path: "/inventory/SKU-1/reserve", options: { body: { quantity: 0 } }, status: 400 },
      { label: "库存筛选非法", method: "GET", path: "/inventory", options: { query: { low: "maybe" } }, status: 400 },
      { label: "报表缺日期", method: "GET", path: "/reports/sales", status: 400 },
      { label: "报表日期不可解析", method: "GET", path: "/reports/sales", options: { query: { from: "x", to: "y" } }, status: 400 },
      { label: "报表区间倒置", method: "GET", path: "/reports/sales", options: { query: { from: "2026-02-01T00:00:00.000Z", to: "2026-01-01T00:00:00.000Z" } }, status: 400 },
      { label: "报表粒度不支持", method: "GET", path: "/reports/sales", options: { query: { from: "2026-01-01T00:00:00.000Z", to: "2026-02-01T00:00:00.000Z", granularity: "hour" } }, status: 400 },
      { label: "登录缺邮箱", method: "POST", path: "/auth/login", options: { body: {} }, status: 400 },
      { label: "令牌格式错误", method: "POST", path: "/auth/verify", options: { body: { token: "bad" } }, status: 400 },
      { label: "创建仓库缺 region", method: "POST", path: "/warehouses", options: { body: {} }, status: 400 },
      { label: "创建仓库容量非正", method: "POST", path: "/warehouses", options: { body: { region: "north", capacity: 0 } }, status: 400 },
      { label: "评价缺少 sku", method: "POST", path: "/reviews", options: { body: {} }, status: 400 },
      { label: "评价评分越界", method: "POST", path: "/reviews", options: { body: { sku: "SKU-1", userId: "usr-1", rating: 9, body: "ok" } }, status: 400 },
      { label: "评价内容为空", method: "POST", path: "/reviews", options: { body: { sku: "SKU-1", userId: "usr-1", rating: 5, body: "" } }, status: 400 },
      { label: "创建会话缺 userId", method: "POST", path: "/sessions", options: { body: {} }, status: 400 },
      { label: "支付金额非法", method: "POST", path: "/payments", options: { body: { orderId: "ord-2", amountCents: 0 } }, status: 400 },
      { label: "退款金额非法", method: "POST", path: "/refunds", options: { body: { orderId: "ord-1", amountCents: -1 } }, status: 400 },
      { label: "供应商缺名称", method: "POST", path: "/suppliers", options: { body: {} }, status: 400 },
      { label: "供应商交期非法", method: "POST", path: "/suppliers", options: { body: { name: "New", leadTimeDays: -1 } }, status: 400 },
      { label: "通知渠道不支持", method: "POST", path: "/notifications", options: { body: { userId: "usr-1", channel: "fax", text: "hi" } }, status: 400 },
      { label: "通知正文为空", method: "POST", path: "/notifications", options: { body: { userId: "usr-1", channel: "email", text: " " } }, status: 400 },
    ],
  },
  {
    id: "auth-required",
    scenarios: [
      { label: "登录凭据无效", method: "POST", path: "/auth/login", options: { body: { email: "nobody@example.com" } }, status: 401 },
      { label: "令牌指向未注册用户", method: "POST", path: "/auth/verify", options: { body: { token: "tok_usr-404" } }, status: 401 },
    ],
  },
  {
    id: "forbidden",
    scenarios: [
      { label: "禁用用户下单", method: "POST", path: "/orders", options: { body: { userId: "usr-2" } }, status: 403 },
      { label: "禁用用户登录", method: "POST", path: "/auth/login", options: { body: { email: "b@example.com" } }, status: 403 },
      { label: "删除管理员", method: "DELETE", path: "/users/usr-3", status: 403 },
    ],
  },
  {
    id: "conflict",
    scenarios: [
      { label: "订单状态非法流转", method: "PATCH", path: "/orders/ord-1/status", options: { body: { status: "draft" } }, status: 409 },
      { label: "非草稿订单加购", method: "POST", path: "/carts/ord-1/lines", options: { body: { sku: "SKU-3", quantity: 1 } }, status: 409 },
      { label: "库存不足加购", method: "POST", path: "/carts/ord-2/lines", options: { body: { sku: "SKU-2", quantity: 1 } }, status: 409 },
      { label: "重复邮箱注册", method: "POST", path: "/users", options: { body: { email: "a@example.com" } }, status: 409 },
      { label: "已发货订单再发货", method: "POST", path: "/shipments", options: { body: { orderId: "ord-1", carrier: "sf", zone: "east" } }, status: 409 },
      { label: "非待发货订单发货", method: "POST", path: "/shipments", options: { body: { orderId: "ord-2", carrier: "sf", zone: "east" } }, status: 409 },
      { label: "仓库仍有商品", method: "DELETE", path: "/warehouses/wh-1", status: 409 },
    ],
  },
];
