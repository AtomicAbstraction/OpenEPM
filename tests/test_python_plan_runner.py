import unittest

from epm_core.persistence_contract import ApplicationScope
from epm_core.python_plan_runner import (ChildOutcome, SealedPlanRunner,
                                         workflow_request_digest)
from epm_core.python_program_execution import (WorkflowStatus,
    validate_proposed_plan)


SCOPE = ApplicationScope('w', 'a')


class Registry:
    def validate_operation(self, scope, function, arguments): return dict(arguments)


def plan(units=2, operations=1):
    return validate_proposed_plan(SCOPE, {'format': 'openepm-python-plan-v1',
        'units': [{'name': f'u{i}', 'operations': [
            {'languageVersion': 2, 'function': 'facts.numeric.batch',
             'arguments': {'n': n}} for n in range(operations)]}
            for i in range(units)]}, registry=Registry(),
        compiler_version='python-v1')


class Store:
    def __init__(self): self.records = []; self.created = []; self.authorizations=[]
    def create_or_read(self, workflow, **fields):
        self.created.append((workflow, fields)); return workflow
    def compare_and_set(self, current, updated):
        self.records.append((current, updated)); return True
    def recover_child(self,workflow,*,ordinal,operation): return None
    def authorize_publication(self,workflow):
        self.authorizations.append(workflow)
        return {'python_workflow_id':workflow.workflow_id,
            'delegation_id':'delegation-1','delegation_version':1,
            'schedule_id':None,'schedule_state_token':None}


class Admission:
    def __init__(self): self.submitted = []
    def preview(self, scope, program): return {'previewToken': 'signed'}
    def submit(self, scope, program, **kwargs):
        self.submitted.append((program, kwargs))
        return {'jobId': f"job-{len(self.submitted)}"}


class Inspector:
    def __init__(self): self.outcomes = {}; self.cancelled = []
    def inspect(self, scope, job_id): return self.outcomes[job_id]
    def request_cancel(self, scope, job_id): self.cancelled.append(job_id)


class RunnerTests(unittest.TestCase):
    def setUp(self):
        self.store, self.admission, self.inspector = Store(), Admission(), Inspector()
        self.runner = SealedPlanRunner(self.admission, self.store, self.inspector)

    def test_accept_binds_identity_build_and_sealed_digest(self):
        sealed = plan(1); workflow = self.runner.accept(SCOPE,
            workflow_id='c' * 32, build_id='a' * 32, plan=sealed,
            issuer='issuer', subject_id='subject', idempotency_key='request-1')
        self.assertEqual(sealed.digest, workflow.plan_digest)
        fields = self.store.created[0][1]
        self.assertEqual(workflow_request_digest(SCOPE, 'a' * 32,
            sealed.digest, ('issuer', 'subject')), fields['request_digest'])

    def test_rejects_composite_without_transaction_capable_publisher(self):
        with self.assertRaisesRegex(ValueError, 'COMPOSITE_BATCH_INVALID'):
            self.runner.accept(SCOPE, workflow_id='c' * 32,
                build_id='a' * 32, plan=plan(1, 2), issuer='i',
                subject_id='s', idempotency_key='request-1')

    def test_disjoint_numeric_batches_use_one_atomic_child_and_receipt(self):
        operations=[]
        for member in ('A','B'):
            operations.append({'languageVersion':2,
                'function':'facts.numeric.batch','arguments':{'mutations':[{
                    'coordinate':{'Account':member},'op':'set',
                    'value':{'type':'AmountLiteral','decimal':'1'},
                    'expectedChangeId':''}]}})
        sealed=validate_proposed_plan(SCOPE,{'format':'openepm-python-plan-v1',
            'units':[{'name':'atomic','operations':operations}]},
            registry=Registry(),compiler_version='python-v1')
        workflow=self.runner.accept(SCOPE,workflow_id='c'*32,
            build_id='a'*32,plan=sealed,issuer='i',subject_id='s',
            idempotency_key='request-1')
        workflow=self.runner.advance(workflow,sealed)
        self.assertEqual(1,len(self.admission.submitted))
        submitted=self.admission.submitted[0][0]
        self.assertEqual('facts.numeric.batch',submitted['function'])
        self.assertEqual(2,len(submitted['arguments']['mutations']))
        self.assertEqual((),self.admission.submitted[0][1]['depends_on_job_ids'])
        self.assertEqual(2,len(self.store.authorizations))
        self.assertEqual('delegation-1',self.admission.submitted[0][1][
            '_execution_authority']['delegation_id'])
        self.inspector.outcomes['job-1']=ChildOutcome(
            'job-1','published','one-atomic-receipt')
        finished=self.runner.advance(workflow,sealed)
        self.assertEqual(WorkflowStatus.PUBLISHED,finished.status)
        self.assertEqual('one-atomic-receipt',finished.checkpoints[0].receipt_id)

    def test_detail_and_exact_total_use_one_atomic_child(self):
        operation={'languageVersion':2,'function':'facts.line-detail.replace',
            'arguments':{'coordinate':{'Account':'A'},
                'items':[{'description':'units','amount':'0.00000000'}],
                'expectedCellChangeId':'','expectedDetailChangeId':''}}
        sealed=validate_proposed_plan(SCOPE,{'format':'openepm-python-plan-v1',
            'units':[{'name':'detail-and-total','operations':[operation]}]},
            registry=Registry(),compiler_version='python-v1')
        workflow=self.runner.accept(SCOPE,workflow_id='c'*32,
            build_id='a'*32,plan=sealed,issuer='i',subject_id='s',
            idempotency_key='request-detail')
        workflow=self.runner.advance(workflow,sealed)
        self.assertEqual(operation,self.admission.submitted[0][0])
        self.assertEqual(1,len(workflow.checkpoints))

    def test_composite_rejects_overlap_and_mixed_publishers(self):
        mutation={'coordinate':{'Account':'A'},'op':'clear','expectedChangeId':''}
        same=[{'languageVersion':2,'function':'facts.numeric.batch',
               'arguments':{'mutations':[mutation]}} for _ in range(2)]
        sealed=validate_proposed_plan(SCOPE,{'format':'openepm-python-plan-v1',
            'units':[{'name':'atomic','operations':same}]},registry=Registry(),
            compiler_version='python-v1')
        with self.assertRaisesRegex(ValueError,'COORDINATE_OVERLAP'):
            self.runner.accept(SCOPE,workflow_id='c'*32,build_id='a'*32,
                plan=sealed,issuer='i',subject_id='s',idempotency_key='request-1')
        mixed=[same[0],{'languageVersion':2,'function':'facts.text.batch',
            'arguments':{'mutations':[{'coordinate':{'Account':'B'},'op':'clear',
                                      'expectedChangeId':''}]}}]
        sealed=validate_proposed_plan(SCOPE,{'format':'openepm-python-plan-v1',
            'units':[{'name':'atomic','operations':mixed}]},registry=Registry(),
            compiler_version='python-v1')
        with self.assertRaisesRegex(ValueError,'PUBLISHER_UNAVAILABLE'):
            self.runner.accept(SCOPE,workflow_id='c'*32,build_id='a'*32,
                plan=sealed,issuer='i',subject_id='s',idempotency_key='request-1')

    def test_numeric_text_and_detail_use_one_composite_child(self):
        operations=[
            {'languageVersion':2,'function':'facts.numeric.batch',
             'arguments':{'mutations':[{'coordinate':{'Account':'Amount'},
                'op':'set','value':{'type':'AmountLiteral','decimal':'2.5'},
                'expectedChangeId':''}]}},
            {'languageVersion':2,'function':'facts.text.batch',
             'arguments':{'mutations':[{'coordinate':{'Account':'Comment'},
                'op':'set','value':{'type':'TextLiteral','text':'ready'},
                'expectedChangeId':''}]}},
            {'languageVersion':2,'function':'facts.line-detail.replace',
             'arguments':{'coordinate':{'Account':'Detail'},
                'items':[{'description':'part','amount':'2.50000000'}],
                'expectedCellChangeId':'','expectedDetailChangeId':''}},
        ]
        sealed=validate_proposed_plan(SCOPE,{
            'format':'openepm-python-plan-v1',
            'units':[{'name':'mixed-atomic','operations':operations}]},
            registry=Registry(),compiler_version='python-v1')
        workflow=self.runner.accept(SCOPE,workflow_id='c'*32,
            build_id='a'*32,plan=sealed,issuer='i',subject_id='s',
            idempotency_key='request-composite')
        self.runner.advance(workflow,sealed)
        self.assertEqual(1,len(self.admission.submitted))
        submitted=self.admission.submitted[0][0]
        self.assertEqual('facts.composite.batch',submitted['function'])
        self.assertEqual(operations,submitted['arguments']['operations'])

    def test_advances_only_after_durable_receipt(self):
        sealed = plan(2); workflow = self.runner.accept(SCOPE,
            workflow_id='c' * 32, build_id='a' * 32, plan=sealed,
            issuer='i', subject_id='s', idempotency_key='request-1')
        workflow = self.runner.advance(workflow, sealed)
        self.assertEqual('job-1', workflow.checkpoints[0].job_id)
        self.assertEqual((), self.admission.submitted[0][1]['depends_on_job_ids'])
        self.inspector.outcomes['job-1'] = ChildOutcome('job-1', 'running')
        self.assertEqual(workflow, self.runner.advance(workflow, sealed))
        self.inspector.outcomes['job-1'] = ChildOutcome('job-1', 'published', 'receipt-1')
        workflow = self.runner.advance(workflow, sealed)
        self.assertEqual('job-2', workflow.checkpoints[1].job_id)
        self.assertEqual(('job-1',), self.admission.submitted[1][1]['depends_on_job_ids'])
        self.inspector.outcomes['job-2'] = ChildOutcome('job-2', 'published', 'receipt-2')
        workflow = self.runner.advance(workflow, sealed)
        self.assertEqual(WorkflowStatus.PUBLISHED, workflow.status)

    def test_failure_and_cancel_retain_committed_checkpoint(self):
        sealed = plan(2); workflow = self.runner.accept(SCOPE,
            workflow_id='c' * 32, build_id='a' * 32, plan=sealed,
            issuer='i', subject_id='s', idempotency_key='request-1')
        workflow = self.runner.advance(workflow, sealed)
        self.inspector.outcomes['job-1'] = ChildOutcome('job-1', 'published', 'r1')
        workflow = self.runner.advance(workflow, sealed)
        requested = self.runner.request_cancel(workflow)
        self.assertEqual(['job-2'], self.inspector.cancelled)
        self.runner.request_cancel(requested)
        self.assertEqual(['job-2','job-2'],self.inspector.cancelled)
        self.inspector.outcomes['job-2'] = ChildOutcome('job-2', 'cancelled')
        settled = self.runner.advance(requested, sealed)
        self.assertEqual(WorkflowStatus.PARTIALLY_PUBLISHED, settled.status)
        self.assertEqual('r1', settled.checkpoints[0].receipt_id)

    def test_cancelled_first_child_settles_cancelled_not_failed(self):
        sealed=plan(1);workflow=self.runner.accept(SCOPE,
            workflow_id='c'*32,build_id='a'*32,plan=sealed,issuer='i',
            subject_id='s',idempotency_key='request-1')
        workflow=self.runner.advance(workflow,sealed)
        requested=self.runner.request_cancel(workflow)
        self.inspector.outcomes['job-1']=ChildOutcome('job-1','cancelled')
        settled=self.runner.advance(requested,sealed)
        self.assertEqual(WorkflowStatus.CANCELLED,settled.status)

    def test_lost_submit_response_replays_exact_admission_before_checkpoint(self):
        sealed=plan(1);workflow=self.runner.accept(SCOPE,
            workflow_id='c'*32,build_id='a'*32,plan=sealed,
            issuer='i',subject_id='s',idempotency_key='request-1')
        workflow=workflow.start()
        self.store.recover_child=lambda *args,**kwargs: __import__(
            'epm_core.python_program_execution',fromlist=['UnitCheckpoint']).UnitCheckpoint(
                1,'existing-job',False)
        def replay(scope,program,**kwargs):
            self.admission.submitted.append((program,kwargs))
            return {'jobId':'existing-job','duplicate':True}
        self.admission.submit=replay
        recovered=self.runner.advance(workflow,sealed)
        self.assertEqual('existing-job',recovered.checkpoints[0].job_id)
        self.assertEqual('facts.numeric.batch',
                         self.admission.submitted[0][0]['function'])
        self.assertEqual(2,len(self.store.authorizations))

    def test_revocation_between_preview_and_submit_blocks_child(self):
        sealed=plan(1);workflow=self.runner.accept(SCOPE,
            workflow_id='c'*32,build_id='a'*32,plan=sealed,
            issuer='i',subject_id='s',idempotency_key='request-1')
        calls=0
        def authorize(current):
            nonlocal calls
            calls += 1
            if calls == 2: raise ValueError('PYTHON_EXECUTION_DELEGATION_INVALID')
        self.store.authorize_publication=authorize
        with self.assertRaisesRegex(ValueError,'DELEGATION_INVALID'):
            self.runner.advance(workflow,sealed)
        self.assertEqual([],self.admission.submitted)


if __name__ == '__main__': unittest.main()
