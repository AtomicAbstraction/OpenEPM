"""Execution upgrades preserve accepted identity without admitting an old plan.

Pure tests use real compilers, HMAC previews and canonical request descriptors.
Only database access/observations are seams; native publication and candidate
cleanup are qualified separately against the disposable PostgreSQL fixture.
"""
from contextlib import ExitStack, contextmanager, nullcontext
from copy import deepcopy
from decimal import Decimal
from types import SimpleNamespace
import unittest
from unittest import mock

from epm_core import postgres_jobs as jobs
from epm_core import postgres_numeric_iteration as iteration
from epm_core import postgres_numeric_sequence as sequence
from epm_core import postgres_numeric_sequence_expression as expression
from epm_core import postgres_numeric_transform as transform
from epm_core.persistence_contract import ApplicationScope
from epm_core.postgres_access import AccessDecision, AccessDenied, VerifiedIdentity
from epm_core.postgres_language_v2 import PostgresLanguageV2
from epm_core.python_plan_runner import SealedPlanRunner
from epm_core.python_program_execution import UnitCheckpoint, validate_proposed_plan
from tests.numeric_iteration_fixture import program as iteration_program
from tests.numeric_sequence_expression_fixture import fixture_program as sequence_program
from tests.numeric_sequence_fixture import fixture_program as original_sequence_program
from tests.test_numeric_transform_contract import request as transform_program


SCOPE = ApplicationScope('workspace', 'application')
IDENTITY = VerifiedIdentity('https://issuer.example', 'planner', ('finance',), issued_at=20)
SECRET = b'pure-ordered-lifecycle-preview-secret'
REVISIONS = {'metadata_revision': 9, 'data_revision': 3, 'policy_revision': 2}
AUTH_SCOPE = 'd' * 64
KEY = 'retained-ordered-request'
JOB = 'a' * 32
DEPENDENCIES = ('b' * 32, 'c' * 32)
AUTHORITY = {'python_workflow_id': 'e' * 32, 'delegation_id': 'approved-run',
    'delegation_state_token': 'f' * 64, 'schedule_id': None, 'schedule_state_token': None}

# Captured before the scale-eight execution-identity change. Normalization is
# deliberately unchanged; this upgrade changes execution, not authored grammar.
OLD_PLANS = {
    sequence.FUNCTION: 'ca952cacea9904f11b057034686c3dd8c8b70b55308560622831aa500b51d428',
    iteration.FUNCTION: '8bd5a01ad62a1e9ca394d552176d7abd9ff4c776fd38be83e4f3227ea0c37205',
    transform.FUNCTION: 'a005729a49cebb8d43868ea0df26e43b4396a8e8f4c5ea053f76cdc194842d53',
}
NORMALIZED_DIGESTS = {
    sequence.FUNCTION: '35d074d744e125fdb31955cc6218fc1fdfc28ee642e5bdc10f1b2395a7a6129a',
    iteration.FUNCTION: 'fa9abf8522d34059632c570ad1e5b98ca63d49bd0932129c9828af908ccd917a',
    transform.FUNCTION: 'f8308e9f809ff34bf0b94c714ac1b4456ff05145994db7c0c95a8ef42325006f',
}


def cases():
    return ((sequence, sequence_program()), (iteration, iteration_program()),
            (transform, transform_program()))


def pair(owner, normalized):
    return sequence.compiler_for(normalized) if owner is sequence else (owner.COMPILER, owner.PLAN_DIGEST)


def submit_owner(owner):
    return sequence if owner is transform else owner


def language(identity=IDENTITY):
    return PostgresLanguageV2('unused', identity=identity, preview_secret=SECRET)


class Database:
    def __init__(self, prior):
        self.prior = prior
        self.statements = []

    def transaction(self):
        return nullcontext()

    def execute(self, statement, parameters=None):
        self.statements.append((statement, parameters))
        if statement.strip().startswith('SET TRANSACTION READ ONLY'):
            return SimpleNamespace(fetchone=lambda: None)
        if statement.strip().startswith('SELECT') and 'FROM epm.job ' in statement:
            # Model the actual scoped lookup; another principal/application
            # does not acquire an existing key merely because its bytes match.
            row = self.prior
            expected = None if row is None else (row['workspace_id'], row['application_id'],
                row['issuer'], row['subject_id'], row['idempotency_key'])
            return SimpleNamespace(fetchone=lambda: row if tuple(parameters) == expected else None)
        raise AssertionError('Unexpected SQL in read-only replay fixture')


def retained(owner, raw, *, status='published', authority=None):
    normalized = owner.compile_program(raw)
    compiler, _ = pair(owner, normalized)
    resource = 'medium' if owner is transform else 'short'
    original = VerifiedIdentity(IDENTITY.issuer, IDENTITY.subject_id, IDENTITY.groups, issued_at=10)
    descriptor = jobs._job_request_descriptor(SCOPE, original,
        function_name=owner.FUNCTION, program_digest=jobs._canonical_digest(normalized),
        compiler_version=compiler, plan_digest=OLD_PLANS[owner.FUNCTION],
        revisions=tuple(REVISIONS.values()), resource_class=resource,
        dependencies=DEPENDENCIES, authorization_scope_digest=AUTH_SCOPE,
        verified_groups=IDENTITY.groups, execution_authority=authority)
    return {'workspace_id': SCOPE.workspace_id, 'application_id': SCOPE.application_id,
        'issuer': original.issuer, 'subject_id': original.subject_id,
        'idempotency_key': KEY, 'job_id': JOB, 'status': status,
        'function_name': owner.FUNCTION, 'normalized_program': normalized,
        'program_digest': descriptor['programDigest'], 'compiler_version': compiler,
        'plan_digest': OLD_PLANS[owner.FUNCTION], 'resource_class': resource,
        'request_digest': jobs._canonical_digest(descriptor),
        'verified_groups': list(IDENTITY.groups), 'authorization_scope_digest': AUTH_SCOPE,
        'token_issued_at': 10, **{'expected_' + key: value for key, value in REVISIONS.items()},
        'python_workflow_id': authority['python_workflow_id'] if authority else None}


@contextmanager
def database_seams(owner, prior, *, parent_error=None):
    db = Database(prior)
    guard = mock.Mock(side_effect=parent_error)
    with ExitStack() as stack:
        stack.enter_context(mock.patch('psycopg.connect', side_effect=AssertionError('Pure test cannot connect')))
        stack.enter_context(mock.patch.object(sequence, 'connect_postgres', return_value=nullcontext(db)))
        stack.enter_context(mock.patch.object(sequence.PostgresNumericFactStore, '_set_scope'))
        stack.enter_context(mock.patch.object(sequence.PostgresAccessChecker, 'lock_workspace'))
        stack.enter_context(mock.patch.object(sequence.PostgresAccessChecker, 'lock_directory_membership_for_assignment'))
        access = stack.enter_context(mock.patch.object(sequence.PostgresAccessChecker,
            'check_in_transaction', return_value=AccessDecision('Editor', False, IDENTITY.groups)))
        scope = stack.enter_context(mock.patch.object(jobs, 'resolve_effective_dimensional_scope',
            return_value=SimpleNamespace(scope_digest=AUTH_SCOPE)))
        for module in (jobs, sequence, iteration):
            if hasattr(module, '_require_python_job_authority'):
                stack.enter_context(mock.patch.object(module, '_require_python_job_authority', guard))
        queued = stack.enter_context(mock.patch.object(jobs.PostgresJobQueue, 'submit',
            return_value={'jobId': JOB, 'status': 'ready', 'duplicate': False}))
        yield SimpleNamespace(db=db, access=access, scope=scope, parent=guard, queued=queued)


def actual_preview(owner, raw):
    """Run each real preview assembler/signer with bounded evaluated data."""
    service = language()
    normalized = owner.compile_program(raw)
    db = mock.MagicMock()
    db.execute.return_value.fetchone.return_value = {
        **REVISIONS, 'status': 'Active', 'processing_mode': 'Active'}
    with ExitStack() as stack:
        stack.enter_context(mock.patch.object(owner, 'connect_postgres', return_value=nullcontext(db)))
        stack.enter_context(mock.patch.object(sequence.PostgresNumericFactStore, '_set_scope'))
        stack.enter_context(mock.patch.object(sequence.PostgresAccessChecker, 'lock_workspace'))
        stack.enter_context(mock.patch.object(sequence.PostgresAccessChecker, 'check_in_transaction',
            return_value=SimpleNamespace(role='Editor')))
        stack.enter_context(mock.patch.object(sequence, 'enforce_sequence_dimensional_security'))
        if owner is transform:
            db.execute.return_value.fetchone.return_value = dict(REVISIONS)
            stack.enter_context(mock.patch.object(transform, 'prepare', return_value={
                'revisions': dict(REVISIONS), 'trace': [{'amount': '2.00000000'}],
                'hierarchyStateTokens': {}, 'selectedMemberCounts': {'account': 1}}))
        elif owner is iteration:
            row = normalized['sequence']['statements'][0]
            stack.enter_context(mock.patch.object(iteration, 'execution_budget', return_value=nullcontext()))
            stack.enter_context(mock.patch.object(iteration, 'evaluate', return_value={
                'converged': True, 'iterations': 1,
                'diagnostics': [{'iteration': 1, 'presenceChanges': 0, 'maxAbsoluteDelta': '0.00000000'}],
                'rows': [row], 'trace': [],
                'final': {row['series_key']: {'present': True, 'amount': '0.00000000'}}}))
        else:
            stack.enter_context(mock.patch.object(sequence, 'evaluate', return_value=[
                {'ordinal': row['ordinal'], 'amount': None if row['op'] == 'clear' else Decimal('1')}
                for row in normalized['statements']]))
        result = owner.preview(service, SCOPE, raw)
    return service, result


class OrderedExecutionLifecycleTests(unittest.TestCase):
    def test_execution_identity_changes_without_rewriting_program_or_v1(self):
        self.assertEqual(sequence.PLAN_DIGEST,
            'c7a062645e30704d4b0b479b8e67b6f19d148e62e1475836a8e4d23b8513a32b')
        self.assertEqual(expression.COMPILER, 'ordered-numeric-expressions-v2')
        for owner, raw in cases():
            with self.subTest(function=owner.FUNCTION):
                normalized = owner.compile_program(raw)
                self.assertEqual(jobs._canonical_digest(normalized), NORMALIZED_DIGESTS[owner.FUNCTION])
                self.assertEqual(owner.decode_program(normalized), normalized)
                self.assertNotEqual(pair(owner, normalized)[1], OLD_PLANS[owner.FUNCTION])

    def test_real_previews_sign_current_execution_pair_and_v1_wire_stays_unbound(self):
        basic = {'scope', 'identity', 'function', 'programDigest', 'revisions', 'expiresAt'}
        for owner, raw in cases():
            with self.subTest(function=owner.FUNCTION):
                service, result = actual_preview(owner, raw)
                payload = service._unpack_preview(SCOPE, owner.FUNCTION, result['previewToken'])
                self.assertEqual(set(payload), basic | {'compilerVersion', 'planDigest'})
                self.assertEqual((payload['compilerVersion'], payload['planDigest']),
                    pair(owner, owner.compile_program(raw)))
                self.assertEqual(payload['programDigest'], NORMALIZED_DIGESTS[owner.FUNCTION])
        service, result = actual_preview(sequence, original_sequence_program())
        self.assertEqual(set(service._unpack_preview(SCOPE, sequence.FUNCTION, result['previewToken'])), basic)

    def test_fresh_admission_requires_authentic_current_pair(self):
        for owner, raw in cases():
            service = language()
            normalized = owner.compile_program(raw)
            compiler, plan = pair(owner, normalized)
            for extra in (None, {'compilerVersion': compiler, 'planDigest': OLD_PLANS[owner.FUNCTION]},
                          {'compilerVersion': 'foreign-compiler', 'planDigest': plan},
                          {'compilerVersion': compiler, 'planDigest': plan, 'unreviewed': True}):
                with self.subTest(function=owner.FUNCTION, extra=extra):
                    token, _ = service._sign_preview(SCOPE, owner.FUNCTION, normalized, REVISIONS, extra=extra)
                    with database_seams(owner, None) as seams:
                        with self.assertRaisesRegex(ValueError, '^STALE_OR_MISMATCHED_V2_PREVIEW$'):
                            submit_owner(owner).submit(service, SCOPE, raw, token, KEY, DEPENDENCIES)
                        seams.queued.assert_not_called()
            token, _ = service._sign_preview(SCOPE, owner.FUNCTION, normalized, REVISIONS,
                extra={'compilerVersion': compiler, 'planDigest': plan})
            with database_seams(owner, None) as seams:
                value = submit_owner(owner).submit(service, SCOPE, raw, token, KEY, DEPENDENCIES)
                self.assertFalse(value['duplicate'])
                self.assertEqual(seams.queued.call_args.kwargs['plan_digest'], plan)
            with database_seams(owner, None) as seams:
                forged = ('A' if token[0] != 'A' else 'B') + token[1:]
                with self.assertRaisesRegex(ValueError, '^INVALID_V2_PREVIEW_TOKEN$'):
                    submit_owner(owner).submit(service, SCOPE, raw, forged, KEY, DEPENDENCIES)
                seams.queued.assert_not_called()

    def test_original_replay_survives_execution_upgrade_and_token_refresh_without_preview(self):
        for owner, raw in cases():
            for status in ('published', 'ready', 'failed', 'needs_inspection', 'cancelled'):
                with self.subTest(function=owner.FUNCTION, status=status):
                    prior = retained(owner, raw, status=status)
                    before = deepcopy(prior)
                    service = language()
                    with database_seams(owner, prior) as seams, mock.patch.object(service,
                            '_unpack_preview', side_effect=AssertionError('Replay must not inspect preview')):
                        result = submit_owner(owner).replay(service, SCOPE, raw, KEY, DEPENDENCIES)
                        self.assertEqual(result, {'jobId': JOB, 'status': status, 'duplicate': True})
                        self.assertEqual(submit_owner(owner).submit(service, SCOPE, raw,
                            'expired-original-preview', KEY, DEPENDENCIES), result)
                        seams.queued.assert_not_called()
                        self.assertEqual(prior, before)

    def test_current_preview_binding_does_not_replace_scope_identity_or_expiry_checks(self):
        for owner, raw in cases():
            normalized = owner.compile_program(raw)
            compiler, plan = pair(owner, normalized)
            binding = {'compilerVersion': compiler, 'planDigest': plan}
            service = language()
            issuers = (
                (service, ApplicationScope(SCOPE.workspace_id, 'other'), binding),
                (language(VerifiedIdentity(IDENTITY.issuer, 'other')), SCOPE, binding),
                (service, SCOPE, {**binding, 'expiresAt': 1}),
            )
            for signer, scope, extra in issuers:
                with self.subTest(function=owner.FUNCTION, scope=scope, expired=extra.get('expiresAt')):
                    token, _ = signer._sign_preview(scope, owner.FUNCTION, normalized, REVISIONS, extra=extra)
                    with database_seams(owner, None) as seams:
                        with self.assertRaisesRegex(ValueError, '^STALE_OR_MISMATCHED_V2_PREVIEW$'):
                            submit_owner(owner).submit(service, SCOPE, raw, token, KEY, DEPENDENCIES)
                        seams.queued.assert_not_called()

    def test_original_v1_preview_still_admits_only_its_unchanged_execution_pair(self):
        raw = original_sequence_program()
        service, result = actual_preview(sequence, raw)
        with database_seams(sequence, None) as seams:
            value = sequence.submit(service, SCOPE, raw, result['previewToken'], KEY, DEPENDENCIES)
            self.assertFalse(value['duplicate'])
            self.assertEqual(seams.queued.call_args.kwargs['compiler_version'], sequence.COMPILER)
            self.assertEqual(seams.queued.call_args.kwargs['plan_digest'], sequence.PLAN_DIGEST)

    def test_malformed_replay_key_or_dependencies_fail_before_database_access(self):
        for owner, raw in cases():
            for key, dependencies in (('', DEPENDENCIES), (KEY, list(DEPENDENCIES)),
                    (KEY, (DEPENDENCIES[0], DEPENDENCIES[0])), (KEY, (True,))):
                with self.subTest(function=owner.FUNCTION, key=key, dependencies=dependencies):
                    with database_seams(owner, None) as seams, self.assertRaises(ValueError):
                        submit_owner(owner).replay(language(), SCOPE, raw, key, dependencies)
                    self.assertEqual(seams.db.statements, [])
                    seams.queued.assert_not_called()

    def test_changed_request_or_corrupt_retained_identity_never_replays(self):
        for owner, raw in cases():
            for field, replacement in (('function_name', 'facts.text.batch'),
                    ('program_digest', '0' * 64), ('request_digest', '0' * 64),
                    ('normalized_program', {'unrelated': True})):
                with self.subTest(function=owner.FUNCTION, field=field):
                    prior = retained(owner, raw); prior[field] = replacement
                    with database_seams(owner, prior) as seams, self.assertRaises(ValueError):
                        submit_owner(owner).replay(language(), SCOPE, raw, KEY, DEPENDENCIES)
                    seams.queued.assert_not_called()
            with self.subTest(function=owner.FUNCTION, field='dependency_order'):
                with database_seams(owner, retained(owner, raw)) as seams, self.assertRaises(ValueError):
                    submit_owner(owner).replay(language(), SCOPE, raw, KEY, tuple(reversed(DEPENDENCIES)))
                seams.queued.assert_not_called()
            changed = deepcopy(raw)
            if owner is transform:
                changed['arguments']['expression']['right']['decimal'] = '3'
            elif owner is iteration:
                changed['arguments']['convergence']['tolerance']['decimal'] = '0.01'
            else:
                changed['arguments']['statements'][0]['value']['decimal'] = '9'
            with self.subTest(function=owner.FUNCTION, field='authored_program'):
                with database_seams(owner, retained(owner, raw)) as seams, self.assertRaises(ValueError):
                    submit_owner(owner).replay(language(), SCOPE, changed, KEY, DEPENDENCIES)
                seams.queued.assert_not_called()

    def test_current_child_authority_and_actor_application_boundaries_remain(self):
        for owner, raw in cases():
            with self.subTest(function=owner.FUNCTION):
                prior = retained(owner, raw)
                with database_seams(owner, prior) as seams:
                    seams.access.side_effect = AccessDenied('APPLICATION_ACCESS_DENIED')
                    with self.assertRaisesRegex(AccessDenied, '^APPLICATION_ACCESS_DENIED$'):
                        submit_owner(owner).replay(language(), SCOPE, raw, KEY, DEPENDENCIES)
                    self.assertFalse(any(sql.strip().startswith('SELECT') for sql, _ in seams.db.statements))
                for field, value in (('verified_groups', ['other']), ('authorization_scope_digest', '0' * 64)):
                    damaged = deepcopy(prior); damaged[field] = value
                    with database_seams(owner, damaged), self.assertRaisesRegex(ValueError, '^QUEUE_IDEMPOTENCY_CONFLICT$'):
                        submit_owner(owner).replay(language(), SCOPE, raw, KEY, DEPENDENCIES)
                for service, scope in ((language(VerifiedIdentity(IDENTITY.issuer, 'other', IDENTITY.groups)), SCOPE),
                        (language(VerifiedIdentity('https://other-issuer.example', IDENTITY.subject_id, IDENTITY.groups)), SCOPE),
                        (language(), ApplicationScope(SCOPE.workspace_id, 'other'))):
                    with database_seams(owner, prior) as seams:
                        self.assertIsNone(submit_owner(owner).replay(service, scope, raw, KEY, DEPENDENCIES))
                        seams.queued.assert_not_called()

    def test_python_bound_replay_checks_current_parent_and_exact_execution_authority(self):
        for owner, raw in cases():
            with self.subTest(function=owner.FUNCTION):
                prior = retained(owner, raw, authority=AUTHORITY)
                with database_seams(owner, prior) as seams:
                    self.assertEqual(submit_owner(owner).replay(language(), SCOPE, raw, KEY, DEPENDENCIES,
                        execution_authority=AUTHORITY)['jobId'], JOB)
                    seams.parent.assert_called_once()
                with database_seams(owner, prior, parent_error=AccessDenied('PYTHON_EXECUTION_DELEGATION_INVALID')) as seams:
                    with self.assertRaisesRegex(AccessDenied, '^PYTHON_EXECUTION_DELEGATION_INVALID$'):
                        submit_owner(owner).replay(language(), SCOPE, raw, KEY, DEPENDENCIES,
                            execution_authority=AUTHORITY)
                    seams.queued.assert_not_called()
                for authority in (None, {**AUTHORITY, 'delegation_id': 'another-delegation'}):
                    with database_seams(owner, prior), self.assertRaises(ValueError):
                        submit_owner(owner).replay(language(), SCOPE, raw, KEY, DEPENDENCIES,
                            execution_authority=authority)

    def test_language_routes_only_ordered_recovery_to_existing_owners(self):
        service = language()
        for owner, raw in cases():
            target = submit_owner(owner)
            with self.subTest(function=owner.FUNCTION), mock.patch.object(target, 'replay',
                    return_value={'jobId': JOB, 'duplicate': True}) as replay:
                self.assertEqual(service.replay_ordered(SCOPE, raw, idempotency_key=KEY,
                    depends_on_job_ids=DEPENDENCIES, _execution_authority=AUTHORITY)['jobId'], JOB)
                self.assertEqual(replay.call_args.args, (service, SCOPE, raw, KEY, DEPENDENCIES))
                from epm_core.postgres_job_origin import PythonPlanAdmission
                authority = replay.call_args.kwargs['execution_authority']
                self.assertIsInstance(authority, PythonPlanAdmission)
                self.assertEqual(authority.legacy_descriptor(), AUTHORITY)
                self.assertEqual(authority.public_operation_digest, jobs._canonical_digest(raw))
        with mock.patch.object(sequence, 'replay') as first, mock.patch.object(iteration, 'replay') as second:
            self.assertIs(service.replay_ordered(SCOPE, {'languageVersion': 2,
                'function': 'facts.numeric.batch', 'arguments': {}}, idempotency_key=KEY), NotImplemented)
            first.assert_not_called(); second.assert_not_called()


class RunnerOrderedRecoveryTests(unittest.TestCase):
    def fixture(self, *, recovered=True):
        raw = sequence_program()
        registry = SimpleNamespace(validate_operation=lambda scope, function, arguments: dict(arguments))
        sealed = validate_proposed_plan(SCOPE, {'format': 'openepm-python-plan-v1',
            'units': [{'name': 'first', 'operations': [raw]}, {'name': 'second', 'operations': [raw]}]},
            registry=registry, compiler_version='pure-sealed-plan')
        store = SimpleNamespace(create_or_read=mock.Mock(side_effect=lambda workflow, **_: workflow),
            compare_and_set=mock.Mock(return_value=True),
            recover_child=mock.Mock(return_value=UnitCheckpoint(2, JOB, False) if recovered else None),
            authorize_publication=mock.Mock(return_value=AUTHORITY))
        admission = SimpleNamespace(preview=mock.Mock(return_value={'previewToken': 'current-preview'}),
            submit=mock.Mock(return_value={'jobId': JOB, 'duplicate': True}),
            replay_ordered=mock.Mock(return_value={'jobId': JOB, 'duplicate': True}))
        runner = SealedPlanRunner(admission, store, SimpleNamespace(inspect=mock.Mock()))
        workflow = runner.accept(SCOPE, workflow_id=AUTHORITY['python_workflow_id'],
            build_id='9' * 32, plan=sealed, issuer=IDENTITY.issuer,
            subject_id=IDENTITY.subject_id, idempotency_key='workflow').start()
        workflow = workflow.checkpoint(UnitCheckpoint(1, DEPENDENCIES[0], True, DEPENDENCIES[0]))
        return SimpleNamespace(runner=runner, workflow=workflow, sealed=sealed,
            store=store, admission=admission, raw=raw)

    def test_recovered_child_uses_original_key_predecessor_and_authority_without_preview(self):
        case = self.fixture()
        case.admission.preview.side_effect = AssertionError('Accepted child cannot be previewed again')
        case.admission.submit.side_effect = AssertionError('Accepted child cannot be resubmitted')
        result = case.runner.advance(case.workflow, case.sealed)
        self.assertEqual(result.checkpoints[-1], UnitCheckpoint(2, JOB, False))
        call = case.admission.replay_ordered.call_args
        self.assertEqual(call.args, (SCOPE, case.raw))
        self.assertEqual(call.kwargs, {'idempotency_key': 'py-' + AUTHORITY['python_workflow_id'] + '-2',
            'depends_on_job_ids': (DEPENDENCIES[0],), '_execution_authority': AUTHORITY})
        case.admission.preview.assert_not_called(); case.admission.submit.assert_not_called()

    def test_supported_missing_or_mismatched_child_never_falls_back_to_admission(self):
        for reply in (None, {'jobId': '0' * 32}, {'status': 'published'}):
            with self.subTest(reply=reply):
                case = self.fixture(); case.admission.replay_ordered.return_value = reply
                with self.assertRaisesRegex(ValueError, '^PYTHON_WORKFLOW_CHILD_CONFLICT$'):
                    case.runner.advance(case.workflow, case.sealed)
                case.admission.preview.assert_not_called(); case.admission.submit.assert_not_called()
                case.store.compare_and_set.assert_not_called()

    def test_unsupported_owner_preserves_existing_preview_submit_fallback(self):
        case = self.fixture(); case.admission.replay_ordered.return_value = NotImplemented
        result = case.runner.advance(case.workflow, case.sealed)
        self.assertEqual(result.checkpoints[-1].job_id, JOB)
        case.admission.preview.assert_called_once_with(SCOPE, case.raw)
        self.assertEqual(case.admission.submit.call_args.kwargs['preview_token'], 'current-preview')
        self.assertEqual(case.admission.submit.call_args.kwargs['_execution_authority'], AUTHORITY)

    def test_fresh_unit_never_uses_accepted_child_recovery(self):
        case = self.fixture(recovered=False)
        case.runner.advance(case.workflow, case.sealed)
        case.admission.replay_ordered.assert_not_called()
        case.admission.preview.assert_called_once(); case.admission.submit.assert_called_once()

    def test_parent_revocation_prevents_recovery_and_checkpoint(self):
        case = self.fixture()
        case.store.authorize_publication.side_effect = AccessDenied('PYTHON_EXECUTION_DELEGATION_INVALID')
        with self.assertRaisesRegex(AccessDenied, '^PYTHON_EXECUTION_DELEGATION_INVALID$'):
            case.runner.advance(case.workflow, case.sealed)
        case.admission.replay_ordered.assert_not_called()
        case.admission.preview.assert_not_called(); case.admission.submit.assert_not_called()
        case.store.compare_and_set.assert_not_called()

    def test_typed_rule_replay_retains_priority_over_ordered_admission_hook(self):
        case = self.fixture()
        case.store.replay_admitted_child = mock.Mock(return_value={'jobId': JOB, 'duplicate': True})
        result = case.runner.advance(case.workflow, case.sealed)
        self.assertEqual(result.checkpoints[-1].job_id, JOB)
        case.store.replay_admitted_child.assert_called_once()
        case.admission.replay_ordered.assert_not_called()
        case.admission.preview.assert_not_called(); case.admission.submit.assert_not_called()
