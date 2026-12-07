CREATE TABLE "auto_apply_settings" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"consent_receipt_id" uuid,
	"enabled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "application_events" DROP CONSTRAINT "application_events_type_ck";--> statement-breakpoint
ALTER TABLE "consent_receipts" DROP CONSTRAINT "consent_receipts_kind_ck";--> statement-breakpoint
ALTER TABLE "jobs" DROP CONSTRAINT "jobs_kind_ck";--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "outcome" text;--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "outcome_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "outcome_note" text;--> statement-breakpoint
ALTER TABLE "auto_apply_settings" ADD CONSTRAINT "auto_apply_settings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auto_apply_settings" ADD CONSTRAINT "auto_apply_settings_consent_receipt_id_user_id_fk" FOREIGN KEY ("consent_receipt_id","user_id") REFERENCES "public"."consent_receipts"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_events" ADD CONSTRAINT "application_events_type_ck" CHECK ("application_events"."type" in ('status_changed', 'draft_prepared', 'answer_confirmed', 'handoff_opened', 'manual_reported', 'manual_reconciled', 'preflight_blocked', 'attempt_prepared', 'attempt_sending', 'attempt_accepted', 'attempt_rejected', 'attempt_not_sent', 'attempt_ambiguous', 'reconcile_scheduled', 'reconcile_accepted', 'reconcile_not_found', 'reconcile_unavailable', 'receipt_stored', 'run_item_queued', 'run_item_cancelled', 'outcome_recorded', 'run_started', 'run_paused', 'run_resumed', 'run_stopping', 'run_stopped', 'run_completed', 'run_expired', 'run_cap_reached'));--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_outcome_ck" CHECK ("applications"."outcome" in ('heard_back', 'interview', 'offer', 'rejected', 'no_reply', 'withdrew'));--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_outcome_shape_ck" CHECK (("applications"."outcome" is null) = ("applications"."outcome_at" is null) and ("applications"."outcome_note" is null or "applications"."outcome" is not null) and ("applications"."outcome" is null or "applications"."status" in ('submitted', 'submitted_manual')));--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_outcome_note_ck" CHECK ("applications"."outcome_note" is null or char_length("applications"."outcome_note") <= 500);--> statement-breakpoint
ALTER TABLE "consent_receipts" ADD CONSTRAINT "consent_receipts_kind_ck" CHECK ("consent_receipts"."kind" in ('auto_run', 'profile_write', 'ai_processing', 'auto_apply'));--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_kind_ck" CHECK ("jobs"."kind" in ('cv.process', 'feed.refresh', 'search.execute', 'application.submit', 'application.reconcile', 'storage.purge', 'maintenance.sweep', 'application.prepare'));