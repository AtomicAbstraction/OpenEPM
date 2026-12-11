"""Behavioral checks for exact server-owned rule admission and result provenance."""
from copy import deepcopy
from dataclasses import replace
from types import SimpleNamespace
import unittest
from unittest import mock

from epm_core import postgres_job_origin as origin
from epm_core.persistence_contract import ApplicationScope
from epm_core.postgres_access import AccessDecision, AccessDenied, VerifiedIdentity, VerifiedExecutionIdentity
from epm_core.postgres_jobs import PostgresJobQueue, _canonical_digest, _job_request_descriptor
from epm_core.python_program_execution import validate_proposed_plan


SCOPE = ApplicationScope('workspace', 'application')
IDENTITY = VerifiedIdentity('https://issuer.example', 'subject', ('finance',), issued_at=123)


class Registry:
    def validate_operation(self, scope, function, arguments):
        return dict(arguments)


class JobOriginContractTests(unittest.TestCase):
    def setUp(self):
        self.plan = validate_proposed_plan(SCOPE, {'format': 'openepm-python-plan-v1',
            'units': [{'name': f'unit-{n}', 'operations': [{'languageVersion': 2,
                'function': 'facts.numeric.batch', 'arguments': {'mutations': [{
                    'coordinate': {'Account': f'A{n}'}, 'op': 'clear', 'expectedChangeId': ''}]}}]}
                for n in (1, 2)]}, registry=Registry(), compiler_version='application-rule-v1')
        self.program = {'function': 'application.rule.plan', 'arguments': {
            'format': 'openepm-application-rule-v1', 'name': 'Rule', 'units': self.plan.canonical_plan['units']}}
        self.certificate = {'compiledDigest': _canonical_digest(self.program), 'acceptance': 'current'}
        self.workflow = {'workspace_id': SCOPE.workspace_id, 'application_id': SCOPE.application_id,
            'workflow_id': 'a' * 32, 'issuer': IDENTITY.issuer, 'subject_id': IDENTITY.subject_id,
            'verified_groups': list(IDENTITY.groups), 'authorization_scope_digest': 'b' * 64,
            'token_issued_at': IDENTITY.issued_at, 'authority_kind': 'HumanToken',
            'rule_id': 'rule', 'rule_state_token': 'c' * 64, 'program_digest': _canonical_digest(self.program),
            'owner_certificate_digest': _canonical_digest(self.certificate),
            'sealed_plan': self.plan.canonical_plan, 'plan_digest': self.plan.digest,
            'compiler_version': self.plan.compiler_version, 'status': 'running',
            'execution_origin_kind': 'direct', 'schedule_authority': None,
            'expected_metadata_revision': 7, 'expected_policy_revision': 13, 'expected_schema_epoch': 368,
            'result': {'unitCount': 2, 'checkpoints': []}}
        self.owner = {'rule_id': 'rule', 'definition_kind': 'ApplicationRule',
            'state_token': self.workflow['rule_state_token'], 'program': self.program,
            'program_digest': self.workflow['program_digest'], 'current_certificate': self.certificate,
            'status': 'Active'}
        self.state = {'metadata_revision': 7, 'data_revision': 11, 'policy_revision': 13,
            'schema_epoch': 368, 'application_status': 'Active', 'processing_mode': 'Active'}
        self.db = mock.MagicMock()
        self.db.execute.side_effect = self.execute
        self.access = self.enterContext(mock.patch('epm_core.postgres_access.PostgresAccessChecker.check_in_transaction',
            return_value=AccessDecision('Planner', False, IDENTITY.groups)))
        self.dimensions = self.enterContext(mock.patch('epm_core.postgres_dimensional_scope.resolve_effective_dimensional_scope',
            return_value=SimpleNamespace(scope_digest=self.workflow['authorization_scope_digest'])))
        self.lifecycle = self.enterContext(mock.patch('epm_core.postgres_definition_lifecycle.assert_current_executable'))
        self.enterContext(mock.patch('epm_core.postgres_definition_lifecycle.resolution_context', return_value={}))
        self.axes = self.enterContext(mock.patch('epm_core.postgres_definition_lifecycle.definition_state_axes',
            return_value={'resultDefinitionValid': True, 'execution': {'executable': False}}))
        self.set_unit(1)

    def set_unit(self, ordinal):
        self.operation = self.plan.canonical_plan['units'][ordinal - 1]['operations'][0]
        self.authority = {'application_rule_workflow_id': self.workflow['workflow_id'],
            'unit_ordinal': ordinal, 'sealed_plan_digest': self.plan.digest,
            'public_operation_digest': _canonical_digest(self.operation),
            'owner_certificate_digest': self.workflow['owner_certificate_digest']}
        self.admission = origin.bind_public_operation(self.authority, SCOPE, IDENTITY, self.operation)
        self.dependencies = [] if ordinal == 1 else [{'depends_on_job_id': '1' * 32}]
        self.previous = None if ordinal == 1 else {'job_id': '1' * 32}
        self.links = [{'workflow_id': self.workflow['workflow_id'], 'unit_ordinal': ordinal}]
        normalized = {'function': self.operation['function'], **self.operation['arguments']}
        self.job = {'workspace_id': SCOPE.workspace_id, 'application_id': SCOPE.application_id,
            'job_id': '2' * 32, 'issuer': IDENTITY.issuer, 'subject_id': IDENTITY.subject_id,
            'verified_groups': list(IDENTITY.groups), 'authorization_scope_digest': 'b' * 64,
            'token_issued_at': IDENTITY.issued_at, 'authority_kind': 'HumanToken',
            'idempotency_key': f"rule-{self.workflow['workflow_id']}-{ordinal}",
            'admission_origin_kind': 'application_rule', 'python_workflow_id': None,
            'function_name': self.operation['function'], 'normalized_program': normalized,
            'program_digest': _canonical_digest(normalized), 'compiler_version': 'numeric-batch-v1',
            'plan_digest': 'd' * 64, 'resource_class': 'short', 'expected_metadata_revision': 7,
            'expected_data_revision': 11, 'expected_policy_revision': 13, 'status': 'published'}
        self.job['request_digest'] = _canonical_digest(self.request_descriptor(self.admission))

    def request_descriptor(self, admission):
        return _job_request_descriptor(SCOPE, IDENTITY, function_name=self.job['function_name'],
            program_digest=self.job['program_digest'], compiler_version=self.job['compiler_version'],
            plan_digest=self.job['plan_digest'], revisions=(7, 11, 13), resource_class='short',
            dependencies=tuple(row['depends_on_job_id'] for row in self.dependencies),
            authorization_scope_digest='b' * 64, verified_groups=IDENTITY.groups,
            execution_authority=admission)

    def execute(self, sql, parameters=()):
        result = mock.Mock()
        if 'epm.application_rule_workflow_child' in sql:
            result.fetchone.return_value = self.previous
            result.fetchall.return_value = self.links
        elif 'FROM epm.application_rule_workflow' in sql:
            result.fetchone.return_value = self.workflow
        elif 'FROM epm.expression_rule_definition' in sql:
            result.fetchone.return_value = self.owner
        elif 'FROM epm.job_dependency' in sql:
            result.fetchall.return_value = self.dependencies
        elif 'FROM epm.job ' in sql or 'FROM epm.job WHERE' in sql:
            result.fetchone.return_value = self.job
        elif 'FROM epm.application_schedule_occurrence o' in sql:
            result.fetchall.return_value = []
        elif 'FROM epm.application_state' in sql:
            result.fetchone.return_value = self.state
        else:
            raise AssertionError(sql)
        if parameters[:2] != (SCOPE.workspace_id, SCOPE.application_id):
            raise AssertionError('origin query escaped requested application')
        return result

    def verify(self, admission=None, **changes):
        options = {'function_name': self.operation['function'], 'idempotency_key': self.job['idempotency_key'],
            'dependencies': tuple(row['depends_on_job_id'] for row in self.dependencies)}
        return origin.verify_admission(self.db, SCOPE, IDENTITY,
            self.admission if admission is None else admission, **{**options, **changes})

    def test_raw_rule_dictionary_cannot_enter_queue_or_substitute_actual_public_operation(self):
        with mock.patch('epm_core.postgres_jobs.connect_postgres') as connect:
            with self.assertRaisesRegex(ValueError, '^PYTHON_JOB_EXECUTION_AUTHORITY_INVALID$'):
                PostgresJobQueue('unused', identity=IDENTITY).submit(SCOPE,
                    idempotency_key=self.job['idempotency_key'], function_name=self.job['function_name'],
                    normalized_program=self.job['normalized_program'], compiler_version='numeric-batch-v1',
                    plan_digest='d' * 64, expected_metadata_revision=7, expected_data_revision=11,
                    expected_policy_revision=13, execution_authority=self.authority)
            connect.assert_not_called()
        for authority, operation in (({**self.authority, 'unit_ordinal': True}, self.operation),
                ({**self.authority, 'caller': 'forged'}, self.operation),
                (self.authority, self.plan.canonical_plan['units'][1]['operations'][0])):
            with self.subTest(authority=authority), self.assertRaisesRegex(ValueError, '^APPLICATION_RULE_JOB_ADMISSION_INVALID$'):
                origin.bind_public_operation(authority, SCOPE, IDENTITY, operation)
        with self.assertRaisesRegex(ValueError, '^APPLICATION_RULE_JOB_ADMISSION_INVALID$'):
            self.verify(self.authority)

    def test_admission_requires_scope_actor_function_exact_sealed_unit_and_dependencies(self):
        self.assertEqual(self.workflow, self.verify())
        for changes in ({'workspace_id': 'foreign'}, {'application_id': 'foreign'}, {'issuer': 'foreign'},
                {'subject_id': 'foreign'}, {'function_name': 'facts.text.batch'}):
            with self.subTest(changes=changes), self.assertRaisesRegex(ValueError, '^APPLICATION_RULE_JOB_ADMISSION_INVALID$'):
                self.verify(replace(self.admission, **changes))
        for changes in ({'public_operation_digest': '0' * 64}, {'unit_ordinal': 2}):
            with self.subTest(changes=changes), self.assertRaisesRegex(ValueError, 'APPLICATION_RULE_JOB_(UNIT|ADMISSION)_INVALID'):
                self.verify(replace(self.admission, **changes))
        with self.assertRaisesRegex(ValueError, '^APPLICATION_RULE_JOB_UNIT_INVALID$'):
            self.verify(dependencies=('9' * 32,))
        self.workflow['result']['checkpoints'] = [{'ordinal': 1, 'jobId': '1' * 32, 'committed': True}]
        self.set_unit(2)
        self.assertEqual(self.workflow, self.verify())
        self.workflow['result']['checkpoints'][0]['committed'] = False
        with self.assertRaisesRegex(ValueError, '^APPLICATION_RULE_JOB_UNIT_INVALID$'):
            self.verify()

    def test_current_grant_scope_owner_and_certificate_changes_block_new_admission(self):
        self.dimensions.return_value = SimpleNamespace(scope_digest='0' * 64)
        with self.assertRaisesRegex(ValueError, '^APPLICATION_RULE_WORKFLOW_AUTHORIZATION_SCOPE_CHANGED$'):
            self.verify()
        self.dimensions.return_value = SimpleNamespace(scope_digest='b' * 64)
        self.owner['state_token'] = '0' * 64
        with self.assertRaisesRegex(ValueError, '^APPLICATION_RULE_WORKFLOW_PUBLICATION_STALE$'):
            self.verify()
        self.owner['state_token'] = self.workflow['rule_state_token']
        self.owner['current_certificate'] = {**self.certificate, 'new': True}
        with self.assertRaisesRegex(ValueError, '^APPLICATION_RULE_WORKFLOW_OWNER_CERTIFICATE_STALE$'):
            self.verify()
        self.access.side_effect = AccessDenied('revoked')
        with self.assertRaisesRegex(AccessDenied, 'revoked'):
            self.verify()

    def test_rule_plan_verification_consumes_shared_budget_before_producer_traversal(self):
        budget = [self.plan.unit_count - 1]
        status = origin.result_producer_status(self.db, SCOPE, self.job, _budget=budget)
        self.assertFalse(status['matchesAtRead'])
        self.assertEqual('unresolved', status['originKind'])
        self.assertEqual('CALCULATION_CURRENTNESS_PRODUCER_LIMIT', status['reason'])
        self.assertEqual(-1, budget[0])
        self.axes.assert_not_called()
        budget = [self.plan.unit_count]
        self.assertTrue(origin.result_producer_status(self.db, SCOPE, self.job,
            _budget=budget)['matchesAtRead'])
        self.assertEqual(0, budget[0])

    def test_rule_producer_is_exact_even_when_execution_metadata_requires_revalidation(self):
        status = origin.result_producer_status(self.db, SCOPE, self.job)
        self.assertTrue(status['matchesAtRead'])
        self.assertEqual('application_rule', status['originKind'])
        self.assertEqual(self.workflow['rule_id'], status['producer']['definitionId'])
        self.assertEqual(self.workflow['owner_certificate_digest'], status['producer']['ownerCertificateDigest'])
        self.assertFalse(status['definitionStatus']['execution']['executable'])
        self.axes.assert_called_once()

    def test_ordinary_is_explicit_and_legacy_or_ambiguous_links_fail_closed(self):
        self.job['admission_origin_kind'] = 'ordinary'; self.links = []
        self.job['request_digest'] = _canonical_digest(self.request_descriptor(None))
        self.assertEqual({'originKind': 'ordinary', 'matchesAtRead': True, 'producer': None, 'reason': None},
            origin.result_producer_status(self.db, SCOPE, self.job))
        for kind, links in (('unresolved', []), ('application_rule', []),
                ('ordinary', [{'workflow_id': 'a' * 32, 'unit_ordinal': 1}]),
                ('application_rule', [{'workflow_id': 'a' * 32, 'unit_ordinal': 1}] * 2)):
            with self.subTest(kind=kind, links=links):
                self.job['admission_origin_kind'], self.links = kind, links
                status = origin.result_producer_status(self.db, SCOPE, self.job)
                self.assertFalse(status['matchesAtRead'])
                self.assertEqual('unresolved', status['originKind'])

    def test_result_producer_keeps_old_identity_but_rejects_replaced_or_invalid_owner(self):
        for changes in ({'state_token': '0' * 64}, {'program_digest': '0' * 64},
                {'current_certificate': {**self.certificate, 'new': True}}):
            with self.subTest(changes=changes):
                before = self.owner
                self.owner = {**before, **changes}
                status = origin.result_producer_status(self.db, SCOPE, self.job)
                self.assertFalse(status['matchesAtRead'])
                self.assertEqual(self.workflow['rule_state_token'], status['producer']['stateToken'])
                self.owner = before
        self.axes.return_value = {'resultDefinitionValid': False, 'execution': {'executable': False}}
        self.assertFalse(origin.result_producer_status(self.db, SCOPE, self.job)['matchesAtRead'])

    def test_retained_origin_reconstructs_request_not_just_function_and_program_hash(self):
        for change in ({'request_digest': '0' * 64}, {'compiler_version': 'other-compiler'},
                {'plan_digest': '0' * 64}, {'expected_data_revision': 12},
                {'token_issued_at': 124}, {'authorization_scope_digest': '0' * 64}):
            with self.subTest(change=change):
                before = self.job
                self.job = {**before, **change}
                with self.assertRaisesRegex(ValueError, '^APPLICATION_RULE_JOB_ADMISSION_PROOF_INVALID$'):
                    origin.require_publication_origin(self.db, SCOPE, self.job)
                self.job = before
        forged = {**self.job['normalized_program'], 'forged': True}
        self.job.update(normalized_program=forged, program_digest=_canonical_digest(forged))
        with self.assertRaisesRegex(ValueError, '^APPLICATION_RULE_JOB_ADMISSION_PROOF_INVALID$'):
            origin.require_publication_origin(self.db, SCOPE, self.job)

    def test_publication_rechecks_durable_scope_identity_and_current_owner(self):
        def check(db, identity, scope, permission, **kwargs):
            self.assertIsInstance(identity, VerifiedExecutionIdentity)
            self.assertEqual('b' * 64, identity.authorization_scope_digest)
            self.assertEqual(IDENTITY.issued_at, identity.issued_at)
            return AccessDecision('Planner', False, IDENTITY.groups)
        self.access.side_effect = check
        self.assertEqual(self.job, origin.require_publication_origin(self.db, SCOPE, self.job))
        self.lifecycle.assert_called_once_with(self.db, SCOPE, self.owner)
        self.access.side_effect = AccessDenied('JOB_AUTHORIZATION_SCOPE_CHANGED')
        with self.assertRaisesRegex(AccessDenied, 'JOB_AUTHORIZATION_SCOPE_CHANGED'):
            origin.require_publication_origin(self.db, SCOPE, self.job)

    def test_lost_response_recovery_verifies_retained_admission_without_current_target_or_owner_reexecution(self):
        self.owner['state_token'] = '0' * 64
        recovered = origin.recover_rule_child(self.db, SCOPE, IDENTITY,
            self.workflow['workflow_id'], 1, self.operation)
        self.assertEqual({'jobId': self.job['job_id'], 'status': 'published', 'duplicate': True}, recovered)
        self.lifecycle.assert_not_called()
        with self.assertRaisesRegex(ValueError, '^APPLICATION_RULE_JOB_ADMISSION_PROOF_INVALID$'):
            origin.recover_rule_child(self.db, SCOPE, IDENTITY, self.workflow['workflow_id'], 1,
                self.plan.canonical_plan['units'][1]['operations'][0])
        self.job['request_digest'] = '0' * 64
        with self.assertRaisesRegex(ValueError, '^APPLICATION_RULE_JOB_ADMISSION_PROOF_INVALID$'):
            origin.recover_rule_child(self.db, SCOPE, IDENTITY, self.workflow['workflow_id'], 1, self.operation)

    def test_predecessor_link_and_dependency_set_must_match_retained_admission(self):
        self.set_unit(2)
        self.assertTrue(origin.result_producer_status(self.db, SCOPE, self.job)['matchesAtRead'])
        self.previous = {'job_id': '9' * 32}
        with self.assertRaisesRegex(ValueError, '^APPLICATION_RULE_JOB_ADMISSION_PROOF_INVALID$'):
            origin.require_publication_origin(self.db, SCOPE, self.job)
        self.previous = {'job_id': '1' * 32}
        self.dependencies.append({'depends_on_job_id': '9' * 32})
        with self.assertRaisesRegex(ValueError, '^APPLICATION_RULE_JOB_ADMISSION_PROOF_INVALID$'):
            origin.require_publication_origin(self.db, SCOPE, self.job)

    def test_producer_dependency_projection_is_exact_deduplicated_and_rejects_changed_evidence(self):
        producer = origin.result_producer_status(self.db, SCOPE, self.job)
        item = {'resultKey': 'owned.result', 'resultStateToken': 'e' * 64,
            'resultContentDigest': 'f' * 64, 'matchesAtRead': True, 'truncated': False,
            'producerStatus': producer}
        status = {'resultKey': 'owned.result', 'matchesAtRead': True, 'truncated': False,
            'dependencyEvidence': [item, deepcopy(item)]}
        evidence = origin.published_dependency_evidence(status)
        self.assertEqual(1, len(evidence))
        self.assertEqual(producer['producer'], evidence[0]['producer'])
        self.assertEqual('application_rule', evidence[0]['originKind'])
        origin.validate_dependency_evidence(evidence, 'owned.result')
        for changes in ({'resultContentDigest': '0' * 64},
                {'producerStatus': {**producer, 'producer': {**producer['producer'], 'unitOrdinal': 2}}}):
            with self.subTest(changes=changes):
                with self.assertRaisesRegex(ValueError, '^CALCULATION_PRODUCER_EVIDENCE_INVALID$'):
                    origin.published_dependency_evidence({**status,
                        'dependencyEvidence': [item, {**item, **changes}]})

    def test_producer_dependency_watch_never_adopts_unresolved_or_incomplete_evidence(self):
        valid = {'resultKey': 'ordinary.result', 'resultStateToken': 'e' * 64,
            'resultContentDigest': 'f' * 64, 'originKind': 'ordinary', 'producer': None}
        origin.validate_dependency_evidence([valid], 'ordinary.result')
        for evidence in ([], [{**valid, 'originKind': 'unresolved'}],
                [{**valid, 'producer': {'kind': 'ApplicationRule'}}],
                [{**valid, 'resultContentDigest': None}],
                [{**valid, 'untrusted': True}], [valid, valid]):
            with self.subTest(evidence=evidence), self.assertRaisesRegex(ValueError,
                    '^CALCULATION_PRODUCER_(PIN_UNRESOLVED|EVIDENCE_INVALID)$'):
                origin.validate_dependency_evidence(evidence, 'ordinary.result')
        with self.assertRaisesRegex(ValueError, '^CALCULATION_PRODUCER_PIN_UNRESOLVED$'):
            origin.validate_dependency_evidence([valid], 'missing.root')
        with self.assertRaisesRegex(ValueError, '^CALCULATION_PRODUCER_PIN_STALE$'):
            origin.published_dependency_evidence({'matchesAtRead': False, 'truncated': False})

    def producer_dependency(self, *, transitive=False):
        from epm_core.calculation_dependency_contract import digest
        producer = origin.result_producer_status(self.db, SCOPE, self.job)['producer']
        evidence = [{'resultKey': 'owned.result', 'resultStateToken': 'e' * 64,
            'resultContentDigest': 'f' * 64, 'originKind': 'application_rule', 'producer': producer}]
        if transitive:
            evidence.insert(0, {'resultKey': 'ordinary.root', 'resultStateToken': '0' * 64,
                'resultContentDigest': '1' * 64, 'originKind': 'ordinary', 'producer': None})
        token = {'publishedDependencyEvidence': evidence}
        return {'object_type': 'calculation-result', 'dependency_kind': 'upstream',
            'object_id': 'ordinary.root' if transitive else 'owned.result',
            'resolved_token': token, 'token_digest': digest(token), 'scope_matcher': {'scope': []}}

    def test_impact_matches_direct_and_transitive_exact_observed_rule_producers(self):
        from epm_core.postgres_calculation_impact import _dependency_matches
        effect = {'domain': 'definition', 'objectType': 'application-rule',
            'objectId': self.workflow['rule_id'], 'scope': []}
        for transitive in (False, True):
            with self.subTest(transitive=transitive):
                dependency = self.producer_dependency(transitive=transitive)
                self.assertTrue(_dependency_matches(effect, dependency))
                # The observed closure remains authoritative even if a key is later owned elsewhere.
                self.assertFalse(_dependency_matches({**effect, 'objectId': 'replacement.owner'}, dependency))

    def test_impact_does_not_infer_rule_producers_from_kind_prefix_or_same_named_result(self):
        from epm_core.postgres_calculation_impact import _dependency_matches
        dependency = self.producer_dependency(transitive=True)
        effect = {'domain': 'definition', 'objectType': 'application-rule', 'objectId': 'rule', 'scope': []}
        for changes in ({'objectId': 'rule.child'}, {'objectId': 'Rule'},
                {'objectId': 'owned.result'}, {'objectType': 'calculated-member'},
                {'objectType': 'member-list'}, {'domain': 'calculation_result'}):
            with self.subTest(changes=changes):
                self.assertFalse(_dependency_matches({**effect, **changes}, dependency))
        self.assertFalse(_dependency_matches(effect, {**dependency, 'dependency_kind': 'raw'}))

    def test_impact_rejects_tampered_closure_and_never_adopts_legacy_missing_closure(self):
        from epm_core.calculation_dependency_contract import digest
        from epm_core.postgres_calculation_impact import _dependency_matches
        effect = {'domain': 'definition', 'objectType': 'application-rule', 'objectId': 'rule', 'scope': []}
        dependency = self.producer_dependency()
        tampered = deepcopy(dependency)
        tampered['resolved_token']['publishedDependencyEvidence'][0]['producer']['definitionId'] = 'replacement.owner'
        with self.assertRaisesRegex(ValueError, '^CALCULATION_PRODUCER_EVIDENCE_INVALID$'):
            _dependency_matches(effect, tampered)
        for token in (None, {}, {'legacyResultKey': 'rule'}):
            with self.subTest(token=token):
                self.assertFalse(_dependency_matches(effect, {**dependency,
                    'resolved_token': token, 'token_digest': None if token is None else digest(token)}))
        token = {'publishedDependencyEvidence': []}
        with self.assertRaisesRegex(ValueError, '^CALCULATION_PRODUCER_PIN_UNRESOLVED$'):
            _dependency_matches(effect, {**dependency, 'resolved_token': token, 'token_digest': digest(token)})

    def test_queue_exact_replay_is_descriptor_bound_and_performs_no_new_admission(self):
        with mock.patch('epm_core.postgres_jobs.connect_postgres') as connection, \
                mock.patch('epm_core.postgres_jobs.PostgresNumericFactStore._set_scope'), \
                mock.patch('epm_core.postgres_jobs.configure_lock_wait'), \
                mock.patch('epm_core.postgres_jobs.PostgresAccessChecker.lock_directory_membership_for_assignment'), \
                mock.patch('epm_core.postgres_jobs.PostgresAccessChecker.lock_workspace'), \
                mock.patch('epm_core.postgres_jobs.resolve_effective_dimensional_scope',
                    return_value=SimpleNamespace(scope_digest='b' * 64)), \
                mock.patch.object(origin, 'verify_admission') as admission_check:
            connection.return_value.__enter__.return_value = self.db
            queue = PostgresJobQueue('unused', identity=IDENTITY)
            arguments = dict(idempotency_key=self.job['idempotency_key'], function_name=self.job['function_name'],
                normalized_program=self.job['normalized_program'], compiler_version=self.job['compiler_version'],
                plan_digest=self.job['plan_digest'], expected_metadata_revision=7,
                expected_data_revision=11, expected_policy_revision=13, execution_authority=self.admission)
            self.assertEqual({'jobId': self.job['job_id'], 'status': 'published', 'duplicate': True},
                queue.submit(SCOPE, **arguments))
            with self.assertRaisesRegex(ValueError, '^QUEUE_IDEMPOTENCY_CONFLICT$'):
                queue.submit(SCOPE, **{**arguments, 'execution_authority': replace(
                    self.admission, owner_certificate_digest='0' * 64)})
            admission_check.assert_not_called()
        self.assertFalse(any(call.args[0].lstrip().startswith(('INSERT', 'UPDATE'))
            for call in self.db.execute.call_args_list))


if __name__ == '__main__':
    unittest.main()
