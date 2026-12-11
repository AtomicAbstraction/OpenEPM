"""Disposable database matrix for the shared durable-publisher epoch fence.

Family-specific admission/worker behavior remains covered by focused adapter
tests.  This fixture proves that every migrated family uses the same persisted
authority shape and that its reconstructed human authority is rejected by the
real PostgreSQL directory fence before any authoritative effect can occur.
"""
from decimal import Decimal
from pathlib import Path
from psycopg.rows import dict_row

from epm_core.persistence_contract import Coordinate,MutationKind,NumericMutation
from epm_core.postgres_access import (AccessDenied,PostgresAccessChecker,
    VerifiedIdentity,durable_authority_fields,durable_execution_identity)
from epm_core.postgres_numeric_store import PostgresNumericFactStore
from epm_core.postgres_dimensional_scope import resolve_effective_dimensional_scope


FAMILIES={
 'import':('source_import_execution','Failed'),
 'export':('fact_export_producer_request','Failed'),
 'cube-aggregate':('cube_aggregate_query','failed'),
 'application-rule':('application_rule_workflow','needs_inspection'),
 'python-build':('python_program_build','failed'),
 'python-workflow':('python_program_workflow','needs_inspection'),
 'populated-layout':('layout_replacement_activation','Failed'),
}


def qualify(case):
    scope=case.scope;identity=case.test_identity
    effect_tables=('numeric_fact_event','operation_receipt','job',
                   'cube_aggregate_result','python_plan_artifact')
    with case.psycopg.connect(case.test_dsn,row_factory=dict_row) as db:
        actual={table:{column['column_name'] for column in db.execute('''SELECT column_name
            FROM information_schema.columns WHERE table_schema='epm'
            AND table_name=%s''',(table,)).fetchall()}
            for table,_ in FAMILIES.values()}
        for table,columns in actual.items():
            case.assertTrue({'token_issued_at','authority_kind'}<=columns,table)
        baseline={table:db.execute(
            f'SELECT count(*) AS n FROM epm.{table}').fetchone()['n']
            for table in effect_tables}
        for family in FAMILIES:
            PostgresAccessChecker.check_in_transaction(
                db,identity,scope,'write')
        issued_at,kind=durable_authority_fields(identity)
        admitted={family:{'issuer':identity.issuer,
            'subject_id':identity.subject_id,'verified_groups':[],
            'authorization_scope_digest':'a'*64,
            'token_issued_at':issued_at,'authority_kind':kind}
            for family in FAMILIES}
        revision=db.execute('''UPDATE epm.identity_directory_state
            SET revision=revision+1,updated_at=transaction_timestamp()
            WHERE singleton RETURNING revision''').fetchone()['revision']
        db.execute('''UPDATE epm.identity_user_directory_state
            SET tokens_valid_after=%s,directory_revision=%s,
                updated_at=transaction_timestamp()
            WHERE issuer=%s AND subject_id=%s''',(
            identity.issued_at,revision,identity.issuer,identity.subject_id))
        for family,row in admitted.items():
            reconstructed=durable_execution_identity(row)
            with case.subTest(family=family),case.assertRaisesRegex(
                    AccessDenied,'IDENTITY_SESSION_REVOKED'):
                PostgresAccessChecker.check_in_transaction(
                    db,reconstructed,scope,'write')
        after={table:db.execute(
            f'SELECT count(*) AS n FROM epm.{table}').fetchone()['n']
            for table in effect_tables}
        case.assertEqual(baseline,after)

        # A bounded technical authority has no human bearer epoch, but is
        # accepted only from the reserved namespace and still needs a grant.
        technical=VerifiedIdentity('urn:openepm:qualification','worker')
        db.execute('''INSERT INTO epm.identity_user_directory_state
            (issuer,subject_id,status,directory_revision)
            VALUES(%s,%s,'Active',%s)''',(technical.issuer,
            technical.subject_id,revision))
        db.execute('''INSERT INTO epm.application_access_grant
            (issuer,subject_id,workspace_id,application_id,role)
            VALUES(%s,%s,%s,%s,'Editor')''',(technical.issuer,
            technical.subject_id,scope.workspace_id,scope.application_id))
        epoch,technical_kind=durable_authority_fields(technical)
        technical_access=PostgresAccessChecker.check_in_transaction(
            db,technical,scope,'write')
        technical_scope=resolve_effective_dimensional_scope(db,technical,scope,
            access=technical_access).scope_digest
        sealed=durable_execution_identity({'issuer':technical.issuer,
            'subject_id':technical.subject_id,'verified_groups':[],
            'authorization_scope_digest':technical_scope,'token_issued_at':epoch,
            'authority_kind':technical_kind})
        PostgresAccessChecker.check_in_transaction(db,sealed,scope,'write')

        # Revocation of one subject must not stop an unrelated current user.
        other=VerifiedIdentity(identity.issuer,'writer',issued_at=2)
        db.execute('''INSERT INTO epm.application_access_grant
            (issuer,subject_id,workspace_id,application_id,role)
            VALUES(%s,%s,%s,%s,'Editor') ON CONFLICT DO NOTHING''',(
            other.issuer,other.subject_id,scope.workspace_id,
            scope.application_id))
    result=PostgresNumericFactStore(case.runtime_dsn,identity=other).apply(
        scope,[NumericMutation(Coordinate.from_mapping(
            {'custom-axis':'member-b'}),MutationKind.SET,
            Decimal('9.00000000'),'')],operation_id='revocation-independent',
        command_digest='9'*64,actor_id=other.subject_id,
        expected_metadata_revision=0)
    case.assertEqual(1,result.changed_count)
    case.assertEqual(Decimal('9.00000000'),
        PostgresNumericFactStore(case.runtime_dsn,identity=other).read_current(
            scope,Coordinate.from_mapping(
                {'custom-axis':'member-b'})).amount)

    migration=(Path(__file__).parents[1]/'schema/postgres'/
        '0276_durable_publisher_session_authority.sql').read_text()
    for table,status in FAMILIES.values():
        block=migration[migration.index('UPDATE epm.'+table):].split(';',1)[0]
        case.assertIn("status='"+status+"'",block)
        case.assertIn('TOKEN_ISSUE_TIME_UNAVAILABLE',block)
