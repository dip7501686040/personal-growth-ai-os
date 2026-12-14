CREATE TABLE "whatsapp_templates" (
	"key" text PRIMARY KEY NOT NULL,
	"language" text DEFAULT 'en' NOT NULL,
	"category" text DEFAULT 'UTILITY' NOT NULL,
	"body" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"meta_template_id" text,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "whatsapp_templates" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "automations" ADD COLUMN "display_name" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "automations" ADD COLUMN "number_step" text DEFAULT 'none' NOT NULL;--> statement-breakpoint
ALTER TABLE "automations" ADD COLUMN "name_status" text;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "template" jsonb;