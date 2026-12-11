"""Explicit privileged sparse setup for isolated storage/kernel regression tests.

This fixture is not a product application creation API. Product journeys must
use the public eight-axis bootstrap. It preserves specialized storage grains
whose kernels are intentionally tested independently of that bootstrap.
"""
import os

from psycopg.conninfo import conninfo_to_dict


def create_sparse_application(case, scope, *, identity, name, financial=False):
    database = conninfo_to_dict(case.test_dsn).get('dbname', '')
    if os.environ.get('EPM_TEST_POSTGRES_DISPOSABLE') != '1' or not database.startswith((
            'epm_disposable_', 'epm_fairness_', 'epm_generic_upgrade_', 'epm_layout_')):
        raise AssertionError('SPARSE_STORAGE_FIXTURE_REQUIRES_OWNED_DISPOSABLE_DATABASE')
    with case.psycopg.connect(case.test_dsn) as db:
        db.execute('''INSERT INTO epm.application(workspace_id,application_id,name,kind)
            VALUES(%s,%s,%s,'blank')''', (scope.workspace_id, scope.application_id, name))
        epoch_function = db.execute("SELECT to_regprocedure('epm.next_application_schema_epoch(text,text)')").fetchone()[0]
        epoch = (db.execute('SELECT epm.next_application_schema_epoch(%s,%s)',
            (scope.workspace_id, scope.application_id)).fetchone()[0] if epoch_function else 0)
        db.execute('''INSERT INTO epm.application_state(workspace_id,application_id,
            enabled_capabilities,schema_epoch) VALUES(%s,%s,%s,%s)''',
            (scope.workspace_id, scope.application_id, ['financial_consolidation'] if financial else [], epoch))
        db.execute('''INSERT INTO epm.application_access_grant
            (issuer,subject_id,workspace_id,application_id,role) VALUES(%s,%s,%s,%s,'Administrator')''',
            (identity.issuer, identity.subject_id, scope.workspace_id, scope.application_id))
