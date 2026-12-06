CREATE TABLE "application_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"application_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"run_id" uuid,
	"attempt_no" integer NOT NULL,
	"idempotency_key" text NOT NULL,
	"provider" text NOT NULL,
	"tenant" text NOT NULL,
	"source_job_id" text NOT NULL,
	"draft_version" integer NOT NULL,
	"form_revision" text NOT NULL,
	"status" text DEFAULT 'prepared' NOT NULL,
	"request_hash" text NOT NULL,
	"prepared_at" timestamp with time zone NOT NULL,
	"sending_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"error_code" text,
	"reconcile_attempts" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "application_attempts_application_id_attempt_no_uq" UNIQUE("application_id","attempt_no"),
	CONSTRAINT "application_attempts_id_application_id_uq" UNIQUE("id","application_id"),
	CONSTRAINT "application_attempts_status_ck" CHECK ("application_attempts"."status" in ('prepared', 'sending', 'accepted', 'rejected', 'failed_transport', 'unknown')),
	CONSTRAINT "application_attempts_provider_ck" CHECK ("application_attempts"."provider" in ('greenhouse', 'lever', 'ashby', 'sample_employer', 'manual'))
);
--> statement-breakpoint
CREATE TABLE "application_drafts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"application_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"cv_asset_id" uuid,
	"profile_revision_id" uuid,
	"posting_revision" text NOT NULL,
	"form_revision" text,
	"form_schema" jsonb,
	"answers" jsonb NOT NULL,
	"expected_fields" jsonb NOT NULL,
	"consent_checklist" jsonb NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "application_drafts_application_id_version_uq" UNIQUE("application_id","version"),
	CONSTRAINT "application_drafts_status_ck" CHECK ("application_drafts"."status" in ('ready', 'needs_review', 'superseded'))
);
--> statement-breakpoint
CREATE TABLE "application_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"seq" bigint GENERATED ALWAYS AS IDENTITY (sequence name "application_events_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"user_id" uuid NOT NULL,
	"application_id" uuid,
	"run_id" uuid,
	"type" text NOT NULL,
	"from_status" text,
	"to_status" text,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "application_events_seq_uq" UNIQUE("seq"),
	CONSTRAINT "application_events_type_ck" CHECK ("application_events"."type" in ('status_changed', 'draft_prepared', 'answer_confirmed', 'handoff_opened', 'manual_reported', 'manual_reconciled', 'preflight_blocked', 'attempt_prepared', 'attempt_sending', 'attempt_accepted', 'attempt_rejected', 'attempt_not_sent', 'attempt_ambiguous', 'reconcile_scheduled', 'reconcile_accepted', 'reconcile_not_found', 'reconcile_unavailable', 'receipt_stored', 'run_item_queued', 'run_item_cancelled', 'run_started', 'run_paused', 'run_resumed', 'run_stopping', 'run_stopped', 'run_completed', 'run_expired', 'run_cap_reached')),
	CONSTRAINT "application_events_from_status_ck" CHECK ("application_events"."from_status" in ('discovered', 'shortlisted', 'draft_ready', 'needs_review', 'queued', 'submitting', 'submitted', 'submitted_manual', 'skipped', 'failed_retryable', 'failed_final', 'unknown_outcome')),
	CONSTRAINT "application_events_to_status_ck" CHECK ("application_events"."to_status" in ('discovered', 'shortlisted', 'draft_ready', 'needs_review', 'queued', 'submitting', 'submitted', 'submitted_manual', 'skipped', 'failed_retryable', 'failed_final', 'unknown_outcome')),
	CONSTRAINT "application_events_subject_ck" CHECK (case when "application_events"."type" in ('run_started', 'run_paused', 'run_resumed', 'run_stopping', 'run_stopped', 'run_completed', 'run_expired', 'run_cap_reached') then "application_events"."run_id" is not null and "application_events"."application_id" is null else "application_events"."application_id" is not null end)
);
--> statement-breakpoint
CREATE TABLE "applications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"canonical_job_id" uuid NOT NULL,
	"status" text DEFAULT 'discovered' NOT NULL,
	"status_reason" text,
	"mode" text,
	"current_draft_id" uuid,
	"run_id" uuid,
	"submitted_at" timestamp with time zone,
	"manual_reported_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "applications_user_id_canonical_job_id_uq" UNIQUE("user_id","canonical_job_id"),
	CONSTRAINT "applications_id_user_id_uq" UNIQUE("id","user_id"),
	CONSTRAINT "applications_status_ck" CHECK ("applications"."status" in ('discovered', 'shortlisted', 'draft_ready', 'needs_review', 'queued', 'submitting', 'submitted', 'submitted_manual', 'skipped', 'failed_retryable', 'failed_final', 'unknown_outcome')),
	CONSTRAINT "applications_mode_ck" CHECK ("applications"."mode" in ('manual', 'auto'))
);
--> statement-breakpoint
CREATE TABLE "auto_run_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "auto_run_items_run_id_application_id_uq" UNIQUE("run_id","application_id"),
	CONSTRAINT "auto_run_items_state_ck" CHECK ("auto_run_items"."state" in ('pending', 'in_flight', 'done', 'review', 'cancelled', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "auto_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"consent_receipt_id" uuid NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"per_run_cap" integer NOT NULL,
	"per_day_cap" integer NOT NULL,
	"cv_asset_id" uuid,
	"rules_snapshot" jsonb NOT NULL,
	"sent_count" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"paused_at" timestamp with time zone,
	"stopped_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "auto_runs_id_user_id_uq" UNIQUE("id","user_id"),
	CONSTRAINT "auto_runs_status_ck" CHECK ("auto_runs"."status" in ('active', 'paused', 'stopping', 'stopped', 'completed', 'expired')),
	CONSTRAINT "auto_runs_caps_ck" CHECK ("auto_runs"."per_run_cap" >= 0 and "auto_runs"."per_day_cap" >= 0),
	CONSTRAINT "auto_runs_sent_count_ck" CHECK ("auto_runs"."sent_count" >= 0 and "auto_runs"."sent_count" <= "auto_runs"."per_run_cap")
);
--> statement-breakpoint
CREATE TABLE "consent_receipts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"scope" jsonb NOT NULL,
	"text_version" text NOT NULL,
	"granted_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "consent_receipts_id_user_id_uq" UNIQUE("id","user_id"),
	CONSTRAINT "consent_receipts_kind_ck" CHECK ("consent_receipts"."kind" in ('auto_run', 'profile_write', 'ai_processing'))
);
--> statement-breakpoint
CREATE TABLE "kill_switches" (
	"scope" text PRIMARY KEY NOT NULL,
	"engaged" boolean DEFAULT false NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"updated_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "kill_switches_scope_ck" CHECK ("kill_switches"."scope" in ('global', 'provider:greenhouse', 'provider:lever', 'provider:ashby', 'provider:sample_employer', 'provider:manual'))
);
--> statement-breakpoint
CREATE TABLE "provider_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text NOT NULL,
	"tenant" text NOT NULL,
	"capability" text NOT NULL,
	"scope" jsonb NOT NULL,
	"environment" text NOT NULL,
	"is_fixture" boolean DEFAULT false NOT NULL,
	"granted_by" text NOT NULL,
	"evidence_ref" text NOT NULL,
	"granted_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "provider_grants_provider_ck" CHECK ("provider_grants"."provider" in ('greenhouse', 'lever', 'ashby', 'sample_employer', 'manual')),
	CONSTRAINT "provider_grants_capability_ck" CHECK ("provider_grants"."capability" in ('discover', 'readQuestions', 'profileWrite', 'submit', 'reconcile')),
	CONSTRAINT "provider_grants_environment_ck" CHECK ("provider_grants"."environment" in ('development', 'test', 'staging', 'production'))
);
--> statement-breakpoint
CREATE TABLE "provider_receipts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"attempt_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"tenant" text NOT NULL,
	"provider_receipt_id" text NOT NULL,
	"accepted_at" timestamp with time zone NOT NULL,
	"summary" jsonb NOT NULL,
	"reconciled" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "provider_receipts_attempt_id_uq" UNIQUE("attempt_id"),
	CONSTRAINT "provider_receipts_application_id_uq" UNIQUE("application_id"),
	CONSTRAINT "provider_receipts_provider_tenant_receipt_id_uq" UNIQUE("provider","tenant","provider_receipt_id"),
	CONSTRAINT "provider_receipts_provider_ck" CHECK ("provider_receipts"."provider" in ('greenhouse', 'lever', 'ashby', 'sample_employer', 'manual'))
);
--> statement-breakpoint
CREATE TABLE "user_daily_counters" (
	"user_id" uuid NOT NULL,
	"day" date NOT NULL,
	"sent_count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "user_daily_counters_pk" PRIMARY KEY("user_id","day"),
	CONSTRAINT "user_daily_counters_sent_count_ck" CHECK ("user_daily_counters"."sent_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "canonical_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" uuid,
	"source_kind" text NOT NULL,
	"company" text NOT NULL,
	"company_norm" text NOT NULL,
	"title" text NOT NULL,
	"title_norm" text NOT NULL,
	"location_text" text,
	"city" text,
	"country" text,
	"work_mode" text,
	"employment_type" text,
	"description_text" text NOT NULL,
	"compensation" jsonb,
	"requisition_id" text,
	"route_type" text NOT NULL,
	"route_evidence" jsonb NOT NULL,
	"original_url" text NOT NULL,
	"apply_url" text,
	"status" text DEFAULT 'active' NOT NULL,
	"posting_revision" text NOT NULL,
	"first_seen_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	"missing_since" timestamp with time zone,
	"expired_at" timestamp with time zone,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "canonical_jobs_source_kind_ck" CHECK ("canonical_jobs"."source_kind" in ('feed', 'manual')),
	CONSTRAINT "canonical_jobs_work_mode_ck" CHECK ("canonical_jobs"."work_mode" in ('remote', 'hybrid', 'onsite')),
	CONSTRAINT "canonical_jobs_employment_type_ck" CHECK ("canonical_jobs"."employment_type" in ('full_time', 'part_time', 'contract', 'temporary', 'internship', 'freelance')),
	CONSTRAINT "canonical_jobs_route_type_ck" CHECK ("canonical_jobs"."route_type" in ('native', 'external', 'unknown')),
	CONSTRAINT "canonical_jobs_status_ck" CHECK ("canonical_jobs"."status" in ('active', 'stale', 'expired')),
	CONSTRAINT "canonical_jobs_owner_ck" CHECK (("canonical_jobs"."source_kind" = 'manual') = ("canonical_jobs"."owner_user_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "job_source_aliases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"canonical_job_id" uuid NOT NULL,
	"board_id" uuid,
	"owner_user_id" uuid,
	"provider" text NOT NULL,
	"tenant" text NOT NULL,
	"source_job_id" text NOT NULL,
	"canonical_url" text NOT NULL,
	"url_hash" text NOT NULL,
	"requisition_key" text,
	"last_seen_at" timestamp with time zone NOT NULL,
	"missing_since" timestamp with time zone,
	"successful_refreshes_while_missing" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_source_aliases_provider_tenant_source_job_id_uq" UNIQUE NULLS NOT DISTINCT("provider","tenant","source_job_id","owner_user_id"),
	CONSTRAINT "job_source_aliases_provider_ck" CHECK ("job_source_aliases"."provider" in ('greenhouse', 'lever', 'ashby', 'sample_employer', 'manual')),
	CONSTRAINT "job_source_aliases_owner_ck" CHECK (("job_source_aliases"."provider" = 'manual') = ("job_source_aliases"."owner_user_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "search_results" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"canonical_job_id" uuid NOT NULL,
	"rank" integer NOT NULL,
	"score" numeric(5, 1) NOT NULL,
	"coverage" numeric(4, 3) NOT NULL,
	"classification" text NOT NULL,
	"match" jsonb NOT NULL,
	"probable_duplicate_of" uuid,
	"alias_count" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "search_results_run_id_canonical_job_id_uq" UNIQUE("run_id","canonical_job_id"),
	CONSTRAINT "search_results_classification_ck" CHECK ("search_results"."classification" in ('ready', 'needs_review', 'excluded'))
);
--> statement-breakpoint
CREATE TABLE "search_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"params" jsonb NOT NULL,
	"coverage" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"counts" jsonb NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"error_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "search_runs_id_user_id_uq" UNIQUE("id","user_id"),
	CONSTRAINT "search_runs_status_ck" CHECK ("search_runs"."status" in ('queued', 'running', 'completed', 'partial', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "source_boards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text NOT NULL,
	"tenant" text NOT NULL,
	"company_name" text NOT NULL,
	"region" text,
	"enabled" boolean DEFAULT false NOT NULL,
	"allowed_use_note" text DEFAULT '' NOT NULL,
	"allowed_use_confirmed_at" timestamp with time zone,
	"is_fixture" boolean DEFAULT false NOT NULL,
	"refresh_interval_seconds" integer DEFAULT 3600 NOT NULL,
	"last_refresh_started_at" timestamp with time zone,
	"last_refresh_succeeded_at" timestamp with time zone,
	"last_refresh_failed_at" timestamp with time zone,
	"last_error_code" text,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"successful_refreshes" integer DEFAULT 0 NOT NULL,
	"etag" text,
	"posting_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "source_boards_provider_tenant_uq" UNIQUE("provider","tenant"),
	CONSTRAINT "source_boards_provider_ck" CHECK ("source_boards"."provider" in ('greenhouse', 'lever', 'ashby', 'sample_employer', 'manual')),
	CONSTRAINT "source_boards_refresh_interval_seconds_ck" CHECK ("source_boards"."refresh_interval_seconds" > 0)
);
--> statement-breakpoint
CREATE TABLE "user_job_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"canonical_job_id" uuid NOT NULL,
	"merged_into_job_id" uuid,
	"route_label" text,
	"route_labelled_at" timestamp with time zone,
	"dismissed_duplicate_of" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_job_links_user_id_canonical_job_id_uq" UNIQUE("user_id","canonical_job_id"),
	CONSTRAINT "user_job_links_route_label_ck" CHECK ("user_job_links"."route_label" in ('native', 'external'))
);
--> statement-breakpoint
CREATE TABLE "audit_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid,
	"type" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"request_id" text,
	"meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "auth_refresh_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"replaced_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "auth_refresh_tokens_token_hash_uq" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "auth_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"access_token_hash" text NOT NULL,
	"access_expires_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"last_used_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoke_reason" text,
	"client_origin" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "auth_sessions_access_token_hash_uq" UNIQUE("access_token_hash")
);
--> statement-breakpoint
CREATE TABLE "auth_transactions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text NOT NULL,
	"state_hash" text NOT NULL,
	"nonce" text NOT NULL,
	"idp_code_verifier" text,
	"ext_redirect_uri" text NOT NULL,
	"ext_state" text NOT NULL,
	"ext_code_challenge" text NOT NULL,
	"browser_binding_hash" text,
	"user_id" uuid,
	"handoff_code_hash" text,
	"handoff_expires_at" timestamp with time zone,
	"state_consumed_at" timestamp with time zone,
	"redeemed_at" timestamp with time zone,
	"error_code" text,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "auth_transactions_state_hash_uq" UNIQUE("state_hash"),
	CONSTRAINT "auth_transactions_handoff_code_hash_uq" UNIQUE("handoff_code_hash"),
	CONSTRAINT "auth_transactions_provider_ck" CHECK ("auth_transactions"."provider" in ('google', 'dev'))
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"issuer" text NOT NULL,
	"subject" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"display_name" text,
	"status" text DEFAULT 'active' NOT NULL,
	"last_login_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_issuer_subject_uq" UNIQUE("issuer","subject"),
	CONSTRAINT "users_status_ck" CHECK ("users"."status" in ('active', 'deleting'))
);
--> statement-breakpoint
CREATE TABLE "account_deletions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_ref_hash" text NOT NULL,
	"requested_at" timestamp with time zone NOT NULL,
	"completed_at" timestamp with time zone,
	"objects_purged" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "idempotency_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"route_id" text NOT NULL,
	"key" text NOT NULL,
	"request_hash" text NOT NULL,
	"response_status" integer,
	"response_body" jsonb,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "idempotency_keys_user_id_route_id_key_uq" UNIQUE("user_id","route_id","key")
);
--> statement-breakpoint
CREATE TABLE "jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"priority" integer DEFAULT 0 NOT NULL,
	"run_at" timestamp with time zone NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 5 NOT NULL,
	"locked_by" text,
	"locked_until" timestamp with time zone,
	"dedupe_key" text,
	"last_error" text,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "jobs_kind_ck" CHECK ("jobs"."kind" in ('cv.process', 'feed.refresh', 'search.execute', 'application.submit', 'application.reconcile', 'storage.purge', 'maintenance.sweep')),
	CONSTRAINT "jobs_status_ck" CHECK ("jobs"."status" in ('queued', 'running', 'succeeded', 'failed', 'dead')),
	CONSTRAINT "jobs_attempts_ck" CHECK ("jobs"."attempts" >= 0 and "jobs"."max_attempts" >= 1 and "jobs"."attempts" <= "jobs"."max_attempts"),
	CONSTRAINT "jobs_running_lease_ck" CHECK (("jobs"."status" = 'running') = ("jobs"."locked_until" is not null and "jobs"."locked_by" is not null))
);
--> statement-breakpoint
CREATE TABLE "candidate_profiles" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"active_cv_asset_id" uuid,
	"questionnaire_completed_at" timestamp with time zone,
	"onboarding" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cv_assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"version_no" integer NOT NULL,
	"original_filename" text NOT NULL,
	"declared_mime" text NOT NULL,
	"detected_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"sha256" text NOT NULL,
	"storage_key" text NOT NULL,
	"status" text DEFAULT 'quarantined' NOT NULL,
	"status_reason" text,
	"scan" jsonb,
	"page_count" integer,
	"text_chars" integer,
	"parsed_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cv_assets_user_id_version_no_uq" UNIQUE("user_id","version_no"),
	CONSTRAINT "cv_assets_id_user_id_uq" UNIQUE("id","user_id"),
	CONSTRAINT "cv_assets_detected_type_ck" CHECK ("cv_assets"."detected_type" in ('pdf', 'docx')),
	CONSTRAINT "cv_assets_status_ck" CHECK ("cv_assets"."status" in ('quarantined', 'scanning', 'parsing', 'parsed', 'needs_manual', 'rejected', 'failed')),
	CONSTRAINT "cv_assets_size_bytes_ck" CHECK ("cv_assets"."size_bytes" >= 0)
);
--> statement-breakpoint
CREATE TABLE "cv_extractions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"cv_asset_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"parser_version" text NOT NULL,
	"data" jsonb NOT NULL,
	"warnings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"proposal_status" text DEFAULT 'pending' NOT NULL,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cv_extractions_cv_asset_id_uq" UNIQUE("cv_asset_id"),
	CONSTRAINT "cv_extractions_proposal_status_ck" CHECK ("cv_extractions"."proposal_status" in ('pending', 'applied', 'dismissed'))
);
--> statement-breakpoint
CREATE TABLE "profile_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"revision_no" integer NOT NULL,
	"status" text NOT NULL,
	"data" jsonb NOT NULL,
	"based_on_cv_asset_id" uuid,
	"approved_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "profile_revisions_user_id_revision_no_uq" UNIQUE("user_id","revision_no"),
	CONSTRAINT "profile_revisions_id_user_id_uq" UNIQUE("id","user_id"),
	CONSTRAINT "profile_revisions_status_ck" CHECK ("profile_revisions"."status" in ('draft', 'approved', 'superseded'))
);
--> statement-breakpoint
CREATE TABLE "search_preferences" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"data" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "verified_answers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"key" text NOT NULL,
	"scope" jsonb NOT NULL,
	"scope_hash" text NOT NULL,
	"state" text NOT NULL,
	"value" jsonb,
	"source" text NOT NULL,
	"reuse_permission" text NOT NULL,
	"approved_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone,
	"superseded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "verified_answers_key_ck" CHECK ("verified_answers"."key" in ('relocation', 'compensation.expected', 'compensation.current', 'notice_period', 'earliest_start', 'experience.total', 'experience.skill', 'work_authorization', 'sponsorship_required', 'custom')),
	CONSTRAINT "verified_answers_state_ck" CHECK ("verified_answers"."state" in ('answered', 'prefer_not_to_say', 'unknown')),
	CONSTRAINT "verified_answers_source_ck" CHECK ("verified_answers"."source" in ('user', 'cv_evidence', 'derived_conversion')),
	CONSTRAINT "verified_answers_reuse_permission_ck" CHECK ("verified_answers"."reuse_permission" in ('always', 'ask_each_time', 'never'))
);
--> statement-breakpoint
ALTER TABLE "application_attempts" ADD CONSTRAINT "application_attempts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_attempts" ADD CONSTRAINT "application_attempts_application_id_user_id_fk" FOREIGN KEY ("application_id","user_id") REFERENCES "public"."applications"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_drafts" ADD CONSTRAINT "application_drafts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_drafts" ADD CONSTRAINT "application_drafts_cv_asset_id_cv_assets_id_fk" FOREIGN KEY ("cv_asset_id") REFERENCES "public"."cv_assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_drafts" ADD CONSTRAINT "application_drafts_profile_revision_id_profile_revisions_id_fk" FOREIGN KEY ("profile_revision_id") REFERENCES "public"."profile_revisions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_drafts" ADD CONSTRAINT "application_drafts_application_id_user_id_fk" FOREIGN KEY ("application_id","user_id") REFERENCES "public"."applications"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_events" ADD CONSTRAINT "application_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_events" ADD CONSTRAINT "application_events_application_id_user_id_fk" FOREIGN KEY ("application_id","user_id") REFERENCES "public"."applications"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_events" ADD CONSTRAINT "application_events_run_id_user_id_fk" FOREIGN KEY ("run_id","user_id") REFERENCES "public"."auto_runs"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_canonical_job_id_canonical_jobs_id_fk" FOREIGN KEY ("canonical_job_id") REFERENCES "public"."canonical_jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auto_run_items" ADD CONSTRAINT "auto_run_items_run_id_auto_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."auto_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auto_run_items" ADD CONSTRAINT "auto_run_items_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auto_runs" ADD CONSTRAINT "auto_runs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auto_runs" ADD CONSTRAINT "auto_runs_cv_asset_id_cv_assets_id_fk" FOREIGN KEY ("cv_asset_id") REFERENCES "public"."cv_assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auto_runs" ADD CONSTRAINT "auto_runs_consent_receipt_id_user_id_fk" FOREIGN KEY ("consent_receipt_id","user_id") REFERENCES "public"."consent_receipts"("id","user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consent_receipts" ADD CONSTRAINT "consent_receipts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_receipts" ADD CONSTRAINT "provider_receipts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_receipts" ADD CONSTRAINT "provider_receipts_attempt_id_application_id_fk" FOREIGN KEY ("attempt_id","application_id") REFERENCES "public"."application_attempts"("id","application_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_receipts" ADD CONSTRAINT "provider_receipts_application_id_user_id_fk" FOREIGN KEY ("application_id","user_id") REFERENCES "public"."applications"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_daily_counters" ADD CONSTRAINT "user_daily_counters_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canonical_jobs" ADD CONSTRAINT "canonical_jobs_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_source_aliases" ADD CONSTRAINT "job_source_aliases_canonical_job_id_canonical_jobs_id_fk" FOREIGN KEY ("canonical_job_id") REFERENCES "public"."canonical_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_source_aliases" ADD CONSTRAINT "job_source_aliases_board_id_source_boards_id_fk" FOREIGN KEY ("board_id") REFERENCES "public"."source_boards"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_source_aliases" ADD CONSTRAINT "job_source_aliases_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "search_results" ADD CONSTRAINT "search_results_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "search_results" ADD CONSTRAINT "search_results_canonical_job_id_canonical_jobs_id_fk" FOREIGN KEY ("canonical_job_id") REFERENCES "public"."canonical_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "search_results" ADD CONSTRAINT "search_results_run_id_user_id_fk" FOREIGN KEY ("run_id","user_id") REFERENCES "public"."search_runs"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "search_runs" ADD CONSTRAINT "search_runs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_job_links" ADD CONSTRAINT "user_job_links_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_job_links" ADD CONSTRAINT "user_job_links_canonical_job_id_canonical_jobs_id_fk" FOREIGN KEY ("canonical_job_id") REFERENCES "public"."canonical_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_job_links" ADD CONSTRAINT "user_job_links_merged_into_job_id_canonical_jobs_id_fk" FOREIGN KEY ("merged_into_job_id") REFERENCES "public"."canonical_jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth_refresh_tokens" ADD CONSTRAINT "auth_refresh_tokens_session_id_auth_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."auth_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth_sessions" ADD CONSTRAINT "auth_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth_transactions" ADD CONSTRAINT "auth_transactions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_profiles" ADD CONSTRAINT "candidate_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_profiles" ADD CONSTRAINT "candidate_profiles_active_cv_asset_id_cv_assets_id_fk" FOREIGN KEY ("active_cv_asset_id") REFERENCES "public"."cv_assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cv_assets" ADD CONSTRAINT "cv_assets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cv_extractions" ADD CONSTRAINT "cv_extractions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cv_extractions" ADD CONSTRAINT "cv_extractions_cv_asset_id_user_id_fk" FOREIGN KEY ("cv_asset_id","user_id") REFERENCES "public"."cv_assets"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_revisions" ADD CONSTRAINT "profile_revisions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_revisions" ADD CONSTRAINT "profile_revisions_based_on_cv_asset_id_cv_assets_id_fk" FOREIGN KEY ("based_on_cv_asset_id") REFERENCES "public"."cv_assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "search_preferences" ADD CONSTRAINT "search_preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "verified_answers" ADD CONSTRAINT "verified_answers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "application_attempts_one_open_uq" ON "application_attempts" USING btree ("application_id") WHERE "application_attempts"."status" in ('prepared', 'sending', 'unknown', 'accepted');--> statement-breakpoint
CREATE INDEX "application_attempts_user_id_idx" ON "application_attempts" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "application_attempts_status_idx" ON "application_attempts" USING btree ("status");--> statement-breakpoint
CREATE INDEX "application_attempts_run_id_idx" ON "application_attempts" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "application_drafts_user_id_idx" ON "application_drafts" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "application_events_user_id_seq_idx" ON "application_events" USING btree ("user_id","seq");--> statement-breakpoint
CREATE INDEX "application_events_run_id_seq_idx" ON "application_events" USING btree ("run_id","seq");--> statement-breakpoint
CREATE INDEX "application_events_application_id_seq_idx" ON "application_events" USING btree ("application_id","seq");--> statement-breakpoint
CREATE INDEX "applications_user_id_status_idx" ON "applications" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "applications_canonical_job_id_idx" ON "applications" USING btree ("canonical_job_id");--> statement-breakpoint
CREATE INDEX "applications_run_id_idx" ON "applications" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "auto_run_items_application_id_idx" ON "auto_run_items" USING btree ("application_id");--> statement-breakpoint
CREATE UNIQUE INDEX "auto_runs_one_open_per_user_uq" ON "auto_runs" USING btree ("user_id") WHERE "auto_runs"."status" in ('active', 'paused', 'stopping');--> statement-breakpoint
CREATE INDEX "auto_runs_user_id_created_at_idx" ON "auto_runs" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "auto_runs_consent_receipt_id_idx" ON "auto_runs" USING btree ("consent_receipt_id");--> statement-breakpoint
CREATE INDEX "consent_receipts_user_id_kind_idx" ON "consent_receipts" USING btree ("user_id","kind");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_grants_live_uq" ON "provider_grants" USING btree ("provider","tenant","capability","environment") WHERE "provider_grants"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "provider_receipts_user_id_idx" ON "provider_receipts" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "canonical_jobs_status_idx" ON "canonical_jobs" USING btree ("status");--> statement-breakpoint
CREATE INDEX "canonical_jobs_company_norm_title_norm_idx" ON "canonical_jobs" USING btree ("company_norm","title_norm");--> statement-breakpoint
CREATE INDEX "canonical_jobs_owner_user_id_idx" ON "canonical_jobs" USING btree ("owner_user_id");--> statement-breakpoint
CREATE INDEX "job_source_aliases_canonical_job_id_idx" ON "job_source_aliases" USING btree ("canonical_job_id");--> statement-breakpoint
CREATE INDEX "job_source_aliases_board_id_idx" ON "job_source_aliases" USING btree ("board_id");--> statement-breakpoint
CREATE INDEX "job_source_aliases_url_hash_idx" ON "job_source_aliases" USING btree ("url_hash");--> statement-breakpoint
CREATE INDEX "job_source_aliases_requisition_key_idx" ON "job_source_aliases" USING btree ("requisition_key");--> statement-breakpoint
CREATE INDEX "search_results_user_id_idx" ON "search_results" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "search_results_run_id_rank_idx" ON "search_results" USING btree ("run_id","rank");--> statement-breakpoint
CREATE INDEX "search_results_canonical_job_id_idx" ON "search_results" USING btree ("canonical_job_id");--> statement-breakpoint
CREATE INDEX "search_runs_user_id_created_at_idx" ON "search_runs" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "user_job_links_canonical_job_id_idx" ON "user_job_links" USING btree ("canonical_job_id");--> statement-breakpoint
CREATE INDEX "user_job_links_merged_into_job_id_idx" ON "user_job_links" USING btree ("merged_into_job_id");--> statement-breakpoint
CREATE INDEX "audit_events_user_id_at_idx" ON "audit_events" USING btree ("user_id","at");--> statement-breakpoint
CREATE INDEX "audit_events_at_idx" ON "audit_events" USING btree ("at");--> statement-breakpoint
CREATE INDEX "auth_refresh_tokens_session_id_idx" ON "auth_refresh_tokens" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "auth_refresh_tokens_expires_at_idx" ON "auth_refresh_tokens" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "auth_sessions_user_id_idx" ON "auth_sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "auth_sessions_expires_at_idx" ON "auth_sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "auth_transactions_user_id_idx" ON "auth_transactions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "auth_transactions_expires_at_idx" ON "auth_transactions" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "account_deletions_user_ref_hash_idx" ON "account_deletions" USING btree ("user_ref_hash");--> statement-breakpoint
CREATE INDEX "idempotency_keys_expires_at_idx" ON "idempotency_keys" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "jobs_dedupe_key_uq" ON "jobs" USING btree ("kind","dedupe_key") WHERE "jobs"."status" in ('queued', 'running');--> statement-breakpoint
CREATE INDEX "jobs_status_run_at_idx" ON "jobs" USING btree ("status","run_at");--> statement-breakpoint
CREATE INDEX "jobs_finished_at_idx" ON "jobs" USING btree ("finished_at");--> statement-breakpoint
CREATE INDEX "cv_extractions_user_id_idx" ON "cv_extractions" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "profile_revisions_one_draft_uq" ON "profile_revisions" USING btree ("user_id") WHERE "profile_revisions"."status" = 'draft';--> statement-breakpoint
CREATE UNIQUE INDEX "profile_revisions_one_approved_uq" ON "profile_revisions" USING btree ("user_id") WHERE "profile_revisions"."status" = 'approved';--> statement-breakpoint
CREATE UNIQUE INDEX "verified_answers_current_uq" ON "verified_answers" USING btree ("user_id","key","scope_hash") WHERE "verified_answers"."superseded_at" is null;--> statement-breakpoint
CREATE INDEX "verified_answers_user_id_key_idx" ON "verified_answers" USING btree ("user_id","key");