"""Real control/worker boundaries with inert connections; native races separate."""
from contextlib import ExitStack, nullcontext
from copy import deepcopy
import inspect
from pathlib import Path
import re
import threading
from types import SimpleNamespace
import unittest
from unittest import mock

from epm_core.persistence_contract import ApplicationScope
from epm_core.postgres_access import AccessDenied, VerifiedIdentity
from epm_core.postgres_worker_service import PostgresWorkerService
from epm_core.postgres_python_run import PostgresPythonRun
from epm_core.postgres_python_workflow import PostgresPythonWorkflowStore
from epm_core.postgres_application_rule_workflow import (
    PostgresApplicationRuleRun, PostgresApplicationRuleWorkflowStore)
from epm_core.python_program_execution import WorkflowRecord, WorkflowStatus, UnitCheckpoint

SCOPE = ApplicationScope('w', 'a')
IDENTITY = VerifiedIdentity('issuer', 'actor')
ROOT = Path(__file__).resolve().parents[1]
MIGRATION = ROOT / 'schema/postgres/0382_workflow_cancellation_parking.sql'
SQL = MIGRATION.read_text()
FAMILIES = (
    ('Python', PostgresPythonRun, PostgresPythonWorkflowStore, 'postgres_python_workflow', 'PYTHON_WORKFLOW'),
    ('Rule', PostgresApplicationRuleRun, PostgresApplicationRuleWorkflowStore, 'postgres_application_rule_workflow', 'APPLICATION_RULE'),
)


def worker(family, error, outcome):
    python = family[0] == 'Python'
    claim = {'workspace_id': 'w', 'application_id': 'a', 'workflow_id': 'a' * 32,
        'build_id': 'b' * 32, 'rule_id': 'rule', 'issuer': 'issuer', 'subject_id': 'actor',
        'verified_groups': [], 'authorization_scope_digest': 'e' * 64, 'token_issued_at': 100,
        'authority_kind': 'HumanToken', 'claim_generation': 8, 'status': 'cancel_requested'}
    dispatch = mock.Mock()
    dispatch.claim.return_value = claim
    dispatch.settle_failed.return_value = outcome
    dispatch.settle_unexpected.return_value = outcome
    service = PostgresWorkerService.__new__(PostgresWorkerService)
    service.claimant, service.capacity_limits = 'worker', (32, 8, 2)
    service.runtime_dsn, service.preview_secret = 'unused', bytes(32)
    setattr(service, 'python_workflow_dispatch' if python else 'application_rule_dispatch', dispatch)
    before = {t.ident for t in threading.enumerate()}
    with mock.patch('epm_core.postgres_worker_service.PostgresLanguageV2'), mock.patch(
            'epm_core.postgres_worker_service.' + family[1].__name__) as run:
        run.return_value.advance_existing.side_effect = error
        try:
            result = service._run_python_workflow_once() if python else service._run_application_rule_once()
        finally:
            assert before == {t.ident for t in threading.enumerate()}, 'lease thread not joined'
    return result, dispatch


class CancellationWorkerBoundaryTests(unittest.TestCase):
    def test_actual_worker_preserves_native_cancellation_or_partial_outcome_after_current_denial(self):
        for family in FAMILIES:
            for outcome in ('cancel_requested', 'partially_published', 'failed'):
                with self.subTest(family=family[0], outcome=outcome):
                    result, dispatch = worker(family, AccessDenied('denied'), outcome)
                    self.assertEqual(result['status'], outcome)
                    dispatch.settle_failed.assert_called_once()
                    dispatch.release.assert_not_called()

    def test_false_settlement_fence_never_reports_failed_for_either_real_worker(self):
        for family in FAMILIES:
            for error in (AccessDenied('denied'), ValueError('STALE_CELL_CHANGE_ID')):
                for outcome in (None, False, True):
                    with self.subTest(family=family[0], outcome=outcome, kind=type(error).__name__):
                        with self.assertRaisesRegex(ValueError, '^' + family[4] + '_STALE_WORKER_FENCE$'):
                            worker(family, error, outcome)

    def test_stale_context_settlement_uses_actual_cancellation_outcome(self):
        for family in FAMILIES:
            result, dispatch = worker(family, ValueError('STALE_POLICY_REVISION'), 'cancel_requested')
            self.assertEqual(result['status'], 'cancel_requested')
            dispatch.settle_failed.assert_called_once()
            dispatch.release.assert_not_called()

    def test_unresolved_child_uses_bounded_fault_owner_and_never_ordinary_release_reset(self):
        for family in FAMILIES:
            for code in ('WORKFLOW_CANCELLATION_CHILD_UNRESOLVED', 'WORKFLOW_CANCELLATION_CHILD_PROOF_UNAVAILABLE'):
                with self.subTest(family=family[0], code=code):
                    result, dispatch = worker(family, ValueError(code), 'cancel_requested')
                    self.assertEqual((result['status'], result['errorCode']), ('cancel_requested', code))
                    dispatch.settle_unexpected.assert_called_once_with(mock.ANY, code)
                    dispatch.release.assert_not_called()
                    dispatch.settle_failed.assert_not_called()


class ControlDB:
    def __init__(self, row, changed=True):
        self.row, self.changed, self.calls = row, changed, []
    def __enter__(self): return self
    def __exit__(self, *args): return False
    def transaction(self): return nullcontext()
    def execute(self, sql, args=None):
        self.calls.append((sql, args))
        if 'SELECT * FROM epm.' in sql:
            return SimpleNamespace(fetchone=lambda: deepcopy(self.row))
        if '_rearm_cancel(' in sql:
            return SimpleNamespace(fetchone=lambda: {'changed': self.changed})
        return SimpleNamespace(fetchone=lambda: None, rowcount=1)


def control_fixture(family, *, state='cancel_requested', failures=3, claimant=None):
    row = {'workspace_id': 'w', 'application_id': 'a', 'workflow_id': 'a' * 32,
        'build_id': 'b' * 32, 'plan_digest': 'c' * 64, 'issuer': 'issuer', 'subject_id': 'actor',
        'status': state, 'claimant': claimant, 'lease_until': None if claimant is None else 'live',
        'worker_failures': failures, 'claim_generation': 9,
        'result': {'planDigest': 'c' * 64, 'unitCount': 3,
            'checkpoints': [{'ordinal': 1, 'jobId': 'job-1', 'committed': True, 'receiptId': 'receipt-1'}]}}
    store = family[2].__new__(family[2]); store.dsn, store.identity = 'unused', IDENTITY
    return store, ControlDB(row)


class CancellationControlTests(unittest.TestCase):
    def call_control(self, family, store, db, *, denied=False, admin=False):
        with mock.patch('epm_core.postgres_job_origin.retained_rule_control_record',
                side_effect=lambda _db,_scope,row: __import__(
                    'epm_core.'+family[3],fromlist=['_record'])._record(row)), mock.patch.object(
                store,'_assert_authorization_scope',create=True), mock.patch(
                'epm_core.' + family[3] + '.connect_postgres', return_value=db), mock.patch(
                'epm_core.' + family[3] + '.PostgresAccessChecker.lock_workspace'), mock.patch(
                'epm_core.' + family[3] + '.PostgresAccessChecker.check_in_transaction',
                side_effect=AccessDenied('denied') if denied else None):
            return store.request_cancel_as_task_controller(SCOPE, 'a' * 32, allow_application_admin=admin)

    def test_current_owner_or_admin_repeat_interrupt_rearms_only_exact_idle_parked_generation(self):
        for family in FAMILIES:
            for admin in (False, True):
                with self.subTest(family=family[0], admin=admin):
                    store, db = control_fixture(family)
                    if admin: db.row['subject_id'] = 'different-owner'
                    result = self.call_control(family, store, db, admin=admin)
                    self.assertEqual((result.status, result.committed_units, result.remaining_units),
                        (WorkflowStatus.CANCEL_REQUESTED, 1, 2))
                    calls = [(sql, args) for sql, args in db.calls if '_rearm_cancel(' in sql]
                    self.assertEqual(len(calls), 1)
                    self.assertEqual(calls[0][1], ('w', 'a', 'a' * 32, 9))
                    self.assertTrue(any('FOR UPDATE' in sql for sql, _ in db.calls))
                    self.assertFalse(any('status=' in sql for sql, _ in db.calls))

    def test_denied_or_foreign_actor_cannot_rearm_and_live_claim_is_not_stolen(self):
        for family in FAMILIES:
            for kind in ('denied', 'foreign', 'live', 'ordinary-wait'):
                with self.subTest(family=family[0], kind=kind):
                    store, db = control_fixture(family, failures=1 if kind == 'ordinary-wait' else 3,
                                               claimant='worker' if kind == 'live' else None)
                    if kind == 'foreign': db.row['subject_id'] = 'another-owner'
                    if kind in ('denied', 'foreign'):
                        with self.assertRaises((AccessDenied, ValueError)):
                            self.call_control(family, store, db, denied=kind == 'denied')
                    else: self.call_control(family, store, db)
                    self.assertFalse(any('_rearm_cancel(' in sql for sql, _ in db.calls))

    def test_stale_generation_rearm_refuses_and_terminal_or_inspection_does_not_resume(self):
        for family in FAMILIES:
            store, db = control_fixture(family); db.changed = False
            with self.assertRaisesRegex(ValueError, 'STALE_CONTROL_STATE$'):
                self.call_control(family, store, db)
            for state in ('partially_published', 'needs_inspection'):
                store, db = control_fixture(family, state=state)
                with self.assertRaisesRegex(ValueError, '^PYTHON_WORKFLOW_CANCEL_NOT_AVAILABLE$'):
                    self.call_control(family, store, db)
                self.assertFalse(any('_rearm_cancel(' in sql for sql, _ in db.calls))

    def test_first_direct_cancel_uses_actual_controller_during_active_claim_without_execution_cas(self):
        from epm_core.python_plan_runner import SealedPlanRunner
        from tests.test_python_plan_runner import Admission, Inspector
        for family in FAMILIES:
            with self.subTest(family=family[0]):
                store, db = control_fixture(family, state='running', failures=0, claimant='active-worker')
                db.row['result']['checkpoints'].append(
                    {'ordinal': 2, 'jobId': 'job-2', 'committed': False, 'receiptId': None})
                module = __import__('epm_core.' + family[3], fromlist=['_record'])
                current = module._record(db.row)
                store.read = mock.Mock(return_value=current)
                store.authorize_run = mock.Mock()
                store.details = mock.Mock(return_value=('rule', 'token', {}))
                store.compare_and_set = mock.Mock(side_effect=AssertionError('Execution CAS must not control active cancellation'))
                admission, inspector = Admission(), Inspector()
                service = family[1].__new__(family[1]); service.store = store
                service.runner = SealedPlanRunner(admission, store, inspector)
                with mock.patch('epm_core.postgres_job_origin.retained_rule_control_record',
                side_effect=lambda _db,_scope,row: __import__(
                    'epm_core.'+family[3],fromlist=['_record'])._record(row)), mock.patch.object(
                store,'_assert_authorization_scope',create=True), mock.patch(
                'epm_core.' + family[3] + '.connect_postgres', return_value=db), mock.patch(
                        'epm_core.' + family[3] + '.PostgresAccessChecker.lock_workspace'), mock.patch(
                        'epm_core.' + family[3] + '.PostgresAccessChecker.check_in_transaction'):
                    result = service.cancel(SCOPE, 'a' * 32)
                self.assertEqual((result['status'], result['committedUnits'], result['remainingUnits']),
                    ('cancel_requested', 1, 2))
                self.assertEqual(inspector.cancelled, ['job-2'])
                self.assertEqual(admission.submitted, [])
                store.compare_and_set.assert_not_called()
                updates = [(sql, args) for sql, args in db.calls if 'UPDATE epm.' in sql]
                self.assertEqual(len(updates), 1)
                self.assertEqual(updates[0][1][0], 'cancel_requested')
                self.assertNotIn('claimant=NULL', updates[0][0])
                self.assertFalse(any('_rearm_cancel(' in sql for sql, _ in db.calls))

    def test_direct_cancel_reuses_current_control_after_original_read_and_child_cancel(self):
        record = WorkflowRecord(SCOPE, 'a' * 32, 'b' * 32, 'c' * 64, 3,
            WorkflowStatus.CANCEL_REQUESTED, (UnitCheckpoint(1, 'job-1', True, 'receipt-1'),))
        for family in FAMILIES:
            service = family[1].__new__(family[1]); service.store = mock.Mock(); service.runner = mock.Mock()
            service.store.read.return_value = record
            service.store.details.return_value = ('rule', 'token', {})
            service.runner.request_cancel.return_value = record
            service.store.request_cancel_as_task_controller.return_value = record
            result = service.cancel(SCOPE, 'a' * 32)
            self.assertEqual(result['status'], 'cancel_requested')
            service.store.read.assert_called_once_with(SCOPE, 'a' * 32)
            service.runner.request_cancel.assert_called_once_with(record)
            service.store.request_cancel_as_task_controller.assert_called_once_with(SCOPE, 'a' * 32)


class CancellationMigrationBoundaryTests(unittest.TestCase):
    def body(self, name):
        value = re.search(r'CREATE(?: OR REPLACE)? FUNCTION epm\.' + name + r'\(.*?END \$\$;', SQL, re.S)
        self.assertIsNotNone(value); return value.group(0)

    def test_current_claim_authority_fairness_is_exact_except_parked_eligibility(self):
        for prefix, old in (('python_workflow', '0251_python_workflow_authorization_scope.sql'),
                            ('application_rule', '0252_application_rule_workflow_authorization_scope.sql')):
            current = self.body(prefix + '_worker_claim')
            original = (ROOT / 'schema/postgres' / old)
            # The private test root contains only the new migration; fall back
            # to the checked-out immutable migration beside imported modules.
            if not original.exists():
                from epm_core import postgres_access
                original = Path(postgres_access.__file__).resolve().parents[1] / 'schema/postgres' / old
            prior = re.search(r'CREATE FUNCTION epm\.' + prefix + r'_worker_claim\(.*?END \$\$;', original.read_text(), re.S).group(0)
            current = current.replace('CREATE OR REPLACE FUNCTION', 'CREATE FUNCTION', 1)
            current = current.replace("AND (w.status<>'cancel_requested' OR w.worker_failures<3)", '')
            self.assertEqual(' '.join(current.split()), ' '.join(prior.split()))

    def test_all_native_worker_settlements_retain_cancel_intent_and_generation_fence(self):
        for prefix in ('python_workflow', 'application_rule'):
            for suffix in ('settle', 'unexpected', 'recover'):
                body = self.body(prefix + '_worker_' + suffix)
                self.assertIn("WHEN status='cancel_requested' THEN status", body)
                self.assertIn('WORKFLOW_CANCELLATION_RECOVERY_PARKED', body)
                self.assertIn('worker_failures+1', body)
                self.assertIn('claim_generation=claim_generation+', body)
                self.assertIn('claimant=NULL,lease_until=NULL', body)
                if suffix != 'recover':
                    self.assertIn('claim_generation=p_generation', body)
                    self.assertIn('claimant=p_claimant AND lease_until>clock_timestamp()', body)
            self.assertIn('RETURNS text', self.body(prefix + '_worker_settle'))

    def test_rearm_is_scope_generation_idle_cancel_only_and_has_no_effect_admission(self):
        for prefix in ('python_workflow', 'application_rule'):
            body = self.body(prefix + '_rearm_cancel')
            for condition in ("status='cancel_requested' AND worker_failures>=3", 'claimant IS NULL AND lease_until IS NULL',
                    'claim_generation=p_generation', "current_setting('epm.workspace_id',true)",
                    "current_setting('epm.application_id',true)", 'worker_failures=0', 'worker_error_code=NULL'):
                self.assertIn(condition, body)
            self.assertNotIn("status='running'", body)
            self.assertNotIn('epm.job', body)
            self.assertNotIn('INSERT', body)
            self.assertIn('GRANT EXECUTE ON FUNCTION epm.' + prefix + '_rearm_cancel(text,text,text,bigint) TO epm_runtime;', SQL)
        self.assertNotIn('GRANT UPDATE', SQL)
        self.assertNotIn('ALTER TABLE', SQL)

    def test_rule_reconcile_cannot_accept_the_preserved_cancellation_state(self):
        source = inspect.getsource(PostgresApplicationRuleWorkflowStore.reconcile_needs_inspection)
        self.assertIn("row['status']!='needs_inspection'", source)
        self.assertIn('APPLICATION_RULE_WORKFLOW_RECONCILE_NOT_AVAILABLE', source)


if __name__ == '__main__': unittest.main()
