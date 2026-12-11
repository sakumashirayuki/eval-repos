import { CouponRepository } from "./coupon-repository.js";
import { MemoryRepository } from "./memory-repository.js";
import { ProductRepository } from "./product-repository.js";
import { ShipmentRepository } from "./shipment-repository.js";
import type {
  Invoice,
  Order,
  Payment,
  Review,
  Session,
  Supplier,
  User,
  Warehouse,
} from "./types.js";

export interface Storage {
  readonly orders: MemoryRepository<Order>;
  readonly users: MemoryRepository<User>;
  readonly payments: MemoryRepository<Payment>;
  readonly products: ProductRepository;
  readonly shipments: ShipmentRepository;
  readonly coupons: CouponRepository;
  readonly reviews: MemoryRepository<Review>;
  readonly invoices: MemoryRepository<Invoice>;
  readonly suppliers: MemoryRepository<Supplier>;
  readonly warehouses: MemoryRepository<Warehouse>;
  readonly sessions: MemoryRepository<Session>;
}

export function createStorage(): Storage {
  return {
    orders: new MemoryRepository<Order>([
      {
        id: "ord-1",
        userId: "usr-1",
        status: "placed",
        totalCents: 4200,
        currency: "CNY",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "ord-2",
        userId: "usr-2",
        status: "draft",
        totalCents: 0,
        currency: "CNY",
        createdAt: "2026-01-02T00:00:00.000Z",
      },
    ]),
    users: new MemoryRepository<User>([
      { id: "usr-1", email: "a@example.com", active: true, role: "customer" },
      { id: "usr-2", email: "b@example.com", active: false, role: "customer" },
      { id: "usr-3", email: "c@example.com", active: true, role: "admin" },
    ]),
    payments: new MemoryRepository<Payment>([
      { id: "pay-1", orderId: "ord-1", amountCents: 4200, status: "captured" },
    ]),
    products: new ProductRepository([
      {
        sku: "SKU-1",
        name: "Widget",
        priceCents: 2100,
        stock: 10,
        warehouseId: "wh-1",
      },
      {
        sku: "SKU-2",
        name: "Gadget",
        priceCents: 900,
        stock: 0,
        warehouseId: "wh-1",
      },
      {
        sku: "SKU-3",
        name: "Doohickey",
        priceCents: 500,
        stock: 3,
        warehouseId: "wh-2",
      },
    ]),
    shipments: new ShipmentRepository([
      {
        id: "shp-1",
        orderId: "ord-1",
        carrier: "sf",
        zone: "east",
        status: "in_transit",
      },
    ]),
    coupons: new CouponRepository([
      { code: "SAVE10", percentOff: 10, active: true, minSpendCents: 1000 },
      { code: "EXPIRED", percentOff: 50, active: false, minSpendCents: 0 },
    ]),
    reviews: new MemoryRepository<Review>([
      { id: "rev-1", sku: "SKU-1", userId: "usr-1", rating: 5, body: "good" },
    ]),
    invoices: new MemoryRepository<Invoice>([
      { id: "inv-1", orderId: "ord-1", number: "INV-2026-0001", issued: true },
    ]),
    suppliers: new MemoryRepository<Supplier>([
      { id: "sup-1", name: "Acme", active: true, leadTimeDays: 7 },
      { id: "sup-2", name: "Defunct", active: false, leadTimeDays: 30 },
    ]),
    warehouses: new MemoryRepository<Warehouse>([
      { id: "wh-1", region: "east", capacity: 100 },
      { id: "wh-2", region: "west", capacity: 50 },
    ]),
    sessions: new MemoryRepository<Session>([
      { id: "ses-1", userId: "usr-1", expiresAt: "2030-01-01T00:00:00.000Z" },
      { id: "ses-2", userId: "usr-2", expiresAt: "2020-01-01T00:00:00.000Z" },
    ]),
  };
}

export {
  CouponRepository,
  MemoryRepository,
  ProductRepository,
  ShipmentRepository,
};
export type * from "./types.js";
