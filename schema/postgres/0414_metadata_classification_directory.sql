BEGIN;

DO $migration$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM epm.schema_migration WHERE version = 413) THEN
    RAISE EXCEPTION 'MIGRATION_0414_REQUIRES_0413';
  END IF;
END $migration$;

-- The classifier directory has a stable, bytewise keyset order independent
-- of the database's default locale. Keep the first page and continuation
-- scoped and ordered without sorting an application's entire metadata set.
-- Names and tag arrays remain heap values: arbitrarily long labels must not
-- become index tuples or amplify every classification update.
CREATE INDEX dimension_classification_page
  ON epm.dimension (workspace_id, application_id, dimension_id COLLATE "C")
  WHERE status = 'Active';

CREATE INDEX member_classification_page
  ON epm.member (workspace_id, application_id, dimension_id, member_id COLLATE "C")
  WHERE status = 'Active';

COMMENT ON INDEX epm.dimension_classification_page IS
  'Application-scoped active dimension keyset for metadata.classification.list';
COMMENT ON INDEX epm.member_classification_page IS
  'Dimension-scoped active member keyset for metadata.classification.list';

COMMIT;
SELECT '0414 applied' AS migration;
