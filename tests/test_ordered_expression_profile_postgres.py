"""Native ordered-profile rejection, exact arithmetic and legacy-state recovery.

Opt-in disposable PostgreSQL only, inheriting EPM_TEST_POSTGRES_DISPOSABLE=1
from the established native fixture. Browser/MCP application adapters are real;
verified identity is the inherited, explicitly declared fixture seam. The two
legacy cases reconstruct the retained pre-fix witness by allowing exactly one
foreign opcode and omitting structural preflight for facts.numeric.sequence
only while arranging work through public admission and fixed workers. Both
guards are restored before recovery, replay or pending-worker checks; current
authorization, signed admission and native publication remain real throughout.
This is test-only fault injection, not an upgrade or compatibility mechanism.
All authored effects and grant changes use public application workflows. SQL in
this module only observes exact fixture-owned state. The parent harness owns
database/service creation and evidence-aware cleanup.
"""
from contextlib import contextmanager
from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path
import unittest
from unittest import mock

from epm_core import postgres_numeric_sequence as sequence
from epm_core import postgres_numeric_sequence_expression as expression
from epm_core import public_program_contracts, public_program_diagnostics
from epm_core.postgres_capability_contract import assert_public_program_admitted
from epm_core.public_program_diagnostics import ProgramValidationError, validate_program_diagnostic
from epm_core.postgres_fresh_baseline import canonical_chain_digest, schema_fingerprint
from epm_core.postgres_access import AccessDenied, VerifiedIdentity
from epm_core.postgres_jobs import PostgresFixedJobRunner
from epm_core.postgres_mcp_application import PostgresMCPApplication
from tests.numeric_sequence_expression_fixture import EXPECTED, fixture_program
from tests import test_expired_operation_replay_postgres as replay_fixture
from tests.test_ordered_expression_profile import (
    program, text_witness, iteration_program, transform_program)


# Invariant values retained in the actual pre-fix observation and its associated
# source finding. Do not bind tests to changeable acceptance metadata hashes.
LEGACY_NORMALIZED_SHA256 = '2ef715e062eb71ec6e2e65a5dfb5192ad76415cfd5affaef0ead14f5416d9141'
LEGACY_TAPE_SHA256 = 'e9f7afa95a060356c87c7775ba1ae319b70b9c4c5b38376f6a32f6a7664d2750'
DECLARED_OPERATIONS = frozenset((
    'AmountLiteral', 'RatioLiteral', 'Add', 'Subtract', 'Multiply', 'Divide',
    'Compare', 'If', 'CurrentAmount', 'CurrentPresent',
    'StatementAmount', 'StatementPresent'))


def digest(value):
    return sha256(json.dumps(value, sort_keys=True, separators=(',', ':'),
        ensure_ascii=True, allow_nan=False).encode()).hexdigest()


class OrderedExpressionProfilePostgresTests(unittest.TestCase):
    observations = []
    schema_proof = None

    @classmethod
    def setUpClass(cls):
        # Compose the established native helper; inheriting it would also run
        # its unrelated replay tests in this focused qualification.
        cls.base = type('OrderedProfileNativeHelper',
                        (replay_fixture.ExpiredOperationReplayPostgresTests,), {})
        cls.addClassCleanup(cls.base.doClassCleanups)
        cls.base.setUpClass()
        cls.fixture = cls.base.fixture_class.fixture
        cls.observations = []
        cls.schema_proof = {
            'scope': 'isolated native fixture database; epm catalogue and role fingerprint',
            'physicalFingerprintEqualityRequired': False,
            'fingerprintIncludesMutableSequenceAndFixtureRoleState': True,
            'before': None, 'after': None,
            'appliedMigrationChainUnchanged': False}
        # Class cleanups are LIFO: retain the final catalogue while this
        # fixture still exists, then let its established owner drop it.
        cls.addClassCleanup(cls._capture_schema_after)
        cls.schema_proof['before'] = cls._schema_observation()

    @classmethod
    def _schema_observation(cls):
        from psycopg.rows import tuple_row
        directory = Path(__file__).resolve().parents[1] / 'schema' / 'postgres'
        expected = [{'version': int(path.name.split('_', 1)[0]),
                     'sha256': sha256(path.read_bytes()).hexdigest()}
                    for path in sorted(directory.glob('*.sql'))]
        if not expected or [row['version'] for row in expected] != list(
                range(1, len(expected) + 1)):
            raise AssertionError('CANONICAL_MIGRATION_CHAIN_INVALID')
        with cls.fixture.psycopg.connect(cls.fixture.test_dsn,
                                         row_factory=tuple_row) as db:
            rows = db.execute('SELECT version,checksum FROM epm.schema_migration '
                              'ORDER BY version').fetchall()
            actual = [{'version': version, 'sha256': checksum}
                      for version, checksum in rows]
            fingerprint = schema_fingerprint(db)
        if actual != expected:
            raise AssertionError('APPLIED_MIGRATION_CHAIN_SOURCE_MISMATCH')
        return {'canonicalMigrations': actual,
                'canonicalChainDigest': canonical_chain_digest(actual),
                'migrationCount': len(actual), 'maximumVersion': actual[-1]['version'],
                'schemaFingerprint': fingerprint}

    @classmethod
    def _capture_schema_after(cls):
        after = cls._schema_observation()
        cls.schema_proof['after'] = after
        before = cls.schema_proof['before']
        if before is None or before['canonicalMigrations'] != after['canonicalMigrations']:
            raise AssertionError('APPLIED_MIGRATION_CHAIN_CHANGED_DURING_QUALIFICATION')
        cls.schema_proof['appliedMigrationChainUnchanged'] = True

    def setUp(self):
        self.helper = self._new_helper()
        self.case = self.helper.case
        self.scope = self.helper.scope
        self.application = self.helper.application
        self.assertEqual(expression._EXPRESSION_OPERATIONS, DECLARED_OPERATIONS)
        self.assertEqual(expression._INSTRUCTION_OPERATIONS,
                         DECLARED_OPERATIONS | {'Publish'})
        self.addCleanup(self._assert_profile_restored)

    def _new_helper(self):
        helper = self.base('runTest')
        self.addCleanup(helper.doCleanups)
        helper.setUp()
        return helper

    def _assert_profile_restored(self):
        self.assertEqual(expression._EXPRESSION_OPERATIONS, DECLARED_OPERATIONS)
        self.assertEqual(expression._INSTRUCTION_OPERATIONS,
                         DECLARED_OPERATIONS | {'Publish'})
        self.assertIsNotNone(public_program_contracts.public_program_contract(sequence.FUNCTION))
        self._assert_structural_rejection(
            lambda: assert_public_program_admitted(program(text_witness())), sequence.FUNCTION)

    def _assert_structural_rejection(self, call, function):
        with self.assertRaises(ProgramValidationError) as caught:
            call()
        details = caught.exception.diagnostics
        self.assertEqual((details['violation'], details['function']), ('structure', function))
        self.assertEqual(validate_program_diagnostic(details), details)

    @contextmanager
    def _reconstructed_legacy_profile(self):
        self._assert_profile_restored()
        current_contract = public_program_contracts.public_program_contract

        def legacy_contract(function):
            return None if function == sequence.FUNCTION else current_contract(function)

        public_program_diagnostics._structural_contract.cache_clear()
        try:
            with mock.patch.object(expression, '_EXPRESSION_OPERATIONS',
                    DECLARED_OPERATIONS | {'SourceTextPredicate'}), \
                 mock.patch.object(expression, '_INSTRUCTION_OPERATIONS',
                    DECLARED_OPERATIONS | {'Publish', 'SourceTextPredicate'}), \
                 mock.patch.object(public_program_contracts, 'public_program_contract',
                    side_effect=legacy_contract):
                self.assertIsNone(public_program_contracts.public_program_contract(sequence.FUNCTION))
                self._assert_structural_rejection(
                    lambda: assert_public_program_admitted(iteration_program(text_witness())),
                    'facts.numeric.iterate')
                assert_public_program_admitted(program(text_witness()))
                yield
        finally:
            public_program_diagnostics._structural_contract.cache_clear()
            self._assert_profile_restored()

    def _body(self, raw, *, helper=None):
        scope = (helper or self.helper).scope
        return {'workspaceId': scope.workspace_id,
                'applicationId': scope.application_id, 'program': raw}

    def _previews(self, raw):
        browser = self.helper.dispatch('/api/preview', self._body(raw))
        mcp = self.application.preview('fixture', raw)
        self.assertEqual({k: v for k, v in browser.items() if k != 'previewToken'},
                         {k: v for k, v in mcp.items() if k != 'previewToken'})
        return browser, mcp

    def _submit_packet(self, raw, preview_token):
        # An admission token binds this exact intent; issuance itself does not
        # assert that every native compiler or preview semantic has succeeded.
        admission = self.helper.dispatch('/api/operation-admission', self._body(raw))
        return {**self._body(raw), 'idempotencyKey': admission['operationId'],
                'confirmed': True, 'previewToken': preview_token,
                'dependsOnJobIds': []}

    def _mcp_submit(self, packet):
        return self.application.submit('fixture', packet['program'],
            preview_token=packet['previewToken'],
            idempotency_key=packet['idempotencyKey'],
            depends_on_job_ids=tuple(packet['dependsOnJobIds']))

    def _run_once(self):
        runner = PostgresFixedJobRunner(worker_dsn=self.case.worker_dsn,
                                       runtime_dsn=self.case.runtime_dsn)
        original = runner.worker.claim
        claims = []

        def capture(*args, **kwargs):
            claim = original(*args, **kwargs)
            if claim is not None:
                claims.append(deepcopy(claim))
            return claim

        with mock.patch.object(runner.worker, 'claim', side_effect=capture):
            outcome = runner.run_once('ordered-profile-native', scope=self.scope)
        self.assertIsNotNone(outcome)
        self.assertEqual(len(claims), 1)
        return outcome, claims[0]

    def _snapshot(self, *, jobs=False):
        # Exact event values, not generic_fact_event counts: ordered publishers
        # own numeric_fact_event/text_fact_event. No SQL mutation occurs here.
        keys = (self.scope.workspace_id, self.scope.application_id)
        with self.case.psycopg.connect(self.case.test_dsn) as db:
            result = {
                'numericEvents': db.execute('''SELECT operation_id,line_ordinal,
                    kind,present,resulting_amount::text,change_id,committed_revision
                    FROM epm.numeric_fact_event WHERE workspace_id=%s
                    AND application_id=%s ORDER BY event_id''', keys).fetchall(),
                'textEvents': db.execute('''SELECT operation_id,line_ordinal,
                    kind,prior_present,prior_value,present,resulting_value,
                    change_id,committed_revision FROM epm.text_fact_event
                    WHERE workspace_id=%s AND application_id=%s
                    ORDER BY event_id''', keys).fetchall(),
                'receipts': db.execute('''SELECT operation_id,command_digest,
                    actor_id,committed_revision,result FROM epm.operation_receipt
                    WHERE workspace_id=%s AND application_id=%s
                    ORDER BY operation_id''', keys).fetchall(),
                'applicationState': db.execute('''SELECT metadata_revision,
                    data_revision,policy_revision,commit_revision,schema_epoch
                    FROM epm.application_state WHERE workspace_id=%s
                    AND application_id=%s''', keys).fetchone(),
            }
            if jobs:
                result['jobs'] = db.execute('''SELECT job_id,status,program_digest,
                    receipt_revision,error_code FROM epm.job WHERE workspace_id=%s
                    AND application_id=%s ORDER BY job_id''', keys).fetchall()
            return result

    def _observe(self, scenario, **values):
        # Only selected inert evidence is retained. Full packets/claims/previews
        # contain admission or preview tokens and must never enter observations.
        self.observations.append({'scenario': scenario,
            'scope': {'workspaceId': self.scope.workspace_id,
                      'applicationId': self.scope.application_id},
            'identityVerification': 'declared native fixture seam',
            'installedHostOrExternalTransportClaimed': False, **values})

    def _seed_text(self):
        raw = {'languageVersion': 2, 'function': 'facts.text.batch', 'arguments': {
            'mutations': [{'coordinate': {'custom-axis': 'member-b'}, 'op': 'set',
                'expectedChangeId': '', 'value': {'type': 'TextLiteral', 'text': 'yes'}}]}}
        preview = self.helper.dispatch('/api/preview', self._body(raw))
        accepted = self.helper.dispatch('/api/submit',
            self._submit_packet(raw, preview['previewToken']))
        outcome, _ = self._run_once()
        self.assertEqual((outcome['jobId'], outcome['status']),
                         (accepted['jobId'], 'published'))

    def _legacy_compile(self):
        raw = program(text_witness())
        normalized = sequence.compile_program(raw)
        tape = expression.instructions(normalized['statements'])
        self.assertEqual(digest(normalized), LEGACY_NORMALIZED_SHA256)
        self.assertEqual(digest(tape), LEGACY_TAPE_SHA256)
        return raw, normalized, tape

    def _assert_closed_witness(self, raw, normalized, tape):
        self._assert_profile_restored()
        with self.assertRaisesRegex(ValueError,
                '^NUMERIC_SEQUENCE_EXPRESSION_SOURCE_UNSUPPORTED$'):
            sequence.compile_program(raw)
        with self.assertRaisesRegex(ValueError,
                '^NUMERIC_SEQUENCE_EXPRESSION_INSTRUCTION_INVALID$'):
            expression.instructions(normalized['statements'])
        unused_db = mock.Mock()
        with self.assertRaisesRegex(ValueError,
                '^NUMERIC_SEQUENCE_EXPRESSION_INSTRUCTION_INVALID$'):
            expression.evaluate_partitions(unused_db, tape, [])
        unused_db.execute.assert_not_called()

    def _receipt_program(self, job_id):
        return {'languageVersion': 2, 'function': 'application.operation.receipt.read',
                'arguments': {'operationId': job_id}}

    def _fact_rows(self):
        return self.application.read('fixture', {'languageVersion': 2,
            'function': 'facts.cube.scan', 'arguments': {}})['result']['rows']

    def _security(self, subject, action, role):
        raw = {'languageVersion': 2, 'function': 'security.application.access.set',
               'arguments': {'subjectId': subject, 'action': action, 'role': role}}
        admission = self.helper.dispatch('/api/operation-admission', self._body(raw))
        return self.helper.dispatch('/api/security', {**self._body(raw),
            'confirmed': True, 'idempotencyKey': admission['operationId']})

    def _assert_read_boundaries(self, job_id):
        reader = VerifiedIdentity(self.case.test_identity.issuer, 'reader', issued_at=1)
        self._security(reader.subject_id, 'grant', 'Reader')
        foreign = PostgresMCPApplication(self.case.runtime_dsn, self.scope,
            preview_secret=self.helper.language.preview_secret)
        with mock.patch.object(foreign, '_identity', return_value=reader):
            before = self._snapshot(jobs=True)
            with self.assertRaisesRegex(ValueError, '^JOB_UNAVAILABLE$'):
                foreign.job('fixture', job_id)
            with self.assertRaisesRegex(ValueError, '^JOB_UNAVAILABLE$'):
                self.helper.web._dispatch('/api/job', b'', {
                    'workspaceId': self.scope.workspace_id,
                    'applicationId': self.scope.application_id, 'jobId': job_id}, reader)
            # Receipts intentionally offer a bounded application-readable
            # summary; job results remain specific to their original owner.
            receipt = foreign.read('fixture', self._receipt_program(job_id))['result']
            self.assertEqual(receipt['operationId'], job_id)
            self.assertEqual(self._snapshot(jobs=True), before)
            self._security(reader.subject_id, 'revoke', None)
            before = self._snapshot(jobs=True)
            for read in (lambda: foreign.job('fixture', job_id),
                         lambda: foreign.read('fixture', self._receipt_program(job_id))):
                with self.assertRaises(AccessDenied):
                    read()
            with self.assertRaises(AccessDenied):
                self.helper.web._dispatch('/api/read', b'',
                    self._body(self._receipt_program(job_id)), reader)
            self.assertEqual(self._snapshot(jobs=True), before)
        other = self._new_helper()
        with self.assertRaisesRegex(ValueError, '^JOB_UNAVAILABLE$'):
            other.application.job('fixture', job_id)
        with self.assertRaisesRegex(ValueError, '^OPERATION_RECEIPT_NOT_FOUND$'):
            other.application.read('fixture', self._receipt_program(job_id))
        with self.assertRaisesRegex(ValueError, '^JOB_UNAVAILABLE$'):
            other.dispatch('/api/job', {'workspaceId': other.scope.workspace_id,
                'applicationId': other.scope.application_id, 'jobId': job_id})

    def test_fresh_foreign_nodes_fail_in_both_adapters_without_business_work(self):
        before = self._snapshot(jobs=True)
        rejected = []
        for raw in (program(text_witness()), iteration_program(text_witness()),
                    transform_program(text_witness())):
            with self.subTest(function=raw['function']):
                def reject(call):
                    self._assert_structural_rejection(call, raw['function'])

                for channel, call in (
                    ('browserPreview', lambda: self.helper.dispatch('/api/preview', self._body(raw))),
                    ('mcpPreview', lambda: self.application.preview('fixture', raw))):
                    reject(call)
                    rejected.append({'function': raw['function'], 'boundary': channel})
                for channel, call in (
                    ('browserAdmission', lambda: self.helper.dispatch(
                        '/api/operation-admission', self._body(raw))),
                    ('mcpAdmission', lambda: self.application.issue_operation_admission('fixture', raw))):
                    reject(call)
                    rejected.append({'function': raw['function'], 'boundary': channel})
                # Fresh malformed intent cannot acquire a signed admission.
                # Obtain a real token for a valid same-function intent, then
                # prove malformed replacement fails before signature/dispatch.
                valid = {sequence.FUNCTION: program,
                    'facts.numeric.iterate': iteration_program,
                    'facts.numeric.transform': transform_program}[raw['function']](
                        {'op': 'AmountLiteral', 'decimal': '1'})
                packet = {**self._submit_packet(valid, 'never-a-valid-preview'), 'program': raw}
                for channel, call in (
                    ('browserSubmit', lambda: self.helper.dispatch('/api/submit', packet)),
                    ('mcpSubmit', lambda: self._mcp_submit(packet))):
                    reject(call)
                    rejected.append({'function': raw['function'], 'boundary': channel})
                self.assertEqual(self._snapshot(jobs=True), before)
        self._observe('fresh-foreign-opcode-rejection', rejections=rejected,
            snapshotSha256=digest(before), businessStateUnchanged=True,
            admissionTokenDoesNotCertifyNativeSemantics=True,
            malformedSequenceIterationAndTransformAdmissionRejected=True,
            malformedSubmitUsesValidDifferentIntentTokenWithoutClaimingAuthority=True)

    def test_reconstructed_committed_witness_remains_readable_and_replays_receipt(self):
        self._seed_text()
        with self._reconstructed_legacy_profile():
            raw, normalized, tape = self._legacy_compile()
            browser, mcp = self._previews(raw)
            self.assertEqual(browser['programDigest'], LEGACY_NORMALIZED_SHA256)
            for preview in (browser, mcp):
                self.assertEqual(preview['statementResults'][0]['amount'], '2.00000000')
            packet = self._submit_packet(raw, browser['previewToken'])
            accepted = self.helper.dispatch('/api/submit', packet)
            outcome, claim = self._run_once()
            self.assertEqual((outcome['jobId'], outcome['status']),
                             (accepted['jobId'], 'published'))
        self._assert_closed_witness(raw, normalized, tape)
        job_id = accepted['jobId']
        before = self._snapshot(jobs=True)
        with mock.patch.object(sequence, 'decode_program',
                side_effect=AssertionError('Committed recovery must not decode')) as decode, \
             mock.patch.object(sequence, '_prepare_ordered_job',
                side_effect=AssertionError('Committed recovery must not prepare')) as prepare:
            job = self.application.job('fixture', job_id)
            self.assertEqual(job['result'], outcome['result'])
            self.assertEqual(job['status'], 'published')
            browser_job = self.helper.dispatch('/api/job', {
                'workspaceId': self.scope.workspace_id,
                'applicationId': self.scope.application_id, 'jobId': job_id})
            self.assertEqual(browser_job, job)
            receipt_program = self._receipt_program(job_id)
            receipt = self.application.read('fixture', receipt_program)['result']
            self.assertEqual(receipt['commandDigest'], LEGACY_NORMALIZED_SHA256)
            self.assertEqual(receipt['committedRevision'], job['receipt_revision'])
            self.assertEqual(self.helper.dispatch('/api/read',
                self._body(receipt_program))['result'], receipt)
            replay = sequence.PostgresNumericSequencePublisher(self.case.runtime_dsn,
                identity=self.case.test_identity).publish(claim)
            self.assertEqual(replay, outcome['result'])
            decode.assert_not_called()
            prepare.assert_not_called()
        self.assertEqual(self._snapshot(jobs=True), before)
        rows = {row['members']['custom-axis']: row for row in self._fact_rows()}
        self.assertEqual(rows['member-a']['amount'], '2.00000000')
        self.assertEqual(rows['member-b']['text'], 'yes')
        # An old raw program is not made executable again to obtain its result.
        self._assert_structural_rejection(lambda: self._mcp_submit(packet), sequence.FUNCTION)
        self.assertEqual(self._snapshot(jobs=True), before)
        self._assert_read_boundaries(job_id)
        self._observe('reconstructed-committed-witness',
            reconstruction='test-only foreign opcode and prior unqualified sequence admission; not host upgrade',
            structuralPreflightSuppressedOnlyFor=sequence.FUNCTION,
            normalizedSha256=digest(normalized), instructionTapeSha256=digest(tape),
            previewAmounts=['2.00000000', '2.00000000'],
            publishedAmount='2.00000000', sourceText='yes', jobId=job_id,
            resultSha256=digest(outcome['result']), receiptRevision=job['receipt_revision'],
            recoverySnapshotSha256=digest(before),
            recoveryDidNotDecodeOrPrepare=True, replayCreatedNoBusinessEffect=True,
            currentReadRevocationAndForeignOwnerAndApplicationChecked=True,
            rawResubmissionRejected=True, closedProfileRestored=True,
            closedStructuralPreflightRestored=True)

    def test_reconstructed_pending_witness_fails_under_restored_worker_guard(self):
        self._seed_text()
        with self._reconstructed_legacy_profile():
            raw, normalized, tape = self._legacy_compile()
            browser, mcp = self._previews(raw)
            self.assertEqual(browser['programDigest'], LEGACY_NORMALIZED_SHA256)
            self.assertEqual(mcp['statementResults'][0]['amount'], '2.00000000')
            accepted = self.helper.dispatch('/api/submit',
                self._submit_packet(raw, browser['previewToken']))
        self._assert_closed_witness(raw, normalized, tape)
        before = self._snapshot()
        # No decoder/evaluation mocks: the real fixed worker must reject its
        # retained normalized program after restoration of the product guard.
        outcome, _ = self._run_once()
        self.assertEqual((outcome['jobId'], outcome['status'], outcome['errorCode']),
            (accepted['jobId'], 'failed', 'NUMERIC_SEQUENCE_NORMALIZED_PROGRAM_INVALID'))
        job = self.application.job('fixture', accepted['jobId'])
        self.assertEqual(job['status'], 'failed')
        self.assertEqual(job['error_code'], outcome['errorCode'])
        self.assertIsNone(job['receipt_revision'])
        self.assertEqual(self._snapshot(), before)
        events = self.application.events('fixture')['events']
        self.assertTrue(any(row['job_id'] == accepted['jobId']
                            and row['status'] == 'failed' for row in events))
        with self.assertRaisesRegex(ValueError, '^OPERATION_RECEIPT_NOT_FOUND$'):
            self.application.read('fixture', self._receipt_program(accepted['jobId']))
        rows = self._fact_rows()
        self.assertFalse(any(row['members']['custom-axis'] == 'member-a' for row in rows))
        self.assertEqual(next(row['text'] for row in rows
            if row['members']['custom-axis'] == 'member-b'), 'yes')
        self._observe('reconstructed-pending-witness',
            reconstruction='test-only foreign opcode and prior unqualified sequence admission; not host upgrade',
            structuralPreflightSuppressedOnlyFor=sequence.FUNCTION,
            normalizedSha256=digest(normalized), instructionTapeSha256=digest(tape),
            jobId=accepted['jobId'], workerStatus=outcome['status'],
            errorCode=outcome['errorCode'], businessSnapshotSha256=digest(before),
            realWorkerGuardExercised=True, publicationReceiptAbsent=True,
            failureLifecycleEventRecorded=True, businessStateUnchanged=True,
            closedProfileRestored=True, closedStructuralPreflightRestored=True)

    def test_supported_exact_rational_golden_publishes_and_replays_unchanged(self):
        raw = fixture_program()
        before = self._snapshot(jobs=True)
        browser, mcp = self._previews(raw)
        for preview in (browser, mcp):
            self.assertEqual([row['amount'] for row in preview['statementResults']], EXPECTED)
        self.assertEqual(self._snapshot(jobs=True), before)
        packet = self._submit_packet(raw, browser['previewToken'])
        accepted = self.helper.dispatch('/api/submit', packet)
        outcome, claim = self._run_once()
        self.assertEqual((outcome['jobId'], outcome['status']),
                         (accepted['jobId'], 'published'))
        before_replay = self._snapshot(jobs=True)
        event_values = [row[4] if row[3] else None for row in before_replay['numericEvents']
                        if row[0] == accepted['jobId']]
        self.assertEqual(event_values, EXPECTED)
        for replay in (self.helper.dispatch('/api/submit', packet), self._mcp_submit(packet)):
            self.assertEqual((replay['jobId'], replay['status'], replay['duplicate']),
                             (accepted['jobId'], 'published', True))
        replay = sequence.PostgresNumericSequencePublisher(self.case.runtime_dsn,
            identity=self.case.test_identity).publish(claim)
        self.assertEqual(replay, outcome['result'])
        self.assertEqual(self._snapshot(jobs=True), before_replay)
        values = {row['members']['custom-axis']: row['amount'] for row in self._fact_rows()}
        self.assertEqual(values, {'member-a': '0.50000000', 'member-b': '-0.16666667'})
        self._observe('supported-exact-rational-golden',
            jobId=accepted['jobId'], statementAmounts=event_values,
            finalAmounts=values, resultSha256=digest(outcome['result']),
            replaySnapshotSha256=digest(before_replay),
            browserAndMcpPreviewsExact=True, browserAndMcpReplayExact=True,
            publisherReplayExact=True, replayCreatedNoBusinessEffect=True)


if __name__ == '__main__':
    unittest.main()
