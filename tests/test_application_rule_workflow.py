from types import SimpleNamespace
import unittest
from unittest import mock

from epm_core.persistence_contract import ApplicationScope
from epm_core.postgres_access import AccessDecision, VerifiedIdentity
from epm_core.postgres_application_rule_workflow import (
    PostgresApplicationRuleRun,_admitted_tail_ordinal,_wire,parse_program,
    workflow_id)
from epm_core.postgres_application_rules import (
    RUN,RUN_CANCEL,RUN_READ,RUN_RECONCILE)
from epm_core.python_plan_runner import SealedPlanRunner
from epm_core.python_program_execution import (
    WorkflowRecord,WorkflowStatus,validate_proposed_plan)


SCOPE=ApplicationScope('workspace','application')
IDENTITY=VerifiedIdentity('https://issuer.example','subject')


class Registry:
    def validate_operation(self,scope,function,arguments):return dict(arguments)


class WorkflowWireTests(unittest.TestCase):
    def test_read_accepts_only_one_contiguous_admitted_tail(self):
        self.assertIsNone(_admitted_tail_ordinal({},{}))
        self.assertEqual(2,_admitted_tail_ordinal(
            {1:{'jobId':'job-1'}},{1:{'job_id':'job-1'},2:{'job_id':'job-2'}}))
        for checkpoints,children in (
                ({2:{}},{2:{}}),
                ({1:{}},{1:{},3:{}}),
                ({1:{}},{1:{},2:{},3:{}})):
            with self.subTest(checkpoints=checkpoints,children=children), \
                    self.assertRaisesRegex(ValueError,
                        '^APPLICATION_RULE_WORKFLOW_CHILD_CONFLICT$'):
                _admitted_tail_ordinal(checkpoints,children)

    def test_partial_rule_run_reports_exact_remaining_units(self):
        from epm_core.python_program_execution import UnitCheckpoint
        record=WorkflowRecord(SCOPE,'c'*32,'a'*32,'d'*64,2,
            WorkflowStatus.PARTIALLY_PUBLISHED,
            (UnitCheckpoint(1,'job-1',True,'receipt-1'),
             UnitCheckpoint(2,'job-2',False)))
        value=_wire(record,rule_id='rule',state_token='e'*64)
        self.assertEqual((2,1,1),(value['unitCount'],
            value['committedUnits'],value['remainingUnits']))


class Store:
    def __init__(self,plan):self.authorized=0;self.plan=plan
    @staticmethod
    def child_idempotency_key(workflow,ordinal):
        return f'rule-{workflow.workflow_id}-{ordinal}'
    def create_or_read(self,workflow,**kwargs):return workflow
    def compare_and_set(self,current,updated):return True
    def recover_child(self,*args,**kwargs):return None
    def authorize_publication(self,workflow):
        from epm_core.postgres_jobs import _canonical_digest
        self.authorized+=1
        ordinal=len(workflow.checkpoints)+1
        return {'application_rule_workflow_id':workflow.workflow_id,'unit_ordinal':ordinal,
            'sealed_plan_digest':self.plan.digest,'public_operation_digest':_canonical_digest(
                SealedPlanRunner._atomic_operation(self.plan.canonical_plan['units'][ordinal-1])),
            'owner_certificate_digest':'c'*64}


class Admission:
    def __init__(self):self.submission=None
    def preview(self,scope,program):return {'previewToken':'token'}
    def submit(self,scope,program,**kwargs):
        self.submission=kwargs;return {'jobId':'job-1'}


class Inspector:
    def inspect(self,*args):raise AssertionError
    def request_cancel(self,*args):raise AssertionError


class ApplicationRuleWorkflowTests(unittest.TestCase):
    def test_preparation_has_no_durable_effect_and_submission_rechecks_current_state(self):
        service=PostgresApplicationRuleRun.__new__(PostgresApplicationRuleRun)
        service.identity=IDENTITY
        service.language=SimpleNamespace(preview_secret=b's'*32)
        service.rules=mock.Mock()
        service.store=mock.Mock(dsn='unused')
        service.runner=mock.Mock()
        pin={'stateToken':'a'*64,'programDigest':'b'*64,
             'metadataRevision':2,'policyRevision':3,'schemaEpoch':4}
        service.rules._published_snapshot.return_value=({},pin)
        service.store.read_by_idempotency_key.return_value=None
        with mock.patch('epm_core.postgres_application_rule_workflow.PostgresPythonBuildOperationValidator') as validator:
            sealed=service.prepare(SCOPE,'ratio',bindings={'divisor':'2'},
                expected_state_token='a'*64,expected_program_digest='b'*64)
            self.assertIs(sealed,service.rules.seal_published.return_value)
            service.rules.seal_published.assert_called_once_with(SCOPE,'ratio',registry=validator.return_value,
                bindings={'divisor':'2'},compiler_version='application-rule-v1',
                expected_state_token='a'*64,expected_program_digest='b'*64)
            self.assertEqual(service.store.mock_calls,[])
            self.assertEqual(service.runner.mock_calls,[])
            service.rules._published_snapshot.side_effect=ValueError('APPLICATION_RULE_EXPECTED_STATE_MISMATCH')
            with self.assertRaisesRegex(ValueError,'^APPLICATION_RULE_EXPECTED_STATE_MISMATCH$'):
                service.run(SCOPE,'ratio',bindings={'divisor':'2'},idempotency_key='request-001',
                    expected_state_token='a'*64,expected_program_digest='b'*64)
        service.store.create_or_read_rule.assert_not_called()
        service.runner.advance.assert_not_called()

    def test_original_lookup_never_seals_or_advances_and_checks_original_pins(self):
        from epm_core.postgres_jobs import _canonical_digest
        service=PostgresApplicationRuleRun.__new__(PostgresApplicationRuleRun)
        service.store=mock.Mock()
        service.rules=mock.Mock()
        service.runner=mock.Mock()
        service.store.read_by_idempotency_key.return_value=None
        self.assertIsNone(service.replay(SCOPE,'rule-1',idempotency_key='original-key'))
        record=WorkflowRecord(SCOPE,'a'*32,'b'*32,'c'*64,1,WorkflowStatus.NEEDS_INSPECTION)
        metadata={'bindingRequestDigest':_canonical_digest({'Seed':'10'}),
                  'programDigest':'e'*64,'bindings':{'Seed':'10'},'bindingDigest':'f'*64}
        service.store.read_by_idempotency_key.return_value=('rule-1','d'*64,record,metadata)
        arguments={'bindings':{'Seed':'10'},'idempotency_key':'original-key',
                   'expected_state_token':'d'*64,'expected_program_digest':'e'*64}
        expected=service.replay(SCOPE,'rule-1',**arguments)
        self.assertEqual(expected['status'],'needs_inspection')
        self.assertEqual(service.run(SCOPE,'rule-1',**arguments),expected)
        self.assertNotIn('programDigest',expected)
        for changed in ({'rule_id':'other'}, {'bindings':{'Seed':'11'}},
                        {'expected_state_token':'0'*64}, {'expected_program_digest':'0'*64}):
            values={'rule_id':'rule-1',**arguments,**changed}
            with self.subTest(changed=changed), self.assertRaisesRegex(
                    ValueError,'APPLICATION_RULE_WORKFLOW_IDEMPOTENCY_CONFLICT'):
                service.replay(SCOPE,**values)
        self.assertEqual(service.rules.mock_calls,[])
        self.assertEqual(service.runner.mock_calls,[])
        service.store.create_or_read_rule.assert_not_called()

    def test_public_programs_are_exact_and_bounded(self):
        self.assertEqual({'ruleId':'rule-1','bindings':{}},parse_program({
            'languageVersion':2,'function':RUN,
            'arguments':{'ruleId':'rule-1'}},RUN))
        self.assertEqual({'ruleId':'rule-1','bindings':{'Seed':'10'}},
            parse_program({'languageVersion':2,'function':RUN,
                'arguments':{'ruleId':'rule-1','bindings':{'Seed':'10'}}},RUN))
        self.assertEqual({'ruleId':'rule-1','bindings':{},
            'expectedStateToken':'a'*64,'expectedProgramDigest':'b'*64},
            parse_program({'languageVersion':2,'function':RUN,
                'arguments':{'ruleId':'rule-1',
                    'expectedStateToken':'a'*64,
                    'expectedProgramDigest':'b'*64}},RUN))
        for function in (RUN_READ,RUN_CANCEL,RUN_RECONCILE):
            self.assertEqual('a'*32,parse_program({'languageVersion':2,
                'function':function,'arguments':{'workflowId':'a'*32}},
                function))
        original = {'program': {'languageVersion': 2, 'function': RUN,
                                'arguments': {'ruleId': 'rule-1'}},
                    'idempotencyKey': 'oa1_fixture'}
        self.assertEqual(original, parse_program({'languageVersion': 2, 'function': RUN_READ,
            'arguments': {'originalRequest': original}}, RUN_READ))
        invalid_reads = (
            {},
            {'originalRequest': original, 'workflowId': 'a'*32},
            {'originalRequest': {**original, 'idempotencyKey': 'legacy-key'}},
            {'originalRequest': {**original, 'confirmed': True}},
            {'originalRequest': {**original, 'program': {**original['program'], 'function': RUN_CANCEL}}},
        )
        for arguments in invalid_reads:
            with self.subTest(arguments=arguments), self.assertRaisesRegex(ValueError, 'PROGRAM_INVALID'):
                parse_program({'languageVersion': 2, 'function': RUN_READ, 'arguments': arguments}, RUN_READ)
        with self.assertRaisesRegex(ValueError,'PROGRAM_INVALID'):
            parse_program({'languageVersion':2,'function':RUN,
                'arguments':{'workflowId':'a'*32}},RUN)
        with self.assertRaisesRegex(ValueError,'PROGRAM_INVALID'):
            parse_program({'languageVersion':2,'function':RUN,
                'arguments':{'ruleId':'rule-1','expectedVersion':1,
                    'expectedProgramDigest':'b'*64}},RUN)

    def test_identity_and_key_produce_stable_scoped_workflow_id(self):
        self.assertEqual(workflow_id(SCOPE,IDENTITY,'request-001',schema_epoch=1,plan_digest='a'*64),
                         workflow_id(SCOPE,IDENTITY,'request-001',schema_epoch=1,plan_digest='a'*64))
        self.assertNotEqual(workflow_id(SCOPE,IDENTITY,'request-001',schema_epoch=1,plan_digest='a'*64),
                            workflow_id(SCOPE,IDENTITY,'request-002',schema_epoch=1,plan_digest='a'*64))

    def test_generic_rule_submits_own_child_key_and_private_rule_context(self):
        plan=validate_proposed_plan(SCOPE,{'format':'openepm-python-plan-v1',
            'units':[{'name':'step-1','operations':[{'languageVersion':2,
                'function':'facts.numeric.batch','arguments':{'mutations':[
                    {'coordinate':{'Account':'A'},'op':'clear',
                     'expectedChangeId':''}]}}]}]},registry=Registry(),
            compiler_version='application-rule-v1')
        store,admission=Store(plan),Admission()
        runner=SealedPlanRunner(admission,store,Inspector())
        workflow=runner.accept(SCOPE,workflow_id='a'*32,
            build_id=plan.digest[:32],plan=plan,issuer=IDENTITY.issuer,
            subject_id=IDENTITY.subject_id,idempotency_key='request-001')
        advanced=runner.advance(workflow,plan)
        self.assertEqual('job-1',advanced.checkpoints[0].job_id)
        self.assertEqual('rule-'+'a'*32+'-1',
                         admission.submission['idempotency_key'])
        self.assertEqual({'application_rule_workflow_id','unit_ordinal','sealed_plan_digest',
            'public_operation_digest','owner_certificate_digest'},set(admission.submission['_execution_authority']))
        self.assertEqual(plan.digest,admission.submission['_execution_authority']['sealed_plan_digest'])
        self.assertEqual(2,store.authorized)

    def test_initial_worker_race_returns_authoritative_durable_state(self):
        sealed_plan=validate_proposed_plan(SCOPE,{
            'format':'openepm-python-plan-v1','units':[{
                'name':'step-1','operations':[{'languageVersion':2,
                    'function':'facts.numeric.batch','arguments':{
                        'mutations':[{'coordinate':{'Account':'A'},
                            'op':'clear','expectedChangeId':''}]}}]}]},
            registry=Registry(),compiler_version='application-rule-v1')
        expected_id=workflow_id(SCOPE,IDENTITY,'request-001',schema_epoch=1,plan_digest=sealed_plan.digest)
        accepted=WorkflowRecord(SCOPE,expected_id,sealed_plan.digest[:32],
            sealed_plan.digest,sealed_plan.unit_count)
        running=WorkflowRecord(SCOPE,expected_id,sealed_plan.digest[:32],
            sealed_plan.digest,sealed_plan.unit_count,WorkflowStatus.RUNNING)
        service=PostgresApplicationRuleRun.__new__(PostgresApplicationRuleRun)
        service.identity=IDENTITY
        service.language=SimpleNamespace(preview_secret=b'preview')
        service.rules=mock.Mock()
        service.store=mock.Mock(dsn='postgresql://unused')
        service.runner=mock.Mock()
        pin={'ruleId':'rule-1','stateToken':'a'*64,'programDigest':'b'*64,
             'metadataRevision':0,'policyRevision':0,'schemaEpoch':1}
        sealed=SimpleNamespace(plan=sealed_plan,pin=pin,
                               binding_request_digest='c'*64)
        service.rules._published_snapshot.return_value=({},pin)
        service.rules.seal_published.return_value=sealed
        service.store.read_by_idempotency_key.return_value=None
        service.store.create_or_read_rule.return_value=accepted
        service.runner.advance.side_effect=ValueError(
            'PYTHON_WORKFLOW_STALE_CONTROL_STATE')
        service.store.read.return_value=running
        with mock.patch(
                'epm_core.postgres_application_rule_workflow.'
                'PostgresPythonBuildOperationValidator'):
            result=service.run(SCOPE,'rule-1',bindings={},
                               idempotency_key='request-001')
        self.assertEqual('running',result['status'])
        service.store.read.assert_called_once_with(SCOPE,expected_id)


class ApplicationRuleProducerAdmissionTests(unittest.TestCase):
    def setUp(self):
        from epm_core import postgres_application_rule_workflow as module
        from epm_core.postgres_jobs import _canonical_digest
        self.module = module
        self.plan = validate_proposed_plan(SCOPE, {'format': 'openepm-python-plan-v1',
            'units': [{'name': f'step-{index}', 'operations': [{'languageVersion': 2,
                'function': 'facts.numeric.batch', 'arguments': {'mutations': [{
                    'coordinate': {'Account': f'A{index}'}, 'op': 'clear',
                    'expectedChangeId': ''}]}}]} for index in (1, 2)]},
            registry=Registry(), compiler_version='application-rule-v1')
        self.definition = {'format': 'openepm-application-rule-v1', 'name': 'Owned rule',
            'units': self.plan.canonical_plan['units']}
        program = {'languageVersion': 2, 'function': 'application.rule.plan',
            'arguments': self.definition}
        self.certificate = {'compiledDigest': _canonical_digest(program), 'acceptance': 'current'}
        self.owner = {'rule_id': 'rule-1', 'definition_kind': 'ApplicationRule',
            'state_token': 'a' * 64, 'program': program,
            'program_digest': _canonical_digest(program), 'current_certificate': self.certificate,
            'status': 'Active', 'ownership_state': 'Source', 'metadata_revision': 7}
        self.state = {'metadata_revision': 7, 'policy_revision': 13, 'schema_epoch': 368}
        self.row = {'workspace_id': SCOPE.workspace_id, 'application_id': SCOPE.application_id,
            'workflow_id': 'f' * 32, 'issuer': IDENTITY.issuer, 'subject_id': IDENTITY.subject_id,
            'rule_id': 'rule-1', 'rule_state_token': self.owner['state_token'],
            'program_digest': self.owner['program_digest'],
            'owner_certificate_digest': _canonical_digest(self.certificate),
            'sealed_plan': self.plan.canonical_plan, 'plan_digest': self.plan.digest,
            'compiler_version': self.plan.compiler_version, 'status': 'running',
            'execution_origin_kind': 'direct', 'schedule_authority': None,
            'expected_metadata_revision': 7, 'expected_policy_revision': 13,
            'expected_schema_epoch': 368, 'claimant': None,
            'authorization_scope_digest': 'd' * 64,
            'result': {'unitCount': 2, 'checkpoints': []}}
        self.linked_job = None
        self.prior = None
        self.inserted = []
        self.updates = 0
        self.db = mock.MagicMock()
        self.db.execute.side_effect = self.execute
        connection = self.enterContext(mock.patch.object(module, 'connect_postgres'))
        connection.return_value.__enter__.return_value = self.db
        self.enterContext(mock.patch.object(module, 'configure_statement_timeout'))
        self.enterContext(mock.patch.object(module.PostgresAccessChecker, 'lock_workspace'))
        self.store = module.PostgresApplicationRuleWorkflowStore('unused', identity=IDENTITY)
        self.enterContext(mock.patch.object(self.store, '_scope'))
        self.authorize = self.enterContext(mock.patch.object(self.store, '_authorize',
            return_value=AccessDecision("Planner", False, IDENTITY.groups)))
        self.authority_scope = self.enterContext(mock.patch.object(self.store,
            '_assert_authorization_scope', return_value='d' * 64))
        self.enterContext(mock.patch.object(self.store, '_authorization_scope_digest', return_value='d' * 64))
        self.lifecycle = self.enterContext(mock.patch(
            'epm_core.postgres_definition_lifecycle.assert_current_executable'))

    def execute(self, sql, parameters=()):
        result = mock.Mock(rowcount=1)
        if sql.startswith('SET TRANSACTION'):
            return result
        if 'FROM epm.application_rule_workflow_child' in sql:
            result.fetchone.return_value = (None if self.linked_job is None
                else {'job_id': self.linked_job})
        elif 'SELECT * FROM epm.application_rule_workflow' in sql:
            result.fetchone.return_value = self.prior if 'idempotency_key=%s' in sql else self.row
        elif 'FROM epm.application_schedule_occurrence o' in sql:
            result.fetchall.return_value = []
        elif 'FROM epm.application_state' in sql:
            result.fetchone.return_value = self.state
        elif 'FROM epm.expression_rule_definition' in sql:
            result.fetchone.return_value = self.owner
        elif 'INSERT INTO epm.application_rule_workflow(' in sql:
            self.assertEqual(sql.count('%s'), len(parameters))
            fields = sql[sql.index('(') + 1:sql.index(')')].replace('\n', '').replace(' ', '').split(',')
            values = list(parameters)
            values.insert(fields.index('status'), 'accepted')
            inserted = dict(zip(fields, values, strict=True))
            self.inserted.append(inserted)
            result.fetchone.return_value = {**self.row, 'status': 'accepted'}
        elif 'UPDATE epm.application_rule_workflow SET' in sql:
            self.updates += 1
        else:
            raise AssertionError(sql)
        return result

    def record(self, *, checkpoints=(), status=WorkflowStatus.RUNNING):
        return WorkflowRecord(SCOPE, self.row['workflow_id'], self.row['plan_digest'][:32],
            self.row['plan_digest'], self.row['result']['unitCount'], status, tuple(checkpoints))

    def set_checkpoints(self, checkpoints, *, status=WorkflowStatus.RUNNING):
        self.row['status'] = status.value
        self.row['result']['checkpoints'] = [{'ordinal': item.ordinal, 'jobId': item.job_id,
            'committed': item.committed, 'receiptId': item.receipt_id} for item in checkpoints]
        return self.record(checkpoints=checkpoints, status=status)

    def test_authorization_derives_exact_next_operation_and_owner_certificate_from_persisted_plan(self):
        from epm_core.postgres_jobs import _canonical_digest
        from epm_core.python_program_execution import UnitCheckpoint
        workflow = self.set_checkpoints([UnitCheckpoint(1, '1' * 32, True, '1' * 32)])
        context = self.store.authorize_publication(workflow)
        self.assertEqual({'application_rule_workflow_id': workflow.workflow_id,
            'unit_ordinal': 2, 'sealed_plan_digest': self.plan.digest,
            'public_operation_digest': _canonical_digest(
                self.plan.canonical_plan['units'][1]['operations'][0]),
            'owner_certificate_digest': self.row['owner_certificate_digest']}, context)
        self.lifecycle.assert_called_once_with(self.db, SCOPE, self.owner)
        self.authorize.assert_called_once_with(self.db, SCOPE)
        self.authority_scope.assert_called_once()
        self.assertEqual(([], 0), (self.inserted, self.updates))

    def test_certificate_replacement_or_unresolved_workflow_cannot_receive_admission_context(self):
        original = self.row['owner_certificate_digest']
        for value in (None, 'e' * 64):
            with self.subTest(digest=value):
                self.row['owner_certificate_digest'] = value
                with self.assertRaisesRegex(ValueError, '^APPLICATION_RULE_WORKFLOW_OWNER_CERTIFICATE_STALE$'):
                    self.store.authorize_publication(self.record())
        self.row['owner_certificate_digest'] = original
        self.owner['current_certificate'] = {**self.certificate, 'revalidated': True}
        with self.assertRaisesRegex(ValueError, '^APPLICATION_RULE_WORKFLOW_OWNER_CERTIFICATE_STALE$'):
            self.store.authorize_publication(self.record())

    def test_shared_lifecycle_global_pin_and_current_grant_failures_propagate(self):
        from epm_core.postgres_access import AccessDenied
        self.lifecycle.side_effect = ValueError('DEFINITION_CURRENT_VALIDATION_REQUIRED:source_environment_stale')
        with self.assertRaisesRegex(ValueError, 'source_environment_stale'):
            self.store.authorize_publication(self.record())
        self.lifecycle.side_effect = None
        for field in ('metadata_revision', 'policy_revision', 'schema_epoch'):
            with self.subTest(field=field):
                before = self.state[field]
                self.state[field] += 1
                with self.assertRaisesRegex(ValueError, '^APPLICATION_RULE_WORKFLOW_CONTEXT_STALE$'):
                    self.store.authorize_publication(self.record())
                self.state[field] = before
        self.authorize.side_effect = AccessDenied('revoked')
        with self.assertRaisesRegex(AccessDenied, 'revoked'):
            self.store.authorize_publication(self.record())

    def test_actor_control_state_pending_or_finished_workflow_cannot_mint_next_context(self):
        from epm_core.python_program_execution import UnitCheckpoint
        workflow = self.record()
        self.row['issuer'] = 'another-issuer'
        with self.assertRaisesRegex(ValueError, '^PYTHON_WORKFLOW_STALE_CONTROL_STATE$'):
            self.store.authorize_publication(workflow)
        self.row['issuer'] = IDENTITY.issuer
        self.set_checkpoints([UnitCheckpoint(1, '1' * 32, True, '1' * 32)])
        with self.assertRaisesRegex(ValueError, '^PYTHON_WORKFLOW_STALE_CONTROL_STATE$'):
            self.store.authorize_publication(workflow)
        for points, state in (([UnitCheckpoint(1, '1' * 32, False)], WorkflowStatus.RUNNING),
                ([UnitCheckpoint(i, str(i) * 32, True, str(i) * 32) for i in (1, 2)],
                    WorkflowStatus.PUBLISHED)):
            current = self.set_checkpoints(points, status=state)
            with self.assertRaisesRegex(ValueError, '^APPLICATION_RULE_WORKFLOW_CHILD_ADMISSION_INVALID$'):
                self.store.authorize_publication(current)

    def test_full_stored_plan_hash_and_current_purpose_are_rechecked(self):
        from copy import deepcopy
        from hashlib import sha256
        import json
        self.row['sealed_plan'] = deepcopy(self.row['sealed_plan'])
        self.row['sealed_plan']['units'][1]['operations'][0]['arguments']['mutations'][0]['coordinate']['Account'] = 'Changed'
        with self.assertRaisesRegex(ValueError, 'DIGEST_MISMATCH'):
            self.store.authorize_publication(self.record())
        self.row['sealed_plan']['units'][1]['operations'][0] = {
            'languageVersion': 2, 'function': 'facts.projections.rebuild', 'arguments': {}}
        raw = json.dumps(self.row['sealed_plan'], sort_keys=True, separators=(',', ':'), ensure_ascii=True).encode('ascii')
        self.row['plan_digest'] = sha256(raw).hexdigest()
        with self.assertRaisesRegex(ValueError, '^PYTHON_SOURCE_FUNCTION_FORBIDDEN$'):
            self.store.authorize_publication(self.record())

    def test_new_workflow_persists_exact_owner_certificate_and_replay_refuses_a_different_one(self):
        from epm_core.postgres_application_rules import SealedApplicationRule
        pin = {'ruleId': 'rule-1', 'stateToken': self.owner['state_token'],
            'programDigest': self.owner['program_digest'], 'metadataRevision': 7,
            'policyRevision': 13, 'schemaEpoch': 368,
            'owner_certificate_digest': self.row['owner_certificate_digest']}
        sealed = SealedApplicationRule(self.plan, pin)
        workflow = self.record(status=WorkflowStatus.ACCEPTED)
        with mock.patch.object(self.module, 'durable_authority_fields', return_value=(123, 'HumanToken')):
            accepted = self.store.create_or_read_rule(workflow, sealed,
                idempotency_key='request-001', request_digest='e' * 64)
        self.assertEqual(workflow, accepted)
        self.assertEqual(pin['owner_certificate_digest'], self.inserted[0]['owner_certificate_digest'])
        self.prior = {**self.row, 'status': 'accepted', 'request_digest': 'e' * 64}
        replay = self.store.create_or_read_rule(workflow, sealed,
            idempotency_key='request-001', request_digest='e' * 64)
        self.assertEqual(workflow, replay)
        self.prior['owner_certificate_digest'] = '0' * 64
        with self.assertRaisesRegex(ValueError, '^APPLICATION_RULE_WORKFLOW_IDEMPOTENCY_CONFLICT$'):
            self.store.create_or_read_rule(workflow, sealed,
                idempotency_key='request-001', request_digest='e' * 64)
        self.assertEqual(1, len(self.inserted))

    def test_new_workflow_seals_current_effective_groups_instead_of_stale_token_claims(self):
        from epm_core.postgres_access import AccessDecision
        from epm_core.postgres_application_rules import SealedApplicationRule
        self.store.identity = VerifiedIdentity(IDENTITY.issuer, IDENTITY.subject_id,
            ('active-group', 'revoked-group'), issued_at=123)
        pin = {'ruleId': 'rule-1', 'stateToken': self.owner['state_token'],
            'programDigest': self.owner['program_digest'], 'metadataRevision': 7,
            'policyRevision': 13, 'schemaEpoch': 368,
            'owner_certificate_digest': self.row['owner_certificate_digest']}
        sealed = SealedApplicationRule(self.plan, pin)
        for index, groups in enumerate((('active-group',), ())):
            with self.subTest(effective_groups=groups):
                self.authorize.return_value = AccessDecision('Planner', False, groups)
                self.store.create_or_read_rule(self.record(status=WorkflowStatus.ACCEPTED), sealed,
                    idempotency_key=f'current-groups-{index}', request_digest='e' * 64)
                self.assertEqual(list(groups), self.inserted[-1]['verified_groups'])
                self.assertNotIn('revoked-group', self.inserted[-1]['verified_groups'])

    def test_checkpoint_requires_admission_link_and_never_creates_or_repairs_it(self):
        from epm_core.python_program_execution import UnitCheckpoint
        current = self.record()
        updated = current.checkpoint(UnitCheckpoint(1, '1' * 32, False))
        for linked in (None, '2' * 32):
            with self.subTest(linked=linked):
                self.linked_job = linked
                with self.assertRaisesRegex(ValueError, '^APPLICATION_RULE_WORKFLOW_CHILD_CONFLICT$'):
                    self.store.compare_and_set(current, updated)
                self.assertEqual(0, self.updates)
        self.linked_job = '1' * 32
        self.assertTrue(self.store.compare_and_set(current, updated))
        self.assertEqual(1, self.updates)
        self.assertFalse(any('INSERT INTO epm.application_rule_workflow_child' in call.args[0]
            for call in self.db.execute.call_args_list))

    def test_recovery_checks_retained_admission_without_reexecuting_current_owner(self):
        operation = self.plan.canonical_plan['units'][0]['operations'][0]
        workflow = self.record()
        expected = {'jobId': '1' * 32, 'status': 'published', 'duplicate': True}
        self.owner['state_token'] = '0' * 64
        with mock.patch('epm_core.postgres_job_origin.recover_rule_child', return_value=expected) as recover:
            self.assertEqual(expected, self.store.replay_admitted_child(workflow,
                ordinal=1, operation=operation))
            recover.assert_called_once_with(self.db, SCOPE, IDENTITY,
                workflow.workflow_id, 1, operation)
            with self.assertRaisesRegex(ValueError, '^PYTHON_WORKFLOW_STALE_CONTROL_STATE$'):
                self.store.replay_admitted_child(workflow, ordinal=2, operation=operation)
            self.assertEqual(1, recover.call_count)
        self.lifecycle.assert_not_called()
        self.assertEqual(([], 0), (self.inserted, self.updates))

    def test_rule_snapshot_pins_canonical_certificate_and_reseal_detects_certificate_change(self):
        from epm_core.postgres_application_rules import PostgresApplicationRules
        from epm_core.postgres_jobs import _canonical_digest
        rules = PostgresApplicationRules.__new__(PostgresApplicationRules)
        rules.dsn, rules.identity = 'unused', IDENTITY
        self.owner['source_program_id'] = 'rule-source'
        self.owner['source_token'] = 'e' * 64
        with mock.patch('epm_core.postgres_application_rules.connect_postgres') as connection, \
                mock.patch('epm_core.postgres_application_rules.PostgresNumericFactStore._set_scope'), \
                mock.patch('epm_core.postgres_application_rules.PostgresAccessChecker.check_in_transaction'), \
                mock.patch('epm_core.postgres_application_rules.PostgresAccessChecker.lock_directory_membership_for_assignment'):
            connection.return_value.__enter__.return_value = self.db
            definition, pin = rules._published_snapshot(SCOPE, 'rule-1')
        self.assertEqual(self.definition, definition)
        self.assertEqual(_canonical_digest(self.certificate), pin['owner_certificate_digest'])
        with mock.patch.object(rules, '_published_snapshot', side_effect=[
                (self.definition, pin), (self.definition, {**pin, 'owner_certificate_digest': '0' * 64})]), \
                mock.patch.object(rules, '_resolve_member_list_bindings', return_value=({}, ())):
            with self.assertRaisesRegex(ValueError, '^APPLICATION_RULE_STALE_DURING_SEAL$'):
                rules.seal_published(SCOPE, 'rule-1', registry=Registry(), compiler_version='application-rule-v1')


if __name__=='__main__':unittest.main()
