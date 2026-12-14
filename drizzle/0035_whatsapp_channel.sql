ALTER TABLE "automations" ADD COLUMN "phone_number_id" text;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "channel_account" text;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "external_id" text;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "delivered_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "delivery_error" text;--> statement-breakpoint
CREATE UNIQUE INDEX "automations_phone_number_id_idx" ON "automations" USING btree ("phone_number_id") WHERE "automations"."phone_number_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "messages_organization_external_idx" ON "messages" USING btree ("organization_id","external_id") WHERE "messages"."external_id" is not null;