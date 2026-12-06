-- Ownership guards that drizzle-kit cannot generate. HAND-WRITTEN: `drizzle-kit generate` never
-- touches this file and does not know these objects. The notes at the top of
-- src/schema/applications.ts say why each one exists; test/ownership.int.test.ts proves each one.
-- Every statement ends with the breakpoint marker because function bodies contain semicolons.

-- 1. Composite ownership keys of NULLABLE references: `(reference, user_id) -> parent (id, user_id)`.
--    `ON DELETE SET NULL (<column>)` clears the reference only; a plain SET NULL would also try to
--    clear user_id.
ALTER TABLE "application_drafts" ADD CONSTRAINT "application_drafts_cv_asset_id_user_id_fk" FOREIGN KEY ("cv_asset_id","user_id") REFERENCES "public"."cv_assets"("id","user_id") ON DELETE SET NULL ("cv_asset_id") ON UPDATE NO ACTION;--> statement-breakpoint
ALTER TABLE "application_drafts" ADD CONSTRAINT "application_drafts_profile_revision_id_user_id_fk" FOREIGN KEY ("profile_revision_id","user_id") REFERENCES "public"."profile_revisions"("id","user_id") ON DELETE SET NULL ("profile_revision_id") ON UPDATE NO ACTION;--> statement-breakpoint
ALTER TABLE "auto_runs" ADD CONSTRAINT "auto_runs_cv_asset_id_user_id_fk" FOREIGN KEY ("cv_asset_id","user_id") REFERENCES "public"."cv_assets"("id","user_id") ON DELETE SET NULL ("cv_asset_id") ON UPDATE NO ACTION;--> statement-breakpoint
ALTER TABLE "profile_revisions" ADD CONSTRAINT "profile_revisions_based_on_cv_asset_id_user_id_fk" FOREIGN KEY ("based_on_cv_asset_id","user_id") REFERENCES "public"."cv_assets"("id","user_id") ON DELETE SET NULL ("based_on_cv_asset_id") ON UPDATE NO ACTION;--> statement-breakpoint
ALTER TABLE "candidate_profiles" ADD CONSTRAINT "candidate_profiles_active_cv_asset_id_user_id_fk" FOREIGN KEY ("active_cv_asset_id","user_id") REFERENCES "public"."cv_assets"("id","user_id") ON DELETE SET NULL ("active_cv_asset_id") ON UPDATE NO ACTION;--> statement-breakpoint
-- `run_id` of an application or an attempt names a run of the same user (it had no key at all before).
ALTER TABLE "applications" ADD CONSTRAINT "applications_run_id_user_id_fk" FOREIGN KEY ("run_id","user_id") REFERENCES "public"."auto_runs"("id","user_id") ON DELETE SET NULL ("run_id") ON UPDATE NO ACTION;--> statement-breakpoint
ALTER TABLE "application_attempts" ADD CONSTRAINT "application_attempts_run_id_user_id_fk" FOREIGN KEY ("run_id","user_id") REFERENCES "public"."auto_runs"("id","user_id") ON DELETE SET NULL ("run_id") ON UPDATE NO ACTION;--> statement-breakpoint

-- 2. The owner of a row never changes. The guards below look at the owner of a parent when a child
--    is written; they are only sound if that owner cannot be swapped afterwards.
CREATE FUNCTION "public"."reject_owner_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '%: the owner of a row cannot be changed', TG_TABLE_NAME
    USING ERRCODE = 'check_violation', CONSTRAINT = TG_NAME || '_ck', TABLE = TG_TABLE_NAME, SCHEMA = TG_TABLE_SCHEMA;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "canonical_jobs_owner_immutable" BEFORE UPDATE OF "owner_user_id" ON "canonical_jobs" FOR EACH ROW WHEN (OLD."owner_user_id" IS DISTINCT FROM NEW."owner_user_id") EXECUTE FUNCTION "public"."reject_owner_change"();--> statement-breakpoint
CREATE TRIGGER "applications_owner_immutable" BEFORE UPDATE OF "user_id" ON "applications" FOR EACH ROW WHEN (OLD."user_id" IS DISTINCT FROM NEW."user_id") EXECUTE FUNCTION "public"."reject_owner_change"();--> statement-breakpoint
CREATE TRIGGER "auto_runs_owner_immutable" BEFORE UPDATE OF "user_id" ON "auto_runs" FOR EACH ROW WHEN (OLD."user_id" IS DISTINCT FROM NEW."user_id") EXECUTE FUNCTION "public"."reject_owner_change"();--> statement-breakpoint

-- 3. auto_run_items has no user_id of its own: its run and its application must have one owner.
--    Reported like a foreign key (SQLSTATE 23503) named auto_run_items_same_owner_fk.
CREATE FUNCTION "public"."auto_run_items_same_owner"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  run_owner uuid;
  application_owner uuid;
BEGIN
  SELECT r.user_id INTO run_owner FROM public.auto_runs r WHERE r.id = NEW.run_id;
  SELECT a.user_id INTO application_owner FROM public.applications a WHERE a.id = NEW.application_id;
  -- A missing parent is left to the foreign keys of the table.
  IF run_owner IS NOT NULL AND application_owner IS NOT NULL AND run_owner <> application_owner THEN
    RAISE EXCEPTION 'auto_run_items: the run and the application belong to different users'
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'auto_run_items_same_owner_fk', TABLE = TG_TABLE_NAME, SCHEMA = TG_TABLE_SCHEMA;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "auto_run_items_same_owner" BEFORE INSERT OR UPDATE OF "run_id", "application_id" ON "auto_run_items" FOR EACH ROW EXECUTE FUNCTION "public"."auto_run_items_same_owner"();--> statement-breakpoint

-- 4. A private manual job (canonical_jobs.owner_user_id set) is referenced by its owner only.
--    Reported like a foreign key (SQLSTATE 23503) named <table>_job_visible_fk.
CREATE FUNCTION "public"."reject_foreign_private_job"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  job_ids uuid[];
BEGIN
  IF TG_TABLE_NAME = 'user_job_links' THEN
    job_ids := ARRAY[NEW.canonical_job_id, NEW.merged_into_job_id, NEW.dismissed_duplicate_of];
  ELSIF TG_TABLE_NAME = 'search_results' THEN
    job_ids := ARRAY[NEW.canonical_job_id, NEW.probable_duplicate_of];
  ELSE
    job_ids := ARRAY[NEW.canonical_job_id];
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.canonical_jobs j
    WHERE j.id = ANY (job_ids) AND j.owner_user_id IS NOT NULL AND j.owner_user_id <> NEW.user_id
  ) THEN
    RAISE EXCEPTION '%: the job is the private import of another user', TG_TABLE_NAME
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = TG_TABLE_NAME || '_job_visible_fk', TABLE = TG_TABLE_NAME, SCHEMA = TG_TABLE_SCHEMA;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "applications_job_visible" BEFORE INSERT OR UPDATE OF "canonical_job_id" ON "applications" FOR EACH ROW EXECUTE FUNCTION "public"."reject_foreign_private_job"();--> statement-breakpoint
CREATE TRIGGER "user_job_links_job_visible" BEFORE INSERT OR UPDATE OF "user_id", "canonical_job_id", "merged_into_job_id", "dismissed_duplicate_of" ON "user_job_links" FOR EACH ROW EXECUTE FUNCTION "public"."reject_foreign_private_job"();--> statement-breakpoint
CREATE TRIGGER "search_results_job_visible" BEFORE INSERT OR UPDATE OF "user_id", "canonical_job_id", "probable_duplicate_of" ON "search_results" FOR EACH ROW EXECUTE FUNCTION "public"."reject_foreign_private_job"();--> statement-breakpoint

-- 5. job_source_aliases.owner_user_id is always the owner of the canonical job, whatever the caller
--    wrote. With the CHECK job_source_aliases_owner_ck this keeps provider identities of shared
--    postings and the aliases of private imports in separate namespaces.
CREATE FUNCTION "public"."job_source_aliases_owner"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.owner_user_id := (SELECT j.owner_user_id FROM public.canonical_jobs j WHERE j.id = NEW.canonical_job_id);
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "job_source_aliases_owner" BEFORE INSERT OR UPDATE OF "canonical_job_id", "owner_user_id" ON "job_source_aliases" FOR EACH ROW EXECUTE FUNCTION "public"."job_source_aliases_owner"();--> statement-breakpoint

-- 6. application_events.seq in COMMIT order per user. The identity default draws its value when the
--    row is formed, long before the commit; a concurrent writer of the same user could commit a higher
--    value first and a reader polling `seq > cursor` in between would never see the lower one. So:
--    lock the user's event stream until the end of the transaction, THEN draw the value. A second
--    writer for the same user waits here until the first has committed. (The value drawn by the
--    default is discarded, hence the gaps. The two-integer lock form has its own key space, apart
--    from the bigint keys used by the migration lock.)
CREATE FUNCTION "public"."application_events_seq_order"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(74110001, hashtext(NEW.user_id::text));
  NEW.seq := nextval(pg_get_serial_sequence('public.application_events', 'seq'));
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "application_events_seq_order" BEFORE INSERT ON "application_events" FOR EACH ROW EXECUTE FUNCTION "public"."application_events_seq_order"();
