import { index, integer, table, text } from "sdk/db";

export const applications = table("applications", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  creationKey: text("creation_key").notNull().unique(),
  clientId: integer("client_id").notNull(),
  version: integer("version").notNull().default(0),
  data: text("data").notNull(),
  panelId: integer("panel_id"),
  client: text("client"),
  summaryId: integer("summary_id"),
  filesSent: integer("files_sent").notNull().default(0),
  dueAt: integer("due_at"),
  leaseUntil: integer("lease_until").notNull().default(0),
}, (t) => ({
  clientIndex: index("applications_client").on(t.clientId, t.id),
  deliveryIndex: index("applications_delivery").on(t.dueAt, t.leaseUntil),
}));

export const replyRoutes = table("reply_routes", {
  key: text("key").primaryKey(),
  orderId: integer("order_id").notNull(),
  targetId: integer("target_id").notNull(),
  side: text("side").notNull(),
});
