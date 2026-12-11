"""Cancellation reconciles existing admissions and never creates new work."""
from copy import deepcopy
from dataclasses import replace
from types import SimpleNamespace
import unittest
from unittest import mock

from epm_core import postgres_job_origin as origin
from epm_core.postgres_access import AccessDecision,AccessDenied,VerifiedIdentity
from epm_core.postgres_jobs import _canonical_digest
from epm_core.postgres_python_workflow import PostgresPythonWorkflowStore
from epm_core.python_plan_runner import ChildOutcome,SealedPlanRunner
from epm_core.python_program_execution import WorkflowRecord,WorkflowStatus,UnitCheckpoint
from tests.test_python_plan_runner import SCOPE,Store,Admission,Inspector,plan


class CancellationTailTests(unittest.TestCase):
    def setUp(self):
        self.plan=plan(3)
        self.store,self.admission,self.inspector=Store(),Admission(),Inspector()
        self.store.recover_cancelled_child=mock.Mock(return_value=None)
        self.store.recover_child=mock.Mock(side_effect=AssertionError('No ordinary recovery while cancelling'))
        self.admission.preview=mock.Mock(side_effect=AssertionError('No cancellation preview'))
        self.admission.submit=mock.Mock(side_effect=AssertionError('No cancellation admission'))
        self.runner=SealedPlanRunner(self.admission,self.store,self.inspector)
        self.current=WorkflowRecord(SCOPE,'a'*32,'b'*32,self.plan.digest,3,
            WorkflowStatus.CANCEL_REQUESTED,(UnitCheckpoint(1,'job-1',True,'receipt-1'),))

    def test_published_lost_checkpoint_retains_both_receipts_and_remaining_unit(self):
        self.store.recover_cancelled_child.return_value=UnitCheckpoint(2,'job-2',False)
        self.inspector.outcomes['job-2']=ChildOutcome('job-2','published','receipt-2')
        result=self.runner.advance(self.current,self.plan)
        self.assertEqual((result.status,result.committed_units,result.remaining_units),
                         (WorkflowStatus.PARTIALLY_PUBLISHED,2,1))
        self.assertEqual([item.receipt_id for item in result.checkpoints],['receipt-1','receipt-2'])
        self.assertEqual(self.inspector.cancelled,['job-2'])
        self.store.recover_cancelled_child.assert_called_once()
        self.admission.preview.assert_not_called();self.admission.submit.assert_not_called()

    def test_pending_child_is_cancelled_without_admitting_remaining_work(self):
        self.store.recover_cancelled_child.return_value=UnitCheckpoint(2,'job-2',False)
        self.inspector.outcomes['job-2']=ChildOutcome('job-2','ready')
        def cancel(scope,job_id):
            self.inspector.cancelled.append(job_id)
            self.inspector.outcomes[job_id]=ChildOutcome(job_id,'cancelled')
        self.inspector.request_cancel=cancel
        result=self.runner.advance(self.current,self.plan)
        self.assertEqual((result.status,result.committed_units,result.remaining_units),
                         (WorkflowStatus.PARTIALLY_PUBLISHED,1,2))
        self.assertFalse(result.checkpoints[1].committed)
        self.admission.submit.assert_not_called()

    def test_running_child_waits_then_completion_race_is_counted(self):
        self.store.recover_cancelled_child.return_value=UnitCheckpoint(2,'job-2',False)
        self.inspector.outcomes['job-2']=ChildOutcome('job-2','cancel_requested')
        waiting=self.runner.advance(self.current,self.plan)
        self.assertEqual(waiting.status,WorkflowStatus.CANCEL_REQUESTED)
        self.assertEqual((waiting.committed_units,waiting.remaining_units),(1,2))
        self.inspector.outcomes['job-2']=ChildOutcome('job-2','published','receipt-2')
        final=self.runner.advance(waiting,self.plan)
        self.assertEqual((final.committed_units,final.remaining_units),(2,1))
        self.assertEqual(self.inspector.cancelled,['job-2','job-2'])
        self.store.recover_cancelled_child.assert_called_once()

    def test_uncertain_child_preserves_cancellation_until_receipt_resolution(self):
        for outcome in (ChildOutcome('job-2','needs_inspection'),
                        ChildOutcome('job-2','published')):
            for recovered in (True,False):
                with self.subTest(status=outcome.status,recovered=recovered):
                    self.setUp()
                    pending=UnitCheckpoint(2,'job-2',False)
                    current=self.current
                    if recovered:
                        self.store.recover_cancelled_child.return_value=pending
                    else:
                        current=replace(current,checkpoints=(*current.checkpoints,pending))
                    self.inspector.outcomes['job-2']=outcome
                    with self.assertRaisesRegex(ValueError,'^WORKFLOW_CANCELLATION_CHILD_UNRESOLVED$'):
                        self.runner.advance(current,self.plan)
                    waiting=self.store.records[-1][1] if recovered else current
                    self.assertEqual(waiting.status,WorkflowStatus.CANCEL_REQUESTED)
                    self.assertEqual((waiting.committed_units,waiting.remaining_units),(1,2))
                    self.assertEqual(waiting.checkpoints,(*self.current.checkpoints,pending))
                    records=len(self.store.records)
                    for _ in range(2):
                        cancelled=self.runner.request_cancel(waiting)
                        self.assertEqual(cancelled,waiting)
                        with self.assertRaisesRegex(ValueError,'^WORKFLOW_CANCELLATION_CHILD_UNRESOLVED$'):
                            self.runner.advance(cancelled,self.plan)
                    self.assertEqual(len(self.store.records),records)
                    self.inspector.outcomes['job-2']=ChildOutcome('job-2','published','receipt-2')
                    final=self.runner.advance(waiting,self.plan)
                    self.assertEqual((final.status,final.committed_units,final.remaining_units),
                                     (WorkflowStatus.PARTIALLY_PUBLISHED,2,1))
                    self.assertEqual([item.receipt_id for item in final.checkpoints],
                                     ['receipt-1','receipt-2'])
                    records=len(self.store.records)
                    with self.assertRaisesRegex(ValueError,'^PYTHON_WORKFLOW_CANCEL_NOT_AVAILABLE$'):
                        self.runner.request_cancel(final)
                    self.assertEqual(self.runner.advance(final,self.plan),final)
                    self.assertEqual(len(self.store.records),records)
                    self.assertEqual(self.store.recover_cancelled_child.call_count,int(recovered))
                    self.store.recover_child.assert_not_called()
                    self.admission.preview.assert_not_called();self.admission.submit.assert_not_called()

    def test_absent_tail_settles_only_existing_committed_prefix(self):
        result=self.runner.advance(self.current,self.plan)
        self.assertEqual((result.status,result.committed_units,result.remaining_units),
                         (WorkflowStatus.PARTIALLY_PUBLISHED,1,2))
        self.assertEqual(result.checkpoints,self.current.checkpoints)
        self.assertEqual(self.inspector.cancelled,[])
        self.admission.submit.assert_not_called()

    def test_no_committed_child_and_all_committed_race_preserve_native_status_rules(self):
        empty=replace(self.current,checkpoints=())
        result=self.runner.advance(empty,self.plan)
        self.assertEqual((result.status,result.committed_units,result.remaining_units),
                         (WorkflowStatus.CANCELLED,0,3))
        full=replace(self.current,checkpoints=tuple(UnitCheckpoint(n,f'job-{n}',True,f'receipt-{n}')
                     for n in range(1,4)))
        self.store.recover_cancelled_child.reset_mock()
        result=self.runner.advance(full,self.plan)
        self.assertEqual((result.status,result.committed_units,result.remaining_units),
                         (WorkflowStatus.PARTIALLY_PUBLISHED,3,0))
        self.store.recover_cancelled_child.assert_not_called()

    def test_current_authority_proof_and_parent_cas_failure_cannot_settle_or_submit(self):
        for error in (AccessDenied('revoked'),ValueError('PYTHON_WORKFLOW_CHILD_CONFLICT')):
            self.store.recover_cancelled_child.side_effect=error
            with self.assertRaises(type(error)):
                self.runner.advance(self.current,self.plan)
            self.assertEqual(self.store.records,[])
        self.store.recover_cancelled_child.side_effect=None
        self.store.recover_cancelled_child.return_value=UnitCheckpoint(2,'job-2',False)
        self.store.compare_and_set=mock.Mock(return_value=False)
        with self.assertRaisesRegex(ValueError,'^PYTHON_WORKFLOW_STALE_CONTROL_STATE$'):
            self.runner.advance(self.current,self.plan)
        self.assertEqual(self.inspector.cancelled,[])
        self.admission.submit.assert_not_called()

    def test_unprovable_old_tail_preserves_cancel_for_worker_parking_without_attachment_or_restart(self):
        self.store.recover_cancelled_child.side_effect=ValueError('PYTHON_WORKFLOW_CHILD_PROOF_UNAVAILABLE')
        with self.assertRaisesRegex(ValueError,'^WORKFLOW_CANCELLATION_CHILD_PROOF_UNAVAILABLE$'):
            self.runner.advance(self.current,self.plan)
        self.assertEqual(self.current.status,WorkflowStatus.CANCEL_REQUESTED)
        self.assertEqual((self.current.committed_units,self.current.remaining_units),(1,2))
        self.assertEqual(self.inspector.cancelled,[])
        self.assertEqual(self.store.records,[])
        self.admission.preview.assert_not_called();self.admission.submit.assert_not_called()


class PythonAdmissionFenceTests(unittest.TestCase):
    def setUp(self):
        self.identity=VerifiedIdentity('https://issuer.example','actor',issued_at=10)
        self.plan=plan(2)
        self.operation=self.plan.canonical_plan['units'][0]['operations'][0]
        self.authority={'python_workflow_id':'a'*32,'delegation_id':'grant',
            'delegation_state_token':'c'*64,'schedule_id':None,'schedule_state_token':None}
        self.bound=origin.bind_public_operation(self.authority,SCOPE,self.identity,self.operation)
        self.row={'workspace_id':SCOPE.workspace_id,'application_id':SCOPE.application_id,
            'workflow_id':'a'*32,'build_id':'b'*32,'issuer':self.identity.issuer,
            'subject_id':self.identity.subject_id,'status':'running',
            'result':{'planDigest':self.plan.digest,'unitCount':2,'checkpoints':[]},
            'canonical_plan':deepcopy(self.plan.canonical_plan),'plan_digest':self.plan.digest,
            'compiler_version':self.plan.compiler_version,
            **{k:v for k,v in self.authority.items() if k!='python_workflow_id'}}
        self.db=mock.MagicMock()
        self.db.execute.return_value.fetchone.side_effect=lambda:self.row
        self.auth=self.enterContext(mock.patch.object(PostgresPythonWorkflowStore,'_authorize_bound_run',
            return_value=SimpleNamespace(role='Editor')))
        self.scope=self.enterContext(mock.patch.object(PostgresPythonWorkflowStore,'_assert_workflow_authorization_scope'))

    def verify(self,bound=None,**changes):
        args={'function_name':self.operation['function'],'idempotency_key':'py-'+'a'*32+'-1',
              'dependencies':()}
        return origin.verify_python_admission(self.db,SCOPE,self.identity,self.bound if bound is None else bound,
            **{**args,**changes})

    def test_current_public_binding_adds_public_digest_without_changing_stored_authority_columns(self):
        self.assertEqual(origin.authority_descriptor(self.bound),{**self.authority,
            'public_operation_digest':_canonical_digest(self.operation)})
        self.assertEqual(self.bound.legacy_descriptor(),self.authority)
        self.verify()
        self.auth.assert_called_once();self.scope.assert_called_once()

    def test_cancelled_parent_fences_inflight_fresh_child_admission(self):
        for status in ('accepted','cancel_requested','cancelled','partially_published','published','needs_inspection'):
            self.row['status']=status
            with self.subTest(status=status),self.assertRaisesRegex(ValueError,'^PYTHON_JOB_EXECUTION_AUTHORITY_INVALID$'):
                self.verify()

    def test_exact_actor_parent_ordinal_sealed_unit_and_dependencies_are_required(self):
        for change in ({'workspace_id':'other'},{'application_id':'other'},{'subject_id':'other'},
                       {'issuer':'other'},{'function_name':'facts.text.batch'}):
            with self.subTest(change=change),self.assertRaises(ValueError):
                self.verify(replace(self.bound,**change))
        for args in ({'idempotency_key':'py-'+'a'*32+'-2'},{'dependencies':('job-other',)}):
            with self.assertRaises(ValueError):self.verify(**args)
        with self.assertRaisesRegex(ValueError,'^PYTHON_WORKFLOW_CHILD_CONFLICT$'):
            self.verify(replace(self.bound,public_operation_digest='0'*64))
        self.row['canonical_plan']['units'][0]['name']='changed'
        with self.assertRaises(ValueError):self.verify()

    def test_current_grant_or_scope_failure_prevents_fresh_admission(self):
        self.auth.side_effect=AccessDenied('revoked')
        with self.assertRaises(AccessDenied):self.verify()
        self.auth.side_effect=None
        self.scope.side_effect=AccessDenied('scope-changed')
        with self.assertRaises(AccessDenied):self.verify()

    def test_actual_queue_fresh_admission_observes_cancel_under_shared_workspace_fence(self):
        from contextlib import nullcontext
        from epm_core.postgres_jobs import PostgresJobQueue
        calls=[];locked=False
        def directory_lock(*args):
            calls.append('directory-lock')
        def lock(*args):
            nonlocal locked
            locked=True;calls.append('workspace-lock')
        def execute(sql,args=()):
            if 'SELECT a.status AS application_status' in sql:
                return SimpleNamespace(fetchone=lambda:{'application_status':'Active','processing_mode':'Active',
                    'metadata_revision':1,'data_revision':2,'policy_revision':3,'commit_revision':3,'schema_epoch':1})
            if 'SELECT job_id,request_digest,status' in sql:return SimpleNamespace(fetchone=lambda:None)
            if 'SELECT count(*) AS total FROM epm.job' in sql:return SimpleNamespace(fetchone=lambda:{'total':0})
            if 'FROM epm.python_program_workflow w' in sql:
                self.assertTrue(locked);calls.append('parent-read')
                return SimpleNamespace(fetchone=lambda:self.row)
            if 'INSERT INTO epm.job' in sql:
                self.assertTrue(locked);calls.append('job-insert')
                return SimpleNamespace(rowcount=1)
            raise AssertionError('Unexpected queue query')
        db=mock.MagicMock();db.execute.side_effect=execute;db.transaction.return_value=nullcontext()
        with mock.patch('epm_core.postgres_jobs.connect_postgres',return_value=nullcontext(db)), \
             mock.patch('epm_core.postgres_jobs.PostgresNumericFactStore._set_scope'), \
             mock.patch('epm_core.postgres_jobs.PostgresAccessChecker.lock_directory_membership_for_assignment',side_effect=directory_lock), \
             mock.patch('epm_core.postgres_jobs.PostgresAccessChecker.lock_workspace',side_effect=lock), \
             mock.patch('epm_core.postgres_jobs.PostgresAccessChecker.check_in_transaction',
                return_value=AccessDecision('Editor',False,())), \
             mock.patch('epm_core.postgres_jobs.resolve_effective_dimensional_scope',
                return_value=SimpleNamespace(scope_digest='f'*64)):
            queue=PostgresJobQueue('unused',identity=self.identity)
            arguments={'idempotency_key':'py-'+'a'*32+'-1','function_name':self.operation['function'],
                'normalized_program':{'mutation':'compiler-output'},'compiler_version':'numeric-batch-v1',
                'plan_digest':'e'*64,'expected_metadata_revision':1,'expected_data_revision':2,
                'expected_policy_revision':3,'execution_authority':self.bound}
            self.row['status']='cancel_requested'
            with self.assertRaisesRegex(ValueError,'^PYTHON_JOB_EXECUTION_AUTHORITY_INVALID$'):
                queue.submit(SCOPE,**arguments)
            self.assertEqual(calls,['directory-lock','workspace-lock','parent-read'])
            calls.clear();locked=False;self.row['status']='running'
            accepted=queue.submit(SCOPE,**arguments)
            self.assertEqual(accepted['status'],'ready')
            self.assertEqual(calls,['directory-lock','workspace-lock','parent-read','job-insert'])

    def test_python_control_cas_locks_workspace_before_parent_and_preserves_lease_fence(self):
        from contextlib import nullcontext
        from epm_core.postgres_python_workflow import _record
        self.row.update(claimant=None,lease_until=None)
        current=_record(self.row);updated=current.request_cancel()
        calls=[]
        def execute(sql,args=()):
            if 'SELECT * FROM epm.python_program_workflow' in sql:
                calls.append('parent-for-update')
                self.assertIn('FOR UPDATE',sql)
                return SimpleNamespace(fetchone=lambda:self.row)
            if 'UPDATE epm.python_program_workflow SET' in sql:
                calls.append('parent-update');return SimpleNamespace(rowcount=1)
            raise AssertionError('Unexpected control query')
        db=mock.MagicMock();db.execute.side_effect=execute;db.transaction.return_value=nullcontext()
        store=PostgresPythonWorkflowStore('unused',identity=self.identity)
        with mock.patch('epm_core.postgres_python_workflow.connect_postgres',return_value=nullcontext(db)), \
             mock.patch.object(store,'_scope'), \
             mock.patch('epm_core.postgres_python_workflow.configure_statement_timeout'), \
             mock.patch('epm_core.postgres_python_workflow.PostgresAccessChecker.lock_workspace',
                side_effect=lambda *args:calls.append('workspace-lock')):
            self.assertTrue(store.compare_and_set(current,updated))
            self.assertEqual(calls,['workspace-lock','parent-for-update','parent-update'])
            calls.clear();self.row.update(claimant='other-worker',lease_until='live')
            self.assertFalse(store.compare_and_set(current,updated))
            self.assertEqual(calls,['workspace-lock','parent-for-update'])


class ParentAdmissionLockTests(unittest.TestCase):
    def test_python_admission_observes_cancelled_parent_after_exclusive_row_lock(self):
        fixture=PythonAdmissionFenceTests('runTest');fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        reads=[]
        def execute(sql,args=()):
            reads.append(sql)
            row={**fixture.row,'status':('cancel_requested' if 'FOR UPDATE OF w' in sql else 'running')}
            return SimpleNamespace(fetchone=lambda:row)
        fixture.db.execute.side_effect=execute
        with self.assertRaisesRegex(ValueError,'^PYTHON_JOB_EXECUTION_AUTHORITY_INVALID$'):
            fixture.verify()
        self.assertEqual(len(reads),1)
        self.assertIn('FOR UPDATE OF w',reads[0])

    def test_rule_admission_observes_cancelled_parent_after_exclusive_row_lock(self):
        from tests.test_job_origin_contract import JobOriginContractTests
        fixture=JobOriginContractTests('runTest');fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        execute=fixture.execute;reads=[]
        def observe(sql,args=()):
            if 'FROM epm.application_rule_workflow' in sql:
                reads.append(sql)
                row={**fixture.workflow,'status':('cancel_requested' if 'FOR UPDATE' in sql else 'running')}
                return SimpleNamespace(fetchone=lambda:row)
            return execute(sql,args)
        fixture.db.execute.side_effect=observe
        with self.assertRaisesRegex(ValueError,'^APPLICATION_RULE_JOB_ADMISSION_INVALID$'):
            fixture.verify()
        self.assertEqual(len(reads),1)
        self.assertIn('FOR UPDATE',reads[0])

    def test_rule_receipt_locks_application_before_parent_and_keeps_native_receipt_revision(self):
        from tests.test_application_rule_workflow import ApplicationRuleProducerAdmissionTests
        fixture=ApplicationRuleProducerAdmissionTests('runTest');fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        fixture.row['result']['argumentsDigest']='a'*64
        fixture.row['request_digest']='b'*64
        current=fixture.set_checkpoints([UnitCheckpoint(i,str(i)*32,True,str(i)*32) for i in (1,2)])
        events=[];receipts=[];execute=fixture.execute
        def observe(sql,args=()):
            if 'SELECT commit_revision+1 AS revision' in sql:
                self.assertIn('FOR UPDATE',sql);events.append('application-row')
                return SimpleNamespace(fetchone=lambda:{'revision':27})
            if 'SELECT * FROM epm.application_rule_workflow' in sql:
                self.assertIn('FOR UPDATE',sql);events.append('parent-row')
            if 'INSERT INTO epm.operation_receipt' in sql:
                receipts.append(args);return SimpleNamespace(rowcount=1)
            if 'UPDATE epm.application_state' in sql:
                self.assertEqual(args[0],27);return SimpleNamespace(rowcount=1)
            return execute(sql,args)
        fixture.db.execute.side_effect=observe
        self.assertTrue(fixture.store.compare_and_set(current,current.finish()))
        self.assertEqual(events,['application-row','parent-row'])
        self.assertEqual(len(receipts),1)
        self.assertEqual(receipts[0][5],27)
        self.assertEqual(receipts[0][6].obj['committedRevision'],27)
        self.assertEqual(receipts[0][6].obj['childReceipts'],['1'*32,'2'*32])


class PythonCancellationProofTests(unittest.TestCase):
    def setUp(self):
        PythonAdmissionFenceTests.setUp(self)
        from epm_core.postgres_jobs import _job_request_descriptor
        self.row['status']='cancel_requested'
        self.workflow=WorkflowRecord(SCOPE,'a'*32,'b'*32,self.plan.digest,2,
            WorkflowStatus.CANCEL_REQUESTED)
        self.dependencies=[]
        self.job={'job_id':'d'*32,'function_name':self.operation['function'],
            'normalized_program':{'normalized':'original-compiled-unit'},
            'compiler_version':'test-v1','plan_digest':'e'*64,'resource_class':'short',
            'python_workflow_id':'a'*32,'token_issued_at':10,
            'expected_metadata_revision':1,'expected_data_revision':2,'expected_policy_revision':3,
            **{'execution_'+key:self.authority[key] for key in self.authority if key!='python_workflow_id'}}
        self.job['program_digest']=_canonical_digest(self.job['normalized_program'])
        self.descriptor=_job_request_descriptor(SCOPE,self.identity,
            function_name=self.job['function_name'],program_digest=self.job['program_digest'],
            compiler_version=self.job['compiler_version'],plan_digest=self.job['plan_digest'],
            revisions=(1,2,3),resource_class='short',dependencies=(),
            authorization_scope_digest='f'*64,verified_groups=(),execution_authority=self.bound)
        self.job['request_digest']=_canonical_digest(self.descriptor)
        def execute(sql,args=()):
            if args[:2]!=(SCOPE.workspace_id,SCOPE.application_id):
                raise AssertionError('Scope escaped')
            if 'FROM epm.python_program_workflow w' in sql:return SimpleNamespace(fetchone=lambda:self.row)
            if 'FROM epm.job_dependency' in sql:return SimpleNamespace(fetchall=lambda:self.dependencies)
            if 'FROM epm.job WHERE' in sql:return SimpleNamespace(fetchone=lambda:self.job)
            raise AssertionError('Unexpected query')
        self.db.execute.side_effect=execute
        self.child_access=self.enterContext(mock.patch('epm_core.postgres_access.PostgresAccessChecker.check_in_transaction',
            return_value=SimpleNamespace(groups=(),role='Editor')))
        self.child_scope=self.enterContext(mock.patch('epm_core.postgres_jobs._verify_job_replay_authorization',return_value='f'*64))

    def proof(self,identity=None):
        return origin.recover_python_cancellation_child(self.db,SCOPE,identity or self.identity,self.workflow,
            ordinal=1,operation=self.operation)

    def test_new_proof_is_exact_original_unit_and_token_refresh_preserves_acceptance(self):
        proof=self.proof()
        self.assertEqual((proof['jobId'],proof['currentProof']),('d'*32,True))
        self.assertEqual(self.proof(VerifiedIdentity(self.identity.issuer,self.identity.subject_id,issued_at=99)),proof)
        self.auth.assert_not_called()  # No fresh Active-source/delegation eligibility.
        self.child_scope.assert_called()
        self.job['request_digest']=_canonical_digest({**self.descriptor,
            'executionAuthority':{**self.bound.descriptor(),'public_operation_digest':'0'*64}})
        with self.assertRaisesRegex(ValueError,'^PYTHON_WORKFLOW_CHILD_CONFLICT$'):self.proof()

    def test_old_descriptor_is_only_classified_not_accepted_as_new_unit_proof(self):
        self.job['request_digest']=_canonical_digest({**self.descriptor,'executionAuthority':self.authority})
        self.assertFalse(self.proof()['currentProof'])
        self.job['normalized_program']['tampered']=True
        with self.assertRaisesRegex(ValueError,'^PYTHON_WORKFLOW_CHILD_CONFLICT$'):self.proof()

    def test_wrong_parent_dependency_plan_or_current_authority_never_attaches(self):
        original=deepcopy(self.job)
        for key,value in (('python_workflow_id','0'*32),('function_name','facts.text.batch'),
                          ('execution_delegation_state_token','0'*64)):
            self.job[key]=value
            with self.subTest(field=key),self.assertRaises(ValueError):self.proof()
            self.job=deepcopy(original)
        self.dependencies=[{'depends_on_job_id':'f'*32}]
        with self.assertRaises(ValueError):self.proof()
        self.dependencies=[]
        self.row['result']['planDigest']='0'*64
        with self.assertRaises(ValueError):self.proof()
        self.row['result']['planDigest']=self.plan.digest
        self.child_scope.side_effect=AccessDenied('revoked-scope')
        with self.assertRaises(AccessDenied):self.proof()

    def test_store_uses_owner_replay_only_for_old_proof_and_inspects_unprovable_tails(self):
        from contextlib import nullcontext
        proof={'jobId':'d'*32,'currentProof':True,'key':'py-'+'a'*32+'-1',
               'authority':self.authority,'dependencies':()}
        db=mock.MagicMock();db.transaction.return_value=nullcontext()
        language=mock.Mock()
        store=PostgresPythonWorkflowStore('unused',identity=self.identity)
        with mock.patch('epm_core.postgres_python_workflow.connect_postgres',return_value=nullcontext(db)), \
             mock.patch.object(store,'_scope'), \
             mock.patch('epm_core.postgres_python_workflow.configure_statement_timeout'), \
             mock.patch('epm_core.postgres_python_workflow.PostgresAccessChecker.lock_workspace'), \
             mock.patch.object(origin,'recover_python_cancellation_child',return_value=proof):
            current=store.recover_cancelled_child(self.workflow,ordinal=1,operation=self.operation,admission=language)
            self.assertEqual(current,UnitCheckpoint(1,'d'*32,False))
            self.assertEqual(language.mock_calls,[])
            proof['currentProof']=False
            language.replay_cancelled_python_child.return_value={'jobId':'d'*32}
            self.assertEqual(store.recover_cancelled_child(self.workflow,ordinal=1,operation=self.operation,admission=language),current)
            language.preview.assert_not_called();language.submit.assert_not_called()
            for response in (None,{'jobId':'f'*32}):
                language.replay_cancelled_python_child.return_value=response
                with self.assertRaisesRegex(ValueError,'^PYTHON_WORKFLOW_CHILD_CONFLICT$'):
                    store.recover_cancelled_child(self.workflow,ordinal=1,operation=self.operation,admission=language)
            language.replay_cancelled_python_child.return_value=NotImplemented
            with self.assertRaisesRegex(ValueError,'^PYTHON_WORKFLOW_CHILD_PROOF_UNAVAILABLE$'):
                store.recover_cancelled_child(self.workflow,ordinal=1,operation=self.operation,admission=language)

    def test_immutable_cancel_plan_load_does_not_reexecute_or_repin_current_source(self):
        from contextlib import nullcontext
        db=mock.MagicMock();db.transaction.return_value=nullcontext()
        db.execute.return_value.fetchone.return_value=self.row
        store=PostgresPythonWorkflowStore('unused',identity=self.identity)
        with mock.patch('epm_core.postgres_python_workflow.connect_postgres',return_value=nullcontext(db)), \
             mock.patch.object(store,'_scope'), \
             mock.patch('epm_core.postgres_python_workflow.configure_statement_timeout'), \
             mock.patch('epm_core.postgres_python_workflow.PostgresAccessChecker.lock_workspace'):
            actual=store.sealed_plan(SCOPE,self.workflow.build_id,_cancellation=self.workflow)
            self.assertEqual(actual,self.plan)
            self.auth.assert_not_called()
            self.child_access.side_effect=AccessDenied('current-control-revoked')
            with self.assertRaises(AccessDenied):
                store.sealed_plan(SCOPE,self.workflow.build_id,_cancellation=self.workflow)
            self.child_access.side_effect=None
            with self.assertRaisesRegex(ValueError,'^PYTHON_WORKFLOW_STALE_CONTROL_STATE$'):
                store.sealed_plan(SCOPE,self.workflow.build_id,_cancellation=replace(self.workflow,status=WorkflowStatus.RUNNING))
            self.row['canonical_plan']['units'][0]['name']='changed-original'
            with self.assertRaises(ValueError):
                store.sealed_plan(SCOPE,self.workflow.build_id,_cancellation=self.workflow)


class SharedControlLoaderTests(unittest.TestCase):
    def test_both_public_owner_advancers_select_control_only_for_cancellation(self):
        from epm_core.postgres_python_run import PostgresPythonRun
        from epm_core.postgres_application_rule_workflow import PostgresApplicationRuleRun
        sealed=plan(1)
        for cls in (PostgresPythonRun,PostgresApplicationRuleRun):
            for status in (WorkflowStatus.RUNNING,WorkflowStatus.CANCEL_REQUESTED):
                current=WorkflowRecord(SCOPE,'a'*32,'b'*32,sealed.digest,1,status)
                service=cls.__new__(cls);service.store=mock.Mock();service.runner=mock.Mock()
                service.store.read.return_value=current
                service.store.sealed_plan.return_value=sealed
                service.store.details.return_value=('rule','c'*64,{})
                service.runner.advance.return_value=current
                service.advance_existing(SCOPE,current.workflow_id)
                expected={'_cancellation':current} if status==WorkflowStatus.CANCEL_REQUESTED else {}
                self.assertEqual(service.store.sealed_plan.call_args.kwargs,expected)
                service.runner.advance.assert_called_once_with(current,sealed)

    def test_rule_cancel_loader_preserves_current_authority_but_not_fresh_owner_eligibility(self):
        from contextlib import nullcontext
        from epm_core.postgres_application_rule_workflow import PostgresApplicationRuleWorkflowStore
        sealed=plan(1);current=WorkflowRecord(SCOPE,'a'*32,sealed.digest[:32],sealed.digest,1,
            WorkflowStatus.CANCEL_REQUESTED)
        row={'workspace_id':SCOPE.workspace_id,'application_id':SCOPE.application_id,
            'workflow_id':current.workflow_id,'plan_digest':sealed.digest,'status':current.status.value,
            'sealed_plan':sealed.canonical_plan,'compiler_version':sealed.compiler_version,
            'result':{'unitCount':1,'checkpoints':[]}}
        identity=VerifiedIdentity('https://issuer.example','actor',issued_at=10)
        store=PostgresApplicationRuleWorkflowStore('unused',identity=identity)
        db=mock.MagicMock();db.transaction.return_value=nullcontext();db.execute.return_value.fetchone.return_value=row
        with mock.patch('epm_core.postgres_application_rule_workflow.connect_postgres',return_value=nullcontext(db)), \
             mock.patch.object(store,'_scope'),mock.patch.object(store,'_authorize') as access, \
             mock.patch.object(store,'_assert_authorization_scope'), \
             mock.patch.object(store,'_verify_current',side_effect=ValueError('stale-current-source')) as fresh, \
             mock.patch('epm_core.postgres_application_rule_workflow.PostgresAccessChecker.lock_workspace'):
            self.assertEqual(store.sealed_plan(SCOPE,current.workflow_id,_cancellation=current),sealed)
            fresh.assert_not_called();access.assert_called_once()
            with self.assertRaisesRegex(ValueError,'^stale-current-source$'):
                store.sealed_plan(SCOPE,current.workflow_id)
            access.side_effect=AccessDenied('revoked')
            with self.assertRaises(AccessDenied):
                store.sealed_plan(SCOPE,current.workflow_id,_cancellation=current)


class LegacyOwnerProofTests(unittest.TestCase):
    def test_three_ordered_owners_prove_old_request_without_preview_submission_or_rebase(self):
        from tests import test_ordered_execution_lifecycle as old
        for owner,raw in old.cases():
            prior=old.retained(owner,raw,authority=old.AUTHORITY)
            service=old.language()
            with self.subTest(function=owner.FUNCTION),old.database_seams(owner,prior) as seams, \
                 mock.patch.object(service,'preview',side_effect=AssertionError('No preview')), \
                 mock.patch.object(service,'submit',side_effect=AssertionError('No submit')):
                result=service.replay_cancelled_python_child(old.SCOPE,raw,idempotency_key=old.KEY,
                    depends_on_job_ids=old.DEPENDENCIES,execution_authority=old.AUTHORITY)
                self.assertEqual(result['jobId'],old.JOB)
                seams.queued.assert_not_called();seams.parent.assert_called_once()

    def test_three_batch_owners_prove_old_or_new_hash_and_refuse_changed_public_program(self):
        from contextlib import nullcontext
        from epm_core import postgres_jobs as jobs
        from epm_core.postgres_language_v2 import PostgresLanguageV2,compile_numeric_program,compile_text_program
        from epm_core.postgres_line_detail_job import compile_program
        identity=VerifiedIdentity('https://issuer.example','actor',issued_at=99)
        authority={'python_workflow_id':'a'*32,'delegation_id':'grant','delegation_state_token':'c'*64,
                   'schedule_id':None,'schedule_state_token':None}
        operation=lambda fn,args:{'languageVersion':2,'function':fn,'arguments':args}
        raw_cases=[operation('facts.numeric.batch',{'mutations':[{'coordinate':{'Account':'A'},'op':'clear','expectedChangeId':''}]}),
            operation('facts.text.batch',{'mutations':[{'coordinate':{'Account':'A'},'op':'set','expectedChangeId':'',
                'value':{'type':'TextLiteral','text':''}}]}),
            operation('facts.line-detail.replace',{'coordinate':{'Account':'A'},'items':[],
                'expectedCellChangeId':'','expectedDetailChangeId':''})]
        for raw in raw_cases:
            fn=raw['function']
            if fn=='facts.numeric.batch':
                normalized=jobs._numeric_program(compile_numeric_program(raw));compiler=jobs._NUMERIC_COMPILER;digest=jobs._NUMERIC_PLAN_DIGEST
            elif fn=='facts.text.batch':
                normalized=jobs._text_program(compile_text_program(raw));compiler=jobs._TEXT_COMPILER;digest=jobs._TEXT_PLAN_DIGEST
            else:
                normalized=jobs._detail_program(*compile_program(raw));compiler=jobs._DETAIL_COMPILER;digest=jobs._DETAIL_PLAN_DIGEST
            bound=origin.bind_public_operation(authority,SCOPE,identity,raw)
            descriptor=jobs._job_request_descriptor(SCOPE,identity,function_name=fn,
                program_digest=_canonical_digest(normalized),compiler_version=compiler,plan_digest=digest,
                revisions=(1,2,3),resource_class='short',dependencies=(),authorization_scope_digest='f'*64,
                verified_groups=(),execution_authority=bound)
            descriptor['tokenIssuedAt']=10
            prior={'job_id':'d'*32,'status':'published','verified_groups':[],'authorization_scope_digest':'f'*64,
                'token_issued_at':10,'expected_metadata_revision':1,'expected_data_revision':2,'expected_policy_revision':3}
            db=mock.MagicMock();db.transaction.return_value=nullcontext();db.execute.return_value.fetchone.return_value=prior
            service=PostgresLanguageV2('unused',identity=identity,preview_secret=b'x'*32)
            with self.subTest(function=fn),mock.patch.object(jobs,'connect_postgres',return_value=nullcontext(db)), \
                 mock.patch.object(jobs.PostgresNumericFactStore,'_set_scope'), \
                 mock.patch.object(jobs.PostgresAccessChecker,'lock_workspace'), \
                 mock.patch.object(jobs.PostgresAccessChecker,'check_in_transaction',return_value=SimpleNamespace(groups=())), \
                 mock.patch.object(jobs,'resolve_effective_dimensional_scope',return_value=SimpleNamespace(scope_digest='f'*64)), \
                 mock.patch.object(jobs,'_require_python_job_authority') as parent, \
                 mock.patch.object(service,'preview',side_effect=AssertionError('No preview')), \
                 mock.patch.object(service,'submit',side_effect=AssertionError('No submit')):
                for saved_authority in (authority,bound.descriptor()):
                    prior['request_digest']=_canonical_digest({**descriptor,'executionAuthority':saved_authority})
                    got=service.replay_cancelled_python_child(SCOPE,raw,idempotency_key='py-'+'a'*32+'-1',
                        execution_authority=authority)
                    self.assertEqual(got,{'jobId':'d'*32,'status':'published','duplicate':True})
                self.assertEqual(parent.call_count,2)
                changed=deepcopy(raw)
                target=(changed['arguments'] if fn=='facts.line-detail.replace' else changed['arguments']['mutations'][0])
                target['coordinate']['Account']='B'
                with self.assertRaisesRegex(ValueError,'^QUEUE_IDEMPOTENCY_CONFLICT$'):
                    service.replay_cancelled_python_child(SCOPE,changed,idempotency_key='py-'+'a'*32+'-1',execution_authority=authority)
                parent.side_effect=AccessDenied('parent-revoked')
                with self.assertRaises(AccessDenied):
                    service.replay_cancelled_python_child(SCOPE,raw,idempotency_key='py-'+'a'*32+'-1',execution_authority=authority)

    def test_unqualified_legacy_families_do_not_gain_an_execution_fallback(self):
        from epm_core.postgres_language_v2 import PostgresLanguageV2
        service=PostgresLanguageV2('unused',identity=VerifiedIdentity('https://issuer.example','actor'),preview_secret=b'x'*32)
        with mock.patch.object(service,'preview',side_effect=AssertionError('No preview')), \
             mock.patch.object(service,'submit',side_effect=AssertionError('No submit')):
            for fn in ('facts.numeric.scale','facts.expression.calculate','facts.composite.batch'):
                self.assertIs(service.replay_cancelled_python_child(SCOPE,{'languageVersion':2,'function':fn,
                    'arguments':{}},idempotency_key='py-'+'a'*32+'-1'),NotImplemented)

