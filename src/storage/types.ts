export interface Order {
  readonly id: string;
  readonly userId: string;
  readonly status: "draft" | "placed" | "shipped" | "cancelled";
  readonly totalCents: number;
  readonly currency: string;
  readonly createdAt: string;
}

export interface User {
  readonly id: string;
  readonly email: string;
  readonly active: boolean;
  readonly role: "customer" | "staff" | "admin";
}

export interface Payment {
  readonly id: string;
  readonly orderId: string;
  readonly amountCents: number;
  readonly status: "pending" | "captured" | "refunded";
}

export interface Product {
  readonly sku: string;
  readonly name: string;
  readonly priceCents: number;
  readonly stock: number;
  readonly warehouseId: string;
}

export interface Shipment {
  readonly id: string;
  readonly orderId: string;
  readonly carrier: string;
  readonly zone: string;
  readonly status: "pending" | "in_transit" | "delivered";
}

export interface Coupon {
  readonly code: string;
  readonly percentOff: number;
  readonly active: boolean;
  readonly minSpendCents: number;
}

export interface Review {
  readonly id: string;
  readonly sku: string;
  readonly userId: string;
  readonly rating: number;
  readonly body: string;
}

export interface Invoice {
  readonly id: string;
  readonly orderId: string;
  readonly number: string;
  readonly issued: boolean;
}

export interface Supplier {
  readonly id: string;
  readonly name: string;
  readonly active: boolean;
  readonly leadTimeDays: number;
}

export interface Warehouse {
  readonly id: string;
  readonly region: string;
  readonly capacity: number;
}

export interface Session {
  readonly id: string;
  readonly userId: string;
  readonly expiresAt: string;
}

export interface Repository<T> {
  findById(id: string): T | undefined;
  findAll(): readonly T[];
  save(entity: T): void;
  delete(id: string): boolean;
}
