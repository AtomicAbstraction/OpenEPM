import inspect,unittest
from pathlib import Path
from unittest import mock
from epm_core.postgres_python_schedules import (
 OCCURRENCE_LIST,FUNCTIONS,catalog,PostgresPythonSchedules)
from epm_core.postgres_python_schedule_worker import PostgresPythonScheduleWorker

SQL=(Path(__file__).parents[1]/'schema/postgres/0315_current_python_schedules.sql').read_text()
RESILIENCE=(Path(__file__).parents[1]/
 'schema/postgres/0270_python_schedule_worker_reconciliation.sql').read_text()
class PythonProgramScheduleTests(unittest.TestCase):
 def test_schema_is_scoped_durable_and_reset_covered(self):
  for name in ('python_program_schedule_definition','python_program_occurrence'):
   self.assertIn(name,SQL)
  for retired in ('python_program_schedule_version','python_program_schedule_state'):
   self.assertIn('DROP TABLE epm.'+retired,SQL)
  self.assertIn('RESET_0315_TABLES_MISMATCH',SQL)
  self.assertIn('python_occurrence_worker_claim',SQL)
  self.assertIn("application_id=current_setting('epm.application_id'",SQL)
  self.assertIn('schedule_state_token',SQL)
 def test_catalog_exposes_all_public_controls(self):
  self.assertEqual(FUNCTIONS,set(catalog()))
  from epm_core.postgres_language_v2 import PostgresLanguageV2
  public=PostgresLanguageV2.catalog()['functions']
  for function in FUNCTIONS:self.assertIn(function,public)
  self.assertNotIn('python_schedule_worker_claim',public)
  self.assertNotIn('python_occurrence_worker_claim',public)
  self.assertIn(OCCURRENCE_LIST,public)
  self.assertEqual(catalog()[OCCURRENCE_LIST]['result'],
    'current occurrence page')
 def test_occurrence_catalogue_is_recent_first_and_projects_safe_fields(self):
  source=inspect.getsource(PostgresPythonSchedules.read)
  self.assertIn('SELECT occurrence_id,schedule_id,due_at,status',source)
  self.assertIn('ORDER BY due_at DESC,occurrence_id DESC',source)
  self.assertNotIn('SELECT * FROM epm.python_program_occurrence\n                    WHERE workspace_id=%s AND application_id=%s\n                      AND (%s::text IS NULL',source)
 def test_exact_program_delegation_and_schedule_pins_are_used(self):
  source=inspect.getsource(PostgresPythonSchedules.execute)
  for value in ('programSourceToken','delegationStateToken','python.program.build','python.program.run'):
   self.assertIn(value,source)
  worker=inspect.getsource(PostgresPythonScheduleWorker.advance_once)
  self.assertIn("'scheduleId':r['schedule_id']",worker)
  self.assertIn("'scheduleStateToken':r['schedule_state_token']",worker)
  self.assertIn('PYTHON_SCHEDULE_AUTHORIZATION_REVOKED',worker)
 def test_occurrence_task_controller_is_strict_bounded_and_admin_owned(self):
  source=inspect.getsource(
   PostgresPythonSchedules.request_cancel_as_task_controller)
  for value in ('_OCCURRENCE_ID','FOR UPDATE','self._control_transaction('):
   self.assertIn(value,source)
  transaction=inspect.getsource(PostgresPythonSchedules._control_transaction)
  for value in ('configure_statement_timeout','configure_lock_wait',"'admin'"):
   self.assertIn(value,transaction)
  cancel=inspect.getsource(PostgresPythonSchedules.cancel)
  self.assertIn("set(a)!={'occurrenceId'}",cancel)
 def test_worker_failure_recovery_is_bounded_fenced_and_due(self):
  for value in ('worker_failures','next_attempt_at',
    'python_occurrence_worker_unexpected','claim_generation=p_generation',
    "THEN 'needs_inspection'",'PYTHON_SCHEDULE_WORKER_RETRY_LIMIT',
    'lease_until>clock_timestamp()','TO epm_worker','FROM PUBLIC'):
   self.assertIn(value,RESILIENCE)
  self.assertIn('IF c.claimant IS NOT NULL',RESILIENCE)
  self.assertIn('target.lease_until<=clock_timestamp()',RESILIENCE)
 def test_child_admission_replay_is_occurrence_keyed_before_phase_commit(self):
  source=inspect.getsource(PostgresPythonScheduleWorker.advance_once)
  self.assertIn("idempotency_key='py-schedule-build-'+oid",source)
  self.assertIn("idempotency_key='py-schedule-run-'+oid",source)
  self.assertIn("self._phase(scope,c,'building',build_id=build['buildId'])",source)
  self.assertIn("self._phase(scope,c,'running_program',workflow_id=run['workflowId'])",source)
 def test_unexpected_fault_is_private_bounded_and_does_not_escape(self):
  worker=PostgresPythonScheduleWorker.__new__(PostgresPythonScheduleWorker)
  worker.worker_id='worker';worker.runtime_dsn='runtime'
  worker.admission_factory=lambda identity:None
  claim={'workspace_id':'w','application_id':'a','schema_epoch':0,
    'occurrence_id':'a'*32,'claim_generation':7}
  worker._call=mock.Mock(side_effect=[claim,{'outcome':'retry'},
    {'released':True}])
  worker._row=mock.Mock(
    side_effect=RuntimeError('private payload /secret/path'))
  result=worker.advance_once()
  self.assertEqual({'occurrenceId':'a'*32,'status':'retry',
    'errorCode':'PYTHON_SCHEDULE_WORKER_FAILED'},result)
  self.assertNotIn('secret',str(result))
  self.assertIn('python_occurrence_worker_unexpected',
    worker._call.call_args_list[1].args[0])
 def test_unexpected_fault_preserves_stale_worker_fence(self):
  worker=PostgresPythonScheduleWorker.__new__(PostgresPythonScheduleWorker)
  worker.worker_id='worker';worker.runtime_dsn='runtime'
  worker.admission_factory=lambda identity:None
  claim={'workspace_id':'w','application_id':'a','schema_epoch':0,
    'occurrence_id':'a'*32,'claim_generation':7}
  worker._call=mock.Mock(side_effect=[claim,{'outcome':None},
    {'released':False}])
  worker._row=mock.Mock(side_effect=RuntimeError('poison'))
  with self.assertRaisesRegex(ValueError,
      'PYTHON_SCHEDULE_STALE_WORKER_FENCE'):
   worker.advance_once()
 def test_process_control_signal_is_not_converted_to_business_failure(self):
  worker=PostgresPythonScheduleWorker.__new__(PostgresPythonScheduleWorker)
  worker.worker_id='worker';worker.runtime_dsn='runtime'
  worker.admission_factory=lambda identity:None
  claim={'workspace_id':'w','application_id':'a','schema_epoch':0,
    'occurrence_id':'a'*32,'claim_generation':7}
  worker._call=mock.Mock(side_effect=[claim,{'released':True}])
  worker._row=mock.Mock(side_effect=KeyboardInterrupt())
  with self.assertRaises(KeyboardInterrupt):worker.advance_once()
  self.assertEqual(2,worker._call.call_count)


class PythonScheduleOutcomeReconciliationTests(unittest.TestCase):
 def exercise(self, inner, *, outer='cancel_requested', build=False,
              read_error=None, cancel_error=None, reread=None):
  from contextlib import ExitStack
  worker=PostgresPythonScheduleWorker.__new__(PostgresPythonScheduleWorker)
  worker.worker_id='worker';worker.runtime_dsn='runtime'
  worker.admission_factory=mock.Mock(return_value=object())
  claim={'workspace_id':'w','application_id':'a','schema_epoch':3,
   'occurrence_id':'a'*32,'claim_generation':7,'status':outer}
  worker._call=mock.Mock(side_effect=[claim,{'released':True}])
  worker._row=mock.Mock(return_value={'status':outer,'workflow_id':None if build else 'b'*32,
   'build_id':'c'*32})
  worker._identity=mock.Mock(return_value=object())
  worker._settle=mock.Mock(side_effect=lambda scope,c,status,error,result:
   {'occurrenceId':c['occurrence_id'],'status':status,'errorCode':error})
  worker._phase=mock.Mock(side_effect=lambda scope,c,status,**kw: status)
  worker._unexpected=mock.Mock(return_value='retry')
  service=mock.Mock()
  service.read.side_effect=read_error if read_error else ([inner,reread] if reread else None)
  if not read_error and not reread:service.read.return_value=inner
  service.cancel.side_effect=cancel_error
  target='cancelled' if build and inner.get('status') in ('accepted','ready') else 'cancel_requested'
  service.cancel.return_value={**inner,'status':target} if inner.get('status') in ('accepted','ready','running') else inner
  with ExitStack() as stack:
   run=stack.enter_context(mock.patch('epm_core.postgres_python_schedule_worker.PostgresPythonRun'))
   builder=stack.enter_context(mock.patch('epm_core.postgres_python_schedule_worker.PostgresPythonBuildPublic'))
   (builder if build else run).return_value=service
   if not build:builder.return_value.read.side_effect=AssertionError('TERMINAL_READ_MUST_NOT_REQUIRE_BUILD')
   if outer=='cancel_requested':
    # Exercise the actual stop/reconcile path with native-owner record seams.
    # The execution facade remains unavailable to the current controller.
    from types import SimpleNamespace
    from epm_core import postgres_python_occurrence_control as control
    from epm_core.postgres_access import VerifiedIdentity
    from tests.test_python_occurrence_control import seal,DB,Result
    row={**worker._row.return_value,'occurrence_id':'a'*32,'admission_protocol':1,
      'control_authority':seal()}
    worker._row.return_value=row
    worker._park=mock.Mock(side_effect=lambda scope,c,error:{'status':'cancel_requested','errorCode':error})
    stack.enter_context(mock.patch.object(control,'authorize_control',return_value=(row,VerifiedIdentity('urn:openepm:fixture','controller'))))
    stack.enter_context(mock.patch('epm_core.postgres_connection.connect_postgres',return_value=DB(lambda *a:Result())))
    def native(value):
     if build:
      return SimpleNamespace(build_id=value['buildId'],status=SimpleNamespace(value=value['status']),
       purpose='Plan',attempts=1,claim_generation=2,plan_digest='e'*64 if value['status']=='sealed' else None,
       error_code='PYTHON_BUILD_FAILED' if value['status']=='failed' else None,diagnostics=None)
     from epm_core.python_program_execution import WorkflowRecord,WorkflowStatus,UnitCheckpoint
     from epm_core.persistence_contract import ApplicationScope
     return WorkflowRecord(ApplicationScope('w','a'),'b'*32,'c'*32,'e'*64,2,
       WorkflowStatus(value['status']),tuple(UnitCheckpoint(x['ordinal'],x['jobId'],x['committed'],x['receiptId']) for x in value['checkpoints']))
    owner=mock.Mock()
    owner.read_occurrence_control.side_effect=lambda *a,**kw: native(service.read()) if build else (native(service.read()),object())
    owner.request_cancel_as_task_controller.side_effect=lambda *a,**kw: native(service.cancel())
    constructor=('epm_core.postgres_python_program_repository.PostgresPythonProgramRepository' if build
      else 'epm_core.postgres_python_workflow.PostgresPythonWorkflowStore')
    stack.enter_context(mock.patch(constructor,return_value=owner))
    stack.enter_context(mock.patch('epm_core.python_plan_runner.SealedPlanRunner.advance',side_effect=lambda record,plan:record))
   result=worker.advance_once()
  service.run.assert_not_called();service.execute.assert_not_called()
  service.advance_existing.assert_not_called()
  self.assertEqual(worker._call.call_count,2)
  return result,worker,service

 @staticmethod
 def workflow(status):
  count=2 if status=='published' else 1 if status=='partially_published' else 0
  return {'workflowId':'b'*32,'status':status,'committedUnits':count,
   'remainingUnits':2-count,'unitCount':2,
   'checkpoints':[{'ordinal':i+1,'jobId':str(i+1)*32,'committed':True,
    'receiptId':str(i+1)*32} for i in range(count)]}

 def test_terminal_workflows_are_read_without_repeated_cancel_or_build(self):
  mapping={'published':'published','partially_published':'failed','failed':'failed',
   'cancelled':'cancelled','needs_inspection':'needs_inspection'}
  for outer in ('cancel_requested','running_program'):
   for status,target in mapping.items():
    with self.subTest(outer=outer,status=status):
     value=self.workflow(status);result,worker,service=self.exercise(value,outer=outer)
     if outer=='cancel_requested' and status=='needs_inspection':
      self.assertEqual(result['status'],'cancel_requested');worker._settle.assert_not_called()
      self.assertEqual(result['errorCode'],'PYTHON_SCHEDULE_CANCELLATION_RECOVERY_PARKED')
      continue
     self.assertEqual(result['status'],target)
     retained=worker._settle.call_args.args[4]
     self.assertTrue(all(retained[k]==v for k,v in value.items()))
     service.cancel.assert_not_called();worker._unexpected.assert_not_called()
     self.assertEqual(service.read.call_count,1)
     if status=='partially_published':
      self.assertEqual(result['errorCode'],'PYTHON_SCHEDULE_WORKFLOW_PARTIALLY_PUBLISHED')

 def test_pending_cancellation_is_not_reported_as_finished_or_rearmed(self):
  value=self.workflow('cancel_requested')
  result,worker,service=self.exercise(value)
  self.assertEqual(result['status'],'cancel_requested')
  worker._settle.assert_not_called();service.cancel.assert_not_called()
  worker._phase.assert_called_once()

 def test_live_workflow_cancel_preserves_actual_pending_outcome(self):
  value=self.workflow('running')
  # The read may race progress, but the exact returned control result owns settlement.
  result,owner,service=self.exercise(value)
  self.assertEqual(result['status'],'cancel_requested')
  service.cancel.assert_called_once();owner._settle.assert_not_called()

 def test_workflow_control_reads_and_locks_before_native_cancel(self):
  before=self.workflow('running');after=self.workflow('published')
  result,worker,service=self.exercise(before,
   cancel_error=ValueError('PYTHON_WORKFLOW_CANCEL_NOT_AVAILABLE'),reread=after)
  # The new private read holds the parent through native Cancel. A stale
  # control refusal is bounded, never treated as evidence of completion.
  self.assertEqual(result['status'],'retry')
  self.assertEqual(service.read.call_count,1);self.assertEqual(service.cancel.call_count,1)
  worker._settle.assert_not_called()
  from epm_core.postgres_python_workflow import PostgresPythonWorkflowStore
  self.assertIn('lock_parent=True',inspect.getsource(PostgresPythonWorkflowStore.read_occurrence_control))

 def test_cancel_race_is_not_permission_to_accept_an_unfinished_reread(self):
  value=self.workflow('running')
  result,worker,service=self.exercise(value,
   cancel_error=ValueError('PYTHON_WORKFLOW_CANCEL_NOT_AVAILABLE'),reread=value)
  self.assertEqual(result['status'],'retry');worker._settle.assert_not_called()
  self.assertEqual(service.read.call_count,1)

 def test_authorization_denial_during_cancellation_preserves_parked_intent(self):
  from epm_core.postgres_access import AccessDenied
  for build in (False,True):
   with self.subTest(build=build):
    result,worker,service=self.exercise({},build=build,
     read_error=AccessDenied('private denied scope detail'))
    self.assertEqual(result['status'],'cancel_requested')
    self.assertEqual(result['errorCode'],'PYTHON_SCHEDULE_CONTROL_AUTHORITY_REQUIRED')
    worker._settle.assert_not_called();service.cancel.assert_not_called()
    self.assertNotIn('private',str(result))

 def test_linked_normal_read_denial_does_not_claim_inner_failure(self):
  from epm_core.postgres_access import AccessDenied
  result,worker,service=self.exercise({},outer='running_program',
   read_error=AccessDenied('private current grant detail'))
  self.assertEqual(result['status'],'needs_inspection')
  self.assertEqual(result['errorCode'],'PYTHON_SCHEDULE_WORKFLOW_READ_UNAVAILABLE')
  self.assertIsNone(worker._settle.call_args.args[4])
  service.cancel.assert_not_called();worker._phase.assert_not_called()
  self.assertNotIn('private',str(result))

 def test_build_terminal_and_pending_states_preserve_no_run_boundary(self):
  for status,target in [('sealed','cancelled'),('failed','failed'),
                        ('cancelled','cancelled'),('cancel_requested','cancel_requested')]:
   with self.subTest(status=status):
    value={'buildId':'c'*32,'status':status}
    result,worker,service=self.exercise(value,build=True)
    self.assertEqual(result['status'],target);service.cancel.assert_not_called()
    if status=='cancel_requested':worker._settle.assert_not_called()
    else:self.assertTrue(all(worker._settle.call_args.args[4][k]==v for k,v in value.items()))

 def test_live_build_control_does_not_claim_running_build_stopped(self):
  for status,target in [('accepted','cancelled'),('ready','cancelled'),('running','cancel_requested')]:
   with self.subTest(status=status):
    result,worker,service=self.exercise({'buildId':'c'*32,'status':status},build=True)
    self.assertEqual(result['status'],target);service.cancel.assert_called_once()
    if target=='cancel_requested':worker._settle.assert_not_called()

 def test_build_control_reads_and_locks_before_native_cancel(self):
  result,worker,service=self.exercise({'buildId':'c'*32,'status':'running'},build=True,
   cancel_error=ValueError('PYTHON_BUILD_CANCEL_NOT_AVAILABLE'),
   reread={'buildId':'c'*32,'status':'sealed'})
  self.assertEqual(result['status'],'retry')
  self.assertEqual(service.read.call_count,1);worker._settle.assert_not_called()
  from epm_core.postgres_python_program_repository import PostgresPythonProgramRepository
  self.assertIn('FOR UPDATE OF b',inspect.getsource(PostgresPythonProgramRepository.read_occurrence_control))

 def test_unknown_cancel_failure_is_not_reflected_or_terminally_settled(self):
  result,worker,service=self.exercise(self.workflow('running'),
   cancel_error=ValueError('private token and URL'))
  self.assertEqual(result['status'],'retry');worker._settle.assert_not_called()
  self.assertEqual(service.read.call_count,1)
  self.assertNotIn('private',str(result))


class PythonScheduleOutcomeFenceTests(unittest.TestCase):
 def worker(self):
  worker=PostgresPythonScheduleWorker.__new__(PostgresPythonScheduleWorker)
  worker.worker_id='worker';worker.runtime_dsn='runtime'
  return worker

 def claim(self):
  return {'workspace_id':'w','application_id':'a','schema_epoch':4,
   'occurrence_id':'a'*32,'claim_generation':7,'observed_status':'running_program'}

 def database(self, row, rowcount):
  db=mock.MagicMock()
  db.__enter__.return_value=db
  db.execute.return_value.fetchone.return_value=row
  db.execute.return_value.rowcount=rowcount
  return db

 def test_phase_reads_actual_cancelled_intent_and_keeps_acquired_identity(self):
  from epm_core.persistence_contract import ApplicationScope
  db=self.database(('cancel_requested',),1)
  with mock.patch('epm_core.postgres_python_schedule_worker.connect_postgres',return_value=db):
   result=self.worker()._phase(ApplicationScope('w','a'),self.claim(),
    'running_program',build_id='b'*32,workflow_id='c'*32)
  self.assertEqual(result,'cancel_requested')
  statement,args=db.execute.call_args.args
  self.assertIn("CASE WHEN status='cancel_requested' THEN status ELSE %s END",statement)
  self.assertIn("AND (status=%s OR status=%s OR status='cancel_requested')",statement)
  self.assertEqual(args,('running_program','running_program','w','a','a'*32,7,'worker','w','a',4,
    'running_program','running_program','b'*32,'b'*32,'c'*32,'c'*32))
  self.assertNotIn('build_id=COALESCE',statement)
  self.assertNotIn('workflow_id=COALESCE',statement)
  self.assertIn("THEN clock_timestamp()+interval '1 second' ELSE NULL END",statement)
  self.assertIn("status='cancel_requested' OR %s::text='cancel_requested'",statement)
  self.assertIn('o.next_attempt_at IS NULL OR o.next_attempt_at<=clock_timestamp()', SQL)
  for fence in ('claim_generation=%s','claimant=%s','lease_until>clock_timestamp()',
                'incarnation.schema_epoch=%s',"incarnation.processing_mode='Active'"):
   self.assertIn(fence,statement)

 def test_terminal_settlement_requires_the_observed_status(self):
  from epm_core.persistence_contract import ApplicationScope
  db=self.database(None,1);outcome={'status':'published','committedUnits':2,'remainingUnits':0}
  with mock.patch('epm_core.postgres_python_schedule_worker.connect_postgres',return_value=db):
   result=self.worker()._settle(ApplicationScope('w','a'),self.claim(),'published',None,outcome)
  self.assertEqual(result['status'],'published')
  statement,args=db.execute.call_args.args
  self.assertIn('AND status=%s',statement)
  self.assertEqual(args[-1],'running_program');self.assertEqual(args[2].obj,outcome)
  self.assertEqual(args[3:11],('w','a','a'*32,7,'worker','w','a',4))

 def test_missing_phase_or_settlement_fence_is_never_reported_success(self):
  from epm_core.persistence_contract import ApplicationScope
  for method in ('_phase','_settle'):
   with self.subTest(method=method):
    db=self.database(None,0)
    with mock.patch('epm_core.postgres_python_schedule_worker.connect_postgres',return_value=db), \
      self.assertRaisesRegex(ValueError,'^PYTHON_SCHEDULE_STALE_WORKER_FENCE$'):
     if method=='_phase':self.worker()._phase(ApplicationScope('w','a'),self.claim(),'building')
     else:self.worker()._settle(ApplicationScope('w','a'),self.claim(),'published',None,{})

 def test_advance_does_not_reclassify_stale_settlement_as_retry(self):
  worker=self.worker();worker.admission_factory=mock.Mock()
  claim={**self.claim(),'status':'running_program'}
  worker._call=mock.Mock(side_effect=[claim,{'released':True}])
  worker._row=mock.Mock(return_value={'status':'running_program','workflow_id':'b'*32,'build_id':'c'*32})
  worker._identity=mock.Mock();worker._unexpected=mock.Mock()
  worker._settle=mock.Mock(side_effect=ValueError('PYTHON_SCHEDULE_STALE_WORKER_FENCE'))
  with mock.patch('epm_core.postgres_python_schedule_worker.PostgresPythonRun') as constructor:
   constructor.return_value.read.return_value={'status':'published'}
   with self.assertRaisesRegex(ValueError,'^PYTHON_SCHEDULE_STALE_WORKER_FENCE$'):
    worker.advance_once()
  worker._unexpected.assert_not_called();self.assertEqual(worker._call.call_count,2)

if __name__=='__main__':unittest.main()
