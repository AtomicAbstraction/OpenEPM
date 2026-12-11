"""Real held-lock probes; direct SQL acquires locks, never changes business data."""
from concurrent.futures import ThreadPoolExecutor
from time import monotonic,sleep
import uuid
from unittest import mock

from epm_core.postgres_processing_limits import configure_lock_wait,ProcessingBusy,BUSY_CODE
from epm_core.postgres_jobs import PostgresFixedJobRunner,PostgresNumericJobPublisher,PostgresJobQueue
from tests.numeric_sequence_expression_fixture import fixture_program


def settings(t):
    with t.psycopg.connect(t.runtime_dsn,autocommit=True) as db:
        db.execute("SET lock_timeout='0'")
        for configured,expected in (('0',2000),('100ms',100),('10s',2000)):
            with db.transaction():
                db.execute('SELECT set_config(\'lock_timeout\',%s,true)',(configured,))
                configure_lock_wait(db)
                t.assertEqual(db.execute("SELECT setting::int FROM pg_settings WHERE name='lock_timeout'").fetchone()[0],expected)
            t.assertEqual(db.execute('SHOW lock_timeout').fetchone()[0],'0')


def _other_application(t):
    from epm_core.postgres_access import VerifiedIdentity
    from epm_core.postgres_workspace_lifecycle import PostgresWorkspaceLifecycle
    from epm_core.postgres_language_v2 import PostgresLanguageV2
    from epm_core.persistence_contract import ApplicationScope
    owner=VerifiedIdentity(t.test_identity.issuer,'fixture-owner')
    scope=ApplicationScope(t.scope.workspace_id,'budget-other-'+uuid.uuid4().hex)
    PostgresWorkspaceLifecycle(t.lifecycle_dsn,identity=owner).create(t.scope.workspace_id,
        {'languageVersion':2,'function':'workspace.application.create','arguments':{
            'applicationId':scope.application_id,'name':'Independent '+scope.application_id,'kind':'multidimensional'}},
        idempotency_key='budget-other-'+uuid.uuid4().hex)
    language=PostgresLanguageV2(t.runtime_dsn,identity=owner,preview_secret=b'disposable-preview-secret-32-bytes-123')
    return scope,language


def contention(t,kind):
    language=t.scale_language();request=fixture_program();key='budget-request-'+uuid.uuid4().hex
    preview=language.preview(t.scope,request)
    accepted=None
    if kind=='replay':
        accepted=language.submit(t.scope,request,preview_token=preview['previewToken'],idempotency_key=key)
    other,other_language=_other_application(t)
    holder=t.psycopg.connect(t.test_dsn)
    pool=ThreadPoolExecutor(max_workers=1)
    try:
        if kind in ('workspace','replay'):
            holder.execute("SELECT pg_advisory_xact_lock(hashtextextended('epm.security.workspace:' || %s,0))",(t.scope.workspace_id,))
        else:
            holder.execute('SELECT 1 FROM epm.application_state WHERE workspace_id=%s AND application_id=%s FOR UPDATE',
                (t.scope.workspace_id,t.scope.application_id))
        started=monotonic()
        if kind in ('admission','replay'):
            future=pool.submit(language.submit,t.scope,request,preview_token=preview['previewToken'],idempotency_key=key)
        else:future=pool.submit(language.preview,t.scope,request)
        observed=False
        with t.psycopg.connect(t.test_dsn,autocommit=True) as observer:
            for _ in range(100):
                observed=observer.execute('''SELECT EXISTS(SELECT 1 FROM pg_stat_activity
                    WHERE usename=%s AND wait_event_type='Lock')''',(t.login_name,)).fetchone()[0]
                if observed:break
                sleep(.01)
        t.assertTrue(observed,'No actual contending runtime connection observed')
        if kind in ('row','admission'):
            # The other app shares this workspace; its metadata must commit
            # while the first app's writer remains held, not after its release.
            other_language.execute_metadata(other,{'languageVersion':2,'function':'metadata.dimension.create',
                'arguments':{'dimensionId':'Independent','name':'Independent','modelRole':'Custom','expectedMetadataRevision':1}},
                idempotency_key='budget-independent-'+uuid.uuid4().hex)
        with t.assertRaises(ProcessingBusy) as caught:future.result(timeout=5)
        t.assertEqual(str(caught.exception),BUSY_CODE)
        elapsed=monotonic()-started;t.assertLess(elapsed,5)
        with t.psycopg.connect(t.test_dsn) as db:
            t.assertEqual(db.execute('SELECT count(*) FROM epm.job WHERE workspace_id=%s AND application_id=%s',
                (t.scope.workspace_id,t.scope.application_id)).fetchone()[0],1 if accepted else 0)
            t.assertEqual(db.execute('SELECT count(*) FROM epm.coordinate WHERE workspace_id=%s AND application_id=%s',
                (t.scope.workspace_id,t.scope.application_id)).fetchone()[0],0)
        print('Observed '+kind+' lock contention returned '+BUSY_CODE+' in '+format(elapsed,'.3f')+'s; no new job/effect')
    finally:
        # Release before joining so a failing timeout regression cannot hang
        # fixture cleanup behind the very lock it is testing.
        holder.rollback();holder.close();pool.shutdown(wait=True)
    if kind in ('admission','replay'):
        retried=language.submit(t.scope,request,preview_token=preview['previewToken'],idempotency_key=key)
        if accepted:t.assertEqual(retried['jobId'],accepted['jobId'])
        result=PostgresFixedJobRunner(worker_dsn=t.worker_dsn,runtime_dsn=t.runtime_dsn).run_once('budget-retry-worker',scope=t.scope)
        t.assertEqual(result['status'],'published',result)
    else:t.assertEqual(language.preview(t.scope,request)['statementCount'],13)


def worker_retry(t):
    language=t.scale_language();request=fixture_program();preview=language.preview(t.scope,request)
    accepted=language.submit(t.scope,request,preview_token=preview['previewToken'],idempotency_key='budget-worker-'+uuid.uuid4().hex)
    original=PostgresNumericJobPublisher.publish
    def blocked(publisher,claim):
        with t.psycopg.connect(t.test_dsn) as holder:
            holder.execute('SELECT 1 FROM epm.application_state WHERE workspace_id=%s AND application_id=%s FOR UPDATE',
                (t.scope.workspace_id,t.scope.application_id))
            return original(publisher,claim)
    runner=PostgresFixedJobRunner(worker_dsn=t.worker_dsn,runtime_dsn=t.runtime_dsn)
    with mock.patch.object(PostgresNumericJobPublisher,'publish',autospec=True,side_effect=blocked):
        result=runner.run_once('budget-worker-blocked',scope=t.scope)
    t.assertEqual((result['jobId'],result['status'],result['errorCode']),(accepted['jobId'],'ready',BUSY_CODE))
    with t.psycopg.connect(t.test_dsn) as db:
        t.assertEqual(db.execute('SELECT count(*) FROM epm.numeric_fact_event WHERE workspace_id=%s AND application_id=%s',
            (t.scope.workspace_id,t.scope.application_id)).fetchone()[0],0)
    t.make_job_retry_due(accepted['jobId'])
    result=runner.run_once('budget-worker-resumed',scope=t.scope)
    t.assertEqual((result['jobId'],result['status']),(accepted['jobId'],'published'))
    print('Worker lock contention retries the same durable job with zero partial effects, then publishes')
