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
 * Multi-tenant organization platform (booking + order agents sold to local businesses).
 *
 * Every row carries `organization_id`; the app always takes it from the signed-in
 * user's `organization_members` row (or, for a customer chat, from the public
 * `/o/<slug>` URL) — never from request bodies. Migration 0028 adds the
 * double-booking exclusion constraint and the row-level-security policies.
 */

export const organizationRoleEnum = pgEnum("organization_role", ["owner", "staff"]);
export const organizationStatusEnum = pgEnum("organization_status", ["active", "suspended"]);
/** draft: only the admin sees it. live: public, chat on. paused: switched off, owner keeps their data. */
/** draft: planned. setup: being connected. live: running. paused: switched off. */
export const automationStatusEnum = pgEnum("automation_status", ["draft", "setup", "live", "paused"]);
/** agent: a WhatsApp number that talks to one of the organization's agents. task: any other automation. */
export const automationKindEnum = pgEnum("automation_kind", ["agent", "task"]);
export const websiteStatusEnum = pgEnum("website_status", ["draft", "live", "paused"]);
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

/** The tenant. `slug` is the public chat link: /o/<slug>. */
export const organizations = pgTable(
  "organizations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    timezone: text("timezone").notNull().default("Asia/Kolkata"),
    /** ISO 4217. Prices are stored in minor units (paise/cents). */
    currency: text("currency").notNull().default("INR"),
    status: organizationStatusEnum("status").notNull().default("active"),
    /** Greeting, language, contact details… (validated in the app). */
    settings: jsonb("settings")
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt,
    updatedAt,
  },
  (t) => [uniqueIndex("organizations_slug_idx").on(t.slug)],
).enableRLS();

/** Who may see/manage an organization. Basis for the menu and for all data scoping. */
export const organizationMembers = pgTable(
  "organization_members",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull(),
    role: organizationRoleEnum("role").notNull().default("owner"),
    createdAt,
  },
  (t) => [
    unique("organization_members_organization_user_uq").on(t.organizationId, t.userId),
    index("organization_members_user_idx").on(t.userId),
  ],
).enableRLS();

/**
 * Pending owner/staff invites, by email. The person signs in with a magic link
 * and the invite is claimed on first sign-in (src/lib/organization-invites.ts). This
 * avoids Supabase's invite email, whose link carries tokens in the URL fragment.
 */
export const organizationInvites = pgTable(
  "organization_invites",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** Stored lower-cased. */
    email: text("email").notNull(),
    role: organizationRoleEnum("role").notNull().default("owner"),
    createdAt,
  },
  (t) => [
    unique("organization_invites_organization_email_uq").on(t.organizationId, t.email),
    index("organization_invites_email_idx").on(t.email),
  ],
).enableRLS();

/**
 * An organization's website for one agent: the agent's common template (booking site, ordering site) customised
 * to the organization. Having a website row is what "assigning the agent" means. `config` is validated in the
 * app (src/domain/websites/config.ts).
 */
export const websites = pgTable(
  "websites",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** Matches a YAML id in control-plane/agents. */
    agentId: text("agent_id").notNull(),
    status: websiteStatusEnum("status").notNull().default("draft"),
    config: jsonb("config")
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt,
    updatedAt,
  },
  (t) => [unique("websites_organization_agent_uq").on(t.organizationId, t.agentId)],
).enableRLS();

/**
 * A WhatsApp automation provided to an organization: either an agent answering on WhatsApp (optionally the
 * same agent as one of its websites) or another task (reminders, broadcasts…). A registry only for now: it
 * records what was sold and how far it is; sending real WhatsApp messages is a later milestone.
 */
export const automations = pgTable(
  "automations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    kind: automationKindEnum("kind").notNull().default("agent"),
    /** For kind = agent: which agent (a YAML id) the automation uses. */
    agentId: text("agent_id"),
    /** Optional: the website this automation goes with (e.g. "Book on WhatsApp" next to the booking site). */
    websiteId: uuid("website_id").references(() => websites.id, { onDelete: "set null" }),
    /** The WhatsApp number as shown to customers. */
    phone: text("phone").notNull().default(""),
    /** Meta's id for that number (WhatsApp Manager → API setup). Incoming messages are routed by it. */
    phoneNumberId: text("phone_number_id"),
    /** The name customers should see for the number (Meta reviews it); the shop's name. */
    displayName: text("display_name").notNull().default(""),
    /** How far adding the number to the platform's WhatsApp account has got: none → added → code_sent → registered. */
    numberStep: text("number_step").notNull().default("none"),
    /** Meta's review of the display name (from the phone_number_name_update webhook or a status refresh). */
    nameStatus: text("name_status"),
    status: automationStatusEnum("status").notNull().default("draft"),
    description: text("description").notNull().default(""),
    createdAt,
    updatedAt,
  },
  (t) => [
    index("automations_organization_idx").on(t.organizationId),
    uniqueIndex("automations_phone_number_id_idx").on(t.phoneNumberId).where(sql`${t.phoneNumberId} is not null`),
  ],
).enableRLS();

/* ─────────────────────────── booking ─────────────────────────── */

export const organizationServices = pgTable(
  "organization_services",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    durationMin: integer("duration_min").notNull(),
    priceMinor: integer("price_minor"),
    active: boolean("active").notNull().default(true),
    createdAt,
  },
  (t) => [index("organization_services_organization_idx").on(t.organizationId)],
).enableRLS();

/** Something bookable at the same time as others: a staff member, chair, table. */
export const organizationResources = pgTable(
  "organization_resources",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    active: boolean("active").notNull().default(true),
    createdAt,
  },
  (t) => [index("organization_resources_organization_idx").on(t.organizationId)],
).enableRLS();

/** Opening hours in the organization's timezone. Several rows per weekday allow a lunch break. */
export const organizationHours = pgTable(
  "organization_hours",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** 0 = Sunday … 6 = Saturday. */
    weekday: smallint("weekday").notNull(),
    opensAt: time("opens_at").notNull(),
    closesAt: time("closes_at").notNull(),
  },
  (t) => [index("organization_hours_organization_weekday_idx").on(t.organizationId, t.weekday)],
).enableRLS();

export const organizationClosures = pgTable(
  "organization_closures",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    startsOn: date("starts_on").notNull(),
    endsOn: date("ends_on").notNull(),
    reason: text("reason"),
  },
  (t) => [index("organization_closures_organization_idx").on(t.organizationId, t.startsOn)],
).enableRLS();

/* ─────────────────── customers + conversations ─────────────────── */

export const organizationCustomers = pgTable(
  "organization_customers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    phone: text("phone"),
    email: text("email"),
    createdAt,
  },
  (t) => [index("organization_customers_organization_phone_idx").on(t.organizationId, t.phone)],
).enableRLS();

/**
 * The platform's WhatsApp message templates: the fixed texts (booking confirmed, order ready…) that may be sent
 * after the 24-hour reply window. One row per template once it has been submitted to Meta; Meta approves each.
 */
export const whatsappTemplates = pgTable(
  "whatsapp_templates",
  {
    /** Our key and Meta's template name (lowercase, underscores). */
    key: text("key").primaryKey(),
    language: text("language").notNull().default("en"),
    category: text("category").notNull().default("UTILITY"),
    body: text("body").notNull(),
    /** draft | pending | approved | rejected | paused | disabled */
    status: text("status").notNull().default("draft"),
    metaTemplateId: text("meta_template_id"),
    reason: text("reason"),
    createdAt,
    updatedAt,
  },
).enableRLS();

export const conversations = pgTable(
  "conversations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    customerId: uuid("customer_id").references(() => organizationCustomers.id, {
      onDelete: "set null",
    }),
    channel: channelEnum("channel").notNull().default("web"),
    /** Web: hash of the anonymous session token. WhatsApp: the sender's number. */
    externalId: text("external_id").notNull(),
    /** WhatsApp: the business phone number id the customer wrote to, so replies go out from the same number. */
    channelAccount: text("channel_account"),
    status: text("status").notNull().default("open"),
    createdAt,
    updatedAt,
  },
  (t) => [
    index("conversations_organization_created_idx").on(t.organizationId, t.createdAt),
    uniqueIndex("conversations_organization_channel_ext_idx").on(
      t.organizationId,
      t.channel,
      t.externalId,
    ),
  ],
).enableRLS();

export const messages = pgTable(
  "messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    role: messageRoleEnum("role").notNull(),
    content: text("content").notNull(),
    /** The agent run that produced this reply (no FK: avoids a schema import cycle). */
    agentRunId: uuid("agent_run_id"),
    /** WhatsApp: the channel's own id for an inbound message (wamid…), so a webhook retry isn't processed twice. */
    externalId: text("external_id"),
    /** WhatsApp: when an outbound message (agent / owner) was handed to WhatsApp. */
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    /** WhatsApp: why an outbound message was not delivered and won't be retried. */
    deliveryError: text("delivery_error"),
    /** WhatsApp: the approved template that carries this message when the 24-hour reply window has closed ({ key, params }). */
    template: jsonb("template"),
    createdAt,
  },
  (t) => [
    index("messages_conversation_created_idx").on(t.conversationId, t.createdAt),
    uniqueIndex("messages_organization_external_idx").on(t.organizationId, t.externalId).where(sql`${t.externalId} is not null`),
  ],
).enableRLS();

export const bookings = pgTable(
  "bookings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    serviceId: uuid("service_id")
      .notNull()
      .references(() => organizationServices.id, { onDelete: "restrict" }),
    resourceId: uuid("resource_id")
      .notNull()
      .references(() => organizationResources.id, { onDelete: "restrict" }),
    customerId: uuid("customer_id")
      .notNull()
      .references(() => organizationCustomers.id, { onDelete: "restrict" }),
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
    index("bookings_organization_starts_idx").on(t.organizationId, t.startsAt),
    uniqueIndex("bookings_organization_idem_idx")
      .on(t.organizationId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} is not null`),
  ],
).enableRLS();

/* ─────────────────────────── ordering ─────────────────────────── */

export const catalogItems = pgTable(
  "catalog_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    category: text("category"),
    priceMinor: integer("price_minor").notNull(),
    available: boolean("available").notNull().default(true),
    createdAt,
  },
  (t) => [index("catalog_items_organization_idx").on(t.organizationId, t.category)],
).enableRLS();

export const orders = pgTable(
  "orders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    customerId: uuid("customer_id")
      .notNull()
      .references(() => organizationCustomers.id, { onDelete: "restrict" }),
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
    index("orders_organization_created_idx").on(t.organizationId, t.createdAt),
    uniqueIndex("orders_organization_idem_idx")
      .on(t.organizationId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} is not null`),
  ],
).enableRLS();

/** Name and price are copied from the catalog so old orders don't change when it does. */
export const orderItems = pgTable(
  "order_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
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

export type Organization = typeof organizations.$inferSelect;
export type Website = typeof websites.$inferSelect;
export type Automation = typeof automations.$inferSelect;
export type NewOrganization = typeof organizations.$inferInsert;
export type OrganizationMember = typeof organizationMembers.$inferSelect;
export type OrganizationInvite = typeof organizationInvites.$inferSelect;
export type OrganizationService = typeof organizationServices.$inferSelect;
export type Booking = typeof bookings.$inferSelect;
export type Order = typeof orders.$inferSelect;

/**
 * What each organization has used, per day and metric (messages, runs, ai_calls, input_tokens, output_tokens, streams,
 * blocked, failed_runs, model_fallbacks). `day` is the quota day (America/Los_Angeles, when Gemini's free
 * tier resets). Incremented by src/domain/usage/meter.ts; read by the owner's Usage page.
 */
export const organizationUsageDaily = pgTable(
  "organization_usage_daily",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    metric: text("metric").notNull(),
    count: bigint("count", { mode: "number" }).notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.organizationId, t.day, t.metric] })],
).enableRLS();

/** Per-organization allowances set by the platform admin. An organization without a row gets the defaults in src/domain/usage/limits.ts. */
export const organizationLimits = pgTable("organization_limits", {
  organizationId: uuid("organization_id")
    .primaryKey()
    .references(() => organizations.id, { onDelete: "cascade" }),
  /** Model calls per quota day (one customer turn is about 6). */
  aiCallsPerDay: integer("ai_calls_per_day").notNull().default(100),
  /** Customer turns (agent runs) per quota day. */
  runsPerDay: integer("runs_per_day").notNull().default(150),
  updatedAt,
}).enableRLS();
