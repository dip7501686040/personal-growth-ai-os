CREATE TABLE "shop_limits" (
	"shop_id" uuid PRIMARY KEY NOT NULL,
	"ai_calls_per_day" integer DEFAULT 100 NOT NULL,
	"runs_per_day" integer DEFAULT 150 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "shop_limits" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "shop_usage_daily" (
	"shop_id" uuid NOT NULL,
	"day" date NOT NULL,
	"metric" text NOT NULL,
	"count" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "shop_usage_daily_shop_id_day_metric_pk" PRIMARY KEY("shop_id","day","metric")
);
--> statement-breakpoint
ALTER TABLE "shop_usage_daily" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ai_usage" ADD COLUMN "shop_id" uuid;--> statement-breakpoint
ALTER TABLE "shop_limits" ADD CONSTRAINT "shop_limits_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shop_usage_daily" ADD CONSTRAINT "shop_usage_daily_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_usage_shop_created_idx" ON "ai_usage" USING btree ("shop_id","created_at");
--> statement-breakpoint
-- Shop members may read their own shop's usage and allowances (the app itself connects with a privileged role).
CREATE POLICY "members can read" ON "shop_usage_daily" FOR SELECT TO authenticated USING (public.is_shop_member("shop_id"));
--> statement-breakpoint
CREATE POLICY "members can read" ON "shop_limits" FOR SELECT TO authenticated USING (public.is_shop_member("shop_id"));
--> statement-breakpoint
-- Calls made before this migration: attribute shop-chat calls to their shop through the run.
UPDATE "ai_usage" u SET "shop_id" = r."shop_id" FROM "agent_runs" r WHERE u."agent_run_id" = r."id" AND r."shop_id" IS NOT NULL AND u."shop_id" IS NULL;
--> statement-breakpoint
-- The old per-shop `daily_run_cap` setting becomes `shop_limits.runs_per_day`.
INSERT INTO "shop_limits" ("shop_id", "runs_per_day")
SELECT "id", COALESCE(NULLIF(("settings"->>'daily_run_cap'), '')::int, 150) FROM "shops"
ON CONFLICT ("shop_id") DO NOTHING;
