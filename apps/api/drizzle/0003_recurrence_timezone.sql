ALTER TABLE "events" ADD COLUMN "timezone" varchar(100);--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "timezone" varchar(100);--> statement-breakpoint
-- Existing series were created at a time of day and weekday on their owner's
-- calendar, so they repeat in the owner's timezone.
UPDATE "events" SET "timezone" = "users"."timezone" FROM "users" WHERE "events"."user_id" = "users"."id" AND "events"."rrule" IS NOT NULL;--> statement-breakpoint
UPDATE "tasks" SET "timezone" = "users"."timezone" FROM "users" WHERE "tasks"."user_id" = "users"."id" AND "tasks"."rrule" IS NOT NULL;
