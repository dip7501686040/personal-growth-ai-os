import { sql } from "drizzle-orm";
import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  bigint,
  pgTable,
  primaryKey,
  smallint,
  text,
  time,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, updatedAt } from "./_shared";

/**
 * Multi-tenant shop platform (booking + order agents sold to local businesses).
 *
 * Every row carries `shop_id`; the app always takes it from the signed-in
 * user's `shop_members` row (or, for a customer chat, from the public
 * `/s/<slug>` URL) — never from request bodies. Migration 0028 adds the
 * double-booking exclusion constraint and the row-level-security policies.
 */

export const shopRoleEnum = pgEnum("shop_role", ["owner", "staff"]);
export const shopStatusEnum = pgEnum("shop_status", ["active", "suspended"]);
export const bookingStatusEnum = pgEnum("booking_status", [
  "pending",
  "confirmed",
  "cancelled",
  "completed",
  "no_show",
]);
export const orderStatusEnum = pgEnum("order_status", [
  "pending",
  "accepted",
  "rejected",
  "preparing",
  "ready",
  "completed",
  "cancelled",
]);
export const fulfillmentEnum = pgEnum("fulfillment", ["pickup", "delivery"]);
export const channelEnum = pgEnum("chat_channel", ["web", "whatsapp"]);
export const messageRoleEnum = pgEnum("message_role", [
  "customer",
  "agent",
  "owner",
  "system",
]);

/** The tenant. `slug` is the public chat link: /s/<slug>. */
export const shops = pgTable(
  "shops",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    timezone: text("timezone").notNull().default("Asia/Kolkata"),
    /** ISO 4217. Prices are stored in minor units (paise/cents). */
    currency: text("currency").notNull().default("INR"),
    status: shopStatusEnum("status").notNull().default("active"),
    /** Greeting, language, contact details… (validated in the app). */
    settings: jsonb("settings")
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt,
    updatedAt,
  },
  (t) => [uniqueIndex("shops_slug_idx").on(t.slug)],
).enableRLS();

/** Who may see/manage a shop. Basis for the menu and for all data scoping. */
export const shopMembers = pgTable(
  "shop_members",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull(),
    role: shopRoleEnum("role").notNull().default("owner"),
    createdAt,
  },
  (t) => [
    unique("shop_members_shop_user_uq").on(t.shopId, t.userId),
    index("shop_members_user_idx").on(t.userId),
  ],
).enableRLS();

/**
 * Pending owner/staff invites, by email. The person signs in with a magic link
 * and the invite is claimed on first sign-in (src/lib/shop-invites.ts). This
 * avoids Supabase's invite email, whose link carries tokens in the URL fragment.
 */
export const shopInvites = pgTable(
  "shop_invites",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    /** Stored lower-cased. */
    email: text("email").notNull(),
    role: shopRoleEnum("role").notNull().default("owner"),
    createdAt,
  },
  (t) => [
    unique("shop_invites_shop_email_uq").on(t.shopId, t.email),
    index("shop_invites_email_idx").on(t.email),
  ],
).enableRLS();

/** Which agents a shop has. `agent_id` matches a YAML id in control-plane/agents. */
export const shopAgents = pgTable(
  "shop_agents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    agentId: text("agent_id").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    /** Per-shop overrides the agent's YAML allows (greeting, limits…). */
    config: jsonb("config")
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt,
  },
  (t) => [unique("shop_agents_shop_agent_uq").on(t.shopId, t.agentId)],
).enableRLS();

/* ─────────────────────────── booking ─────────────────────────── */

export const shopServices = pgTable(
  "shop_services",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    durationMin: integer("duration_min").notNull(),
    priceMinor: integer("price_minor"),
    active: boolean("active").notNull().default(true),
    createdAt,
  },
  (t) => [index("shop_services_shop_idx").on(t.shopId)],
).enableRLS();

/** Something bookable at the same time as others: a staff member, chair, table. */
export const shopResources = pgTable(
  "shop_resources",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    active: boolean("active").notNull().default(true),
    createdAt,
  },
  (t) => [index("shop_resources_shop_idx").on(t.shopId)],
).enableRLS();

/** Opening hours in the shop's timezone. Several rows per weekday allow a lunch break. */
export const shopHours = pgTable(
  "shop_hours",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    /** 0 = Sunday … 6 = Saturday. */
    weekday: smallint("weekday").notNull(),
    opensAt: time("opens_at").notNull(),
    closesAt: time("closes_at").notNull(),
  },
  (t) => [index("shop_hours_shop_weekday_idx").on(t.shopId, t.weekday)],
).enableRLS();

export const shopClosures = pgTable(
  "shop_closures",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    startsOn: date("starts_on").notNull(),
    endsOn: date("ends_on").notNull(),
    reason: text("reason"),
  },
  (t) => [index("shop_closures_shop_idx").on(t.shopId, t.startsOn)],
).enableRLS();

/* ─────────────────── customers + conversations ─────────────────── */

export const shopCustomers = pgTable(
  "shop_customers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    phone: text("phone"),
    email: text("email"),
    createdAt,
  },
  (t) => [index("shop_customers_shop_phone_idx").on(t.shopId, t.phone)],
).enableRLS();

export const conversations = pgTable(
  "conversations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    customerId: uuid("customer_id").references(() => shopCustomers.id, {
      onDelete: "set null",
    }),
    channel: channelEnum("channel").notNull().default("web"),
    /** Web: hash of the anonymous session token. WhatsApp: the sender's number. */
    externalId: text("external_id").notNull(),
    status: text("status").notNull().default("open"),
    createdAt,
    updatedAt,
  },
  (t) => [
    index("conversations_shop_created_idx").on(t.shopId, t.createdAt),
    uniqueIndex("conversations_shop_channel_ext_idx").on(
      t.shopId,
      t.channel,
      t.externalId,
    ),
  ],
).enableRLS();

export const messages = pgTable(
  "messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    role: messageRoleEnum("role").notNull(),
    content: text("content").notNull(),
    /** The agent run that produced this reply (no FK: avoids a schema import cycle). */
    agentRunId: uuid("agent_run_id"),
    createdAt,
  },
  (t) => [index("messages_conversation_created_idx").on(t.conversationId, t.createdAt)],
).enableRLS();

export const bookings = pgTable(
  "bookings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    serviceId: uuid("service_id")
      .notNull()
      .references(() => shopServices.id, { onDelete: "restrict" }),
    resourceId: uuid("resource_id")
      .notNull()
      .references(() => shopResources.id, { onDelete: "restrict" }),
    customerId: uuid("customer_id")
      .notNull()
      .references(() => shopCustomers.id, { onDelete: "restrict" }),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    status: bookingStatusEnum("status").notNull().default("pending"),
    notes: text("notes"),
    conversationId: uuid("conversation_id").references(() => conversations.id, {
      onDelete: "set null",
    }),
    agentRunId: uuid("agent_run_id"),
    /** Makes a retried agent tool call create one booking, not two. */
    idempotencyKey: text("idempotency_key"),
    createdAt,
    updatedAt,
  },
  (t) => [
    index("bookings_shop_starts_idx").on(t.shopId, t.startsAt),
    uniqueIndex("bookings_shop_idem_idx")
      .on(t.shopId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} is not null`),
  ],
).enableRLS();

/* ─────────────────────────── ordering ─────────────────────────── */

export const catalogItems = pgTable(
  "catalog_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    category: text("category"),
    priceMinor: integer("price_minor").notNull(),
    available: boolean("available").notNull().default(true),
    createdAt,
  },
  (t) => [index("catalog_items_shop_idx").on(t.shopId, t.category)],
).enableRLS();

export const orders = pgTable(
  "orders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    customerId: uuid("customer_id")
      .notNull()
      .references(() => shopCustomers.id, { onDelete: "restrict" }),
    status: orderStatusEnum("status").notNull().default("pending"),
    fulfillment: fulfillmentEnum("fulfillment").notNull().default("pickup"),
    totalMinor: integer("total_minor").notNull(),
    notes: text("notes"),
    conversationId: uuid("conversation_id").references(() => conversations.id, {
      onDelete: "set null",
    }),
    agentRunId: uuid("agent_run_id"),
    idempotencyKey: text("idempotency_key"),
    createdAt,
    updatedAt,
  },
  (t) => [
    index("orders_shop_created_idx").on(t.shopId, t.createdAt),
    uniqueIndex("orders_shop_idem_idx")
      .on(t.shopId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} is not null`),
  ],
).enableRLS();

/** Name and price are copied from the catalog so old orders don't change when it does. */
export const orderItems = pgTable(
  "order_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    itemId: uuid("item_id").references(() => catalogItems.id, {
      onDelete: "set null",
    }),
    nameSnapshot: text("name_snapshot").notNull(),
    unitPriceMinor: integer("unit_price_minor").notNull(),
    quantity: integer("quantity").notNull(),
  },
  (t) => [index("order_items_order_idx").on(t.orderId)],
).enableRLS();

export type Shop = typeof shops.$inferSelect;
export type NewShop = typeof shops.$inferInsert;
export type ShopMember = typeof shopMembers.$inferSelect;
export type ShopAgent = typeof shopAgents.$inferSelect;
export type ShopInvite = typeof shopInvites.$inferSelect;
export type ShopService = typeof shopServices.$inferSelect;
export type Booking = typeof bookings.$inferSelect;
export type Order = typeof orders.$inferSelect;

/**
 * What each shop has used, per day and metric (messages, runs, ai_calls, input_tokens, output_tokens, streams,
 * blocked, failed_runs, model_fallbacks). `day` is the quota day (America/Los_Angeles, when Gemini's free
 * tier resets). Incremented by src/domain/usage/meter.ts; read by the owner's Usage page.
 */
export const shopUsageDaily = pgTable(
  "shop_usage_daily",
  {
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    metric: text("metric").notNull(),
    count: bigint("count", { mode: "number" }).notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.shopId, t.day, t.metric] })],
).enableRLS();

/** Per-shop allowances set by the platform admin. A shop without a row gets the defaults in src/domain/usage/limits.ts. */
export const shopLimits = pgTable("shop_limits", {
  shopId: uuid("shop_id")
    .primaryKey()
    .references(() => shops.id, { onDelete: "cascade" }),
  /** Model calls per quota day (one customer turn is about 6). */
  aiCallsPerDay: integer("ai_calls_per_day").notNull().default(100),
  /** Customer turns (agent runs) per quota day. */
  runsPerDay: integer("runs_per_day").notNull().default(150),
  updatedAt,
}).enableRLS();
