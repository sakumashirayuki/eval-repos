import { Application } from "./http/app.js";
import { registerAuth } from "./routes/auth.js";
import { registerCarts } from "./routes/carts.js";
import { registerCatalog } from "./routes/catalog.js";
import { registerCoupons } from "./routes/coupons.js";
import { registerInventory } from "./routes/inventory.js";
import { registerInvoices } from "./routes/invoices.js";
import { registerLegacyExport } from "./routes/legacy-export.js";
import { registerNotifications } from "./routes/notifications.js";
import { registerOrders } from "./routes/orders.js";
import { registerPayments } from "./routes/payments.js";
import { registerRefunds } from "./routes/refunds.js";
import { registerReports } from "./routes/reports.js";
import { registerReviews } from "./routes/reviews.js";
import { registerSessions } from "./routes/sessions.js";
import { registerShipping } from "./routes/shipping.js";
import { registerSuppliers } from "./routes/suppliers.js";
import { registerUsers } from "./routes/users.js";
import { registerWarehouses } from "./routes/warehouses.js";
import { createStorage, type Storage } from "./storage/index.js";

export function createApp(storage: Storage = createStorage()): Application {
  const app = new Application();
  registerAuth(app, storage);
  registerCarts(app, storage);
  registerCatalog(app, storage);
  registerCoupons(app, storage);
  registerInventory(app, storage);
  registerInvoices(app, storage);
  registerLegacyExport(app, storage);
  registerNotifications(app, storage);
  registerOrders(app, storage);
  registerPayments(app, storage);
  registerRefunds(app, storage);
  registerReports(app, storage);
  registerReviews(app, storage);
  registerSessions(app, storage);
  registerShipping(app, storage);
  registerSuppliers(app, storage);
  registerUsers(app, storage);
  registerWarehouses(app, storage);
  return app;
}

export { createStorage };
export type { Storage };
