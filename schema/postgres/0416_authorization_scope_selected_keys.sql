BEGIN;
DO $migration$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM epm.schema_migration WHERE version=415) THEN
        RAISE EXCEPTION 'MIGRATION_0416_REQUIRES_0415';
    END IF;
END $migration$;

-- Retain one authorization implementation. The optional final parameter also
-- permits the previous release's unfiltered reads during a rolling upgrade.
-- Exact identities filter eligible choices before the bounded page; labels use the same delegation predicate.
-- No definition, data, description or additional resource is exposed.
DROP FUNCTION epm.authorization_saved_view_choices(text,text,text[],text,integer,text);

CREATE FUNCTION epm.authorization_saved_view_choices(p_issuer text,p_subject text,p_signed_groups text[],
    p_after text,p_limit integer,p_query text DEFAULT NULL,p_object_ids text[] DEFAULT NULL)
RETURNS TABLE(object_id text,object_name text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $body$
    WITH actor AS (
        SELECT epm.current_identity_groups(p_issuer,p_subject,p_signed_groups) AS groups
        WHERE epm.identity_subject_active(p_issuer,p_subject)
    ), delegated AS (
        SELECT p.action,p.scope_kind,p.selector FROM epm.application_authorization_privilege p,actor
        WHERE p.workspace_id=current_setting('epm.workspace_id',true) AND p.application_id=current_setting('epm.application_id',true)
          AND p.issuer=p_issuer AND p.group_id=ANY(actor.groups)
    )
    SELECT v.grid_id,v.name FROM epm.saved_grid_definition v JOIN epm.application a USING(workspace_id,application_id)
      CROSS JOIN actor
    WHERE v.workspace_id=current_setting('epm.workspace_id',true) AND v.application_id=current_setting('epm.application_id',true)
      AND (p_object_ids IS NULL OR v.grid_id=ANY(p_object_ids))
      AND (p_query IS NULL OR position(lower(p_query) in lower(v.grid_id))>0
           OR position(lower(p_query) in lower(v.name))>0)
      AND p_limit BETWEEN 1 AND 101 AND (p_after IS NULL OR v.grid_id COLLATE "C">p_after)
      AND (CASE a.authorization_model
        WHEN 'legacy' THEN EXISTS(SELECT 1 FROM epm.workspace_access_grant g WHERE g.workspace_id=v.workspace_id
             AND g.issuer=p_issuer AND g.subject_id=p_subject AND g.role='Administrator')
          OR EXISTS(SELECT 1 FROM epm.workspace_group_access_grant g WHERE g.workspace_id=v.workspace_id
             AND g.issuer=p_issuer AND g.group_id=ANY(actor.groups) AND g.role='Administrator')
        WHEN 'group_assignments' THEN EXISTS(SELECT 1 FROM delegated WHERE action='access.manage' AND scope_kind='entire_application')
          AND EXISTS(SELECT 1 FROM delegated WHERE action='application.enter' AND scope_kind='entire_application')
          AND EXISTS(SELECT 1 FROM delegated WHERE action IN ('delegate.views.read','delegate.views.save','delegate.views.run')
              AND (scope_kind='entire_application' OR (scope_kind='exact_object'
                   AND selector=jsonb_build_object('objectType','saved_view','objectId',v.grid_id))))
        ELSE false END)
    ORDER BY v.grid_id COLLATE "C" LIMIT greatest(0,least(p_limit,101))
$body$;
REVOKE ALL ON FUNCTION epm.authorization_saved_view_choices(text,text,text[],text,integer,text,text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION epm.authorization_saved_view_choices(text,text,text[],text,integer,text,text[]) TO epm_security;

COMMIT;
SELECT '0416 applied' AS migration;
