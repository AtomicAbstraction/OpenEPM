-- Restore the authorization view's reviewed safety options. Migration 0410
-- recreated this view and omitted the security barrier established by 0401.
-- The invoker option and view definition remain unchanged.
BEGIN;
DO $migration$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM epm.schema_migration WHERE version = 412) THEN
  RAISE EXCEPTION 'MIGRATION_0413_REQUIRES_0412';
 END IF;
 IF NOT EXISTS (
  SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'epm'
    AND c.relname = 'application_authorization_privilege'
    AND c.relkind = 'v'
    AND 'security_invoker=true' = ANY(c.reloptions)
 ) THEN
  RAISE EXCEPTION 'MIGRATION_0413_AUTHORIZATION_VIEW_PREDECESSOR_MISMATCH';
 END IF;
END $migration$;
ALTER VIEW epm.application_authorization_privilege SET (security_barrier = true);
-- The reset and purge procedures pin the audited relation/FK graph. Replace
-- exactly one predecessor fingerprint in each; an unfamiliar definition stops
-- the migration before it can leave a partially qualified lifecycle.
DO $migration$
DECLARE signature text; definition text;
BEGIN
 FOREACH signature IN ARRAY ARRAY[
  'epm.delete_workspace_reset_owner_only(text,text,text,text,text)',
  'epm.apply_application_purge(text,text,timestamptz,text,text,text,text)'
 ] LOOP
  SELECT pg_get_functiondef(signature::regprocedure) INTO definition;
  IF (length(definition) - length(replace(definition,
       '66d04e817d0d6a2a973c1d3b2a3ad6e3067ea20ff6ee8f338a71035eaed0f8f9',
       ''))) / 64 <> 1 THEN
   RAISE EXCEPTION 'MIGRATION_0413_LIFECYCLE_PREDECESSOR_MISMATCH: %', signature;
  END IF;
  EXECUTE replace(definition,
    '66d04e817d0d6a2a973c1d3b2a3ad6e3067ea20ff6ee8f338a71035eaed0f8f9',
    '39fe450f26ed5be017f6e5408dfab860b42a2d5d927745e64ae6e4c555f1e225');
 END LOOP;
END $migration$;
COMMIT;
SELECT '0413 applied' AS migration;
