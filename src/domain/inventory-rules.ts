import type { Product } from "../storage/types.js";

export function hasStock(product: Product, quantity: number): boolean {
  return product.stock >= quantity;
}

export function reserve(product: Product, quantity: number): Product {
  return { ...product, stock: product.stock - quantity };
}

export function isLowStock(product: Product): boolean {
  return product.stock > 0 && product.stock < 5;
}
