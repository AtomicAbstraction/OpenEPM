"""Generation visibility, backing guards and explicitly disposable fault helpers."""
from contextlib import contextmanager, ExitStack
from copy import copy
from pathlib import Path
import re
import sys
import tempfile
import uuid
from unittest import mock

from psycopg.conninfo import make_conninfo
from psycopg.rows import dict_row
from epm_core.postgres_numeric_store import PostgresNumericFactStore

PHYSICAL = {
    'numeric_cell_current': 'numeric_cell_projection',
    'text_cell_current': 'text_cell_projection',
    'line_detail_current': 'line_detail_projection',
    'generic_fact_current': 'generic_fact_projection',
    'coordinate_member': 'coordinate_member_projection',
    'coordinate_projection': 'coordinate_projection_state',
}
_ACTIVE = r'\(\s*SELECT\s+epm\.active_projection_generation\(\)\s*\)'


def _legacy_sql(query):
    if not isinstance(query, str):
        return query
    if not any(re.search(r'\b'+p+r'\b', query) for p in PHYSICAL.values()):
        return query
    for logical, physical in PHYSICAL.items():
        query = re.sub(r'\b'+physical+r'\b', logical, query)
    # Runtime appends generation to INSERT's columns/source; conflict identity
    # includes it after workspace/application. No authored values are rewritten.
    query = re.sub(r',\s*projection_generation\s*(?=\))', '', query, flags=re.I)
    query = re.sub(r',\s*projection_generation\s*,', ',', query, flags=re.I)
    query = re.sub(r',\s*'+_ACTIVE+r'\s*(?=FROM\b|ON\s+CONFLICT\b|RETURNING\b|\)|$)', ' ', query, flags=re.I)
    query = re.sub(r'WHERE\s+(?:[A-Za-z_][\w]*\.)?projection_generation\s*=\s*'+_ACTIVE+r'\s+AND\s+', 'WHERE ', query, flags=re.I)
    query = re.sub(r'\s+AND\s+(?:[A-Za-z_][\w]*\.)?projection_generation\s*=\s*'+_ACTIVE, '', query, flags=re.I)
    if 'projection_generation' in query:
        raise AssertionError('Unreviewed generation SQL in historical fixture: '+query)
    return query


class _LegacyConnection:
    def __init__(self, db): self.db = db
    def __getattr__(self, name): return getattr(self.db, name)
    def __enter__(self): self.db.__enter__(); return self
    def __exit__(self, *error): return self.db.__exit__(*error)
    def execute(self, query, params=None, **options):
        return self.db.execute(_legacy_sql(query), params, **options)


@contextmanager
def legacy_projection_storage():
    """TEST ONLY: validated current-core seeding against an explicit pre77 DB.

    This adapts only the six new storage targets and their generation syntax.
    It is not a delivered fallback and does not claim archived-runtime execution.
    Enter this before legacy_generic_receipts() when both adapters are needed.
    """
    from epm_core.postgres_connection import connect_postgres as original
    def connect(*args, **options): return _LegacyConnection(original(*args, **options))
    with ExitStack() as stack:
        for name, module in list(sys.modules.items()):
            if name.startswith('epm_core.') and getattr(module, 'connect_postgres', None) is original:
                stack.enter_context(mock.patch.object(module, 'connect_postgres', new=connect))
        try:
            yield
        finally:
            # Modules imported inside a historical seed must not retain the
            # temporary adapter after the schema has been upgraded.
            for name,module in list(sys.modules.items()):
                if name.startswith('epm_core.') and getattr(module,'connect_postgres',None) is connect:
                    module.connect_postgres=original


def storage(db, logical, scope):
    """Owner fault target: explicitly limit corruption to the visible generation."""
    physical = PHYSICAL[logical]
    row = db.execute('SELECT to_regclass(%s)', ('epm.'+physical,)).fetchone()
    exists = row[0] if not isinstance(row, dict) else next(iter(row.values()))
    if exists is None:  # Old-version disposable qualification fixtures only.
        return logical, None
    row = db.execute('''SELECT active_projection_generation FROM epm.application_state
        WHERE workspace_id=%s AND application_id=%s''', (scope.workspace_id, scope.application_id)).fetchone()
    generation = row[0] if not isinstance(row, dict) else row['active_projection_generation']
    return physical, generation


def active_suffix(generation, alias=''):
    return '' if generation is None else ' AND '+(alias+'.' if alias else '')+'projection_generation='+str(int(generation))


def active_insert_columns(generation):
    return '' if generation is None else ',projection_generation'


def active_insert_values(generation):
    return '' if generation is None else ','+str(int(generation))


def native_statement(db, statement):
    """Guard-test DML: public views stay read-only, backing gets active identity."""
    for logical, physical in PHYSICAL.items():
        if re.search(r'\b(?:UPDATE|DELETE\s+FROM)\s+epm\.'+logical+r'\b', statement, re.I):
            if db.execute('SELECT to_regclass(%s)', ('epm.'+physical,)).fetchone()[0] is not None:
                statement = re.sub(r'\bepm\.'+logical+r'\b', 'epm.'+physical, statement)
                statement += ' AND projection_generation=(SELECT epm.active_projection_generation())'
            break
    return statement


class GuardConnection:
    """Exercise the actual backing guard rather than stopping at view ACLs."""
    def __init__(self, db): self.db = db
    def __getattr__(self, name): return getattr(self.db, name)
    def execute(self, query, params=None, **options):
        if isinstance(query, str):
            query = native_statement(self.db, query)
        return self.db.execute(query, params, **options)


def _literal(value):
    from psycopg import sql
    return sql.Literal(value).as_string()


def clone_generation_sql(workspace, application, generation, *, alter=False):
    """Owner fault setup ONLY in a harness-created disposable database."""
    if type(generation) is not int or generation < 1:
        raise ValueError('Disposable alternate generation must be positive')
    scope='workspace_id='+_literal(workspace)+' AND application_id='+_literal(application)
    source='(SELECT active_projection_generation FROM epm.application_state WHERE '+scope+')'
    statements=['BEGIN']
    for physical in PHYSICAL.values():
        statements += [f'ALTER TABLE epm.{physical} DISABLE TRIGGER ALL',
            f'''INSERT INTO epm.{physical} SELECT (jsonb_populate_record(NULL::epm.{physical},
                to_jsonb(s)||jsonb_build_object('projection_generation',{generation}))).*
                FROM epm.{physical} s WHERE {scope} AND projection_generation={source}''']
        if alter and physical == 'numeric_cell_projection':
            statements.append(f'UPDATE epm.{physical} SET amount=amount+100 WHERE {scope} AND projection_generation={generation} AND present')
        statements.append(f'ALTER TABLE epm.{physical} ENABLE TRIGGER ALL')
    return ';\n'.join(statements+['COMMIT'])+';'


def flip_generation_sql(workspace, application, generation):
    """Explicitly bypass ONLY the pointer guard for a disposable owner fault.

    This proves view behavior; it is never evidence of authorized publication.
    """
    if type(generation) is not int or generation < 0:
        raise ValueError('Invalid disposable generation')
    return '''BEGIN;
    DO $owner_fault$ DECLARE guard text; BEGIN
      SELECT t.tgname INTO STRICT guard FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid
      WHERE t.tgrelid='epm.application_state'::regclass AND NOT t.tgisinternal
        AND p.pronamespace='epm'::regnamespace
        AND p.proname='projection_generation_pointer_guard'
        AND p.prosrc LIKE '%%NEW.active_projection_generation%%'
        AND p.prosrc LIKE '%%OLD.active_projection_generation%%';
      EXECUTE format('ALTER TABLE epm.application_state DISABLE TRIGGER %%I',guard);
      UPDATE epm.application_state SET active_projection_generation=%s,commit_revision=commit_revision+1
        WHERE workspace_id=%s AND application_id=%s;
      IF NOT FOUND THEN RAISE EXCEPTION 'Disposable application missing'; END IF;
      SET CONSTRAINTS ALL IMMEDIATE;
      EXECUTE format('ALTER TABLE epm.application_state ENABLE TRIGGER %%I',guard);
    END $owner_fault$;
    COMMIT;''' % (generation,_literal(workspace),_literal(application))


def owner_clone_generation(t, generation, *, alter=False):
    if not t.database_name.startswith('epm_disposable_'):
        raise ValueError('Unique disposable test database required')
    with t.psycopg.connect(t.test_dsn,autocommit=True) as db:
        db.execute(clone_generation_sql(t.scope.workspace_id,t.scope.application_id,generation,alter=alter))


def owner_flip_generation(t, generation):
    if not t.database_name.startswith('epm_disposable_'):
        raise ValueError('Unique disposable test database required')
    with t.psycopg.connect(t.test_dsn,autocommit=True) as db:
        db.execute(flip_generation_sql(t.scope.workspace_id,t.scope.application_id,generation))


def views_and_normal_core(t):
    from fact_reconstruction_fixture import seed
    from fact_reconstruction_publication_fixture import keys
    seed(t)
    expected={
        'numeric_cell_current':['workspace_id','application_id','coordinate_id','present','amount','change_id','last_revision'],
        'text_cell_current':['workspace_id','application_id','coordinate_id','present','text_value','change_id','last_revision'],
        'line_detail_current':['workspace_id','application_id','coordinate_id','items','total','change_id','last_revision'],
        'generic_fact_current':['workspace_id','application_id','table_id','series_key','value','change_id','last_revision','updated_at'],
        'coordinate_member':['workspace_id','application_id','coordinate_id','dimension_id','member_id'],
        'coordinate_projection':['workspace_id','application_id','coordinate_id','fact_table_id','schema_epoch','entity_member','account_member','scenario_member','year_member','period_member','value_member','view_member','icp_member','data_type_member','custom_members'],
    }
    with t.psycopg.connect(t.test_dsn) as db:
        for logical,columns in expected.items():
            relation=db.execute('''SELECT relkind,reloptions FROM pg_class WHERE oid=%s::regclass''',('epm.'+logical,)).fetchone()
            t.assertEqual(relation[0],'v')
            t.assertTrue({'security_invoker=true','security_barrier=true'} <= set(relation[1] or []))
            actual=db.execute('''SELECT attname FROM pg_attribute WHERE attrelid=%s::regclass
                AND attnum>0 AND NOT attisdropped ORDER BY attnum''',('epm.'+logical,)).fetchall()
            t.assertEqual([r[0] for r in actual],columns)
            t.assertEqual(db.execute('SELECT DISTINCT projection_generation FROM epm.'+PHYSICAL[logical]+
                ' WHERE workspace_id=%s AND application_id=%s',keys(t)).fetchall(),[(0,)])
        t.assertEqual(db.execute('SELECT active_projection_generation FROM epm.application_state WHERE workspace_id=%s AND application_id=%s',keys(t)).fetchone()[0],0)
        t.assertTrue(db.execute('''SELECT (value->>'integer')::numeric=power(10::numeric,120)
            FROM epm.generic_fact_current WHERE workspace_id=%s AND application_id=%s''',keys(t)).fetchone()[0])
    for logical in PHYSICAL:
        for query in ('UPDATE epm.'+logical+' SET workspace_id=workspace_id WHERE workspace_id=%s AND application_id=%s',
                      'DELETE FROM epm.'+logical+' WHERE workspace_id=%s AND application_id=%s',
                      'INSERT INTO epm.'+logical+' SELECT * FROM epm.'+logical+' WHERE workspace_id=%s AND application_id=%s AND false'):
            with t.psycopg.connect(t.runtime_dsn) as db:
                PostgresNumericFactStore._set_scope(db,t.scope)
                with t.assertRaises((t.psycopg.errors.InsufficientPrivilege,t.psycopg.errors.ObjectNotInPrerequisiteState)):
                    db.execute(query,keys(t))


def inactive_visibility(t):
    from fact_reconstruction_fixture import seed
    from fact_reconstruction_publication_fixture import keys,snapshots,_CURRENT,_HISTORY,state
    seed(t)
    before=snapshots(t,_CURRENT); history=snapshots(t,_HISTORY); old=state(t)
    owner_clone_generation(t,1,alter=True)
    t.assertEqual(snapshots(t,_CURRENT),before)
    with t.psycopg.connect(t.runtime_dsn) as db:
        PostgresNumericFactStore._set_scope(db,t.scope)
        for physical in PHYSICAL.values():
            t.assertEqual(db.execute('SELECT count(*) FROM epm.'+physical+
                ' WHERE workspace_id=%s AND application_id=%s AND projection_generation=1',keys(t)).fetchone()[0],0)
            for query in ('UPDATE epm.'+physical+' SET projection_generation=projection_generation '
                          'WHERE workspace_id=%s AND application_id=%s AND projection_generation=1',
                          'DELETE FROM epm.'+physical+' WHERE workspace_id=%s AND application_id=%s AND projection_generation=1'):
                try:
                    with db.transaction():count=db.execute(query,keys(t)).rowcount
                except t.psycopg.errors.InsufficientPrivilege:
                    pass  # Some derived backing stores have no DML grant at all.
                else:t.assertEqual(count,0)
        with t.assertRaises(t.psycopg.errors.InsufficientPrivilege):
            with db.transaction():
                db.execute('''INSERT INTO epm.numeric_cell_projection(workspace_id,application_id,
                    coordinate_id,present,amount,change_id,last_revision,projection_generation)
                    SELECT workspace_id,application_id,coordinate_id,present,amount,change_id,last_revision,2
                    FROM epm.numeric_cell_current WHERE workspace_id=%s AND application_id=%s''',keys(t))
    with t.psycopg.connect(t.runtime_dsn) as db:
        PostgresNumericFactStore._set_scope(db,t.scope)
        with t.assertRaises(t.psycopg.errors.InsufficientPrivilege):
            db.execute('UPDATE epm.application_state SET active_projection_generation=1 WHERE workspace_id=%s AND application_id=%s',keys(t))
    # Give only this disposable login the column privilege temporarily so the
    # native guard is tested independently of the baseline ACL rejection.
    try:
        with t.psycopg.connect(t.test_dsn) as db:
            db.execute(t.sql.SQL('GRANT UPDATE(active_projection_generation) ON epm.application_state TO {}').format(t.sql.Identifier(t.login_name)))
        with t.psycopg.connect(t.runtime_dsn) as db:
            PostgresNumericFactStore._set_scope(db,t.scope)
            with t.assertRaises(t.psycopg.Error) as denied:
                db.execute('UPDATE epm.application_state SET active_projection_generation=1 WHERE workspace_id=%s AND application_id=%s',keys(t))
            t.assertRegex(str(denied.exception),
                'PROJECTION_GENERATION_ACTIVATION_REQUIRED|permission denied')
    finally:
        with t.psycopg.connect(t.test_dsn) as db:
            db.execute(t.sql.SQL('REVOKE UPDATE(active_projection_generation) ON epm.application_state FROM {}').format(t.sql.Identifier(t.login_name)))
    with t.psycopg.connect(t.test_dsn) as db:
        with t.assertRaisesRegex(t.psycopg.Error,
                                 'PROJECTION_GENERATION_ACTIVATION_REQUIRED'):
            db.execute('UPDATE epm.application_state SET active_projection_generation=1 WHERE workspace_id=%s AND application_id=%s',keys(t))
    t.assertEqual(state(t),old)
    # Owner-only fault flip demonstrates actual view switching, not an authorized
    # staging/publication API. Canonical history and business revisions stay put.
    owner_flip_generation(t,1)
    t.assertNotEqual(snapshots(t,_CURRENT)['numeric_cell_current'],before['numeric_cell_current'])
    with t.psycopg.connect(t.runtime_dsn) as db:
        PostgresNumericFactStore._set_scope(db,t.scope)
        for physical in PHYSICAL.values():
            t.assertEqual(db.execute('SELECT count(*) FROM epm.'+physical+
                ' WHERE workspace_id=%s AND application_id=%s AND projection_generation=0',keys(t)).fetchone()[0],0)
        t.assertTrue(db.execute('''SELECT bool_and(amount=100) FROM epm.numeric_cell_current
            WHERE workspace_id=%s AND application_id=%s AND present''',keys(t)).fetchone()[0])
    t.assertEqual(snapshots(t,_HISTORY),history)
    t.assertEqual(state(t)['commit_revision'],old['commit_revision']+1)
    for field in ('data_revision','metadata_revision','policy_revision','schema_epoch'):
        t.assertEqual(state(t)[field],old[field])
    owner_flip_generation(t,0)
    t.assertEqual(state(t)['commit_revision'],old['commit_revision']+2)
    t.assertEqual(snapshots(t,_CURRENT),before)
    _restore_generation_state(t)


def _restore_generation_state(t):
    """When enabled, recover physical retained generations as well as views."""
    import os,subprocess
    from fact_reconstruction_publication_fixture import snapshots,_CURRENT,_HISTORY
    container=os.environ.get('EPM_TEST_POSTGRES_RESTORE_CONTAINER')
    if not container:return
    if not container.startswith('epm-'):raise ValueError('Disposable restore container required')
    name='epm_projection_restore_'+uuid.uuid4().hex; archive='/tmp/'+name+'.dump'
    tables=tuple(PHYSICAL.values())+_CURRENT+_HISTORY+('application_state','operation_receipt')
    expected=snapshots(t,tables)
    def run(*args):return subprocess.run(('docker','exec',container,*args),check=True,text=True,capture_output=True,timeout=90)
    try:
        run('pg_dump','-U','postgres','-Fc','-f',archive,t.database_name)
        with t.psycopg.connect(t.admin_dsn,autocommit=True) as db:
            db.execute(t.sql.SQL('CREATE DATABASE {}').format(t.sql.Identifier(name)))
        run('pg_restore','--exit-on-error','-U','postgres','-d',name,archive)
        restored=copy(t);restored.test_dsn=make_conninfo(t.test_dsn,dbname=name)
        t.assertEqual(snapshots(restored,tables),expected)
        t.assertEqual(t.apply_migrations(restored.test_dsn),[n+' verified' for n in t.migration_ids])
    finally:
        try:run('rm','-f',archive)
        finally:
            with t.psycopg.connect(t.admin_dsn,autocommit=True) as db:
                db.execute(t.sql.SQL('DROP DATABASE IF EXISTS {} WITH (FORCE)').format(t.sql.Identifier(name)))


def upgrade_populated(t):
    from fact_reconstruction_fixture import seed
    from fact_reconstruction_publication_fixture import snapshots,_CURRENT,_HISTORY,keys
    from generic_provenance_fixture import program,execute,assert_envelope
    root=Path(__file__).resolve().parents[1]/'schema/postgres'
    name='epm_projection_upgrade_'+uuid.uuid4().hex;clone=copy(t)
    with t.psycopg.connect(t.admin_dsn,autocommit=True) as db:
        db.execute(t.sql.SQL('CREATE DATABASE {}').format(t.sql.Identifier(name)))
    try:
        dsn=make_conninfo(t.admin_dsn,dbname=name)
        with tempfile.TemporaryDirectory(prefix='epm-projection-0076-') as directory:
            for source in root.glob('*.sql'):
                if int(source.name[:4])<=76:(Path(directory)/source.name).symlink_to(source)
            t.assertEqual(len(t.apply_migrations(dsn,Path(directory))),76)
        for field in ('test_dsn','runtime_dsn','worker_dsn','security_dsn','lifecycle_dsn','access_dsn','provision_dsn'):
            setattr(clone,field,make_conninfo(getattr(t,field),dbname=name))
        with legacy_projection_storage():
            clone.setUp();seed(clone)
        tables=_CURRENT+_HISTORY+('operation_receipt','application_state')
        def signature():
            result=snapshots(clone,tables)
            with t.psycopg.connect(dsn) as db:
                result['application_state']=db.execute('''SELECT (to_jsonb(r)-'active_projection_generation')::text
                    FROM epm.application_state r WHERE workspace_id=%s AND application_id=%s
                    ORDER BY (to_jsonb(r)-'active_projection_generation')::text''',keys(clone)).fetchall()
            return result
        before=signature()
        t.assertIn('0077 applied',t.apply_migrations(dsn))
        t.assertEqual(signature(),before)
        with t.psycopg.connect(dsn) as db:
            t.assertEqual(db.execute('SELECT active_projection_generation FROM epm.application_state WHERE workspace_id=%s AND application_id=%s',keys(clone)).fetchone()[0],0)
            for physical in PHYSICAL.values():
                t.assertEqual(db.execute('SELECT DISTINCT projection_generation FROM epm.'+physical+' WHERE workspace_id=%s AND application_id=%s',keys(clone)).fetchall(),[(0,)])
            table,cas=db.execute('SELECT table_id,change_id FROM epm.generic_fact_current WHERE workspace_id=%s AND application_id=%s',keys(clone)).fetchone()
            revision=db.execute('SELECT data_revision FROM epm.application_state WHERE workspace_id=%s AND application_id=%s',keys(clone)).fetchone()[0]
        raw=program('facts.generic.value.set',{'tableId':table,'seriesKey':'alive','value':{'after77':10**120},
            'expectedChangeId':cas,'expectedDataRevision':revision})
        execute(clone,raw,'generation-post-upgrade')
        assert_envelope(clone,raw,'generation-post-upgrade')
        t.assertEqual(snapshots(clone,_HISTORY[:-1])['numeric_fact_event'],before['numeric_fact_event'])
    finally:
        with t.psycopg.connect(t.admin_dsn,autocommit=True) as db:
            db.execute(t.sql.SQL('DROP DATABASE {} WITH (FORCE)').format(t.sql.Identifier(name)))


def role_boundaries(t):
    from epm_core.postgres_access import assert_nonowner_role,assert_security_writer_role,assert_lifecycle_role
    for table in ('numeric_cell_projection','projection_recovery_manifest','projection_cleanup_manifest','raw_operation_membership'):
        with t.psycopg.connect(t.test_dsn) as db:
            original=db.execute('SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid=%s::regclass',('epm.'+table,)).fetchone()[0]
        for inherited in (False,True):
            group='epm_generation_owner_'+uuid.uuid4().hex
            try:
                with t.psycopg.connect(t.test_dsn) as db:
                    if inherited:
                        db.execute(t.sql.SQL('CREATE ROLE {}').format(t.sql.Identifier(group)))
                        db.execute(t.sql.SQL('GRANT {} TO {}').format(t.sql.Identifier(group),t.sql.Identifier(t.login_name)))
                    owner=group if inherited else t.login_name
                    db.execute(t.sql.SQL('ALTER TABLE epm.{} OWNER TO {}').format(t.sql.Identifier(table),t.sql.Identifier(owner)))
                with t.assertRaisesRegex(ValueError,'POSTGRES_SERVICE_REQUIRES_NONOWNER'):
                    assert_nonowner_role(t.runtime_dsn,'epm_runtime',('numeric_cell_current',))
            finally:
                with t.psycopg.connect(t.test_dsn) as db:
                    db.execute(t.sql.SQL('ALTER TABLE epm.{} OWNER TO {}').format(t.sql.Identifier(table),t.sql.Identifier(original)))
                    if inherited:
                        db.execute(t.sql.SQL('REVOKE {} FROM {}').format(t.sql.Identifier(group),t.sql.Identifier(t.login_name)))
                        db.execute(t.sql.SQL('DROP ROLE {}').format(t.sql.Identifier(group)))
    for login,dsn,checker,error in ((t.security_login,t.security_dsn,assert_security_writer_role,'POSTGRES_SECURITY_ROLE_TOO_BROAD'),
                                  (t.lifecycle_login,t.lifecycle_dsn,assert_lifecycle_role,'POSTGRES_LIFECYCLE_ROLE_TOO_BROAD')):
        try:
            with t.psycopg.connect(t.test_dsn) as db:
                db.execute(t.sql.SQL('GRANT UPDATE ON epm.numeric_cell_current TO {}').format(t.sql.Identifier(login)))
            with t.assertRaisesRegex(ValueError,error):checker(dsn)
        finally:
            with t.psycopg.connect(t.test_dsn) as db:
                db.execute(t.sql.SQL('REVOKE UPDATE ON epm.numeric_cell_current FROM {}').format(t.sql.Identifier(login)))


def _reset_services(t):
    """Authorized reset services for this unique disposable workspace only."""
    import json
    from epm_core.postgres_access import VerifiedIdentity
    from epm_core.postgres_workspace_reset import PostgresWorkspaceResetPreview
    from epm_core.postgres_workspace_reset_apply import PostgresWorkspaceResetApply
    if not t.database_name.startswith('epm_disposable_'):
        raise ValueError('Unique disposable reset database required')
    owner=VerifiedIdentity(t.test_identity.issuer,'generation-reset-'+uuid.uuid4().hex)
    t.activate_fixture_identities(owner)
    with t.psycopg.connect(t.test_dsn) as db:
        db.execute('''INSERT INTO epm.workspace_access_grant(issuer,subject_id,workspace_id,role)
            VALUES(%s,%s,%s,'Administrator')''',(owner.issuer,owner.subject_id,t.scope.workspace_id))
        db.execute('INSERT INTO epm.platform_operator_grant(issuer,subject_id) VALUES(%s,%s)',(owner.issuer,owner.subject_id))
    endpoint=json.dumps({'endpoints':[{'kind':'workspace_mcp','url':'http://127.0.0.1:5192/mcp',
        'workspaceId':t.scope.workspace_id,'applicationId':''}]})
    secret=b'isolated-generation-reset-secret-32-bytes'
    preview=PostgresWorkspaceResetPreview(t.lifecycle_dsn,identity=owner,secret=secret,endpoint_inventory_json=endpoint)
    executor=PostgresWorkspaceResetApply(t.test_dsn,identity=owner,secret=secret,endpoint_inventory_json=endpoint,
        replacement_ready=True,endpoints_retired=True)
    prepare={'languageVersion':2,'function':'workspace.reset.prepare','arguments':{'scope':'workspace'}}
    current=preview.prepare(t.scope.workspace_id,prepare)
    preview.transition(t.scope.workspace_id,{'languageVersion':2,'function':'workspace.reset.quiesce',
        'arguments':{key:current[key] for key in ('manifestDigest','expiresAt','signature')}},
        idempotency_key='generation-reset-quiesce-'+uuid.uuid4().hex)
    return preview,executor,prepare


def _reset_snapshot(t,tables):
    from fact_reconstruction_publication_fixture import snapshots
    result=snapshots(t,tuple(table for table in tables if table!='workspace'))
    with t.psycopg.connect(t.test_dsn) as db:
        result['workspace']=db.execute('SELECT to_jsonb(w)::text FROM epm.workspace w WHERE workspace_id=%s',
            (t.scope.workspace_id,)).fetchall()
    return result


def reset_schema_tamper(t):
    from fact_reconstruction_fixture import seed
    from fact_reconstruction_publication_fixture import snapshots,_HISTORY,keys
    seed(t)
    preview,executor,prepare=_reset_services(t)
    baseline=preview.prepare(t.scope.workspace_id,prepare)
    t.assertTrue(baseline['manifest']['schemaCoverage']['matchesExpected'])
    tables=tuple(PHYSICAL.values())+_HISTORY+('application_state','operation_receipt','workspace')
    expected=_reset_snapshot(t,tables)
    name='unknown_projection_'+uuid.uuid4().hex
    with t.psycopg.connect(t.test_dsn) as db:
        definition=db.execute("SELECT pg_get_viewdef('epm.numeric_cell_current'::regclass,true)").fetchone()[0].strip().rstrip(';')
    for kind in ('unknown-view','approved-definition-drift'):
        try:
            with t.psycopg.connect(t.test_dsn) as db:
                if kind=='unknown-view':
                    db.execute(t.sql.SQL('CREATE VIEW epm.{} WITH(security_invoker=true,security_barrier=true) AS '
                        'SELECT workspace_id,application_id FROM epm.application_state').format(t.sql.Identifier(name)))
                else:
                    db.execute('CREATE OR REPLACE VIEW epm.numeric_cell_current WITH(security_invoker=true,security_barrier=true) AS '+definition+' AND false')
            observed=preview.prepare(t.scope.workspace_id,prepare)
            coverage=observed['manifest']['schemaCoverage']
            t.assertFalse(coverage['matchesExpected'])
            t.assertIn('RESET_SCHEMA_COVERAGE_DRIFT',observed['applyBlockers'])
            if kind=='unknown-view':
                t.assertIn(name,[r['name'] for r in coverage['otherRelations']])
            else:
                t.assertEqual(coverage['otherRelations'],[])
                t.assertEqual(len(coverage['projectionViews']),6)
            with t.assertRaisesRegex(ValueError,'RESET_SCHEMA_COVERAGE_DRIFT'):
                executor.apply(t.scope.workspace_id,{'languageVersion':2,'function':'workspace.reset.apply',
                    'arguments':{key:observed[key] for key in ('manifestDigest','expiresAt','signature')}},
                    idempotency_key='generation-reset-tampered-'+kind)
            t.assertEqual(_reset_snapshot(t,tables),expected)
            with t.psycopg.connect(t.test_dsn) as db:
                t.assertEqual(db.execute('SELECT count(*) FROM epm.workspace_reset_receipt WHERE target_workspace_id=%s',
                    (t.scope.workspace_id,)).fetchone()[0],0)
        finally:
            with t.psycopg.connect(t.test_dsn) as db:
                if kind=='unknown-view':db.execute(t.sql.SQL('DROP VIEW IF EXISTS epm.{}').format(t.sql.Identifier(name)))
                else:db.execute('CREATE OR REPLACE VIEW epm.numeric_cell_current WITH(security_invoker=true,security_barrier=true) AS '+definition)
        restored=preview.prepare(t.scope.workspace_id,prepare)
        t.assertTrue(restored['manifest']['schemaCoverage']['matchesExpected'])
        t.assertEqual(restored['manifest']['schemaCoverage'],baseline['manifest']['schemaCoverage'])


def reset_removes_retained_generations(t):
    from fact_reconstruction_fixture import seed
    from fact_reconstruction_publication_fixture import snapshots,_CURRENT,_HISTORY,keys
    seed(t)
    other=copy(t);other.setUp();seed(other)
    retained_tables=tuple(PHYSICAL.values())+_CURRENT+_HISTORY+('application_state','operation_receipt','workspace')
    retained=_reset_snapshot(other,retained_tables)
    owner_clone_generation(t,1)
    owner_clone_generation(t,2)
    expected={}
    with t.psycopg.connect(t.test_dsn) as db:
        for logical,physical in PHYSICAL.items():
            expected[logical]=db.execute('SELECT count(*) FROM epm.'+physical+' WHERE workspace_id=%s AND application_id=%s',keys(t)).fetchone()[0]
            t.assertGreater(expected[logical],0)
            t.assertEqual(db.execute('SELECT DISTINCT projection_generation FROM epm.'+physical+
                ' WHERE workspace_id=%s AND application_id=%s ORDER BY projection_generation',keys(t)).fetchall(),[(0,),(1,),(2,)])
    preview,executor,prepare=_reset_services(t)
    current=preview.prepare(t.scope.workspace_id,prepare)
    t.assertTrue(current['manifest']['schemaCoverage']['matchesExpected'])
    t.assertEqual(current['manifest']['applications'][0]['active_projection_generation'],0)
    request={'languageVersion':2,'function':'workspace.reset.apply','arguments':{
        key:current[key] for key in ('manifestDigest','expiresAt','signature')}}
    operation='generation-delete-all-'+uuid.uuid4().hex
    # This actual executor delegates to the native owner reset primitive. The
    # readiness flags are isolated-fixture attestations, never a shared cutover.
    result=executor.apply(t.scope.workspace_id,request,idempotency_key=operation)
    t.assertEqual(result['status'],'Deleted')
    t.assertEqual(result['applicationIds'],[t.scope.application_id])
    for logical,physical in PHYSICAL.items():
        t.assertEqual(result['deletedCounts'][logical],expected[logical])
        t.assertNotIn(physical,result['deletedCounts'])
    with t.psycopg.connect(t.test_dsn) as db:
        for physical in PHYSICAL.values():
            t.assertEqual(db.execute('SELECT count(*) FROM epm.'+physical+' WHERE workspace_id=%s',
                (t.scope.workspace_id,)).fetchone()[0],0)
        t.assertEqual(db.execute('SELECT count(*) FROM epm.workspace WHERE workspace_id=%s',
            (t.scope.workspace_id,)).fetchone()[0],0)
        t.assertEqual(db.execute('SELECT count(*) FROM epm.workspace_reset_receipt WHERE target_workspace_id=%s AND operation_id=%s',
            (t.scope.workspace_id,operation)).fetchone()[0],1)
    t.assertEqual(_reset_snapshot(other,retained_tables),retained)
    t.assertEqual(executor.apply(t.scope.workspace_id,request,idempotency_key=operation),result)
    t.assertEqual(_reset_snapshot(other,retained_tables),retained)


def ordinary_write_and_repair_on_generation_one(t):
    from decimal import Decimal
    from epm_core.persistence_contract import Coordinate,NumericMutation,MutationKind,TextMutation,TextMutationKind,LineItem
    from fact_reconstruction_fixture import seed
    from fact_reconstruction_publication_fixture import (
        snapshots,_CURRENT,_HISTORY,keys,state,corrupt,admit,run,receipts,_job_key)
    from generic_provenance_fixture import program,execute,assert_envelope
    seed(t)
    owner_clone_generation(t,1)
    def retained_zero():
        with t.psycopg.connect(t.test_dsn) as db:
            return {table:db.execute('SELECT to_jsonb(r)::text FROM epm.'+table+
                ' r WHERE workspace_id=%s AND application_id=%s AND projection_generation=0 ORDER BY to_jsonb(r)::text',
                keys(t)).fetchall() for table in PHYSICAL.values()}
    zero=retained_zero()
    # Explicit disposable owner fault only: this is not a staging/activation API.
    owner_flip_generation(t,1)
    a=Coordinate.from_mapping({'custom-axis':'member-a'})
    b=Coordinate.from_mapping({'custom-axis':'member-b'})
    metadata=state(t)['metadata_revision']
    prior=t.store.read_current(t.scope,b)
    t.store.apply(t.scope,[NumericMutation(b,MutationKind.CLEAR,None,prior.change_id)],
        operation_id='generation-one-numeric',command_digest='a'*64,actor_id=t.test_identity.subject_id,
        expected_metadata_revision=metadata,expected_data_revision=state(t)['data_revision'])
    prior_text=t.text_store().read_current(t.scope,b)
    t.text_store().apply(t.scope,[TextMutation(b,TextMutationKind.SET,'generation-one β',prior_text.change_id)],
        operation_id='generation-one-text',command_digest='b'*64,actor_id=t.test_identity.subject_id,
        expected_metadata_revision=metadata,expected_data_revision=state(t)['data_revision'])
    with t.psycopg.connect(t.test_dsn) as db:
        cell,detail=db.execute('''SELECT n.change_id,d.change_id FROM epm.numeric_cell_current n
            JOIN epm.line_detail_current d USING(workspace_id,application_id,coordinate_id)
            WHERE n.workspace_id=%s AND n.application_id=%s''',keys(t)).fetchone()
        table,cas=db.execute('SELECT table_id,change_id FROM epm.generic_fact_current WHERE workspace_id=%s AND application_id=%s',keys(t)).fetchone()
    t.detail_store().apply(t.scope,a,(LineItem('Exact generation one',Decimal('7.00000001')),),
        operation_id='generation-one-detail',command_digest='c'*64,actor_id=t.test_identity.subject_id,
        expected_metadata_revision=metadata,expected_cell_change_id=cell,expected_detail_change_id=detail,
        expected_data_revision=state(t)['data_revision'])
    raw=program('facts.generic.value.set',{'tableId':table,'seriesKey':'alive',
        'value':{'integer':10**120+1,'false':False,'empty':'','array':[None,[],{}]},
        'expectedChangeId':cas,'expectedDataRevision':state(t)['data_revision']})
    execute(t,raw,'generation-one-generic')
    assert_envelope(t,raw,'generation-one-generic')
    t.assertEqual(retained_zero(),zero)
    t.assertEqual(t.store.read_current(t.scope,a).amount,Decimal('7.00000001'))
    t.assertEqual(t.text_store().read_current(t.scope,b).value,'generation-one β')
    expected=snapshots(t,_CURRENT);history=snapshots(t,_HISTORY);before=state(t);old_receipts=receipts(t)
    corrupt(t,mode='missing')
    with t.psycopg.connect(t.test_dsn) as db:
        for logical in PHYSICAL:
            t.assertEqual(db.execute('SELECT count(*) FROM epm.'+logical+' WHERE workspace_id=%s AND application_id=%s',keys(t)).fetchone()[0],0)
    t.assertEqual(retained_zero(),zero)
    language,repair,preview,accepted=admit(t)
    outcome=run(t,accepted)
    t.assertEqual(outcome['status'],'published',outcome)
    t.assertEqual(snapshots(t,_CURRENT),expected)
    t.assertEqual(snapshots(t,_HISTORY),history)
    t.assertEqual(retained_zero(),zero)
    after=state(t)
    t.assertEqual(after['active_projection_generation'],1)
    t.assertEqual(after['commit_revision'],before['commit_revision']+1)
    for field in ('metadata_revision','data_revision','policy_revision','schema_epoch'):
        t.assertEqual(after[field],before[field])
    now=receipts(t)
    t.assertEqual({key:now[key] for key in old_receipts},old_receipts)
    t.assertEqual(set(now)-set(old_receipts),{accepted['jobId']})
    replay=language.submit(t.scope,repair,preview_token=preview['previewToken'],idempotency_key=_job_key(t,accepted['jobId']))
    t.assertEqual((replay['jobId'],replay['status'],replay['duplicate']),(accepted['jobId'],'published',True))
    t.assertEqual(state(t),after)
    with t.psycopg.connect(t.test_dsn) as db:
        t.assertTrue(db.execute('''SELECT (value->>'integer')::numeric=power(10::numeric,120)+1
            FROM epm.generic_fact_current WHERE workspace_id=%s AND application_id=%s''',keys(t)).fetchone()[0])
