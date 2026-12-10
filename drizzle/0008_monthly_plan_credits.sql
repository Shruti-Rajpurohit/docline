ALTER TABLE "organizations" ALTER COLUMN "plan" SET DEFAULT 'free';--> statement-breakpoint
ALTER TABLE "organizations" ALTER COLUMN "run_credits" SET DEFAULT 5;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "credits_reset_at" timestamp with time zone DEFAULT now() + interval '1 month' NOT NULL;--> statement-breakpoint
UPDATE "organizations"
SET "plan" = CASE
  WHEN "plan" = 'trial' THEN 'free'
  WHEN "plan" = 'starter_pack' THEN 'starter'
  WHEN "plan" = 'growth' THEN 'enterprise'
  ELSE "plan"
END,
"credits_reset_at" = now();