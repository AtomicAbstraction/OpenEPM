"""Offline negative contracts for atomic occurrence admission and stop authority."""
from copy import deepcopy
from datetime import datetime, timezone
import inspect
from pathlib import Path
import unittest
from unittest import mock

from epm_core.persistence_contract import ApplicationScope
from epm_core.postgres_access import AccessDenied, VerifiedIdentity
from epm_core import postgres_python_occurrence_control as control
from epm_core.postgres_python_schedules import _occurrence_id, PostgresPythonSchedules
from epm_core.postgres_python_schedule_worker import PostgresPythonScheduleWorker
from epm_core.postgres_python_run import PostgresPythonRun
from epm_core.postgres_python_workflow import PostgresPythonWorkflowStore


SCOPE=ApplicationScope('workspace','application')
ACTOR=VerifiedIdentity('urn:openepm:fixture','actor')
ADMIN=VerifiedIdentity('urn:openepm:fixture','controller')


class Result:
    def __init__(self,row=None,*,rows=None,rowcount=1):
        self.row,self.rows,self.rowcount=row,rows or [],rowcount
    def fetchone(self):return self.row
    def fetchall(self):return self.rows


class DB:
    def __init__(self,reply):self.reply,self.calls=reply,[]
    def execute(self,sql,args=()):
        self.calls.append((sql,args))
        return self.reply(sql,args)
    def transaction(self):return self
    def __enter__(self):return self
    def __exit__(self,*args):return False


def seal(generation=2):
    return {'format':'python-occurrence-control-v1','requestGeneration':generation,
        'cause':'ExplicitCancel','issuer':ADMIN.issuer,'subject_id':ADMIN.subject_id,
        'verified_groups':[],'token_issued_at':None,'authority_kind':'Technical',
        'authorization_scope_digest':'d'*64}


def admission_row():
    due=datetime(2026,11,18,tzinfo=timezone.utc)
    oid=_occurrence_id(SCOPE,'schedule','a'*64,due,schema_epoch=386)
    return dict(workspace_id=SCOPE.workspace_id,application_id=SCOPE.application_id,
        occurrence_id=oid,schedule_id='schedule',schedule_state_token='a'*64,due_at=due,
        admission_protocol=1,status='running',control_authority=None,
        claimant='worker',claim_generation=1,claim_live=True,schema_epoch=386,
        execution_issuer=ACTOR.issuer,execution_subject=ACTOR.subject_id,
        execution_groups=[],execution_token_issued_at=None,execution_authority_kind='Technical',
        authorization_scope_digest='d'*64,program_id='program',program_source_token='b'*64,
        parameter_values={'value':'2'},delegation_id='delegation',delegation_state_token='c'*64,
        metadata_revision=3,policy_revision=4,build_id=None,workflow_id=None)


def build_arguments(row):
    return {'programId':row['program_id'],'programSourceToken':row['program_source_token'],
        'parameters':row['parameter_values'],'delegationId':row['delegation_id'],
        'delegationStateToken':row['delegation_state_token'],'scheduleId':row['schedule_id'],
        'scheduleStateToken':row['schedule_state_token'],'expectedMetadataRevision':3,
        'expectedPolicyRevision':4,'expectedSchemaEpoch':386}


class PythonOccurrenceControlTests(unittest.TestCase):
    def test_admission_binds_actual_claim_actor_packet_and_locks_occurrence(self):
        row=admission_row();claim=control.PythonOccurrenceAdmission(row['occurrence_id'],'worker',1,386,'build')
        db=DB(lambda *args:Result(row))
        with mock.patch.object(control.PostgresAccessChecker,'check_in_transaction') as access:
            self.assertIs(control.prepare_admission(db,SCOPE,ACTOR,claim,build_id='e'*32,
                build_arguments=build_arguments(row)),row)
        self.assertIn('FOR UPDATE OF o',db.calls[0][0])
        self.assertEqual(db.calls[0][1],(SCOPE.workspace_id,SCOPE.application_id,row['occurrence_id']))
        self.assertEqual(access.call_args.args[1].subject_id,ACTOR.subject_id)
        faults={'status':'cancel_requested','admission_protocol':0,'control_authority':seal(),
            'claim_generation':2,'claimant':'other','claim_live':False,'schema_epoch':385,
            'execution_subject':'other','execution_groups':['other'],'build_id':'f'*32,
            'workflow_id':'f'*32,'schedule_state_token':'f'*64}
        for name,value in faults.items():
            with self.subTest(name=name):
                bad={**row,name:value};db=DB(lambda *args:Result(bad))
                with mock.patch.object(control.PostgresAccessChecker,'check_in_transaction'),self.assertRaisesRegex(ValueError,'PYTHON_SCHEDULE_ADMISSION_INVALID'):
                    control.prepare_admission(db,SCOPE,ACTOR,claim,build_id='e'*32,build_arguments=build_arguments(row))
        for key in build_arguments(row):
            with self.subTest(packetField=key):
                raw=build_arguments(row);raw[key]=None
                with mock.patch.object(control.PostgresAccessChecker,'check_in_transaction'),self.assertRaisesRegex(ValueError,'PYTHON_SCHEDULE_ADMISSION_INVALID'):
                    control.prepare_admission(DB(lambda *a:Result(row)),SCOPE,ACTOR,claim,build_id='e'*32,build_arguments=raw)

    def test_parent_admission_requires_its_exact_already_linked_build(self):
        row={**admission_row(),'build_id':'e'*32,'status':'building'}
        claim=control.PythonOccurrenceAdmission(row['occurrence_id'],'worker',1,386,'workflow')
        with mock.patch.object(control.PostgresAccessChecker,'check_in_transaction'):
            self.assertEqual(control.prepare_admission(DB(lambda *a:Result(row)),SCOPE,ACTOR,
                claim,build_id='e'*32,workflow_id='f'*32),row)
            for bad in ({**row,'build_id':None},{**row,'workflow_id':'a'*32}):
                with self.assertRaisesRegex(ValueError,'ADMISSION_INVALID'):
                    control.prepare_admission(DB(lambda *a:Result(bad)),SCOPE,ACTOR,claim,
                        build_id='e'*32,workflow_id='f'*32)

    def test_link_failure_never_returns_success(self):
        row=admission_row();claim=control.PythonOccurrenceAdmission(row['occurrence_id'],'worker',1,386,'build')
        db=DB(lambda *a:Result(rowcount=0))
        with self.assertRaisesRegex(ValueError,'STALE_WORKER_FENCE'):
            control.link_admission(db,SCOPE,claim,'e'*32)
        sql,args=db.calls[0]
        self.assertIn('control_authority IS NULL',sql)
        self.assertIn('lease_until>clock_timestamp()',sql)
        self.assertEqual(args[-2:],(1,'worker'))

    def test_control_is_current_controller_not_original_execution_actor(self):
        row={**admission_row(),'status':'cancel_requested','control_authority':seal(),
            'original_issuer':ACTOR.issuer,'original_subject':ACTOR.subject_id}
        ctx=control.PythonOccurrenceControl.from_row(SCOPE,row)
        db=DB(lambda sql,args:Result({'schema_epoch':386}) if 'FROM epm.application_state' in sql else Result(row))
        with mock.patch.object(control.PostgresAccessChecker,'lock_workspace'),mock.patch.object(control.PostgresAccessChecker,'check_in_transaction') as access:
            _,identity=control.authorize_control(db,SCOPE,ctx)
        self.assertEqual(identity.subject_id,ADMIN.subject_id)
        self.assertNotEqual(identity.subject_id,ACTOR.subject_id)
        self.assertEqual(access.call_args.args[3],'admin')
        self.assertEqual(access.call_args.kwargs['function'],control.CANCEL)
        self.assertIn('FOR UPDATE',db.calls[0][0])
        self.assertIn('FOR UPDATE OF o',db.calls[1][0])
        changed={**row,'control_authority':seal(3)}
        with mock.patch.object(control.PostgresAccessChecker,'lock_workspace'),self.assertRaisesRegex(ValueError,'STALE_CONTROL'):
            control.authorize_control(DB(lambda sql,args:Result({}) if 'FROM epm.application_state' in sql else Result(changed)),SCOPE,ctx)
        with mock.patch.object(control.PostgresAccessChecker,'lock_workspace'),mock.patch.object(control.PostgresAccessChecker,'check_in_transaction',side_effect=AccessDenied('revoked')),self.assertRaises(AccessDenied):
            control.authorize_control(db,SCOPE,ctx)

    def test_seal_is_closed_typed_and_requires_real_durable_identity(self):
        valid=seal();self.assertEqual(control.validate_seal(valid).subject_id,ADMIN.subject_id)
        for name,bad in [('missing',{}),('extra',{**valid,'privateMarker':'secret'}),
            ('bool-generation',{**valid,'requestGeneration':True}),
            ('human-no-token',{**valid,'issuer':'https://issuer','authority_kind':'HumanToken'}),
            ('fake-technical',{**valid,'issuer':'https://issuer'}),
            ('scope',{**valid,'authorization_scope_digest':'unknown'})]:
            with self.subTest(name=name),self.assertRaises((ValueError,AccessDenied)):
                control.validate_seal(bad)

    def test_private_control_context_has_no_execution_capability(self):
        row={**admission_row(),'control_authority':seal()}
        ctx=control.PythonOccurrenceControl.from_row(SCOPE,row)
        self.assertNotIsInstance(ctx,VerifiedIdentity)
        with self.assertRaises(ValueError):PostgresPythonRun('inert',identity=ctx,admission=mock.Mock())
        for name in ('preview','submit','execute','run','rerun','create_or_read','authorize_publication'):
            with self.subTest(name=name),self.assertRaisesRegex(ValueError,'CONTROL_EXECUTION_FORBIDDEN'):
                getattr(control._NoExecution(),name)
            with self.subTest(storeName=name),self.assertRaisesRegex(ValueError,'CONTROL_EXECUTION_FORBIDDEN'):
                getattr(control._CancellationStore(None,ctx),name)

    def test_public_projection_keeps_legacy_fields_and_omits_private_control(self):
        fields=('workspace_id','application_id','occurrence_id','schedule_id','due_at',
            'build_id','workflow_id','status','claim_generation','claimant','lease_until',
            'error_code','result','created_at','updated_at','worker_failures','next_attempt_at',
            'schedule_state_token','first_claimed_at')
        original={name:None for name in fields}
        row={**original,'admission_protocol':1,'control_authority':seal(),'future_private_field':'marker'}
        self.assertEqual(control.public_occurrence(row),original)

    def test_no_link_is_proof_only_for_atomic_protocol_or_never_claimed_legacy(self):
        row={**admission_row(),'admission_protocol':0,'status':'cancel_requested'}
        self.assertFalse(control.null_link_proves_absence(row))
        self.assertTrue(control.null_link_proves_absence({**row,'admission_protocol':1}))
        self.assertTrue(control.null_link_proves_absence({**row,'status':'ready','claim_generation':0}))
        self.assertFalse(control.null_link_proves_absence({**row,'status':'ready','claim_generation':0,'first_claimed_at':'known-claim'}))
        self.assertFalse(control.null_link_proves_absence({**row,'admission_protocol':1,'build_id':'e'*32}))

    def test_current_worker_never_constructs_execution_identity_for_control(self):
        from epm_core import postgres_python_schedule_worker as module
        row={**admission_row(),'status':'cancel_requested','control_authority':seal()}
        for outcome in ({'status':'cancel_requested'},
                {'status':'failed','errorCode':'PYTHON_SCHEDULE_WORKFLOW_PARTIALLY_PUBLISHED','result':{'committedUnits':1}},
                {'status':'cancelled','errorCode':None,'result':None}):
            with self.subTest(outcome=outcome):
                worker=PostgresPythonScheduleWorker(worker_dsn='inert',runtime_dsn='inert',admission_factory=mock.Mock(side_effect=AssertionError('execution forbidden')),worker_id='worker')
                claim={'workspace_id':SCOPE.workspace_id,'application_id':SCOPE.application_id,
                    'occurrence_id':row['occurrence_id'],'claim_generation':3,'schema_epoch':386}
                worker._call=mock.Mock(side_effect=[claim,None]);worker._row=mock.Mock(return_value=row)
                worker._identity=mock.Mock(side_effect=AssertionError('original identity used'))
                worker._phase=mock.Mock(return_value='cancel_requested')
                worker._settle=mock.Mock(side_effect=lambda scope,c,status,error,result:{'status':status})
                with mock.patch.object(module,'reconcile_control',return_value=outcome),mock.patch.object(module,'PostgresPythonBuildPublic') as build,mock.patch.object(module,'PostgresPythonRun') as run:
                    actual=worker.advance_once()
                self.assertEqual(actual['status'],outcome['status']);build.assert_not_called();run.assert_not_called()
                worker._identity.assert_not_called();worker.admission_factory.assert_not_called()

    def test_denied_or_unproven_control_parks_without_terminal_settlement(self):
        from epm_core import postgres_python_schedule_worker as module
        row={**admission_row(),'status':'cancel_requested','control_authority':seal()}
        for error,code in ((AccessDenied('revoked'),control.CONTROL_REQUIRED),
                (ValueError(control.UNRESOLVED),control.UNRESOLVED),
                (ValueError('WORKFLOW_CANCELLATION_CHILD_UNRESOLVED'),control.PARKED)):
            with self.subTest(code=code):
                worker=PostgresPythonScheduleWorker(worker_dsn='inert',runtime_dsn='inert',admission_factory=lambda i:None,worker_id='worker')
                worker._call=mock.Mock(side_effect=[{'workspace_id':SCOPE.workspace_id,'application_id':SCOPE.application_id,
                    'occurrence_id':row['occurrence_id'],'claim_generation':3,'schema_epoch':386},None])
                worker._row=mock.Mock(return_value=row);worker._settle=mock.Mock()
                worker._park=mock.Mock(return_value={'status':'cancel_requested','errorCode':code})
                with mock.patch.object(module,'reconcile_control',side_effect=error):
                    self.assertEqual(worker.advance_once()['errorCode'],code)
                worker._settle.assert_not_called();self.assertEqual(worker._park.call_args.args[2],code)

    def test_ordinary_cas_is_unchanged_and_core_capabilities_take_no_state_lock(self):
        from epm_core.postgres_capability_contract import required_capabilities
        for name in ('python.program.run','python.program.build','python.schedule.save',control.CANCEL):
            self.assertEqual(required_capabilities(name,{'buildId':'a'*32} if name=='python.program.run' else None),frozenset())
        source=inspect.getsource(PostgresPythonWorkflowStore.compare_and_set)
        self.assertNotIn('lock_state',source)
        source=inspect.getsource(PostgresPythonWorkflowStore.create_or_read)
        self.assertIn('if self._occurrence_admission is not None:',source)

    def test_migration_preserves_cancel_intent_and_surfaces_latest_diagnostic(self):
        sql=(Path(__file__).parents[1]/'schema/postgres/0386_python_occurrence_atomic_control.sql').read_text()
        self.assertIn('version=385',sql)
        self.assertIn('AND o.worker_failures<3',sql)
        self.assertIn("o.status='cancel_requested' OR schedule.status='Active'",sql)
        self.assertIn("WHEN target.status='cancel_requested' THEN target.status",sql)
        self.assertIn('NEW.error_code IS NOT DISTINCT FROM OLD.error_code',sql)
        self.assertIn('AFTER INSERT OR UPDATE OF status,claim_generation,error_code',sql)
        self.assertIn('EXECUTE FUNCTION epm.project_python_schedule_occurrence_task()',sql)
        self.assertIn('PYTHON_SCHEDULE_LINK_IMMUTABLE',sql)


class PythonOccurrenceReceiptProofTests(unittest.TestCase):
    def setUp(self):
        from tests.test_cancel_tail_recovery import PythonCancellationProofTests
        from tests.test_python_plan_runner import SCOPE as proof_scope
        self.fixture=PythonCancellationProofTests()
        self.fixture.setUp();self.addCleanup(self.fixture.doCleanups)
        self.scope=proof_scope
        f=self.fixture
        f.row['idempotency_key']='py-schedule-run-'+'9'*32
        f.job.update(issuer=f.identity.issuer,subject_id=f.identity.subject_id,
            authority_kind='HumanToken',verified_groups=[],authorization_scope_digest='f'*64,
            status='published',receipt_revision=3)
        self.occurrence=dict(workspace_id=self.scope.workspace_id,application_id=self.scope.application_id,
            occurrence_id='9'*32,workflow_id=f.workflow.workflow_id,build_id=f.workflow.build_id,
            original_issuer=f.identity.issuer,original_subject=f.identity.subject_id)
        self.authorize=self.enterContext(mock.patch.object(control,'authorize_control',return_value=(self.occurrence,ADMIN)))
        original_execute=f.db.execute.side_effect
        def execute(sql,args=()):
            if 'FROM epm.operation_receipt' in sql:
                return Result({'operation_id':f.job['job_id'],'committed_revision':f.job['receipt_revision'],
                    'command_digest':f.job['program_digest'],'actor_id':f.job['subject_id']})
            return original_execute(sql,args)
        f.db.execute.side_effect=execute


    def proof(self):
        from epm_core.postgres_job_origin import python_control_child
        f=self.fixture
        return python_control_child(f.db,self.scope,object(),f.workflow,
            ordinal=1,operation=f.operation)

    def test_original_actor_is_hash_provenance_not_reused_execution_authority(self):
        f=self.fixture
        self.assertIs(self.proof(),f.job)
        f.auth.assert_not_called();f.child_access.assert_not_called();f.child_scope.assert_not_called()
        self.authorize.assert_called_once()
        # Current controller denial stops even a genuine original receipt.
        self.authorize.side_effect=AccessDenied('current control denied')
        with self.assertRaises(AccessDenied):self.proof()

    def test_wrong_original_link_or_descriptor_never_attaches_or_recompiles(self):
        from epm_core.postgres_jobs import _canonical_digest
        f=self.fixture;original=deepcopy(f.job)
        for key,value in [('issuer','other'),('subject_id','other'),('python_workflow_id','0'*32),
                ('execution_delegation_state_token','0'*64),('function_name','facts.text.batch'),
                ('program_digest','0'*64),('authorization_scope_digest','0'*64),
                ('token_issued_at',11),('verified_groups',['other'])]:
            with self.subTest(key=key):
                f.job={**deepcopy(original),key:value}
                with self.assertRaises((ValueError,AccessDenied)):self.proof()
        f.job=deepcopy(original)
        f.job['request_digest']=_canonical_digest({**f.descriptor,'executionAuthority':f.authority})
        with self.assertRaisesRegex(ValueError,'^WORKFLOW_CANCELLATION_CHILD_PROOF_UNAVAILABLE$'):self.proof()
        f.job=original;self.occurrence['workflow_id']='0'*32
        with self.assertRaisesRegex(ValueError,'ADMISSION_UNRESOLVED'):self.proof()
        f.auth.assert_not_called();f.child_scope.assert_not_called()

    def test_no_child_is_scoped_exact_original_key_absence(self):
        f=self.fixture;original=f.db.execute.side_effect
        def execute(sql,args=()):
            if 'FROM epm.job WHERE' in sql:
                self.assertEqual(args,(self.scope.workspace_id,self.scope.application_id,
                    f.identity.issuer,f.identity.subject_id,'py-'+f.workflow.workflow_id+'-1'))
                return Result(None)
            return original(sql,args)
        f.db.execute.side_effect=execute
        self.assertIsNone(self.proof())


class PythonOccurrenceCheckpointCASTests(unittest.TestCase):
    def setUp(self):
        from tests.test_python_plan_runner import plan,SCOPE as proof_scope
        from epm_core.python_program_execution import WorkflowRecord,WorkflowStatus
        self.scope=proof_scope;self.plan=plan(2)
        self.current=WorkflowRecord(proof_scope,'a'*32,'b'*32,self.plan.digest,2,WorkflowStatus.CANCEL_REQUESTED)
        self.owner=PostgresPythonWorkflowStore('inert',identity=ADMIN)
        self.db=DB(lambda sql,args:Result(rowcount=1))
        self.enterContext(mock.patch('epm_core.postgres_python_workflow.connect_postgres',return_value=self.db))
        self.enterContext(mock.patch('epm_core.postgres_python_workflow.configure_statement_timeout'))
        self.enterContext(mock.patch.object(self.owner,'_scope'))
        self.data=self.enterContext(mock.patch.object(self.owner,'_occurrence_control_data'))
        proof=mock.Mock();proof.operation.return_value={'function':'facts.numeric.batch'}
        self.proof=self.enterContext(mock.patch('epm_core.postgres_job_origin.python_control_proof',return_value=proof))
        self.prefix=self.enterContext(mock.patch('epm_core.postgres_job_origin.retained_python_control_prefix'))
        self.child=self.enterContext(mock.patch('epm_core.postgres_job_origin.python_control_child'))
        self.job={'job_id':'d'*32,'status':'published','receipt_revision':4}
        self.child.return_value=self.job

    def cas(self,current,updated,*,busy=False):
        self.data.return_value=({'claimant':'active' if busy else None,'lease_until':'live' if busy else None},current,self.plan)
        return self.owner.compare_occurrence_control(object(),current,updated)

    def test_only_exact_pending_checkpoint_then_actual_receipt_can_advance(self):
        from dataclasses import replace
        from epm_core.python_program_execution import UnitCheckpoint
        attached=self.current.checkpoint(UnitCheckpoint(1,'d'*32,False))
        self.assertTrue(self.cas(self.current,attached))
        self.assertIn('INSERT INTO epm.python_program_workflow_child',self.db.calls[-1][0])
        confirmed=replace(attached,checkpoints=(UnitCheckpoint(1,'d'*32,True,'d'*32),))
        self.assertTrue(self.cas(attached,confirmed))
        for job in ({**self.job,'receipt_revision':None},{**self.job,'status':'cancelled'}):
            self.child.return_value=job
            with self.assertRaisesRegex(ValueError,'CHILD_UNRESOLVED'):self.cas(attached,confirmed)
        self.child.side_effect=lambda *a,**kw: self.job if kw['ordinal']==1 else None
        self.assertTrue(self.cas(confirmed,confirmed.settle_cancel()))

    def test_committed_receipt_cannot_be_downgraded_or_replaced(self):
        from dataclasses import replace
        from epm_core.python_program_execution import UnitCheckpoint
        current=replace(self.current,checkpoints=(UnitCheckpoint(1,'d'*32,True,'d'*32),))
        for point in (UnitCheckpoint(1,'d'*32,False),UnitCheckpoint(1,'e'*32,True,'e'*32),
                UnitCheckpoint(1,'d'*32,True,'e'*32)):
            with self.subTest(point=point),self.assertRaisesRegex(ValueError,'CHILD_CONFLICT'):
                self.cas(current,replace(current,checkpoints=(point,)))
        self.assertFalse(self.db.calls)

    def test_pending_child_and_live_claim_never_become_false_terminal(self):
        from dataclasses import replace
        from epm_core.python_program_execution import UnitCheckpoint
        attached=replace(self.current,checkpoints=(UnitCheckpoint(1,'d'*32,False),))
        for status in ('ready','running','cancel_requested','needs_inspection','published'):
            self.child.return_value={**self.job,'status':status,'receipt_revision':None}
            with self.subTest(status=status),self.assertRaisesRegex(ValueError,'CHILD_UNRESOLVED'):
                self.cas(attached,attached.settle_cancel())
        with self.assertRaisesRegex(ValueError,'CONTROL_PARENT_BUSY'):
            self.cas(self.current,self.current.settle_cancel(),busy=True)
        self.assertFalse(self.db.calls)

    def test_missing_checkpoint_never_means_missing_admission(self):
        with self.assertRaisesRegex(ValueError,'CHILD_UNRESOLVED'):
            self.cas(self.current,self.current.settle_cancel())
        self.assertFalse(self.db.calls)
        self.child.return_value=None
        self.assertTrue(self.cas(self.current,self.current.settle_cancel()))


class PythonOccurrenceAtomicOwnerTests(unittest.TestCase):
    def exercise(self,phase,*,cancelled=False,fail_link=False,prior=False):
        from contextlib import contextmanager
        from types import SimpleNamespace
        from epm_core.python_program_execution import WorkflowRecord
        from tests.test_python_plan_runner import plan
        from epm_core import postgres_python_workflow as workflow_module
        from epm_core import postgres_python_program_repository as build_module
        row=admission_row()
        if phase=='workflow':row['build_id']='e'*32
        if cancelled:row['status']='cancel_requested'
        sealed=plan(2)
        child_id='e'*32 if phase=='build' else 'f'*32
        claim=control.PythonOccurrenceAdmission(row['occurrence_id'],'worker',1,386,phase)
        inserted=[];trace=[]
        child={'build_id':'e'*32,'workflow_id':'f'*32,'request_digest':'d'*64,
            'workspace_id':SCOPE.workspace_id,'application_id':SCOPE.application_id,
            'status':'accepted','result':{'planDigest':sealed.digest,'unitCount':2,'checkpoints':[]},
            'rerun_of_workflow_id':None,'authorization_scope_digest':'d'*64}
        def reply(sql,args):
            if 'FROM epm.application_state' in sql:return Result(row)
            if 'FROM epm.python_program_occurrence o' in sql:trace.append('claim');return Result(row)
            if 'execution_delegation_is_current' in sql:return Result({'allowed':True})
            if 'SELECT d.source_token' in sql:return Result({'source_token':row['program_source_token']})
            if 'SELECT a.plan_digest,a.canonical_plan' in sql:return Result({
                'plan_digest':sealed.digest,'canonical_plan':sealed.canonical_plan,
                'expected_metadata_revision':3,'expected_policy_revision':4,'expected_schema_epoch':386,
                'metadata_revision':3,'policy_revision':4,'schema_epoch':386})
            if sql.startswith('INSERT INTO epm.python_program_'):
                trace.append('insert');inserted.append(child_id);return Result(child)
            if 'UPDATE epm.python_program_occurrence SET' in sql:
                trace.append('link')
                if fail_link:return Result(rowcount=0)
                row['build_id' if phase=='build' else 'workflow_id']=child_id
                return Result(rowcount=1)
            if 'FROM epm.python_program_build b' in sql or 'FROM epm.python_program_workflow' in sql:
                return Result(child if prior else None)
            return Result()
        class AtomicDB(DB):
            @contextmanager
            def transaction(self):
                saved=deepcopy(row);before=list(inserted)
                try:yield self
                except BaseException:
                    row.clear();row.update(saved);inserted[:]=before;trace.append('rollback');raise
                else:trace.append('commit')
        db=AtomicDB(reply)
        from contextlib import ExitStack
        with ExitStack() as stack:
            stack.enter_context(mock.patch.object(control.PostgresAccessChecker,'lock_workspace'))
            access=stack.enter_context(mock.patch.object(control.PostgresAccessChecker,'check_in_transaction',return_value=SimpleNamespace(role='Editor',groups=(),authorization_model='legacy')))
            module=workflow_module if phase=='workflow' else build_module
            stack.enter_context(mock.patch.object(module,'configure_statement_timeout'))
            stack.enter_context(mock.patch.object(module,'connect_postgres',return_value=db))
            if phase=='workflow':
                owner=PostgresPythonWorkflowStore('inert',identity=ACTOR,_occurrence_admission=claim)
                stack.enter_context(mock.patch.object(owner,'_scope'))
                auth=stack.enter_context(mock.patch.object(owner,'_authorize_bound_run',return_value=SimpleNamespace(groups=())))
                stack.enter_context(mock.patch.object(owner,'_authorization_scope_digest',return_value='d'*64))
                workflow=WorkflowRecord(SCOPE,'f'*32,'e'*32,sealed.digest,2)
                call=lambda:owner.create_or_read(workflow,issuer=ACTOR.issuer,subject_id=ACTOR.subject_id,
                    idempotency_key='py-schedule-run-'+row['occurrence_id'],request_digest='d'*64)
            else:
                owner=build_module.PostgresPythonProgramRepository.__new__(build_module.PostgresPythonProgramRepository)
                owner.identity=ACTOR;owner.runtime_dsn='inert'
                stack.enter_context(mock.patch.object(owner,'_scope'))
                stack.enter_context(mock.patch.object(build_module,'resolve_effective_dimensional_scope',return_value=SimpleNamespace(scope_digest='d'*64)))
                stack.enter_context(mock.patch.object(build_module,'_record',side_effect=lambda value:value))
                call=lambda:owner.accept(SCOPE,build_id='e'*32,program_id=row['program_id'],
                    program_source_token=row['program_source_token'],parameter_values=row['parameter_values'],
                    idempotency_key='py-schedule-build-'+row['occurrence_id'],expected_metadata_revision=3,
                    expected_policy_revision=4,expected_schema_epoch=386,delegation_id=row['delegation_id'],
                    delegation_state_token=row['delegation_state_token'],schedule_id=row['schedule_id'],
                    schedule_state_token=row['schedule_state_token'],_occurrence_admission=claim)
            error=None
            try:call()
            except (ValueError,AccessDenied) as caught:error=str(caught)
        return row,inserted,trace,error

    def test_both_native_owners_insert_and_link_before_one_transaction_commit(self):
        for phase in ('build','workflow'):
            with self.subTest(phase=phase):
                row,inserted,trace,error=self.exercise(phase)
                self.assertIsNone(error)
                self.assertEqual(trace,['claim','insert','link','commit'])
                self.assertEqual(row['build_id' if phase=='build' else 'workflow_id'],inserted[0])
                # Losing the caller's return after commit does not lose this link.
                try:raise ConnectionError('lost return')
                except ConnectionError:pass
                self.assertEqual(len(inserted),1)

    def test_cancel_winner_and_link_failure_never_leave_accepted_tail(self):
        for phase in ('build','workflow'):
            for fault in ('cancelled','fail_link'):
                with self.subTest(phase=phase,fault=fault):
                    row,inserted,trace,error=self.exercise(phase,**{fault:True})
                    self.assertIsNotNone(error);self.assertFalse(inserted)
                    self.assertIsNone(row['build_id' if phase=='build' else 'workflow_id'])
                    self.assertEqual(trace[-1],'rollback')
                    if fault=='cancelled':self.assertNotIn('insert',trace)

    def test_matching_key_without_authoritative_occurrence_link_is_not_adopted(self):
        for phase in ('build','workflow'):
            with self.subTest(phase=phase):
                row,inserted,trace,error=self.exercise(phase,prior=True)
                self.assertEqual(error,'PYTHON_SCHEDULE_ADMISSION_INVALID')
                self.assertEqual(trace,['claim','rollback']);self.assertFalse(inserted)


class PythonOccurrenceCurrentControlTests(unittest.TestCase):
    def invoke(self,*,protocol=1,linked=True,claimed=True,denied=False,stop_error=None,via_task=False):
        from types import SimpleNamespace
        from contextlib import ExitStack
        from epm_core import postgres_python_schedules as schedules
        row={**admission_row(),'admission_protocol':protocol,
            'status':'running' if claimed else 'ready','claim_generation':7 if claimed else 0,
            'first_claimed_at':'claimed' if claimed else None,
            'build_id':'e'*32 if linked else None,'worker_failures':3}
        oid=row['occurrence_id'];trace=[]
        def reply(sql,args):
            if 'FROM epm.application_state' in sql:trace.append('state');return Result(row)
            if 'SELECT * FROM epm.python_program_occurrence' in sql:
                self.assertIn('FOR UPDATE',sql);trace.append('occurrence');return Result(row)
            if 'SET status=%s,' in sql:
                trace.append('stop-intent')
                row.update(status=args[0],control_authority=args[1].obj,claim_generation=row['claim_generation']+1,
                    claimant=None,lease_until=None,worker_failures=0,error_code=None)
                return Result(row)
            if 'SET worker_failures=3,' in sql:
                row.update(worker_failures=3,error_code=args[0]);trace.append('park');return Result(rowcount=1)
            return Result()
        db=DB(reply);owner=PostgresPythonSchedules('inert',identity=ADMIN)
        with ExitStack() as stack:
            stack.enter_context(mock.patch.object(schedules,'connect_postgres',return_value=db))
            stack.enter_context(mock.patch.object(schedules,'configure_statement_timeout'))
            stack.enter_context(mock.patch.object(schedules,'configure_lock_wait'))
            stack.enter_context(mock.patch.object(owner,'_scope'))
            stack.enter_context(mock.patch.object(control.PostgresAccessChecker,'lock_workspace'))
            stack.enter_context(mock.patch.object(control.PostgresAccessChecker,'check_in_transaction',
                side_effect=AccessDenied('private denied') if denied else None,
                return_value=SimpleNamespace(groups=(),role='Administrator')))
            stack.enter_context(mock.patch.object(control,'resolve_effective_dimensional_scope',return_value=SimpleNamespace(scope_digest='d'*64)))
            def stop(connection,dsn,scope,ctx):
                self.assertIs(connection,db);self.assertEqual(scope,SCOPE)
                self.assertEqual(ctx.request_generation,row['claim_generation'])
                self.assertEqual(row['control_authority']['subject_id'],ADMIN.subject_id)
                self.assertEqual(row['status'],'cancel_requested');trace.append('child-control')
                if stop_error:raise stop_error
                return row,None,None,None,None
            stop_mock=stack.enter_context(mock.patch.object(control,'stop_linked',side_effect=stop))
            if via_task:
                from epm_core.postgres_tasks import PostgresTaskService
                task=PostgresTaskService('inert',identity=ADMIN)
                stack.enter_context(mock.patch.object(task,'read',return_value={'sourceFamily':'PythonScheduleOccurrence','sourceId':oid}))
                stack.enter_context(mock.patch.object(schedules,'PostgresPythonSchedules',return_value=owner))
                value=task.interrupt(SCOPE,'s:'+oid)
            else:value=owner.cancel(SCOPE,{'languageVersion':2,'function':control.CANCEL,
                'arguments':{'occurrenceId':oid}},idempotency_key='cancel-exact')
        return row,trace,value

    def test_actual_direct_and_task_controls_stop_claim_before_linked_owner_control(self):
        for via_task in (False,True):
            with self.subTest(via_task=via_task):
                row,trace,value=self.invoke(via_task=via_task)
                self.assertEqual(trace,['state','occurrence','stop-intent','child-control'])
                self.assertEqual(row['status'],'cancel_requested')
                self.assertEqual(row['claim_generation'],8)
                self.assertEqual(row['control_authority']['requestGeneration'],8)
                self.assertIsNone(row['claimant']);self.assertIsNone(row['lease_until'])
                self.assertEqual(row['worker_failures'],0)
                self.assertNotIn('control_authority',str(value));self.assertNotIn('controller',str(value))
                if not via_task:self.assertEqual(set(value),{'occurrenceId','status'})
                else:self.assertIsNone(value['committedEffectsRemain'])

    def test_denied_control_cannot_rearm_or_invalidate_claim(self):
        for via_task in (False,True):
            with self.subTest(via_task=via_task),self.assertRaises(AccessDenied):
                self.invoke(denied=True,via_task=via_task)

    def test_absent_link_is_settled_only_when_protocol_or_never_claimed_proves_absence(self):
        for protocol,claimed,target in ((1,True,'cancelled'),(0,False,'cancelled'),(0,True,'cancel_requested')):
            with self.subTest(protocol=protocol,claimed=claimed):
                row,trace,_=self.invoke(protocol=protocol,claimed=claimed,linked=False)
                self.assertEqual(row['status'],target)
                self.assertEqual('child-control' in trace,target=='cancel_requested')
        row,trace,_=self.invoke(protocol=0,stop_error=ValueError(control.UNRESOLVED))
        self.assertEqual((row['status'],row['worker_failures'],row['error_code']),
            ('cancel_requested',3,control.UNRESOLVED))
        self.assertEqual(trace[-1],'park')

    def test_rotation_seals_actual_current_controller_and_never_replaces_original_actor(self):
        from types import SimpleNamespace
        owner=PostgresPythonSchedules('inert',identity=ADMIN);db=DB(lambda *a:Result())
        with mock.patch.object(control.PostgresAccessChecker,'check_in_transaction',return_value=SimpleNamespace(groups=(),role='Administrator')), \
             mock.patch.object(control,'resolve_effective_dimensional_scope',return_value=SimpleNamespace(scope_digest='d'*64)):
            owner._cancel_rotated(db,SCOPE,'schedule','f'*64)
        sql,args=db.calls[0]
        self.assertEqual(args[:4],(SCOPE.workspace_id,SCOPE.application_id,'schedule','f'*64))
        self.assertEqual(args[4].obj['subject_id'],ADMIN.subject_id)
        self.assertEqual(args[4].obj['cause'],'ScheduleRotation')
        self.assertIn('schedule_state_token<>%s',sql);self.assertIn('ORDER BY occurrence_id FOR UPDATE',sql)
        self.assertIn("THEN 'cancelled' ELSE 'cancel_requested' END",sql)
        for forbidden in ('execution_subject=','build_id=','workflow_id=','INSERT INTO'):
            self.assertNotIn(forbidden,sql)




class PythonOccurrenceEffectCertaintyTests(unittest.TestCase):
    def setUp(self):
        from epm_core.python_program_execution import WorkflowRecord,WorkflowStatus
        self.base=WorkflowRecord(SCOPE,'f'*32,'e'*32,'b'*64,2,WorkflowStatus.CANCEL_REQUESTED)
        self.row={**admission_row(),'workflow_id':'f'*32,'build_id':'e'*32}

    def test_linked_parent_has_true_only_for_confirmed_receipts_and_no_guessed_zero(self):
        from dataclasses import replace
        from epm_core.python_program_execution import WorkflowStatus,UnitCheckpoint
        for status in ('cancel_requested','cancelled','failed','needs_inspection'):
            record=replace(self.base,status=WorkflowStatus(status))
            with self.subTest(status=status):self.assertIsNone(control.linked_effects(self.row,record,record))
        partial=replace(self.base,status=WorkflowStatus.PARTIALLY_PUBLISHED,
            checkpoints=(UnitCheckpoint(1,'d'*32,True,'d'*32),))
        self.assertIs(control.linked_effects(self.row,partial,partial),True)
        accepted=replace(self.base,status=WorkflowStatus.ACCEPTED)
        self.assertIs(control.linked_effects(self.row,accepted,accepted.request_cancel()),False)
        self.assertIsNone(control.linked_effects({**self.row,'admission_protocol':0},accepted,accepted.request_cancel()))
        self.assertIs(control.linked_effects({**self.row,'workflow_id':None},None,None),False)
        self.assertIsNone(control.linked_effects({**self.row,'workflow_id':None,'admission_protocol':0},None,None))

    def test_retained_result_requires_exact_scope_ids_typed_counts_and_receipts(self):
        from dataclasses import replace
        from epm_core.python_program_execution import WorkflowStatus,UnitCheckpoint
        from epm_core.python_execution_contract import workflow_result
        value=workflow_result(replace(self.base,status=WorkflowStatus.PARTIALLY_PUBLISHED,
            checkpoints=(UnitCheckpoint(1,'d'*32,True,'d'*32),)))
        row={**self.row,'result':value}
        self.assertIs(control.retained_effects(row),True)
        for key,bad in [('committedUnits',0),('committedUnits',True),('remainingUnits',2),
                ('unitCount',True),('workflowId','a'*32),('buildId','c'*32),('checkpoints',[]),
                ('checkpoints',[{'ordinal':1,'jobId':'d'*32,'committed':True,'receiptId':None}])]:
            with self.subTest(key=key,bad=bad):
                self.assertIsNone(control.retained_effects({**row,'result':{**value,key:bad}}))
        for value in (None,{},workflow_result(replace(self.base,status=WorkflowStatus.CANCELLED))):
            self.assertIsNone(control.retained_effects({**row,'result':value}))

    def test_both_workflow_task_controllers_preserve_unknown_without_changing_execution(self):
        from dataclasses import replace
        from epm_core.python_program_execution import WorkflowStatus,UnitCheckpoint,WorkflowCancellationResult
        from epm_core.postgres_tasks import PostgresTaskService
        families=(('PythonWorkflow','epm_core.postgres_python_workflow.PostgresPythonWorkflowStore'),
            ('ApplicationRuleWorkflow','epm_core.postgres_application_rule_workflow.PostgresApplicationRuleWorkflowStore'))
        for family,path in families:
            for status,confirmed in (('cancel_requested',0),('cancelled',0),('partially_published',1)):
                record=replace(self.base,status=WorkflowStatus(status),checkpoints=(UnitCheckpoint(1,'d'*32,True,'d'*32),) if confirmed else ())
                service=PostgresTaskService('inert',identity=ADMIN);owner=mock.Mock()
                owner.cancel_with_result_as_task_controller.return_value=WorkflowCancellationResult(record,True if confirmed else None)
                with self.subTest(family=family,status=status),mock.patch.object(service,'read',return_value={'sourceFamily':family,'sourceId':record.workflow_id}),mock.patch(path,return_value=owner),mock.patch('epm_core.postgres_tasks.PostgresJobQueue') as queue:
                    result=service.interrupt(SCOPE,'w:'+record.workflow_id)
                self.assertIs(result['committedEffectsRemain'],True if confirmed else None)
                queue.assert_not_called();owner.run.assert_not_called();owner.advance_existing.assert_not_called()

    def test_public_cancel_never_exposes_internal_nullable_projection(self):
        owner=PostgresPythonSchedules('inert',identity=ADMIN)
        for certainty in (None,False,True):
            with mock.patch.object(owner,'request_cancel_as_task_controller',return_value={
                'occurrenceId':'a'*32,'status':'cancel_requested','committedEffectsRemain':certainty}):
                self.assertEqual(owner.cancel(SCOPE,{'languageVersion':2,'function':control.CANCEL,
                    'arguments':{'occurrenceId':'a'*32}},idempotency_key='cancel-public'),
                    {'occurrenceId':'a'*32,'status':'cancel_requested'})
        for private in ('control_authority','admission_protocol','committedEffectsRemain'):
            with self.assertRaisesRegex(ValueError,'ARGUMENTS_INVALID'):
                owner.cancel(SCOPE,{'languageVersion':2,'function':control.CANCEL,
                    'arguments':{'occurrenceId':'a'*32,private:None}},idempotency_key='cancel-public')

    def test_public_catalogue_names_real_read_and_cancel_routes_only(self):
        from epm_core.postgres_python_schedules import catalog,CANCEL,OCCURRENCE_READ
        for name in (CANCEL,OCCURRENCE_READ):
            rules=' '.join(catalog()[name]['semanticRules'])
            self.assertIn('read_v2_task',rules)
            self.assertIn('python.schedule.occurrence.cancel',rules)
            self.assertNotIn('task.interrupt',rules)


class SharedCancellationCertaintyTests(unittest.TestCase):
    def test_actual_locked_controllers_keep_accepted_absence_but_not_old_terminal_guess(self):
        from contextlib import contextmanager,ExitStack
        from tests.test_workflow_cancellation_parking import FAMILIES,control_fixture
        from epm_core.python_program_execution import WorkflowCancellationResult
        for family in FAMILIES:
            for state,checkpoints,expected in (
                ('accepted',[],False),('cancel_requested',[],None),('cancelled',[],None),
                ('cancel_requested',[{'ordinal':1,'jobId':'job-1','committed':True,'receiptId':'receipt-1'}],True)):
                store,db=control_fixture(family,state=state,failures=0)
                db.row['result']['checkpoints']=checkpoints;db.active=False
                @contextmanager
                def transaction():
                    self.assertFalse(db.active);db.active=True
                    try:yield
                    finally:db.active=False
                db.transaction=transaction
                actual=WorkflowCancellationResult.from_control
                def observed(before,after):
                    self.assertTrue(db.active)
                    self.assertTrue(any('FOR UPDATE' in sql for sql,_ in db.calls))
                    if state=='accepted':
                        self.assertTrue(any(sql.startswith('UPDATE epm.') and args[0]=='cancelled' for sql,args in db.calls))
                    return actual(before,after)
                module=__import__('epm_core.'+family[3],fromlist=['_record'])
                with self.subTest(family=family[0],state=state,confirmed=bool(checkpoints)),ExitStack() as stack:
                    stack.enter_context(mock.patch.object(module,'connect_postgres',return_value=db))
                    stack.enter_context(mock.patch.object(module.PostgresAccessChecker,'lock_workspace'))
                    stack.enter_context(mock.patch.object(module.PostgresAccessChecker,'check_in_transaction'))
                    stack.enter_context(mock.patch.object(store,'_assert_authorization_scope',create=True))
                    stack.enter_context(mock.patch('epm_core.postgres_job_origin.retained_rule_control_record',side_effect=lambda _db,_scope,row:module._record(row)))
                    stack.enter_context(mock.patch.object(WorkflowCancellationResult,'from_control',side_effect=observed))
                    result=store.cancel_with_result_as_task_controller(module.ApplicationScope('w','a'),'a'*32)
                self.assertIs(result.committed_effects_remain,expected)
                self.assertFalse(db.active)
                self.assertEqual(result.workflow.status.value,'cancelled' if state=='accepted' else state)

    def test_result_type_refuses_unrelated_or_unperformed_transition(self):
        from dataclasses import replace
        from epm_core.python_program_execution import WorkflowRecord,WorkflowStatus,WorkflowCancellationResult
        before=WorkflowRecord(SCOPE,'a'*32,'b'*32,'c'*64,2)
        for after in (before,replace(before,status=WorkflowStatus.FAILED),replace(before,workflow_id='d'*32,status=WorkflowStatus.CANCELLED)):
            with self.subTest(after=after),self.assertRaisesRegex(ValueError,'CONTROL_RESULT_INVALID'):
                WorkflowCancellationResult.from_control(before,after)

    def test_adjacent_task_projections_keep_native_shapes_and_unknown_outcomes(self):
        from epm_core.postgres_tasks import PostgresTaskService
        families=(
            ('ApplicationScheduleOccurrence','epm_core.postgres_application_schedules.PostgresApplicationSchedules',
             'request_cancel_as_task_controller',[
                *[({'occurrenceId':'a'*32,'workflowId':'b'*32,'status':state,
                   'committedEffectsRemain':True},True)
                  for state in ('published','partially_published')],
                ({'occurrenceId':'a'*32,'workflowId':None,'status':'cancelled',
                  'committedEffectsRemain':False},False),
                *[({'occurrenceId':'a'*32,'workflowId':None,'status':state,
                   'committedEffectsRemain':None},None)
                  for state in ('cancel_requested','cancelled','failed','needs_inspection')]]),
            ('ImportExecution','epm_core.postgres_import_execution.PostgresImportExecution',
             'request_cancel_as_task_controller',[
                ({'status':'Completed','claimGeneration':1,'cancelRequested':False},True),
                ({'status':'Cancelled','claimGeneration':0,'cancelRequested':True},False),
                *[({'status':state,'claimGeneration':generation,'cancelRequested':True},None)
                  for state,generation in (('Claimed',1),('Publishing',1),('Cancelled',1),('Failed',1),('Cancelled',False),('Cancelled',None))]]),
            ('ApplicationWorkflowOccurrence','epm_core.postgres_application_workflow_occurrences.PostgresApplicationWorkflowOccurrences',
             '_request_cancel_as_task_controller',[
                ({'status':state},None) for state in ('Cancelled','Completed','Failed')]))
        for family,path,method,values in families:
            for native,expected in values:
                with self.subTest(family=family, native=native):
                    original = deepcopy(native)
                    owner = mock.Mock()
                    control = getattr(owner, method)
                    control.return_value = native
                    service = PostgresTaskService('inert', identity=ADMIN)
                    task = {'sourceFamily': family, 'sourceId': 'a' * 32}
                    with mock.patch.object(service, 'read', return_value=task), mock.patch(path, return_value=owner):
                        result = service.interrupt(SCOPE, 'w:' + 'a' * 32)
                    self.assertEqual(native, original)
                    self.assertEqual(set(result), {'taskId', 'status', 'nativeStatus', 'committedEffectsRemain'})
                    self.assertEqual(result['nativeStatus'], native['status'])
                    self.assertIs(result['committedEffectsRemain'], expected)
                    control.assert_called_once_with(SCOPE, 'a' * 32, allow_application_admin=True)
                    self.assertEqual(len(owner.mock_calls), 1)

class PythonOccurrenceClaimContractTests(unittest.TestCase):
    @staticmethod
    def check_claim(sql):
        import re
        q=' '.join(sql.split())
        global_count=r"IF\(SELECT count\(\*\) FROM epm.python_program_occurrence WHERE claimant IS NOT NULL AND lease_until>clock_timestamp\(\)\)>=p_global THEN RETURN;END IF;"
        workspace_count=r"AND\(SELECT count\(\*\) FROM epm.python_program_occurrence x WHERE x.workspace_id=o.workspace_id AND x.claimant IS NOT NULL AND x.lease_until>clock_timestamp\(\)\)<p_workspace"
        application_count=r"AND\(SELECT count\(\*\) FROM epm.python_program_occurrence x WHERE x.workspace_id=o.workspace_id AND x.application_id=o.application_id AND x.claimant IS NOT NULL AND x.lease_until>clock_timestamp\(\)\)<p_application"
        for pattern in (global_count,workspace_count,application_count):
            if not re.search(pattern,q):raise AssertionError('CURRENT_OCCURRENCE_CAPACITY_MISSING')
        lock=q.index("pg_advisory_xact_lock(hashtextextended('epm.python.occurrence.dispatch',0))")
        count=q.index('IF(SELECT count(*)')
        select=q.index('SELECT o.*,state.schema_epoch')
        refused=q.index('IF NOT FOUND THEN RETURN;END IF;')
        expired=q.index('AND target.lease_until<=clock_timestamp();RETURN;END IF;')
        update=q.index('UPDATE epm.python_program_occurrence target SET status=CASE')
        accounting=q.index('INSERT INTO epm.worker_workspace_dispatch')
        returned=q.index('RETURN QUERY SELECT c.workspace_id')
        if not lock<count<select<refused<expired<update<accounting<returned:raise AssertionError('CLAIM_ACCOUNTING_ORDER_INVALID')
        if q.count('INSERT INTO epm.worker_workspace_dispatch')!=1:raise AssertionError('CLAIM_ACCOUNTING_DUPLICATE')
        for expected in ("VALUES(c.workspace_id,nextval('epm.worker_dispatch_sequence'),1)",
                'last_claim_sequence=EXCLUDED.last_claim_sequence',
                'claim_count=epm.worker_workspace_dispatch.claim_count+1',
                'ORDER BY d.last_claim_sequence NULLS FIRST,o.due_at,o.occurrence_id',
                'FOR UPDATE OF o SKIP LOCKED LIMIT 1'):
            if expected not in q:raise AssertionError('CLAIM_FAIRNESS_MISSING')

    def test_claim_sql_preserves_three_capacities_and_accounts_only_new_leases(self):
        path=Path(__file__).parents[1]/'schema/postgres/0386_python_occurrence_atomic_control.sql'
        sql=path.read_text().split('CREATE OR REPLACE FUNCTION epm.python_occurrence_worker_claim(',1)[1].split('\nEND $$;',1)[0]
        self.check_claim(sql)
        for before,after in (('x.workspace_id=o.workspace_id','x.workspace_id=x.workspace_id'),
                ('x.application_id=o.application_id','x.application_id=x.application_id'),
                ('<p_application','<p_global'),('<p_workspace','<p_global'),
                ('claim_count=epm.worker_workspace_dispatch.claim_count+1','claim_count=epm.worker_workspace_dispatch.claim_count'),
                ('IF NOT FOUND THEN RETURN;END IF;','IF NOT FOUND THEN NULL;END IF;')):
            with self.subTest(mutation=before),self.assertRaises((AssertionError,ValueError)):
                self.check_claim(sql.replace(before,after))
        current=(Path(__file__).parents[1]/'schema/postgres/0315_current_python_schedules.sql').read_text().split('CREATE OR REPLACE FUNCTION epm.python_occurrence_worker_claim(',1)[1].split('\nEND $$;',1)[0]
        with self.assertRaisesRegex(AssertionError,'CAPACITY_MISSING'):self.check_claim(current)
        # The SQL owns these limits; this verifies its actual service caller.
        source=inspect.getsource(PostgresPythonScheduleWorker.advance_once)
        self.assertIn('epm.python_occurrence_worker_claim(%s,65,32,8,2)',source)


class BoundedControlProofTests(unittest.TestCase):
    def fixture(self,n,*,extra_unit=False,pending=False):
        from contextlib import nullcontext
        from types import SimpleNamespace
        from tests.test_python_plan_runner import plan,SCOPE as scope
        from epm_core import postgres_python_workflow as wf,postgres_job_origin as origin
        from epm_core.postgres_jobs import _canonical_digest,_job_request_descriptor
        from epm_core.python_program_execution import WorkflowRecord,WorkflowStatus,UnitCheckpoint
        actor=VerifiedIdentity('https://issuer.example','actor',issued_at=10)
        p=plan(n+int(extra_unit));wid='a'*32;bid='b'*32
        points=tuple(UnitCheckpoint(i,format(i,'032x'),not(pending and i==n),
            None if pending and i==n else format(i,'032x')) for i in range(1,n+1))
        current=WorkflowRecord(scope,wid,bid,p.digest,p.unit_count,WorkflowStatus.CANCEL_REQUESTED,points)
        authority={'python_workflow_id':wid,'delegation_id':'grant','delegation_state_token':'c'*64,
            'schedule_id':'schedule','schedule_state_token':'e'*64}
        row={'workspace_id':scope.workspace_id,'application_id':scope.application_id,
            'workflow_id':wid,'build_id':bid,'issuer':actor.issuer,'subject_id':actor.subject_id,
            'verified_groups':[],'authorization_scope_digest':'d'*64,
            'status':'cancel_requested','result':wf._result(current),'canonical_plan':deepcopy(p.canonical_plan),
            'plan_digest':p.digest,'compiler_version':p.compiler_version,'claimant':None,'lease_until':None,
            **{k:v for k,v in authority.items() if k!='python_workflow_id'}}
        jobs={};dependencies={};receipts={};prefix=[]
        for i in range(1,p.unit_count+1):
            operation=p.canonical_plan['units'][i-1]['operations'][0];jid=format(i,'032x')
            deps=() if i==1 else (format(i-1,'032x'),)
            job={'job_id':jid,'function_name':operation['function'],'normalized_program':{'normalized':'actual-owner-shape'},
                'compiler_version':'test-v1','plan_digest':'f'*64,'resource_class':'short','python_workflow_id':wid,
                'token_issued_at':10,'authority_kind':'HumanToken','issuer':actor.issuer,'subject_id':actor.subject_id,
                'verified_groups':[],'authorization_scope_digest':'d'*64,'status':'published','receipt_revision':i,
                'expected_metadata_revision':1,'expected_data_revision':2,'expected_policy_revision':3,
                **{'execution_'+k:v for k,v in authority.items() if k!='python_workflow_id'}}
            job['program_digest']=_canonical_digest(job['normalized_program'])
            bound=origin.bind_public_operation(authority,scope,actor,operation)
            job['request_digest']=_canonical_digest(_job_request_descriptor(scope,actor,
                function_name=job['function_name'],program_digest=job['program_digest'],compiler_version=job['compiler_version'],
                plan_digest=job['plan_digest'],revisions=(1,2,3),resource_class='short',dependencies=deps,
                authorization_scope_digest='d'*64,verified_groups=(),execution_authority=bound))
            jobs['py-'+wid+'-'+str(i)]=job;dependencies[jid]=[{'depends_on_job_id':d} for d in deps]
            receipts[jid]={'operation_id':jid,'committed_revision':i,'command_digest':job['program_digest'],'actor_id':actor.subject_id}
            if i<=n:prefix.append({'unit_ordinal':i,'job_id':jid,'actual_job_id':jid,'function_name':job['function_name'],
                'status':job['status'],'receipt_revision':i,'program_digest':job['program_digest'],
                'original_binding_matches':True,'dependency_count':len(deps),'predecessor':deps[0] if deps else None,
                'actual_receipt_id':jid,'actual_receipt_revision':i,'actual_receipt_digest':job['program_digest'],
                'receipt_actor_matches':True})
        def execute(sql,args=()):
            if 'WITH selected AS MATERIALIZED' in sql:
                self.assertEqual(args,(scope.workspace_id,scope.application_id,wid,n+1,
                    scope.workspace_id,scope.application_id,scope.workspace_id,scope.application_id,wid))
                return Result(rows=deepcopy(prefix))
            if 'FROM epm.job WHERE' in sql:return Result(jobs.get(args[-1]))
            if 'FROM epm.job_dependency' in sql:return Result(rows=dependencies[args[-1]])
            if 'FROM epm.operation_receipt' in sql:return Result(receipts.get(args[-1]))
            if sql.startswith('UPDATE epm.python_program_workflow') or 'INSERT INTO epm.python_program_workflow_child' in sql:return Result(rowcount=1)
            raise AssertionError('UNEXPECTED_CONTROL_QUERY')
        db=DB(execute);owner=wf.PostgresPythonWorkflowStore('inert',identity=ADMIN)
        handle=SimpleNamespace(scope=scope)
        def owner_data(*args,**kwargs):return row,wf._record(row),owner._stored_plan(row)
        return SimpleNamespace(scope=scope,owner=owner,db=db,handle=handle,row=row,plan=p,current=current,
            jobs=jobs,dependencies=dependencies,receipts=receipts,prefix=prefix,owner_data=owner_data,
            connect=nullcontext(db),wf=wf,origin=origin)

    def bindings(self,f):
        from contextlib import ExitStack
        stack=ExitStack()
        stack.enter_context(mock.patch.object(f.wf,'connect_postgres',return_value=f.connect))
        stack.enter_context(mock.patch.object(f.wf,'configure_statement_timeout'))
        stack.enter_context(mock.patch.object(f.owner,'_scope'))
        f.owner_calls=stack.enter_context(mock.patch.object(f.owner,'_occurrence_control_data',side_effect=f.owner_data))
        f.reconstructions=stack.enter_context(mock.patch.object(f.owner,'_stored_plan',wraps=f.owner._stored_plan))
        f.no_old_unit=stack.enter_context(mock.patch.object(f.origin,'_python_unit',side_effect=AssertionError('REPEATED_FULL_PLAN_PROOF')))
        f.no_authorize=stack.enter_context(mock.patch.object(control,'authorize_control',side_effect=AssertionError('REPEATED_AUTHORITY_PROOF')))
        return stack

    def test_growing_prefix_has_constant_round_trips_and_one_plan_reconstruction(self):
        from epm_core.python_plan_runner import SealedPlanRunner
        rows=[]
        for n in (1,8,64,1024):
            f=self.fixture(n)
            with self.subTest(n=n),self.bindings(f),mock.patch.object(SealedPlanRunner,'_atomic_operation',wraps=SealedPlanRunner._atomic_operation) as units:
                self.assertTrue(f.owner.compare_occurrence_control(f.handle,f.current,f.current.settle_cancel()))
                rows.append((n,f.owner_calls.call_count,f.reconstructions.call_count,len(f.db.calls),units.call_count))
            self.assertEqual(rows[-1][1:4],(1,1,2))
            self.assertEqual(rows[-1][4],2*n)
            f.no_authorize.assert_not_called();f.no_old_unit.assert_not_called()
        self.assertEqual([r[0] for r in rows],[1,8,64,1024])

    def test_actual_persisted_prefix_refuses_forged_missing_extra_or_receipt_evidence(self):
        faults=[('actual_job_id','f'*32),('job_id','f'*32),('unit_ordinal',2),
            ('function_name','facts.text.batch'),('original_binding_matches',False),
            ('dependency_count',1),('predecessor','f'*32),('status','running'),
            ('receipt_revision',None),('receipt_revision',True),('actual_receipt_id',None),
            ('actual_receipt_revision',99),('actual_receipt_digest','0'*64),('receipt_actor_matches',False)]
        for key,value in faults:
            f=self.fixture(2);f.prefix[0][key]=value
            with self.subTest(key=key),self.bindings(f),self.assertRaisesRegex(ValueError,'CHILD_(CONFLICT|UNRESOLVED)'):
                f.owner.compare_occurrence_control(f.handle,f.current,f.current.settle_cancel())
            self.assertFalse(any(sql.startswith('UPDATE ') for sql,_ in f.db.calls))
        for kind in ('missing','duplicate','extra'):
            f=self.fixture(2)
            if kind=='missing':f.prefix.pop()
            elif kind=='duplicate':f.prefix[1]=deepcopy(f.prefix[0])
            else:f.prefix.append(deepcopy(f.prefix[1]))
            with self.subTest(kind=kind),self.bindings(f),self.assertRaisesRegex(ValueError,'CHILD_CONFLICT'):
                f.owner.compare_occurrence_control(f.handle,f.current,f.current.settle_cancel())

    def test_caller_or_plan_forgery_never_becomes_a_trusted_prefix(self):
        from dataclasses import replace
        from epm_core.python_program_execution import UnitCheckpoint
        f=self.fixture(2);forged=replace(f.current,checkpoints=(UnitCheckpoint(1,'f'*32,True,'f'*32),*f.current.checkpoints[1:]))
        with self.bindings(f):self.assertFalse(f.owner.compare_occurrence_control(f.handle,forged,forged.settle_cancel()))
        self.assertFalse(f.db.calls)
        f=self.fixture(2);f.row['canonical_plan']['units'][0]['name']='tampered'
        with self.bindings(f),self.assertRaises(ValueError):f.owner.compare_occurrence_control(f.handle,f.current,f.current.settle_cancel())
        self.assertFalse(f.db.calls)

    def test_recovered_and_confirmed_tail_keeps_full_request_and_actual_receipt_proof(self):
        from dataclasses import replace
        from epm_core.python_program_execution import UnitCheckpoint
        f=self.fixture(2,extra_unit=True);jid=format(3,'032x');job=f.jobs['py-'+'a'*32+'-3'];job.update(status='ready',receipt_revision=None)
        attached=f.current.checkpoint(UnitCheckpoint(3,jid,False))
        with self.bindings(f):self.assertTrue(f.owner.compare_occurrence_control(f.handle,f.current,attached))
        self.assertEqual(len(f.db.calls),5) # prefix, exact job, dependencies, update, link
        for key,value in [('request_digest','0'*64),('normalized_program',{'tampered':True}),
                ('execution_schedule_state_token','0'*64),('python_workflow_id','0'*32)]:
            bad=self.fixture(2,extra_unit=True);bad.jobs['py-'+'a'*32+'-3'][key]=value
            with self.subTest(key=key),self.bindings(bad),self.assertRaises(ValueError):
                bad.owner.compare_occurrence_control(bad.handle,bad.current,attached)
        for field,value in [('operation_id','f'*32),('committed_revision',99),('command_digest','0'*64),('actor_id','different')]:
            bad=self.fixture(2,pending=True);bad.receipts[format(2,'032x')][field]=value
            confirmed=replace(bad.current,checkpoints=tuple(replace(p,committed=True,receipt_id=p.job_id) for p in bad.current.checkpoints))
            with self.subTest(receiptField=field),self.bindings(bad),self.assertRaisesRegex(ValueError,'CHILD_UNRESOLVED'):
                bad.owner.compare_occurrence_control(bad.handle,bad.current,confirmed)
        good=self.fixture(2,pending=True);confirmed=replace(good.current,checkpoints=tuple(replace(p,committed=True,receipt_id=p.job_id) for p in good.current.checkpoints))
        with self.bindings(good):self.assertTrue(good.owner.compare_occurrence_control(good.handle,good.current,confirmed))
        self.assertEqual(len(good.db.calls),5) # prefix, job, dependency, receipt, update

    def test_recovery_inspection_and_next_absence_reuse_context_without_execution(self):
        f=self.fixture(2,extra_unit=True);key='py-'+'a'*32+'-3';jid=format(3,'032x')
        with self.bindings(f):
            point=f.owner.recover_occurrence_control_child(f.handle,f.current,ordinal=3,operation=f.plan.canonical_plan['units'][2]['operations'][0])
        self.assertEqual(point.job_id,jid);self.assertEqual(len(f.db.calls),4)
        with self.bindings(f),self.assertRaisesRegex(ValueError,'CHILD_UNRESOLVED'):
            f.owner.compare_occurrence_control(f.handle,f.current,f.current.settle_cancel())
        del f.jobs[key];f.db.calls.clear()
        with self.bindings(f):self.assertTrue(f.owner.compare_occurrence_control(f.handle,f.current,f.current.settle_cancel()))
        self.assertEqual(len(f.db.calls),3)
        g=self.fixture(2,pending=True)
        with self.bindings(g):outcome=g.owner.occurrence_control_job(g.handle,format(2,'032x'))
        self.assertEqual((outcome.status,outcome.receipt_id),('published',format(2,'032x')))
        self.assertEqual(len(g.db.calls),4)

if __name__=='__main__':unittest.main()
