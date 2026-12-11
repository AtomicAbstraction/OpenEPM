"""Disposable ordered numeric program execution, history and rollback fixtures."""
from copy import deepcopy
from decimal import Decimal
import os
import subprocess
import uuid
from unittest import mock

from epm_core.persistence_contract import Coordinate
from epm_core.postgres_jobs import PostgresFixedJobRunner, PostgresJobWorker, PostgresNumericJobPublisher
from epm_core import postgres_numeric_sequence as core


def program(rows):
    return {'languageVersion':2,'function':core.FUNCTION,'arguments':{'statements':rows}}


def literal(value):return {'type':'AmountLiteral','decimal':value}
def reference(index):return {'type':'StatementValue','statementIndex':index}


def fixture_program():
    def row(member,op,value=None,first=False):
        result={'coordinate':{'custom-axis':member},'op':op}
        if first:result['expectedChangeId']=''
        if value is not None:result['value']=value
        return result
    return program([row('member-a','set',literal('100.00000001'),True),
        row('member-a','add',literal('5.00000001')),
        row('member-b','set',reference(1),True),row('member-a','clear'),
        row('member-a','add',reference(2)),row('member-b','clear'),
        row('member-b','set',literal('0')),row('member-b','add',literal('-0.00000001'))])


def qualify_ordered_numeric(t, *, faults=False):
    language=t.scale_language();request=fixture_program()
    disable={'languageVersion':2,'function':'application.capabilities.configure','arguments':{
        'enabledCapabilities':[],'expectedCapabilityRevision':0,'reason':'Generic planning statement fixture'}}
    reviewed=language.preview(t.scope,disable)
    language.submit(t.scope,disable,preview_token=reviewed['previewToken'],idempotency_key='ordered-core-'+uuid.uuid4().hex)
    preview=language.preview(t.scope,request)
    t.assertEqual([r['amount'] for r in preview['statementResults']],
        ['100.00000001','105.00000002','105.00000002',None,'105.00000002',None,'0.00000000','-0.00000001'])
    with t.psycopg.connect(t.test_dsn) as db:
        t.assertEqual(db.execute('SELECT count(*) FROM epm.coordinate WHERE workspace_id=%s AND application_id=%s',
            (t.scope.workspace_id,t.scope.application_id)).fetchone()[0],0)
    key='ordered-request-'+uuid.uuid4().hex
    accepted=language.submit(t.scope,request,preview_token=preview['previewToken'],idempotency_key=key)
    t.assertEqual(language.submit(t.scope,request,preview_token=preview['previewToken'],idempotency_key=key)['jobId'],accepted['jobId'])
    altered=deepcopy(request);altered['arguments']['statements'][0]['value']=literal('9')
    with t.assertRaisesRegex(ValueError,'MISMATCHED_V2_PREVIEW'):
        language.submit(t.scope,altered,preview_token=preview['previewToken'],idempotency_key='ordered-wrong-'+uuid.uuid4().hex)
    if not faults and os.environ.get('EPM_TEST_POSTGRES_RESTORE_CONTAINER'):
        qualify_restore(t, accepted['jobId'])
    if faults:
        claim=PostgresJobWorker(t.worker_dsn).claim('ordered-fault-worker',scope=t.scope,function_name=core.FUNCTION)
        publisher=PostgresNumericJobPublisher(t.runtime_dsn,identity=t.test_identity)
        original=core._prepare_sequence
        def expire(db,scope,normalized):
            result=original(db,scope,normalized)
            db.execute('''UPDATE epm.job SET lease_until=clock_timestamp()-interval '1 second'
                WHERE workspace_id=%s AND application_id=%s AND job_id=%s''',
                (scope.workspace_id,scope.application_id,claim['job_id']))
            return result
        with mock.patch.object(core,'_prepare_sequence',side_effect=expire),t.assertRaisesRegex(ValueError,'STALE_WORKER_FENCE'):
            publisher.publish(claim)
        with t.psycopg.connect(t.test_dsn) as db:
            for table in ('coordinate','numeric_fact_event','operation_receipt'):
                extra=' AND operation_id=%s' if table=='operation_receipt' else ''
                args=(t.scope.workspace_id,t.scope.application_id)+( (accepted['jobId'],) if extra else ())
                t.assertEqual(db.execute('SELECT count(*) FROM epm.'+table+' WHERE workspace_id=%s AND application_id=%s'+extra,args).fetchone()[0],0)
        result=publisher.publish(claim)
    else:
        result=PostgresFixedJobRunner(worker_dsn=t.worker_dsn,runtime_dsn=t.runtime_dsn).run_once('ordered-worker',scope=t.scope)
        t.assertEqual(result['status'],'published',result)
        result=result['result'] if 'result' in result else result
    for member,value in (('member-a','105.00000002'),('member-b','-0.00000001')):
        cell=t.store.read_current(t.scope,Coordinate.from_mapping({'custom-axis':member}))
        t.assertTrue(cell.present);t.assertEqual(cell.amount,Decimal(value))
        t.assertFalse(t.store.read_current(t.scope,Coordinate.from_mapping({'custom-axis':member}),snapshot_revision=1).present)
    with mock.patch('epm_core.postgres_language_v2.time.time',return_value=10**12):
        replay=language.submit(t.scope,request,preview_token=preview['previewToken'],idempotency_key=key)
        t.assertEqual((replay['jobId'],replay['status']),(accepted['jobId'],'published'))
        with t.assertRaisesRegex(ValueError,'IDEMPOTENCY_KEY_REUSED'):
            language.submit(t.scope,altered,preview_token=preview['previewToken'],idempotency_key=key)
        with t.assertRaisesRegex(ValueError,'MISMATCHED_V2_PREVIEW'):
            language.submit(t.scope,request,preview_token=preview['previewToken'],idempotency_key='ordered-expired-new-'+uuid.uuid4().hex)
    with t.psycopg.connect(t.test_dsn) as db:
        rows=db.execute('''SELECT line_ordinal,kind,delta,present,resulting_amount,committed_revision
            FROM epm.numeric_fact_event WHERE workspace_id=%s AND application_id=%s AND operation_id=%s ORDER BY line_ordinal''',
            (t.scope.workspace_id,t.scope.application_id,accepted['jobId'])).fetchall()
        t.assertEqual(len(rows),8);t.assertEqual(len({r[5] for r in rows}),1)
        t.assertEqual(rows[3][1:5],('clear',Decimal('-105.00000002'),False,None))
        t.assertEqual(rows[4][2],Decimal('105.00000002'))
        t.assertEqual(rows[6][2:5],(Decimal('0'),True,Decimal('0')))
        authority=db.execute('''SELECT compiler_version,plan_digest,result FROM epm.job
            WHERE workspace_id=%s AND application_id=%s AND job_id=%s''',
            (t.scope.workspace_id,t.scope.application_id,accepted['jobId'])).fetchone()
        t.assertEqual(authority[:2],(core.COMPILER,core.PLAN_DIGEST))
        t.assertEqual(authority[2]['statementCount'],8);t.assertEqual(authority[2]['changedCount'],2)
        impact=db.execute('''SELECT impact_epoch,impact_digest,source_kind,
            descriptor FROM epm.calculation_impact_event WHERE workspace_id=%s
            AND application_id=%s AND operation_id=%s''',
            (t.scope.workspace_id,t.scope.application_id,
             accepted['jobId'])).fetchone()
        t.assertIsNotNone(impact)
        t.assertGreater(impact[0],0)
        t.assertEqual(impact[2],'numeric_transform')
        t.assertEqual(impact[3]['causalRevision'],
                      authority[2]['committedRevision'])
        t.assertEqual(impact[1],authority[2]['impactDigest'])
        t.assertEqual(impact[3]['sourceId'], accepted['jobId'])
        t.assertEqual(impact[3]['effects'], [{
            'domain':'numeric_fact','change':'replace','objectType':'numeric-job',
            'objectId':accepted['jobId'],'scope':[],'reason':'data_changed',
            'oldPresence':'unknown','newPresence':'unknown'}])
        # The current impact contract refers to the immutable event set. Check
        # its resolved coordinates, including exclusions, instead of expecting
        # the retired duplicated coordinate list in the descriptor.
        from psycopg.rows import dict_row
        from epm_core.postgres_calculation_impact import _source_reference_matches
        dependencies = [{'dependency_kind':'raw','object_type':'numeric-fact',
            'object_id':'raw-numeric','scope_matcher':{'scope':[{
                'dimensionId':'custom-axis','memberIds':[member]}]},
            'output_partition':'result','binding_digest':binding*64,'stage':'calculate'}
            for member,binding in [('member-a','a'),('member-b','b'),('unrelated-member','c')]]
        with db.cursor(row_factory=dict_row) as cursor:
            matches = _source_reference_matches(cursor,t.scope,accepted['jobId'],
                dependencies,{'numeric_fact'})
            t.assertEqual(set(matches), {('a'*64,'calculate','result','data_changed'),
                                        ('b'*64,'calculate','result','data_changed')})
            t.assertEqual(_source_reference_matches(cursor,t.scope,'unrelated-job',
                dependencies,{'numeric_fact'}), {})
    print('Ordered numeric execution: eight exact statement events, two final coordinates, one commit; clear/reference/zero and replay verified')
    return {'language':language,'request':request,'preview':preview,
            'accepted':accepted,'result':result}


def qualify_rejected_inputs(t):
    language=t.scale_language()
    cleared=program([{'coordinate':{'custom-axis':'member-a'},'op':'clear','expectedChangeId':''},
        {'coordinate':{'custom-axis':'member-b'},'op':'set','expectedChangeId':'','value':reference(0)}])
    with t.assertRaisesRegex(ValueError,'REFERENCED_VALUE_MISSING'):language.preview(t.scope,cleared)
    overflow=program([{'coordinate':{'custom-axis':'member-a'},'op':'set','expectedChangeId':'',
        'value':literal('99999999999999999999.99999999')},
        {'coordinate':{'custom-axis':'member-a'},'op':'add','value':literal('0.00000001')},
        {'coordinate':{'custom-axis':'member-a'},'op':'clear'}])
    with t.assertRaisesRegex(ValueError,'AMOUNT_OUT_OF_RANGE'):language.preview(t.scope,overflow)
    request=fixture_program();preview=language.preview(t.scope,request)
    language.execute_metadata(t.scope,{'languageVersion':2,'function':'metadata.member.create',
        'arguments':{'dimensionId':'custom-axis','memberId':'new-member','name':'Changed scope','expectedMetadataRevision':0}},
        idempotency_key='ordered-stale-meta-'+uuid.uuid4().hex)
    with t.assertRaisesRegex(ValueError,'STALE_JOB_INPUT_REVISION'):
        language.submit(t.scope,request,preview_token=preview['previewToken'],idempotency_key='ordered-stale-'+uuid.uuid4().hex)


def qualify_denied(t):
    """A Reader cannot preview or admit an ordered numeric effect."""
    from epm_core.postgres_access import AccessDenied,VerifiedIdentity
    from epm_core.postgres_grants import PostgresGrantStore
    from epm_core.postgres_language_v2 import PostgresLanguageV2

    reader=VerifiedIdentity(t.test_identity.issuer,
        'ordered-sequence-reader-'+uuid.uuid4().hex)
    t.activate_fixture_identities(reader)
    PostgresGrantStore(t.security_dsn).apply_application_grant(t.scope,
        actor=t.test_identity,target=reader,action='grant',role='Reader',
        operation_id='ordered-reader-grant-'+uuid.uuid4().hex,
        command_digest='d'*64)
    readonly=PostgresLanguageV2(t.runtime_dsn,identity=reader,
        preview_secret=b'ordered-reader-denial-secret-1234')
    request=fixture_program()
    with t.psycopg.connect(t.test_dsn) as db:
        before=db.execute('''SELECT metadata_revision,data_revision,
            policy_revision,commit_revision FROM epm.application_state
            WHERE workspace_id=%s AND application_id=%s''',
            (t.scope.workspace_id,t.scope.application_id)).fetchone()
        counts=db.execute('''SELECT
            (SELECT count(*) FROM epm.job WHERE workspace_id=%s AND application_id=%s),
            (SELECT count(*) FROM epm.numeric_fact_event WHERE workspace_id=%s AND application_id=%s),
            (SELECT count(*) FROM epm.operation_receipt WHERE workspace_id=%s AND application_id=%s)''',
            (t.scope.workspace_id,t.scope.application_id)*3).fetchone()
    with t.assertRaises(AccessDenied):
        readonly.preview(t.scope,request)
    with t.psycopg.connect(t.test_dsn) as db:
        t.assertEqual(db.execute('''SELECT metadata_revision,data_revision,
            policy_revision,commit_revision FROM epm.application_state
            WHERE workspace_id=%s AND application_id=%s''',
            (t.scope.workspace_id,t.scope.application_id)).fetchone(),before)
        t.assertEqual(db.execute('''SELECT
            (SELECT count(*) FROM epm.job WHERE workspace_id=%s AND application_id=%s),
            (SELECT count(*) FROM epm.numeric_fact_event WHERE workspace_id=%s AND application_id=%s),
            (SELECT count(*) FROM epm.operation_receipt WHERE workspace_id=%s AND application_id=%s)''',
            (t.scope.workspace_id,t.scope.application_id)*3).fetchone(),counts)


def qualify_fence(t, variant):
    from epm_core.postgres_jobs import PostgresJobQueue
    language=t.scale_language();request=fixture_program();preview=language.preview(t.scope,request)
    accepted=language.submit(t.scope,request,preview_token=preview['previewToken'],idempotency_key='ordered-fence-'+uuid.uuid4().hex)
    if variant=='lock':
        lock={'languageVersion':2,'function':'cube.write.scope.lock','arguments':{
            'scopeMembers':{'custom-axis':'member-b'},'scopeAll':False,
            'reason':'Close planning slice'}}
        review=language.preview(t.scope,lock)
        operation=language.issue_operation_admission(t.scope,lock)
        language.apply_planning_lock(t.scope,lock,
            preview_token=review['previewToken'],
            idempotency_key=operation.operation_id)
        with t.assertRaisesRegex(ValueError,'PLANNING_SLICE_LOCKED'):language.preview(t.scope,request)
        outcome=PostgresFixedJobRunner(worker_dsn=t.worker_dsn,runtime_dsn=t.runtime_dsn).run_once('ordered-lock-worker',scope=t.scope)
        t.assertEqual((outcome['status'],outcome['errorCode']),('failed','PLANNING_SLICE_LOCKED'))
    else:
        claim=PostgresJobWorker(t.worker_dsn).claim('ordered-fence-worker',scope=t.scope,function_name=core.FUNCTION)
        publisher=PostgresNumericJobPublisher(t.runtime_dsn,identity=t.test_identity)
        if variant=='cancel':
            PostgresJobQueue(t.runtime_dsn,identity=t.test_identity).request_cancel(t.scope,accepted['jobId'])
            reason='STALE_WORKER_FENCE'
        elif variant=='grant':
            from epm_core.postgres_access import VerifiedIdentity
            from epm_core.postgres_security_language import PostgresSecurityLanguage
            owner=VerifiedIdentity(t.test_identity.issuer,'fixture-owner')
            PostgresSecurityLanguage(t.security_dsn,identity=owner).execute(t.scope,
                {'languageVersion':2,'function':'security.application.access.set','arguments':{
                    'subjectId':t.test_identity.subject_id,'action':'grant','role':'Reader'}},
                idempotency_key='ordered-downgrade-'+uuid.uuid4().hex)
            reason='APPLICATION_GRANT_REQUIRED'
        else:raise AssertionError(variant)
        with t.assertRaisesRegex(ValueError,reason):publisher.publish(claim)
    with t.psycopg.connect(t.test_dsn) as db:
        t.assertEqual(db.execute('SELECT count(*) FROM epm.numeric_fact_event WHERE workspace_id=%s AND application_id=%s',
            (t.scope.workspace_id,t.scope.application_id)).fetchone()[0],0)
        t.assertEqual(db.execute('SELECT count(*) FROM epm.operation_receipt WHERE workspace_id=%s AND application_id=%s AND operation_id=%s',
            (t.scope.workspace_id,t.scope.application_id,accepted['jobId'])).fetchone()[0],0)


def qualify_maximum(t):
    rows=[{'coordinate':{'custom-axis':'member-a'},'op':'add','value':literal('0.00000001'),
           **({'expectedChangeId':''} if index==0 else {})} for index in range(500)]
    language=t.scale_language();request=program(rows);preview=language.preview(t.scope,request)
    t.assertEqual(preview['statementResults'][-1]['amount'],'0.00000500')
    accepted=language.submit(t.scope,request,preview_token=preview['previewToken'],idempotency_key='ordered-max-'+uuid.uuid4().hex)
    result=PostgresFixedJobRunner(worker_dsn=t.worker_dsn,runtime_dsn=t.runtime_dsn).run_once('ordered-max-worker',scope=t.scope)
    t.assertEqual(result['status'],'published',result)
    t.assertEqual(t.store.read_current(t.scope,t.coordinate).amount,Decimal('0.00000500'))
    with t.psycopg.connect(t.test_dsn) as db:
        t.assertEqual(db.execute('SELECT count(*) FROM epm.numeric_fact_event WHERE workspace_id=%s AND application_id=%s AND operation_id=%s',
            (t.scope.workspace_id,t.scope.application_id,accepted['jobId'])).fetchone()[0],500)


def qualify_restore(t, job_id, *, expected='105.00000002', extra_tables=()):
    from psycopg.conninfo import make_conninfo
    container=os.environ['EPM_TEST_POSTGRES_RESTORE_CONTAINER']
    if os.environ.get('EPM_TEST_POSTGRES_DISPOSABLE')!='1' or not container.startswith('epm-'):
        raise ValueError('Disposable EPM restore container required')
    name='epm_ordered_restore_'+uuid.uuid4().hex;archive='/tmp/'+name+'.dump';created=False
    tables=('schema_migration','application_state','dimension','member','application_access_grant',
        'workspace_access_grant','job','coordinate','coordinate_member','numeric_fact_event','numeric_cell_current','operation_receipt')+tuple(extra_tables)
    def run(*args):return subprocess.run(('docker','exec',container,*args),check=True,text=True,capture_output=True,timeout=90)
    def signatures(dsn):
        with t.psycopg.connect(dsn) as db:
            return {table:db.execute(t.sql.SQL("SELECT count(*),md5(coalesce(string_agg(to_jsonb(t)::text,E'\\n' ORDER BY to_jsonb(t)::text),'')) FROM epm.{} t").format(t.sql.Identifier(table))).fetchone() for table in tables}
    before=signatures(t.test_dsn)
    try:
        run('pg_dump','-U','postgres','-Fc','-f',archive,t.database_name)
        with t.psycopg.connect(t.admin_dsn,autocommit=True) as db:
            db.execute(t.sql.SQL('CREATE DATABASE {}').format(t.sql.Identifier(name)))
        created=True;run('pg_restore','--exit-on-error','-U','postgres','-d',name,archive)
        restored=make_conninfo(t.admin_dsn,dbname=name)
        t.assertEqual(signatures(restored),before)
        t.assertEqual(t.apply_migrations(restored),[n+' verified' for n in t.migration_ids])
        outcome=PostgresFixedJobRunner(worker_dsn=make_conninfo(t.worker_dsn,dbname=name),
            runtime_dsn=make_conninfo(t.runtime_dsn,dbname=name)).run_once('ordered-restored-worker',scope=t.scope)
        t.assertEqual((outcome['jobId'],outcome['status']),(job_id,'published'))
        store=t.Store(make_conninfo(t.runtime_dsn,dbname=name),identity=t.test_identity)
        t.assertEqual(store.read_current(t.scope,t.coordinate).amount,Decimal(expected))
        t.assertEqual(signatures(t.test_dsn),before)
        print('Accepted ordered numeric restore:'+str(len(tables))+' table signatures/all'+str(len(t.migration_ids))+'checksums; fresh worker publishes'+expected+'; source unchanged')
        return outcome
    finally:
        try:run('rm','-f',archive)
        finally:
            if created:
                with t.psycopg.connect(t.admin_dsn,autocommit=True) as db:
                    db.execute(t.sql.SQL('DROP DATABASE {} WITH (FORCE)').format(t.sql.Identifier(name)))
