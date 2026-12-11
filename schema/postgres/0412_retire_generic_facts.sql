-- Owner-directed retirement of the legacy non-dimensional Generic Facts feature.
-- Existing records are deliberately removed. No copy into another data model is
-- created. Cube facts, typed source evidence and historical receipts are retained.
BEGIN;
DO $migration$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM epm.schema_migration WHERE version=411) THEN
  RAISE EXCEPTION 'MIGRATION_0412_REQUIRES_0411';
 END IF;
END $migration$;

-- These are exact, guarded edits of the current shared maintenance functions.
-- An unexpected predecessor aborts the transaction before any storage is dropped.
DO $migration$
DECLARE signature text; old text; replacement text; definition text;
BEGIN
 FOR signature,old,replacement IN SELECT * FROM (VALUES
  ('epm.application_purge_relations()',$old$generic_fact_event,$old$,$new$$new$),
  ('epm.application_purge_relations()',$old$generic_fact_projection,$old$,$new$$new$),
  ('epm.application_purge_relations()',$old$generic_fact_table,$old$,$new$$new$),
  ('epm.delete_workspace_reset_owner_only(text,text,text,text,text)',$old$'generic_fact_event',$old$,$new$$new$),
  ('epm.delete_workspace_reset_owner_only(text,text,text,text,text)',$old$'generic_fact_current',$old$,$new$$new$),
  ('epm.delete_workspace_reset_owner_only(text,text,text,text,text)',$old$'generic_fact_table',$old$,$new$$new$),
  ('epm.delete_workspace_reset_owner_only(text,text,text,text,text)',$old$ WHEN 'generic_fact_current' THEN 'generic_fact_projection'$old$,$new$$new$),
  ('epm.delete_workspace_reset_owner_only(text,text,text,text,text)',$old$01851985aa4a2f60dbfdc32444e0abfc6ce072082203abaa9fd6056fd495b98b$old$,$new$66d04e817d0d6a2a973c1d3b2a3ad6e3067ea20ff6ee8f338a71035eaed0f8f9$new$),
  ('epm.apply_application_purge(text,text,timestamptz,text,text,text,text)',$old$01851985aa4a2f60dbfdc32444e0abfc6ce072082203abaa9fd6056fd495b98b$old$,$new$66d04e817d0d6a2a973c1d3b2a3ad6e3067ea20ff6ee8f338a71035eaed0f8f9$new$),
  ('epm.projection_inactive_write_guard()',$old$WHEN 'generic_fact_projection' THEN 'generic' $old$,$new$$new$),
  ('epm.projection_inactive_delete_guard()',$old$WHEN 'generic_fact_projection' THEN 'generic' $old$,$new$$new$),
  ('epm.layout_replacement_activation_publish(text,text,text,text,bigint)',$old$ INSERT INTO epm.generic_fact_projection SELECT w,a,g.table_id,g.series_key,g.value,g.change_id,g.last_revision,g.updated_at,x.target_projection_generation FROM epm.generic_fact_projection g WHERE g.workspace_id=w AND g.application_id=a AND g.projection_generation=x.source_projection_generation;
$old$,$new$$new$),
  ('epm.fact_reconstruction_validate(text,text,bigint)',$old$        UNION ALL SELECT workspace_id,application_id,operation_id,committed_revision FROM epm.generic_fact_event
        WHERE workspace_id=w AND application_id=a$old$,$new$$new$),
  ('epm.fact_reconstruction_validate(text,text,bigint)',$old$
       OR EXISTS(SELECT 1 FROM epm.generic_fact_event e JOIN epm.operation_receipt r
          USING(workspace_id,application_id,operation_id) WHERE e.workspace_id=w AND e.application_id=a
          AND e.actor_id<>r.actor_id)$old$,$new$$new$),
  ('epm.fact_reconstruction_validate(text,text,bigint)',$old$    IF EXISTS(WITH h AS (SELECT *,lag(action) OVER chain AS previous_action,
          lag(after_value) OVER chain AS previous_value,lag(resulting_change_id) OVER chain AS previous_id
        FROM epm.generic_fact_event WHERE workspace_id=w AND application_id=a
        WINDOW chain AS(PARTITION BY table_id,series_key ORDER BY committed_revision))
        SELECT 1 FROM h WHERE before_value IS DISTINCT FROM
            CASE WHEN previous_action<>'Delete' THEN previous_value ELSE NULL END
          OR before_change_id IS DISTINCT FROM CASE WHEN previous_action<>'Delete' THEN previous_id ELSE '' END
          OR (action='Create') IS DISTINCT FROM (previous_action IS NULL OR previous_action='Delete')
          OR resulting_change_id!~'^[0-9a-f]{32}$'
          OR (action='Delete' AND after_value IS NOT NULL)
          OR (action<>'Delete' AND (after_value IS NULL OR after_value='null'::jsonb))) THEN
        RAISE EXCEPTION 'RECONSTRUCTION_GENERIC_LINEAGE_INVALID' USING ERRCODE='23514';
    END IF;
$old$,$new$$new$),
  ('epm.fact_projections_rebuild_step(text,text,text,text,integer)',$old$'fact-projections-rebuild-v2'$old$,$new$'fact-projections-rebuild-v3'$new$),
  ('epm.fact_projections_rebuild_step(text,text,text,text,integer)',$old$bdb24ea0001349b4f4b2778486cfcf01856ede90cf8a0b297807e56162c4aea8$old$,$new$42beb752893f31528dca12f139ca712fc11a33d4445724413f707c0251d696d9$new$),
  ('epm.fact_projections_rebuild_step(text,text,text,text,integer)',$old$p->'version' IS DISTINCT FROM '2'::jsonb$old$,$new$p->'version' IS DISTINCT FROM '3'::jsonb$new$),
  ('epm.fact_projections_rebuild_step(text,text,text,text,integer)',$old$,"version":2}$old$,$new$,"version":3}$new$),
  ('epm.fact_projections_rebuild_step(text,text,text,text,integer)',$old$            OR EXISTS(SELECT 1 FROM epm.generic_fact_projection WHERE workspace_id=w AND application_id=a AND projection_generation=m.target_generation)
$old$,$new$$new$),
  ('epm.fact_projections_rebuild_step(text,text,text,text,integer)',$old$counter_name:='detailEvents'; next_phase:='generic';$old$,$new$counter_name:='detailEvents'; next_phase:='activate';$new$),
  ('epm.fact_projections_rebuild_step(text,text,text,text,integer)',$old$    ELSIF m.phase='generic' THEN
        FOR e IN SELECT * FROM epm.generic_fact_event WHERE workspace_id=w AND application_id=a
            AND ROW(table_id,series_key,committed_revision)>ROW(m.table_cursor,m.key_cursor,m.revision_cursor)
            ORDER BY table_id,series_key,committed_revision LIMIT 128 LOOP
            event_bytes:=octet_length(to_jsonb(e)::text);
            IF processed>0 AND bytes_used+event_bytes>1048576 THEN exhausted:=false; EXIT; END IF;
            previous:=m.carry;
            PERFORM epm.projection_recovery_receipt(w,a,e.operation_id,e.committed_revision,m.source_commit_revision,e.actor_id);
            IF e.before_value IS DISTINCT FROM (CASE WHEN previous->>'action'<>'Delete' THEN previous->'after_value' ELSE NULL END)
                OR e.before_change_id IS DISTINCT FROM (CASE WHEN previous->>'action'<>'Delete' THEN previous->>'resulting_change_id' ELSE '' END)
                OR (e.action='Create') IS DISTINCT FROM (previous IS NULL OR previous->>'action'='Delete')
                OR e.resulting_change_id!~'^[0-9a-f]{32}$'
                OR (e.action='Delete' AND e.after_value IS NOT NULL)
                OR (e.action<>'Delete' AND (e.after_value IS NULL OR e.after_value='null'::jsonb)) THEN
                RAISE EXCEPTION 'RECONSTRUCTION_GENERIC_LINEAGE_INVALID' USING ERRCODE='23514';
            END IF;
            m.carry:=to_jsonb(e);
            IF NOT EXISTS(SELECT 1 FROM epm.generic_fact_event WHERE workspace_id=w AND application_id=a
                AND table_id=e.table_id AND series_key=e.series_key AND committed_revision>e.committed_revision) THEN
                IF e.action<>'Delete' THEN
                    INSERT INTO epm.generic_fact_projection(workspace_id,application_id,projection_generation,table_id,series_key,value,change_id,last_revision,updated_at)
                        VALUES(w,a,m.target_generation,e.table_id,e.series_key,e.after_value,e.resulting_change_id,e.committed_revision,e.created_at);
                    m.counters:=m.counters||jsonb_build_object('genericRows',coalesce((m.counters->>'genericRows')::bigint,0)+1);
                END IF;
                m.carry:=NULL;
            END IF;
            m.table_cursor:=e.table_id; m.key_cursor:=e.series_key; m.revision_cursor:=e.committed_revision;
            processed:=processed+1; bytes_used:=bytes_used+event_bytes;
        END LOOP;
        counter_name:='genericEvents'; next_phase:='activate';
$old$,$new$$new$),
  ('epm.fact_projections_rebuild_step(text,text,text,text,integer)',$old$    -- Flush row checks before changing phase or dropping the capability. Works
    -- both with default deferred constraints and callers requesting IMMEDIATE.
    SET CONSTRAINTS epm.generic_projection_complete IMMEDIATE;
    SET CONSTRAINTS epm.generic_projection_complete DEFERRED;
$old$,$new$$new$),
  ('epm.fact_projections_rebuild_step(text,text,text,text,integer)',$old$ m.table_cursor:=''; m.key_cursor:='';$old$,$new$$new$),
  ('epm.fact_projections_rebuild_step(text,text,text,text,integer)',$old$table_cursor=m.table_cursor,key_cursor=m.key_cursor,$old$,$new$$new$),
  ('epm.fact_projections_rebuild_step(text,text,text,text,integer)',$old$,"generic":true$old$,$new$$new$),
  ('epm.projection_generation_pointer_guard()',$old$,"generic":true$old$,$new$$new$),
  ('epm.fact_projection_rebuild_checkpoint_matches(text,text,text,text,integer,text)',$old$'fact-projections-rebuild-v2'$old$,$new$'fact-projections-rebuild-v3'$new$),
  ('epm.projection_cleanup_target(text,text,text,text)',$old$j.compiler_version<>'fact-projections-rebuild-v2'$old$,$new$j.compiler_version NOT IN ('fact-projections-rebuild-v2','fact-projections-rebuild-v3')$new$),
  ('epm.projection_generations_cleanup_step(text,text,text,text,integer)',$old$'projection-generations-cleanup-v1'$old$,$new$'projection-generations-cleanup-v2'$new$),
  ('epm.projection_generations_cleanup_step(text,text,text,text,integer)',$old$b264fe3557ae52e85b2ee89a757e153d926bd0721947e4727781233bf2019f29$old$,$new$e9d5187346477ae9eee030fe6a91da8513b0df898341c256018cf2a8c9364d7a$new$),
  ('epm.projection_generations_cleanup_step(text,text,text,text,integer)',$old$p->>'version' IS DISTINCT FROM '1'$old$,$new$p->>'version' IS DISTINCT FROM '2'$new$),
  ('epm.projection_generations_cleanup_step(text,text,text,text,integer)',$old$,"version":1}$old$,$new$,"version":2}$new$),
  ('epm.projection_generations_cleanup_step(text,text,text,text,integer)',$old$ WHEN 'generic' THEN 'generic_fact_projection'$old$,$new$$new$),
  ('epm.projection_generations_cleanup_step(text,text,text,text,integer)',$old$ordering:=CASE m.phase WHEN 'generic' THEN 'table_id,series_key'
            WHEN 'members'$old$,$new$ordering:=CASE m.phase WHEN 'members'$new$),
  ('epm.projection_generations_cleanup_step(text,text,text,text,integer)',$old$WHEN 'detail' THEN 'generic'
            WHEN 'generic' THEN 'members'$old$,$new$WHEN 'detail' THEN 'members'$new$),
  ('epm.projection_generations_cleanup_step(text,text,text,text,integer)',$old$        SET CONSTRAINTS epm.generic_projection_complete IMMEDIATE;
        SET CONSTRAINTS epm.generic_projection_complete DEFERRED;
$old$,$new$$new$),
  ('epm.projection_generations_cleanup_step(text,text,text,text,integer)',$old$,"generic":true$old$,$new$$new$),
  ('epm.projection_cleanup_checkpoint_matches(text,text,text,text,integer,text)',$old$'projection-generations-cleanup-v1'$old$,$new$'projection-generations-cleanup-v2'$new$)
 ) AS edits(signature,old,replacement) LOOP
  SELECT pg_get_functiondef(signature::regprocedure) INTO definition;
  IF length(old)=0 OR
     (length(definition)-length(replace(definition,old,'')))/length(old)<>1 THEN
   RAISE EXCEPTION 'GENERIC_FACT_RETIREMENT_PREDECESSOR_MISMATCH: %',signature;
  END IF;
  EXECUTE replace(definition,old,replacement);
 END LOOP;
END $migration$;

-- Recovery manifests are technical checkpoints; remove only their obsolete
-- generic phase/keys. Stored job definitions and sealed receipts are unchanged.
UPDATE epm.projection_recovery_manifest
 SET phase=CASE WHEN phase='generic' THEN 'activate' ELSE phase END,
     counters=counters-ARRAY['genericEvents','genericRows'],
     certificates=certificates-'generic'
 WHERE phase='generic' OR counters ?| ARRAY['genericEvents','genericRows']
    OR certificates ? 'generic';
ALTER TABLE epm.projection_recovery_manifest
 DROP CONSTRAINT projection_recovery_manifest_phase_check,
 ADD CONSTRAINT projection_recovery_manifest_phase_check CHECK
   (phase IN ('coordinates','numeric','text','detail','activate','published')),
 DROP COLUMN table_cursor,
 DROP COLUMN key_cursor;
UPDATE epm.projection_cleanup_manifest
 SET phase=CASE WHEN phase='generic' THEN 'members' ELSE phase END,
     counters=counters-'generic',certificates=certificates-'generic'
 WHERE phase='generic' OR counters ? 'generic' OR certificates ? 'generic';
ALTER TABLE epm.projection_cleanup_manifest
 DROP CONSTRAINT projection_cleanup_manifest_phase_check,
 ADD CONSTRAINT projection_cleanup_manifest_phase_check CHECK
   (phase IN ('numeric','text','detail','members','projection','publish','published'));

-- No CASCADE: unknown external references must block retirement rather than
-- silently delete another feature. Dropped tables own their indexes/triggers.
DROP TRIGGER generic_receipt_provenance_complete ON epm.operation_receipt;
DROP VIEW epm.generic_fact_current;
DROP TABLE epm.generic_fact_projection;
DROP TABLE epm.generic_fact_event;
DROP TABLE epm.generic_fact_table;
DROP FUNCTION epm.generic_fact_write_open();
DROP FUNCTION epm.generic_fact_projection_check(text,text,text,text);
DROP FUNCTION epm.generic_fact_event_complete();
DROP FUNCTION epm.generic_fact_projection_complete();
DROP FUNCTION epm.generic_provenance_validate(text,text,text);
DROP FUNCTION epm.generic_receipt_provenance_complete();
DROP FUNCTION epm.generic_event_provenance_required();
DROP FUNCTION epm.retire_migrated_generic_source_evidence(text,text,text,text);
DROP FUNCTION epm.fact_projections_rebuild(text,text,text,text,integer);

DO $migration$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
   WHERE n.nspname='epm' AND p.prosrc LIKE '%generic_fact%') THEN
  RAISE EXCEPTION 'GENERIC_FACT_RETIREMENT_DANGLING_FUNCTION';
 END IF;
END $migration$;
COMMIT;
SELECT '0412 applied' AS migration;
