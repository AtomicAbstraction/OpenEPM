"""Expired admissions reconcile original owned work without creating effects.

Real PostgreSQL, fixed V2 core and browser/MCP adapters; identity verification
is the declared fixture seam. No installed host or browser transport claim.
"""
import copy
import os
import time
import unittest
from unittest import mock

from epm_core.persistence_contract import ApplicationScope
from epm_core.postgres_access import AccessDenied
from epm_core.postgres_mcp_application import PostgresMCPApplication
from epm_core.postgres_mcp_router import PostgresMCPRouter
from platform_postgres_web_http import PostgresWebApp


class ExpiredOperationReplayPostgresTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if os.environ.get('EPM_TEST_POSTGRES_DISPOSABLE') != '1':
            raise unittest.SkipTest('Disposable PostgreSQL integration is opt-in')
        from tests.test_source_change_review_postgres import SourceChangeReviewPostgresTests
        cls.fixture_class = SourceChangeReviewPostgresTests
        cls.addClassCleanup(cls.fixture_class.doClassCleanups)
        cls.fixture_class.setUpClass()

    def setUp(self):
        self.source = self.fixture_class('runTest')
        self.addCleanup(self.source.doCleanups)
        self.source.setUp()
        self.case = self.source.case
        self.language = self.source.language
        self.scope = self.case.scope
        self.now = int(time.time())
        self.router = PostgresMCPRouter(self.case.access_dsn, self.case.runtime_dsn,
            preview_secret=self.language.preview_secret, security_dsn=self.case.security_dsn)
        self.web = PostgresWebApp(self.router, public_origin='http://127.0.0.1:5195',
                                 lifecycle_dsn=self.case.lifecycle_dsn)
        self.application = PostgresMCPApplication(self.case.runtime_dsn, self.scope,
                                                preview_secret=self.language.preview_secret)
        identity = mock.patch.object(self.application, '_identity', return_value=self.case.test_identity)
        identity.start()
        self.addCleanup(identity.stop)

    def packet(self, function, arguments, **extra):
        program = {'languageVersion': 2, 'function': function, 'arguments': arguments}
        admission = self.language.issue_operation_admission(self.scope, program,
            ttl_seconds=60, now=self.now)
        return {'workspaceId': self.scope.workspace_id, 'applicationId': self.scope.application_id,
                'program': program, 'idempotencyKey': admission.operation_id,
                'confirmed': True, **extra}

    def dispatch(self, path, body):
        return self.web._dispatch(path, b'', body, self.case.test_identity)

    def discovered_transfer_status(self, path, function, reference, *, selector='requestId'):
        from jsonschema import Draft202012Validator
        from epm_core.public_program_diagnostics import ProgramValidationError

        scope = {'workspaceId': self.scope.workspace_id, 'applicationId': self.scope.application_id}
        discovery = {'view': 'functions', 'function': function}
        browser_catalog = self.dispatch('/api/catalog', {**scope, 'discovery': discovery})
        mcp_catalog = self.application.catalog('fixture', discovery=discovery)
        contract = mcp_catalog['operationContracts'][function]
        schemas = contract['structuralSchemas']
        self.assertEqual(schemas, browser_catalog['operationContracts'][function]['structuralSchemas'])
        self.assertEqual(schemas['resultSchemaScope'], 'envelope')
        guidance = mcp_catalog['functions'][function]['programContract']
        self.assertEqual(guidance, browser_catalog['functions'][function]['programContract'])
        example, = [entry['program'] for entry in guidance['examples']
                    if selector in entry['program']['arguments']]
        program = copy.deepcopy(example)
        program['arguments'][selector] = reference
        Draft202012Validator(schemas['programSchema']).validate(program)
        browser = self.dispatch(path, {**scope, 'program': program})
        mcp = self.application.source('fixture', program)
        self.assertEqual(browser, mcp)
        Draft202012Validator(schemas['resultSchema']).validate(mcp)
        if selector == 'requestId':
            self.assertEqual(mcp['result']['requestId'], reference)
        program['arguments'][selector] += '\n'
        with self.assertRaises(ProgramValidationError) as browser_error:
            self.dispatch(path, {**scope, 'program': program})
        with self.assertRaises(ProgramValidationError) as mcp_error:
            self.application.source('fixture', program)
        self.assertEqual(browser_error.exception.diagnostics, mcp_error.exception.diagnostics)
        self.assertEqual(mcp_error.exception.diagnostics['path'], '$.arguments.' + selector)
        return mcp['result']

    def expired(self):
        return mock.patch('epm_core.operation_admission_contract.time.time',
                          return_value=self.now + 1800)

    def counts(self):
        with self.case.psycopg.connect(self.case.test_dsn) as db:
            return tuple(db.execute(f'SELECT count(*) FROM epm.{table} WHERE workspace_id=%s AND application_id=%s',
                         (self.scope.workspace_id, self.scope.application_id)).fetchone()[0]
                         for table in ('job', 'source_batch', 'source_import_execution', 'operation_receipt'))

    def downgrade(self):
        # Privileged fault injection is confined to this disposable fixture.
        with self.case.psycopg.connect(self.case.test_dsn) as db:
            db.execute("""UPDATE epm.application_access_grant SET role='Reader'
                WHERE workspace_id=%s AND application_id=%s AND issuer=%s AND subject_id=%s""",
                (self.scope.workspace_id, self.scope.application_id,
                 self.case.test_identity.issuer, self.case.test_identity.subject_id))

    def assert_wrong_routes_refused(self, body):
        from epm_core.expired_operation_replay import replay_owner_profile
        profile = replay_owner_profile(body['program']['function'])
        # This browser-source owner remains retired at the general public
        # admission boundary; refusal occurs there before replay routing.
        adapter_refusal = ('APPLICATION_FUNCTION_RETIRED'
            if body['program']['function'] == 'facts.planning.scenario.copy.prepare'
            else 'OPERATION_ADMISSION_EXPIRED')
        calls = {
            'submit_v2_program': lambda: self.application.submit('fixture', body['program'],
                preview_token=body.get('previewToken', 'original-unused-preview'),
                idempotency_key=body['idempotencyKey']),
            'execute_v2_application_schedule': lambda: self.application.application_schedule(
                'fixture', body['program'], idempotency_key=body['idempotencyKey']),
            'execute_v2_application_workflow_occurrence': lambda: self.application.application_workflow_occurrence(
                'fixture', body['program'], idempotency_key=body['idempotencyKey']),
        }
        with self.expired():
            for tool, call in calls.items():
                if tool != profile['mcpTool']:
                    with self.subTest(wrong_tool=tool), self.assertRaisesRegex(ValueError, adapter_refusal):
                        call()
            if profile['browserPath'] != '/api/submit':
                wrong = {**body, 'dependsOnJobIds': [], 'previewToken': 'original-unused-preview'}
                with self.assertRaisesRegex(ValueError, adapter_refusal):
                    self.dispatch('/api/submit', wrong)
                with self.assertRaisesRegex(ValueError, 'OPERATION_ADMISSION_EXPIRED'):
                    self.language.submit(self.scope, body['program'],
                        preview_token='original-unused-preview', idempotency_key=body['idempotencyKey'])

    def metadata_creation_packet(self, kind, suffix):
        arguments = {'dimensionId': 'custom-axis', 'name': 'Recovery ' + suffix,
            'expectedMetadataRevision': self.source.state()['metadataRevision']}
        if kind == 'dimension':
            arguments.update(dimensionId='recovery-' + suffix, modelRole='Currency')
        else:
            arguments['memberId'] = 'recovery-' + suffix
        return self.packet('metadata.' + kind + '.create', arguments)

    def test_metadata_creations_recover_expired_exact_receipts_without_new_work(self):
        originals = []
        missing = []
        for kind in ('dimension', 'member'):
            body = self.metadata_creation_packet(kind, kind)
            original = self.dispatch('/api/metadata-action', body)
            originals.append((body, original))
            missing.append(self.metadata_creation_packet(kind, 'missing-' + kind))
        # The second creation advanced metadata beyond the first request's pin.
        before = self.source.state()
        counts = self.counts()
        with self.expired():
            for body, original in originals:
                self.assertEqual(self.dispatch('/api/metadata-action', body), original)
                self.assertEqual(self.application.metadata('fixture', body['program'],
                    idempotency_key=body['idempotencyKey']), original)
                altered = copy.deepcopy(body)
                altered['program']['arguments']['name'] = 'Different creation'
                with self.assertRaisesRegex(ValueError, 'OPERATION_ADMISSION_MISMATCH'):
                    self.dispatch('/api/metadata-action', altered)
                with self.assertRaisesRegex(ValueError, 'OPERATION_ADMISSION_MISMATCH'):
                    self.language.execute_metadata(ApplicationScope(self.scope.workspace_id, 'other'),
                        body['program'], idempotency_key=body['idempotencyKey'])
            for body in missing:
                with self.assertRaisesRegex(ValueError, 'OPERATION_ADMISSION_EXPIRED'):
                    self.dispatch('/api/metadata-action', body)
                with self.assertRaisesRegex(ValueError, 'OPERATION_ADMISSION_EXPIRED'):
                    self.application.metadata('fixture', body['program'], idempotency_key=body['idempotencyKey'])
        self.assertEqual(self.source.state(), before)
        self.assertEqual(self.counts(), counts)
        self.downgrade()
        with self.expired():
            for body, _ in originals:
                with self.assertRaises(AccessDenied):
                    self.dispatch('/api/metadata-action', body)
                with self.assertRaises(AccessDenied):
                    self.application.metadata('fixture', body['program'], idempotency_key=body['idempotencyKey'])
        self.assertEqual(self.counts(), counts)

    def test_all_atomic_metadata_writers_recover_only_the_original_after_expiry(self):
        from epm_core.postgres_metadata import METADATA_MUTATION_FUNCTIONS

        dimension = {'dimensionId': 'custom-axis'}
        member = {**dimension, 'memberId': 'replay-member'}
        edge = {'relationshipId': 'replay-edge'}
        hierarchy = {**dimension, 'hierarchyId': 'REPLAY_PRIMARY'}
        tag = {**dimension, 'tagId': 'ReplayTag'}
        descriptions = {'shortDescription': 'Updated description', 'detailedDescription': 'Retained original metadata intent.'}
        cases = [
            ('dimension.create', {'dimensionId': 'replay-empty', 'name': 'Empty currency', 'modelRole': 'Currency'}),
            ('member.create', {**member, 'name': 'Replay member'}),
            ('dimension.rename', {**dimension, 'name': 'Renamed axis'}),
            ('dimension.describe', {**dimension, **descriptions}),
            ('member.rename', {**member, 'name': 'Renamed member'}),
            ('member.describe', {**member, **descriptions}),
            ('member.numeric-kind.set', {**member, 'numericValueKind': 'ratio'}),
            ('member.aggregation-operator.set', {**member, 'aggregationOperator': 'Subtract'}),
            ('security-tag.create', {**tag, 'displayName': 'Replay access', 'shortDescription': '', 'semanticDescription': ''}),
            ('security-tag.update', {**tag, 'displayName': 'Updated access', 'shortDescription': 'Updated', 'semanticDescription': 'Updated'}),
            ('dimension.security-string.set', {**dimension, 'securityString': 'read=ReplayTag;write=ReplayTag'}),
            ('member.security-tags.set', {**member, 'readTags': ['ReplayTag'], 'writeTags': []}),
            ('member.security-string.set', {**member, 'securityString': 'read=ReplayTag;write=ReplayTag'}),
            ('hierarchy.create', {**hierarchy, 'name': 'Primary hierarchy', 'membershipMode': 'explicit', 'isDefault': True}),
            ('hierarchy.members.set', {**hierarchy, 'members': [{'memberId': name, 'status': 'Active'} for name in ('member-a', 'member-b')]}),
            ('hierarchy.rename', {**hierarchy, 'name': 'Renamed hierarchy'}),
            ('relationship.create', {**dimension, **edge, 'hierarchyId': hierarchy['hierarchyId'], 'name': 'Replay edge', 'parentMemberId': 'member-a', 'childMemberId': 'member-b'}),
            ('relationship.rename', {**edge, 'name': 'Renamed edge'}),
            ('relationship.describe', {**edge, **descriptions}),
            ('relationship.security-string.set', {**edge, 'securityString': 'read=ReplayTag;write=ReplayTag'}),
            ('relationship.aggregation-operator.set', {**edge, 'aggregationOperatorOverride': 'Subtract'}),
            ('relationship.status.set', {**edge, 'status': 'Inactive'}),
            ('hierarchy.create', {**dimension, 'hierarchyId': 'REPLAY_SECOND', 'name': 'Second hierarchy', 'membershipMode': 'all_active', 'isDefault': False}),
            ('hierarchy.default.set', {**dimension, 'hierarchyId': 'REPLAY_SECOND'}),
            ('hierarchy.status.set', {**hierarchy, 'status': 'Inactive'}),
            ('security-tag.create', {**dimension, 'tagId': 'UnusedTag', 'displayName': 'Unused tag', 'shortDescription': '', 'semanticDescription': ''}),
            ('security-tag.status.set', {**dimension, 'tagId': 'UnusedTag', 'status': 'Inactive'}),
            ('member.status.set', {**member, 'status': 'Inactive'}),
            ('dimension.status.set', {'dimensionId': 'replay-empty', 'status': 'Inactive'}),
            ('dimension.delete', {'dimensionId': 'replay-empty'}),
        ]
        self.assertEqual({'metadata.' + function for function, _ in cases}, METADATA_MUTATION_FUNCTIONS)
        from platform_postgres_web_http import _METADATA_ACTIONS
        def execute(body):
            if body['program']['function'] in _METADATA_ACTIONS:
                return self.dispatch('/api/metadata-action', body)
            return self.application.metadata('fixture', body['program'], idempotency_key=body['idempotencyKey'])

        originals, missing = [], []
        for function, args in cases:
            with self.subTest(function=function, arguments=args):
                body = self.packet('metadata.' + function, {**args,
                    'expectedMetadataRevision': self.source.state()['metadataRevision']})
                original = execute(body)
                self.assertEqual(original['result']['changedCount'], 1)
                originals.append((body, original))
                missing.append(self.packet('metadata.' + function, body['program']['arguments']))
        before, counts = self.source.state(), self.counts()
        with self.expired():
            for body, original in originals:
                with self.subTest(function=body['program']['function']):
                    self.assertEqual(execute(body), original)
                    self.assertEqual(self.application.metadata('fixture', body['program'],
                        idempotency_key=body['idempotencyKey']), original)
                    altered = copy.deepcopy(body)
                    altered['program']['arguments']['expectedMetadataRevision'] += 1
                    with self.assertRaisesRegex(ValueError, 'OPERATION_ADMISSION_MISMATCH'):
                        execute(altered)
                    with self.assertRaisesRegex(ValueError, 'OPERATION_ADMISSION_MISMATCH'):
                        self.language.execute_metadata(ApplicationScope(self.scope.workspace_id, 'other'),
                            body['program'], idempotency_key=body['idempotencyKey'])
            for body in missing:
                with self.subTest(missing=body['program']['function']):
                    with self.assertRaisesRegex(ValueError, 'OPERATION_ADMISSION_EXPIRED'):
                        execute(body)
                    with self.assertRaisesRegex(ValueError, 'OPERATION_ADMISSION_EXPIRED'):
                        self.application.metadata('fixture', body['program'], idempotency_key=body['idempotencyKey'])
        self.assertEqual(self.source.state(), before)
        self.assertEqual(self.counts(), counts)
        self.downgrade()
        with self.expired():
            for body, _ in originals:
                with self.assertRaises(AccessDenied):
                    execute(body)
                with self.assertRaises(AccessDenied):
                    self.application.metadata('fixture', body['program'], idempotency_key=body['idempotencyKey'])
        self.assertEqual(self.counts(), counts)

    def test_creation_waiting_at_writer_fence_cannot_commit_after_expiry(self):
        from concurrent.futures import ThreadPoolExecutor
        from epm_core.postgres_language_v2 import PostgresLanguageV2

        # A second fully owned application remains usable while the first is locked.
        other = self.fixture_class.fixture('runTest')
        self.addCleanup(other.tearDown)
        other.setUp()
        other_language = PostgresLanguageV2(other.runtime_dsn,
            identity=other.test_identity, preview_secret=self.language.preview_secret)
        for kind in ('dimension', 'member', 'dimension.describe'):
            with self.subTest(kind=kind):
                body = (self.packet('metadata.dimension.describe', {
                    'dimensionId': 'custom-axis', 'shortDescription': 'Waiting description',
                    'detailedDescription': '', 'expectedMetadataRevision': self.source.state()['metadataRevision']})
                    if kind == 'dimension.describe' else self.metadata_creation_packet(kind, 'waiting-' + kind))
                before = self.source.state()
                counts = self.counts()
                with mock.patch('epm_core.operation_admission_contract.time.time', return_value=self.now) as clock:
                    with ThreadPoolExecutor(max_workers=1) as pool:
                        with self.case.psycopg.connect(self.case.test_dsn) as lock:
                            lock.execute('SELECT 1 FROM epm.application_state WHERE workspace_id=%s '
                                'AND application_id=%s FOR UPDATE',
                                (self.scope.workspace_id, self.scope.application_id))
                            waiting = pool.submit(self.dispatch, '/api/metadata-action', body)
                            try:
                                deadline = time.monotonic() + 5
                                blocked = False
                                while time.monotonic() < deadline:
                                    with self.case.psycopg.connect(self.case.test_dsn) as inspect:
                                        blocked = inspect.execute("SELECT EXISTS (SELECT 1 FROM pg_stat_activity "
                                            "WHERE datname=current_database() AND wait_event_type='Lock' "
                                            "AND query LIKE '%FOR UPDATE OF s%')").fetchone()[0]
                                    if blocked:
                                        break
                                    time.sleep(0.01)
                                self.assertTrue(blocked, 'Mutation must actually reach the writer lock')
                                other_state = other_language.execute_read(other.scope,
                                    {'languageVersion': 2, 'function': 'application.state.read', 'arguments': {}})['result']
                                independent = {'languageVersion': 2, 'function': 'metadata.member.create',
                                    'arguments': {'dimensionId': 'custom-axis', 'memberId': 'independent-' + kind,
                                        'name': 'Independent ' + kind, 'expectedMetadataRevision': other_state['metadataRevision']}}
                                admitted = other_language.issue_operation_admission(other.scope, independent, now=self.now)
                                self.assertEqual(other_language.execute_metadata(other.scope, independent,
                                    idempotency_key=admitted.operation_id)['result']['changedCount'], 1)
                                clock.return_value = self.now + 1800
                            finally:
                                lock.rollback()
                        with self.assertRaisesRegex(ValueError, 'OPERATION_ADMISSION_EXPIRED'):
                            waiting.result(timeout=5)
                        with self.assertRaisesRegex(ValueError, 'OPERATION_ADMISSION_EXPIRED'):
                            self.dispatch('/api/metadata-action', body)
                self.assertEqual(self.source.state(), before)
                self.assertEqual(self.counts(), counts)

    def test_expired_batch_replays_same_publication_through_browser_mcp_and_core(self):
        from epm_core.postgres_jobs import PostgresFixedJobRunner
        program = {'languageVersion': 2, 'function': 'facts.numeric.batch', 'arguments': {
            'mutations': [{'coordinate': {'custom-axis': 'member-a'}, 'op': 'set',
                'value': {'type': 'AmountLiteral', 'decimal': '100.00000001'}, 'expectedChangeId': ''}]}}
        preview = self.language.preview(self.scope, program)
        body = self.packet(program['function'], program['arguments'],
            dependsOnJobIds=[], previewToken=preview['previewToken'])
        accepted = self.dispatch('/api/submit', body)
        outcome = PostgresFixedJobRunner(worker_dsn=self.case.worker_dsn,
            runtime_dsn=self.case.runtime_dsn).run_once('expired-replay', scope=self.scope)
        self.assertEqual(outcome['status'], 'published')
        before = self.counts()
        self.assert_wrong_routes_refused(body)
        with self.expired():
            browser = self.dispatch('/api/submit', body)
            mcp = self.application.submit('fixture', body['program'],
                preview_token=body['previewToken'], idempotency_key=body['idempotencyKey'])
            core = self.language.submit(self.scope, body['program'],
                preview_token=body['previewToken'], idempotency_key=body['idempotencyKey'])
        for replay in (browser, mcp, core):
            self.assertEqual(replay['jobId'], accepted['jobId'])
            self.assertEqual(replay['status'], 'published')
            self.assertTrue(replay['duplicate'])
        self.assertEqual(before, self.counts())
        self.assertEqual(self.case.store.read_current(self.scope, self.case.coordinate).wire_amount(), '100.00000001')
        changed = copy.deepcopy(body)
        changed['program']['arguments']['mutations'][0]['value']['decimal'] = '200'
        with self.expired(), self.assertRaisesRegex(ValueError, 'OPERATION_ADMISSION_MISMATCH'):
            self.dispatch('/api/submit', changed)
        with self.expired(), self.assertRaisesRegex(ValueError, 'OPERATION_ADMISSION_MISMATCH'):
            self.language.submit(ApplicationScope(self.scope.workspace_id, 'foreign-application'),
                body['program'], preview_token=body['previewToken'], idempotency_key=body['idempotencyKey'])
        fresh = self.packet(program['function'], program['arguments'],
            dependsOnJobIds=[], previewToken=preview['previewToken'])
        with self.expired():
            for channel, submit in (
                    ('Browser', lambda: self.dispatch('/api/submit', fresh)),
                    ('MCP', lambda: self.application.submit('fixture', fresh['program'],
                        preview_token=fresh['previewToken'], idempotency_key=fresh['idempotencyKey'])),
                    ('core', lambda: self.language.submit(self.scope, fresh['program'],
                        preview_token=fresh['previewToken'], idempotency_key=fresh['idempotencyKey']))):
                with self.subTest(channel=channel), self.assertRaisesRegex(
                        ValueError, '^OPERATION_ADMISSION_EXPIRED$'):
                    submit()
        self.assertEqual(before, self.counts())
        self.assertEqual(self.case.store.read_current(self.scope, self.case.coordinate).wire_amount(),
                         '100.00000001')
        self.downgrade()
        with self.expired():
            with self.assertRaises(AccessDenied):
                self.dispatch('/api/submit', body)
            with self.assertRaises(AccessDenied):
                self.application.submit('fixture', body['program'],
                    preview_token=body['previewToken'], idempotency_key=body['idempotencyKey'])
        self.assertEqual(before, self.counts())

    def test_expired_import_request_retains_original_sent_identity_and_receipt(self):
        from epm_core.postgres_import_execution import PostgresImportExecutionWorker
        batch = self.source.stage([self.source.row('member-a', '42.00000001')])
        preview = self.source.preview(batch)
        body = self.packet('facts.transfer.import.request', {'idempotencyKey': 'client-inner-intent',
            'batchId': batch, 'previewToken': preview['previewToken']})
        accepted = self.dispatch('/api/source-load', body)['result']
        pending = self.discovered_transfer_status('/api/source-load', 'facts.transfer.import.read',
            accepted['requestId'])
        self.assertEqual((pending['status'], pending['result']), ('Accepted', None))
        worker = PostgresImportExecutionWorker(self.case.worker_dsn, worker_id='expired-import',
            preview_secret=self.language.preview_secret, runtime_dsn=self.case.runtime_dsn)
        completed = worker.process(self.scope, accepted['requestId'])
        self.assertEqual(completed['status'], 'Completed')
        with self.case.psycopg.connect(self.case.test_dsn) as db:
            key = db.execute('SELECT idempotency_key FROM epm.source_import_execution WHERE request_id=%s',
                             (accepted['requestId'],)).fetchone()[0]
        self.assertEqual(key, body['idempotencyKey'])
        self.assertNotEqual(key, body['program']['arguments']['idempotencyKey'])
        before = self.counts()
        status = self.discovered_transfer_status('/api/source-load', 'facts.transfer.import.read',
            accepted['requestId'])
        self.assertEqual((status['status'], status['result']), ('Completed', completed['result']))
        self.assert_wrong_routes_refused(body)
        with self.expired():
            self.assertEqual(self.discovered_transfer_status('/api/source-load',
                'facts.transfer.import.read', key, selector='operationId'), status)
            replay = self.dispatch('/api/source-load', body)['result']
        self.assertEqual(replay['requestId'], accepted['requestId'])
        self.assertEqual(replay['result'], completed['result'])
        self.assertTrue(replay['duplicate'])
        self.assertEqual(self.counts(), before)

        changed = copy.deepcopy(body)
        changed['program']['arguments']['previewToken'] += 'changed'
        with self.expired(), self.assertRaisesRegex(ValueError, 'OPERATION_ADMISSION_MISMATCH'):
            self.dispatch('/api/source-load', changed)
        self.downgrade()
        with self.expired(), self.assertRaises(AccessDenied):
            self.dispatch('/api/source-load', body)
        read = {'languageVersion': 2, 'function': 'facts.transfer.import.read',
                'arguments': {'operationId': key}}
        with self.assertRaises(AccessDenied):
            self.dispatch('/api/source-load', {'workspaceId': self.scope.workspace_id,
                'applicationId': self.scope.application_id, 'program': read})
        with self.assertRaises(AccessDenied):
            self.application.source('fixture', read)
        self.assertEqual(self.counts(), before)

    def test_retryable_import_status_preserves_single_original_receipt(self):
        from epm_core.postgres_import_execution import PostgresImportExecutionWorker
        from epm_core.postgres_source_batch import PostgresSourceBatch

        batch = self.source.stage([self.source.row('member-a', '42.00000001')])
        preview = self.source.preview(batch)
        packet = self.packet('facts.transfer.import.request', {
            'idempotencyKey': 'retry-original-intent', 'batchId': batch,
            'previewToken': preview['previewToken']})
        request = self.dispatch('/api/source-load', packet)['result']
        request_id = request['requestId']
        before_release = self.counts()
        worker = PostgresImportExecutionWorker(self.case.worker_dsn, worker_id='retry-import',
            preview_secret=self.language.preview_secret, runtime_dsn=self.case.runtime_dsn)
        with mock.patch.object(PostgresSourceBatch, 'publish',
                side_effect=self.case.psycopg.errors.LockNotAvailable()):
            retry = worker.process(self.scope, request_id)
        self.assertEqual((retry['status'], retry['claimGeneration'], retry['errorCode'],
            retry['result']), ('Accepted', 1, 'IMPORT_EXECUTION_RETRYABLE_DATABASE', None))
        self.assertEqual(self.discovered_transfer_status('/api/source-load',
            'facts.transfer.import.read', request_id), retry)
        self.assertEqual(self.counts(), before_release)

        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            completed = worker.process(self.scope, request_id)
            if completed['status'] == 'Completed':
                break
            self.assertEqual(completed, retry)
            time.sleep(.05)
        self.assertEqual((completed['status'], completed['claimGeneration'], completed['errorCode']),
                         ('Completed', 2, None))
        self.assertEqual(self.discovered_transfer_status('/api/source-load',
            'facts.transfer.import.read', request_id), completed)
        self.assertEqual(self.case.store.read_current(self.scope,
            self.case.coordinate).wire_amount(), '42.00000001')
        self.assertEqual(self.counts(), (*before_release[:-1], before_release[-1] + 1))

    def test_global_worker_resumes_bounded_export_pages_and_payload_chunks(self):
        from dataclasses import replace
        from epm_core.postgres_worker_service import PostgresWorkerService

        revision = self.source.state()['metadataRevision']
        members = ['member-a']
        for index in range(51):
            member = f'export-member-{index:02d}'
            self.language.execute_metadata(self.scope, {'languageVersion': 2,
                'function': 'metadata.member.create', 'arguments': {
                    'dimensionId': 'custom-axis', 'memberId': member, 'name': member,
                    'expectedMetadataRevision': revision}},
                idempotency_key=f'export-meta-{index:02d}')
            revision += 1
            members.append(member)
        batch = self.source.stage([self.source.row(member, f'{index + 1}.12500001')
                                   for index, member in enumerate(members)])
        self.source.publish(batch, self.source.preview(batch))
        state = self.source.state()
        self.downgrade()
        identity = replace(self.case.test_identity, groups=('unmapped-token-group',))
        self.case.test_identity = identity
        self.application._identity.return_value = identity
        packet = self.packet('facts.transfer.export.request', {'idempotencyKey': 'bounded-worker-export',
            'members': {}, 'expectedSnapshotRevision': state['commitRevision'],
            'expectedMetadataRevision': state['metadataRevision'], 'expiresAt': self.now + 3600})
        request = self.dispatch('/api/export', packet)['result']
        with self.case.psycopg.connect(self.case.test_dsn) as db:
            groups, = db.execute('''SELECT verified_groups FROM epm.fact_export_producer_request
                WHERE workspace_id=%s AND application_id=%s AND request_id=%s''',
                (self.scope.workspace_id, self.scope.application_id, request['requestId'])).fetchone()
        self.assertEqual(groups, [])
        worker = PostgresWorkerService(worker_dsn=self.case.worker_dsn,
            runtime_dsn=self.case.runtime_dsn, preview_secret=self.language.preview_secret)
        first_claimant = worker.claimant
        statuses = ('checkpoint', 'prepared', 'checkpoint', 'complete')
        native_statuses = ('Reading', 'Prepared', 'Publishing', 'Completed')
        for index, (outcome, status) in enumerate(zip(statuses, native_statuses, strict=True)):
            worker.claimant = f'{first_claimant}-{index}'
            step = worker._run_transfer_export_once()
            self.assertIsNotNone(step)
            self.assertEqual((step['requestId'], step['status']), (request['requestId'], outcome))
            observed = self.discovered_transfer_status('/api/export', 'facts.transfer.export.read',
                request['requestId'])
            self.assertEqual(observed['status'], status)
            self.assertEqual(observed['pageCount'], 1 if index == 0 else 2)
            self.assertEqual(observed['artifactId'] is not None, status == 'Completed')
            if status == 'Publishing':
                self.assertIn('artifactId', step)
                self.assertFalse(worker.transfer_export_dispatch.yield_checkpoint({
                    'workspace_id': self.scope.workspace_id, 'application_id': self.scope.application_id,
                    'request_id': request['requestId'], 'claim_generation': 1,
                    'claimant': first_claimant + '-0'}))
        self.assertIsNone(worker._run_transfer_export_once())
        summary = self.application.read('fixture', {'languageVersion': 2,
            'function': 'facts.transfer.export.manifest.read', 'arguments': {
                'artifactId': observed['artifactId']}})['result']
        manifest = summary['artifact']
        self.assertEqual(manifest['snapshotRevision'], state['commitRevision'])
        self.assertEqual(manifest['totalRowCount'], len(members))
        self.assertEqual(manifest['manifestDigest'], step['manifestDigest'])
        replay = self.dispatch('/api/export', packet)['result']
        self.assertEqual(replay, {**observed, 'duplicate': True})

    def test_expired_export_request_returns_only_original_owned_request(self):
        from epm_core.postgres_access import VerifiedIdentity
        from epm_core.postgres_language_v2 import PostgresLanguageV2
        from epm_core.postgres_transfer_orchestration import PostgresTransferExportWorker
        batch = self.source.stage([self.source.row('member-a', '17.00000001')])
        self.source.publish(batch, self.source.preview(batch))
        state = self.source.state()
        self.downgrade()
        body = self.packet('facts.transfer.export.request', {'idempotencyKey': 'inner-export-intent',
            'members': {}, 'expectedSnapshotRevision': state['commitRevision'],
            'expectedMetadataRevision': state['metadataRevision'], 'expiresAt': self.now + 3600})
        accepted = self.dispatch('/api/export', body)['result']
        pending = self.discovered_transfer_status('/api/export', 'facts.transfer.export.read',
            accepted['requestId'])
        self.assertEqual((pending['status'], pending['artifactId']), ('Accepted', None))
        worker = PostgresTransferExportWorker(self.case.runtime_dsn,
            identity=self.case.test_identity, preview_secret=self.language.preview_secret,
            worker_id='expired-export')
        worker.process(self.scope, accepted['requestId'])
        status = self.discovered_transfer_status('/api/export', 'facts.transfer.export.read',
            accepted['requestId'])
        self.assertEqual(status['status'], 'Completed')
        self.assertIsNotNone(status['artifactId'])

        def counts():
            with self.case.psycopg.connect(self.case.test_dsn) as db:
                return tuple(db.execute(f'SELECT count(*) FROM epm.{table} WHERE workspace_id=%s AND application_id=%s',
                    (self.scope.workspace_id, self.scope.application_id)).fetchone()[0]
                    for table in ('fact_export_producer_request', 'fact_export_producer_page', 'fact_export_artifact'))
        with self.case.psycopg.connect(self.case.test_dsn) as db:
            key = db.execute('SELECT idempotency_key FROM epm.fact_export_producer_request WHERE request_id=%s',
                (accepted['requestId'],)).fetchone()[0]
        self.assertEqual(key, body['idempotencyKey'])
        self.assertNotEqual(key, body['program']['arguments']['idempotencyKey'])
        before = counts()
        self.assert_wrong_routes_refused(body)
        with self.expired():
            self.assertEqual(self.discovered_transfer_status('/api/export',
                'facts.transfer.export.read', key, selector='operationId'), status)
            replay = self.dispatch('/api/export', body)['result']
            self.assertEqual(replay, {**status, 'duplicate': True})
            missing = self.packet(body['program']['function'], body['program']['arguments'])
            with self.assertRaisesRegex(ValueError, 'OPERATION_ADMISSION_EXPIRED'):
                self.dispatch('/api/export', missing)
            changed = copy.deepcopy(body)
            changed['program']['arguments']['members'] = {'custom-axis': 'member-b'}
            with self.assertRaisesRegex(ValueError, 'OPERATION_ADMISSION_MISMATCH'):
                self.dispatch('/api/export', changed)
            foreign = PostgresLanguageV2(self.case.runtime_dsn,
                identity=VerifiedIdentity(self.case.test_identity.issuer, 'other', issued_at=1),
                preview_secret=self.language.preview_secret)
            for language, scope in ((foreign, self.scope),
                    (self.language, ApplicationScope(self.scope.workspace_id, 'foreign-application'))):
                with self.assertRaisesRegex(ValueError, 'OPERATION_ADMISSION_MISMATCH'):
                    language.reconcile_expired_operation(scope, body['program'],
                        idempotency_key=body['idempotencyKey'], transport=('browserPath', '/api/export'))
        self.assertEqual(counts(), before)
        # Export replay needs current READ, not WRITE. Removing the actual read
        # grant must still refuse even when the original artifact is complete.
        with self.expired():
            self.assertEqual(self.dispatch('/api/export', body)['result']['requestId'], accepted['requestId'])
        with self.case.psycopg.connect(self.case.test_dsn) as db:
            db.execute("UPDATE epm.application_access_grant SET role='Administrator' WHERE workspace_id=%s AND application_id=%s",
                (self.scope.workspace_id, self.scope.application_id))
        with self.expired(), self.assertRaisesRegex(ValueError, 'EXPORT_PRODUCER_REQUEST_CONFLICT'):
            self.dispatch('/api/export', body)
        with self.assertRaisesRegex(ValueError, 'EXPORT_PRODUCER_AUTHORIZATION_SCOPE_CHANGED'):
            self.discovered_transfer_status('/api/export', 'facts.transfer.export.read',
                                            key, selector='operationId')
        self.downgrade()
        with self.expired():
            self.assertEqual(self.dispatch('/api/export', body)['result']['artifactId'], status['artifactId'])
        with self.case.psycopg.connect(self.case.test_dsn) as db:
            db.execute('DELETE FROM epm.application_access_grant WHERE workspace_id=%s AND application_id=%s',
                (self.scope.workspace_id, self.scope.application_id))
        with self.expired(), self.assertRaises(AccessDenied):
            self.dispatch('/api/export', body)
        self.assertEqual(counts(), before)

    def test_expired_export_cancel_stays_rejected_and_owned_status_reconciles(self):
        from epm_core.expired_operation_replay import replay_owner_profile
        from epm_core.postgres_access import VerifiedIdentity

        batch = self.source.stage([self.source.row('member-a', '17.00000001')])
        self.source.publish(batch, self.source.preview(batch))
        state = self.source.state()
        self.downgrade()
        created = []
        for name in ('cancel-accepted', 'cancel-unsent'):
            body = self.packet('facts.transfer.export.request', {
                'idempotencyKey': name, 'members': {},
                'expectedSnapshotRevision': state['commitRevision'],
                'expectedMetadataRevision': state['metadataRevision'],
                'expiresAt': self.now + 3600})
            created.append(self.dispatch('/api/export', body)['result'])
        cancelled, untouched = created
        packets = [self.packet('facts.transfer.export.cancel', {'requestId': row['requestId']})
                   for row in created]
        accepted = self.dispatch('/api/export', packets[0])['result']
        self.assertTrue(accepted['cancelRequested'])
        self.assertIsNone(replay_owner_profile('facts.transfer.export.cancel'))

        def export_records():
            with self.case.psycopg.connect(self.case.test_dsn) as db:
                return tuple(db.execute(f'''SELECT to_jsonb(t) FROM epm.{table} t
                    WHERE workspace_id=%s AND application_id=%s ORDER BY to_jsonb(t)::text''',
                    (self.scope.workspace_id, self.scope.application_id)).fetchall()
                    for table in ('fact_export_producer_request', 'fact_export_producer_page',
                                  'fact_export_artifact', 'task', 'task_event'))

        def read_body(request_id):
            return {'workspaceId': self.scope.workspace_id, 'applicationId': self.scope.application_id,
                    'program': {'languageVersion': 2, 'function': 'facts.transfer.export.read',
                                'arguments': {'requestId': request_id}}}

        before = export_records()
        with self.expired():
            # Neither a previously sent nor an unsent expired cancellation is
            # promoted into a new command. The existing owned status is enough
            # to establish current outcome without inventing an intent receipt.
            for packet in packets:
                with self.assertRaisesRegex(ValueError, 'OPERATION_ADMISSION_EXPIRED'):
                    self.dispatch('/api/export', packet)
            status = self.discovered_transfer_status('/api/export', 'facts.transfer.export.read',
                cancelled['requestId'])
            self.assertEqual(status, accepted)
            self.assertEqual(status['status'], 'Cancelled')
            self.assertTrue(status['cancelRequested'])
            self.assertEqual(self.dispatch('/api/export', read_body(untouched['requestId']))['result'],
                             {key: value for key, value in untouched.items() if key != 'duplicate'})
            mcp = self.application.source('fixture', read_body(cancelled['requestId'])['program'])['result']
            self.assertEqual(mcp, accepted)
        self.assertEqual(export_records(), before)
        foreign = VerifiedIdentity(self.case.test_identity.issuer, 'stranger', issued_at=1)
        with self.case.psycopg.connect(self.case.test_dsn) as db:
            db.execute('''INSERT INTO epm.application_access_grant
                (workspace_id,application_id,issuer,subject_id,role) VALUES(%s,%s,%s,%s,'Reader')''',
                (self.scope.workspace_id, self.scope.application_id, foreign.issuer, foreign.subject_id))
        with self.assertRaisesRegex(ValueError, 'EXPORT_PRODUCER_REQUEST_UNAVAILABLE'):
            self.web._dispatch('/api/export', b'', read_body(cancelled['requestId']), foreign)
        with self.case.psycopg.connect(self.case.test_dsn) as db:
            db.execute('DELETE FROM epm.application_access_grant WHERE workspace_id=%s AND application_id=%s',
                (self.scope.workspace_id, self.scope.application_id))
        with self.assertRaises(AccessDenied):
            self.dispatch('/api/export', read_body(cancelled['requestId']))
        with self.assertRaises(AccessDenied):
            self.application.source('fixture', read_body(cancelled['requestId'])['program'])
        self.assertEqual(export_records(), before)

    def test_ungranted_source_effects_use_the_same_denial_for_present_and_absent_apps(self):
        from functools import partial

        from epm_core.postgres_access import VerifiedIdentity
        from epm_core.postgres_planning_copy import PostgresScenarioCopy
        from epm_core.postgres_source_batch import PostgresSourceBatch

        self.source.seed()
        batch_id = self.source.stage([self.source.row('member-a', '42.00000001')])
        preview = self.source.preview(batch_id)
        state = self.source.state()
        ungranted = VerifiedIdentity(self.case.test_identity.issuer, 'stranger', issued_at=1)
        store = PostgresSourceBatch(self.case.runtime_dsn, identity=ungranted,
                                    preview_secret=self.language.preview_secret)
        copier = PostgresScenarioCopy(self.case.runtime_dsn, identity=ungranted)
        begin = {
            'idempotency_key': 'denied-source-begin', 'mode': 'merge',
            'scope_members': {}, 'scope_all': True,
            'expected_metadata_revision': state['metadataRevision'],
            'expected_data_revision': state['dataRevision'],
        }
        copy_program = {'languageVersion': 2, 'function': 'facts.slice.copy.prepare',
                        'arguments': {'dimensionId': 'custom-axis', 'sourceMemberId': 'member-a',
                                      'targetMemberId': 'member-b', 'filterMembers': {},
                                      'mode': 'merge', 'expectedMetadataRevision': state['metadataRevision'],
                                      'expectedDataRevision': state['dataRevision'],
                                      'idempotencyKey': 'denied-source-copy'}}
        absent = ApplicationScope(self.scope.workspace_id, 'absent-source-application')
        before = self.counts()
        for label, scope in (('populated', self.scope), ('absent', absent)):
            calls = (
                ('begin', partial(store.begin, scope, **begin)),
                ('reconcile begin', partial(store.replay_begin, scope, **begin)),
                ('publish', partial(store.publish, scope, batch_id, preview_token=preview['previewToken'])),
                ('prepare copy', partial(copier.prepare, scope, copy_program)),
                ('reconcile copy', partial(copier.prepare, scope, copy_program, replay_only=True)),
            )
            for action, invoke in calls:
                with self.subTest(application=label, action=action):
                    with self.assertRaisesRegex(AccessDenied, '^APPLICATION_GRANT_REQUIRED$'):
                        invoke()
        self.assertEqual(self.counts(), before)
        self.assertEqual(self.source.state(), state)
        self.assertEqual(self.case.store.read_current(
            self.scope, self.case.coordinate).wire_amount(), '100.00000001')

    def test_expired_scenario_copy_prepare_uses_original_batch_without_new_staging(self):
        batch = self.source.stage([self.source.row('member-a', '100.00000001')])
        self.source.publish(batch, self.source.preview(batch))
        state = self.source.state()
        body = self.packet('facts.slice.copy.prepare', {
            'dimensionId': 'custom-axis', 'sourceMemberId': 'member-a',
            'targetMemberId': 'member-b', 'filterMembers': {}, 'mode': 'merge',
            'expectedMetadataRevision': state['metadataRevision'],
            'expectedDataRevision': state['dataRevision'], 'idempotencyKey': 'inner-copy-intent'})
        accepted = self.dispatch('/api/source-action', body)['result']
        with self.case.psycopg.connect(self.case.test_dsn) as db:
            stored = db.execute('SELECT idempotency_key FROM epm.source_batch WHERE batch_id=%s',
                                (accepted['batchId'],)).fetchone()[0]
        self.assertEqual(stored, body['idempotencyKey'])
        preview = self.source.preview(accepted['batchId'])
        self.source.publish(accepted['batchId'], preview)
        before = self.counts()
        self.assert_wrong_routes_refused(body)
        with self.expired():
            result = self.dispatch('/api/source-action', body)['result']
            self.assertEqual(result['batchId'], accepted['batchId'])
            self.assertEqual(result['contentDigest'], accepted['contentDigest'])
            self.assertEqual(result['status'], 'published')
            self.assertTrue(result['duplicate'])
            fresh = self.packet(body['program']['function'], body['program']['arguments'])
            with self.assertRaisesRegex(ValueError, 'OPERATION_ADMISSION_EXPIRED'):
                self.dispatch('/api/source-action', fresh)
            changed = copy.deepcopy(body)
            changed['program']['arguments']['mode'] = 'replace'
            with self.assertRaisesRegex(ValueError, 'OPERATION_ADMISSION_MISMATCH'):
                self.dispatch('/api/source-action', changed)
        self.assertEqual(self.counts(), before)
        self.downgrade()
        with self.expired(), self.assertRaises(AccessDenied):
            self.dispatch('/api/source-action', body)
        self.assertEqual(self.counts(), before)

    def assert_governance_replay(self, path, packets, mcp_method):
        from epm_core.postgres_language_v2 import PostgresLanguageV2
        from epm_core.postgres_access import VerifiedIdentity
        from epm_core.postgres_capability_contract import assert_public_program_admitted
        before = self.counts()
        with self.expired():
            for body, accepted in packets:
                self.assert_wrong_routes_refused(body)
                self.assertEqual(self.dispatch(path, body), accepted)
                self.assertEqual(getattr(self.application, mcp_method)(
                    'fixture', body['program'], idempotency_key=body['idempotencyKey']), accepted)
                self.assertEqual(self.language.reconcile_expired_operation(
                    self.scope, body['program'], idempotency_key=body['idempotencyKey']), accepted)
                fresh = self.packet(body['program']['function'], body['program']['arguments'])
                with self.assertRaisesRegex(ValueError, 'OPERATION_ADMISSION_EXPIRED'):
                    self.dispatch(path, fresh)
                changed = copy.deepcopy(body)
                arguments = changed['program']['arguments']
                token_field = next(field for field in ('expectedStateToken',
                    'expectedOccurrenceStateToken', 'expectedActivityStateToken') if field in arguments)
                token = arguments[token_field]
                arguments[token_field] = ('1' if token[0] == '0' else '0') + token[1:]
                assert_public_program_admitted(changed['program'])
                with self.assertRaisesRegex(ValueError, '^OPERATION_ADMISSION_MISMATCH$'):
                    self.dispatch(path, changed)
                with self.assertRaisesRegex(ValueError, '^OPERATION_ADMISSION_MISMATCH$'):
                    getattr(self.application, mcp_method)('fixture', changed['program'],
                        idempotency_key=changed['idempotencyKey'])
                foreign = PostgresLanguageV2(self.case.runtime_dsn,
                    identity=VerifiedIdentity(self.case.test_identity.issuer, 'other', issued_at=1),
                    preview_secret=self.language.preview_secret)
                with self.assertRaisesRegex(ValueError, 'OPERATION_ADMISSION_MISMATCH'):
                    foreign.reconcile_expired_operation(self.scope, body['program'],
                        idempotency_key=body['idempotencyKey'])
                with self.assertRaisesRegex(ValueError, 'OPERATION_ADMISSION_MISMATCH'):
                    self.language.reconcile_expired_operation(ApplicationScope(
                        self.scope.workspace_id, 'foreign-application'), body['program'],
                        idempotency_key=body['idempotencyKey'])
        self.assertEqual(self.counts(), before)

    def test_expired_schedule_lifecycle_replays_only_original_receipts(self):
        from openepm import ApplicationRule
        from epm_core.postgres_application_schedules import PostgresApplicationSchedules
        from scripts.programmable_source_authoring import application_rule_source
        from tests.source_definition_authoring_fixture import author_definition, publication
        from tests.test_schedule_occurrence_read_postgres import ScheduleOccurrenceReadPostgresTests
        helper = ScheduleOccurrenceReadPostgresTests('runTest')
        helper.case, helper.scope, helper.language = self.case, self.scope, self.language
        helper.schedules = PostgresApplicationSchedules(self.case.runtime_dsn,
            identity=self.case.test_identity)
        definition = ApplicationRule('occurrence.read.rule').then('facts.numeric.batch', {
            'mutations': [{'coordinate': {'custom-axis': 'member-a'}, 'op': 'set',
                'value': {'type': 'AmountLiteral', 'decimal': '1'}, 'expectedChangeId': ''}]},
                checkpoint_name='write').to_definition(name='Replay schedule rule')
        helper.rule = publication(author_definition(self.case, self.language,
            application_rule_source('occurrence.read.rule', definition),
            kind='ApplicationRule', definition_id='occurrence.read.rule'))
        current = helper.create_schedule('read.first')
        definition = helper.schedules.read(self.scope, 'read.first')['schedule']['definition']
        stale = self.packet('schedule.deactivate', {'scheduleId': 'read.first',
            'expectedStateToken': current['stateToken'], **helper.revisions()})
        packets = []
        for function, fields in (
                ('schedule.save', {'definition': definition}),
                ('schedule.activate', {'scheduleId': 'read.first'}),
                ('schedule.deactivate', {'scheduleId': 'read.first'})):
            body = self.packet(function, {**fields, 'expectedStateToken': current['stateToken'],
                **helper.revisions()})
            accepted = self.dispatch('/api/application-schedule', body)
            packets.append((body, accepted))
            current = accepted['result']
        original_sealer = 'epm_core.postgres_application_schedules.PostgresApplicationRules.seal_published'
        with mock.patch(original_sealer, side_effect=AssertionError('Replay must not seal/build')):
            self.assert_governance_replay('/api/application-schedule', packets, 'application_schedule')
        self.assertEqual(helper.schedules.read(self.scope, 'read.first')['schedule']['stateToken'],
                         current['stateToken'])
        before = (self.source.state(), self.counts())
        with self.assertRaisesRegex(ValueError, '^APPLICATION_SCHEDULE_STALE_CONTEXT$'):
            self.dispatch('/api/application-schedule', stale)
        with self.assertRaisesRegex(ValueError, '^APPLICATION_SCHEDULE_STALE_CONTEXT$'):
            self.application.application_schedule('fixture', stale['program'],
                idempotency_key=stale['idempotencyKey'])
        sibling = self.fixture_class('runTest')
        self.addCleanup(sibling.doCleanups)
        sibling.setUp()
        sibling_before = sibling.state()
        old_packet = packets[0][0]
        wrong_scope = {**old_packet, 'workspaceId': sibling.case.scope.workspace_id,
                       'applicationId': sibling.case.scope.application_id}
        with self.expired(), self.assertRaisesRegex(ValueError, '^OPERATION_ADMISSION_MISMATCH$'):
            self.dispatch('/api/application-schedule', wrong_scope)
        self.assertEqual(sibling.state(), sibling_before)
        self.assertEqual((self.source.state(), self.counts()), before)
        self.downgrade()
        with self.expired():
            for body, _ in packets:
                with self.assertRaises(AccessDenied):
                    self.dispatch('/api/application-schedule', body)

    def test_expired_workflow_transitions_keep_native_receipts_and_permissions(self):
        from epm_core.application_assignment import FORMAT as ASSIGNMENT_FORMAT
        from epm_core.application_workflow import FORMAT as WORKFLOW_FORMAT
        from epm_core.postgres_application_assignments import PostgresApplicationAssignments
        from epm_core.postgres_application_workflows import PostgresApplicationWorkflows
        def wire(function, arguments):
            return {'languageVersion': 2, 'function': function, 'arguments': arguments}
        def pins():
            state = self.source.state()
            return {'expectedMetadataRevision': state['metadataRevision'],
                'expectedPolicyRevision': state['policyRevision'], 'expectedSchemaEpoch': state['schemaEpoch']}
        # The sparse fixture begins at metadata revision zero. Establish a real
        # governed revision before constructing its pinned native selection.
        self.source.metadata('metadata.dimension.describe', {
            'dimensionId': 'custom-axis', 'shortDescription': 'Workflow scope',
            'detailedDescription': 'Disposable exact replay qualification scope.'})
        assignments = PostgresApplicationAssignments(self.case.runtime_dsn, identity=self.case.test_identity)
        assignment = {'format': ASSIGNMENT_FORMAT, 'workspaceId': self.scope.workspace_id,
            'applicationId': self.scope.application_id, 'assignmentSetId': 'replay.owners',
            'name': 'Replay owners', 'effectiveFrom': '2020-01-01T00:00:00Z', 'effectiveTo': None,
            'assignments': [{'assignmentId': 'owner', 'name': 'Owner',
                'subjects': [self.case.test_identity.subject_id], 'groups': [],
                'memberSelectors': {'custom-axis': ['member-a', 'member-b']},
                'reviewerChain': [{'kind': 'Subject', 'id': self.case.test_identity.subject_id}],
                'dueAt': '2035-01-01T00:00:00Z', 'controls': {'reassignable': False,
                    'maxReassignments': 0, 'delegationAllowed': False,
                    'maxDelegationDepth': 0, 'delegationExpiresAt': None}}]}
        saved = assignments.execute(self.scope, wire('application.assignment.save', {
            'definition': assignment, **pins()}), idempotency_key='replay-assignment-save')
        assigned = assignments.execute(self.scope, wire('application.assignment.activate', {
            'assignmentSetId': 'replay.owners', 'expectedStateToken': saved['stateToken'], **pins()}),
            idempotency_key='replay-assignment-activate')
        def activity(name, kind, depends, return_to):
            return {'activityId': name, 'name': name.title(), 'kind': kind,
                'dependsOn': depends, 'returnTo': return_to, 'assignmentRef': {
                    'assignmentSetId': 'replay.owners', 'stateToken': assigned['stateToken'],
                    'digest': assigned['definitionDigest'], 'assignmentId': 'owner'},
                'destination': {'kind': 'Function', 'function': 'application.rule.run',
                    'argumentsDigest': 'd'*64},
                'evidenceContract': {'kind': 'ManualAttestation', 'statement': 'Prepared'}}
        flow = {'format': WORKFLOW_FORMAT, 'workspaceId': self.scope.workspace_id,
            'applicationId': self.scope.application_id, 'flowId': 'replay.flow', 'name': 'Replay flow',
            'selection': {'format': 'openepm-cube-selection-v1',
                'metadataRevision': pins()['expectedMetadataRevision'], 'dimensions': [{
                    'dimensionId': 'custom-axis', 'include': {'kind': 'members',
                        'memberIds': ['member-a', 'member-b']}, 'exclude': None}]},
            'activities': [activity('prepare', 'Action', [], None),
                           activity('review', 'Review', ['prepare'], 'prepare')]}
        workflows = PostgresApplicationWorkflows(self.case.runtime_dsn, identity=self.case.test_identity)
        saved = workflows.execute(self.scope, wire('application.workflow.save', {
            'definition': flow, **pins()}), idempotency_key='replay-workflow-save',
            available_functions=self.language.catalog()['functions'])
        active = workflows.execute(self.scope, wire('application.workflow.activate', {
            'flowId': 'replay.flow', 'expectedStateToken': saved['stateToken'], **pins()}),
            idempotency_key='replay-workflow-activate', available_functions=self.language.catalog()['functions'])
        packets = []
        def accept(function, arguments):
            body = self.packet(function, arguments)
            result = self.dispatch('/api/application-workflow-occurrence', body)
            packets.append((body, result))
            return result['result']
        occurrence = accept('application.workflow.occurrence.start', {
            'flowId': 'replay.flow', 'expectedStateToken': active['stateToken'], **pins()})
        sibling = self.dispatch('/api/application-workflow-occurrence', self.packet(
            'application.workflow.occurrence.start', {'flowId': 'replay.flow',
                'expectedStateToken': active['stateToken'], **pins()}))['result']
        from jsonschema import Draft202012Validator, FormatChecker
        from epm_core.public_program_contracts import public_program_contract
        worklist_function = 'application.workflow.worklist'
        worklist_schema = Draft202012Validator(public_program_contract(worklist_function)['resultSchema'],
                                               format_checker=FormatChecker())
        def read_worklist(**options):
            request = wire(worklist_function, {'includeBlocked': True, **options})
            body = {'workspaceId': self.scope.workspace_id, 'applicationId': self.scope.application_id,
                    'program': request}
            before = self.counts()
            result = self.dispatch('/api/read', body)
            self.assertEqual(result, self.application.read('fixture', request))
            self.assertEqual(result, self.language.execute_read(self.scope, request))
            worklist_schema.validate(result)
            self.assertEqual(self.counts(), before)
            return result['result']
        all_assigned = read_worklist()['items']
        self.assertEqual({item['occurrenceId'] for item in all_assigned},
                         {occurrence['occurrenceId'], sibling['occurrenceId']})
        filtered = read_worklist(occurrenceId=occurrence['occurrenceId'], limit=1)
        self.assertEqual(filtered, {'items': [item for item in all_assigned
            if item['occurrenceId'] == occurrence['occurrenceId']], 'blockedItems': [], 'nextCursor': None})
        self.assertEqual(read_worklist(occurrenceId='0'*32),
                         {'items': [], 'blockedItems': [], 'nextCursor': None})
        with self.assertRaisesRegex(ValueError, '^APPLICATION_WORKFLOW_WORKLIST_CURSOR_INVALID$'):
            read_worklist(occurrenceId=occurrence['occurrenceId'],
                          afterOccurrenceId=sibling['occurrenceId'], afterActivityId='prepare')
        def ready(activity_id):
            worklist = read_worklist(occurrenceId=occurrence['occurrenceId'])
            self.assertTrue(all(item['occurrenceId'] == occurrence['occurrenceId']
                                for item in worklist['items']))
            return next(item['activityStateToken'] for item in worklist['items']
                        if item['activityId'] == activity_id)
        accept('application.workflow.activity.complete', {'occurrenceId': occurrence['occurrenceId'],
            'activityId': 'prepare', 'expectedActivityStateToken': ready('prepare'),
            'evidence': {'kind': 'ManualAttestation', 'confirmed': True}})
        returned = accept('application.workflow.activity.return', {'occurrenceId': occurrence['occurrenceId'],
            'activityId': 'review', 'expectedActivityStateToken': ready('review'), 'reason': 'Recheck inputs'})
        read_function = 'application.workflow.occurrence.read'
        read_schema = Draft202012Validator(public_program_contract(read_function)['resultSchema'],
                                           format_checker=FormatChecker())
        def read_occurrence(**options):
            request = wire(read_function, {'occurrenceId': occurrence['occurrenceId'], **options})
            body = {'workspaceId': self.scope.workspace_id, 'applicationId': self.scope.application_id,
                    'program': request}
            before = self.counts()
            browser = self.dispatch('/api/read', body)
            self.assertEqual(browser, self.application.read('fixture', request))
            self.assertEqual(browser, self.language.execute_read(self.scope, request))
            read_schema.validate(browser)
            self.assertEqual(self.counts(), before)
            return browser['result']
        read = read_occurrence()
        self.assertNotIn('currentReturns', read)
        return_event = next(event for event in read['events'] if event['operationId'] == returned['operationId'])
        first = read_occurrence(eventLimit=1, includeCurrentReturns=True)
        self.assertEqual(first['nextEventOrdinal'], 1)
        self.assertEqual([event['eventType'] for event in first['events']], ['OccurrenceStarted'])
        self.assertEqual(first['currentReturns'], [return_event])
        reader_page = read_occurrence(eventLimit=1, afterEventOrdinal=first['nextEventOrdinal'])
        self.assertNotIn('currentReturns', reader_page)
        self.assertEqual([event['ordinal'] for event in reader_page['events']], [2])
        accept('application.workflow.activity.complete', {'occurrenceId': occurrence['occurrenceId'],
            'activityId': 'prepare', 'expectedActivityStateToken': ready('prepare'),
            'evidence': {'kind': 'ManualAttestation', 'confirmed': True}})
        self.assertEqual(read_occurrence(eventLimit=1, includeCurrentReturns=True)['currentReturns'], [])
        second_return = accept('application.workflow.activity.return', {'occurrenceId': occurrence['occurrenceId'],
            'activityId': 'review', 'expectedActivityStateToken': ready('review'), 'reason': 'Review corrected inputs'})
        latest = read_occurrence(eventLimit=1, includeCurrentReturns=True)
        self.assertEqual([event['operationId'] for event in latest['currentReturns']],
                         [second_return['operationId']])
        self.assertEqual(latest['currentReturns'][0]['evidence']['reason'], 'Review corrected inputs')
        accept('application.workflow.occurrence.cancel', {'occurrenceId': occurrence['occurrenceId'],
            'expectedOccurrenceStateToken': latest['occurrenceStateToken']})
        self.assertEqual(read_occurrence(eventLimit=1, includeCurrentReturns=True)['currentReturns'], [])
        self.assertEqual(read_worklist(occurrenceId=occurrence['occurrenceId']),
                         {'items': [], 'blockedItems': [], 'nextCursor': None})
        self.assertEqual(len(read_worklist(occurrenceId=sibling['occurrenceId'])['items']), 1)
        receipt_read = wire('application.operation.receipt.read', {'operationId': returned['operationId']})
        receipt_body = {'workspaceId': self.scope.workspace_id, 'applicationId': self.scope.application_id,
                        'program': receipt_read}
        receipt = self.dispatch('/api/read', receipt_body)['result']
        self.assertEqual(receipt, self.application.read('fixture', receipt_read)['result'])
        self.assertEqual(receipt['committedRevision'], returned['committedRevision'])
        self.assertEqual(receipt['outcome'], {'function': 'application.workflow.activity.return',
            'status': 'Active', 'occurrenceId': occurrence['occurrenceId'],
            'activityId': 'review', 'returnedToActivityId': 'prepare'})
        self.assertEqual(returned['returnedToActivityId'], 'prepare')
        self.assertEqual(return_event['evidence']['targetActivityId'], receipt['outcome']['returnedToActivityId'])
        self.assertEqual(return_event['evidence']['reason'], 'Recheck inputs')
        self.assert_governance_replay('/api/application-workflow-occurrence', packets,
                                      'application_workflow_occurrence')
        # A valid admission with no original execution must stay absent on both
        # read surfaces and cannot start an occurrence once it expires.
        unsubmitted = self.packet('application.workflow.occurrence.start', {
            'flowId': 'replay.flow', 'expectedStateToken': active['stateToken'], **pins()})
        missing_read = wire('application.operation.receipt.read', {
            'operationId': unsubmitted['idempotencyKey']})
        missing_body = {**receipt_body, 'program': missing_read}
        ready_before = read_worklist()
        counts_before = self.counts()
        with self.expired():
            with self.assertRaisesRegex(ValueError, '^OPERATION_RECEIPT_NOT_FOUND$'):
                self.dispatch('/api/read', missing_body)
            with self.assertRaisesRegex(ValueError, '^OPERATION_RECEIPT_NOT_FOUND$'):
                self.application.read('fixture', missing_read)
            with self.assertRaisesRegex(ValueError, '^OPERATION_ADMISSION_EXPIRED$'):
                self.dispatch('/api/application-workflow-occurrence', unsubmitted)
            with self.assertRaisesRegex(ValueError, '^OPERATION_ADMISSION_EXPIRED$'):
                self.application.application_workflow_occurrence('fixture',
                    unsubmitted['program'], idempotency_key=unsubmitted['idempotencyKey'])
        self.assertEqual(read_worklist(), ready_before)
        self.assertEqual(self.counts(), counts_before)
        # Exact completed/returned receipts retain the native current-read gate;
        # start/cancel require current admin. Neither reauthorizes a new effect.
        self.downgrade()
        self.assertEqual(self.dispatch('/api/read', receipt_body)['result'], receipt)
        with self.expired():
            for body, accepted in packets:
                if body['program']['function'] in ('application.workflow.activity.complete',
                                                   'application.workflow.activity.return'):
                    self.assertEqual(self.dispatch('/api/application-workflow-occurrence', body), accepted)
                else:
                    with self.assertRaises(AccessDenied):
                        self.dispatch('/api/application-workflow-occurrence', body)
        with self.case.psycopg.connect(self.case.test_dsn) as db:
            db.execute('DELETE FROM epm.application_access_grant WHERE workspace_id=%s AND application_id=%s',
                       (self.scope.workspace_id, self.scope.application_id))
        with self.assertRaises(AccessDenied):
            read_worklist(occurrenceId=sibling['occurrenceId'])
        with self.expired():
            for body, _ in packets:
                with self.assertRaises(AccessDenied):
                    self.dispatch('/api/application-workflow-occurrence', body)
        with self.assertRaises(AccessDenied):
            self.dispatch('/api/read', receipt_body)
        with self.assertRaises(AccessDenied):
            self.application.read('fixture', receipt_read)
        with self.assertRaises(AccessDenied):
            read_occurrence(eventLimit=1, includeCurrentReturns=True)
        with self.assertRaises(AccessDenied):
            self.application.read('fixture', wire(read_function, {'occurrenceId': occurrence['occurrenceId'],
                                   'eventLimit': 1, 'includeCurrentReturns': True}))

    def test_expired_detail_replacement_and_empty_set_preserve_exact_linked_total(self):
        from epm_core.postgres_jobs import PostgresFixedJobRunner
        for items, total in (([{'description': 'base', 'amount': '100.00000001'},
                               {'description': 'offset', 'amount': '-0.00000001'}],
                              '100.00000000'), ([], '0.00000000')):
            current = self.case.store.read_current(self.scope, self.case.coordinate)
            detail = self.case.detail_store().read_current(self.scope, self.case.coordinate)
            program = {'languageVersion': 2, 'function': 'facts.line-detail.replace',
                'arguments': {'coordinate': {'custom-axis': 'member-a'}, 'items': items,
                    'expectedCellChangeId': current.change_id,
                    'expectedDetailChangeId': detail.change_id}}
            preview = self.language.preview(self.scope, program)
            body = self.packet(program['function'], program['arguments'],
                dependsOnJobIds=[], previewToken=preview['previewToken'])
            accepted = self.dispatch('/api/submit', body)
            outcome = PostgresFixedJobRunner(worker_dsn=self.case.worker_dsn,
                runtime_dsn=self.case.runtime_dsn).run_once('expired-detail', scope=self.scope)
            self.assertEqual(outcome['status'], 'published')
            before = self.counts()
            self.assert_wrong_routes_refused(body)
            with self.expired():
                browser = self.dispatch('/api/submit', body)
                mcp = self.application.submit('fixture', body['program'],
                    preview_token=body['previewToken'], idempotency_key=body['idempotencyKey'])
            for result in (browser, mcp):
                self.assertEqual(result['jobId'], accepted['jobId'])
                self.assertTrue(result['duplicate'])
            self.assertEqual(before, self.counts())
            cell = self.case.store.read_current(self.scope, self.case.coordinate)
            self.assertTrue(cell.present)
            self.assertEqual(cell.wire_amount(), total)
            after = self.case.detail_store().read_current(self.scope, self.case.coordinate)
            self.assertTrue(after.present)
            self.assertEqual(len(after.items), len(items))
            self.assertEqual(format(after.total, 'f'), total)
            changed = copy.deepcopy(body)
            changed['program']['arguments']['items'] = [{'description': 'changed', 'amount': '1'}]
            with self.expired(), self.assertRaisesRegex(ValueError, 'OPERATION_ADMISSION_MISMATCH'):
                self.dispatch('/api/submit', changed)
            never_accepted = self.packet(program['function'], program['arguments'],
                dependsOnJobIds=[], previewToken=preview['previewToken'])
            with self.expired(), self.assertRaisesRegex(ValueError, 'OPERATION_ADMISSION_EXPIRED'):
                self.dispatch('/api/submit', never_accepted)
            self.assertEqual(before, self.counts())
        self.downgrade()
        with self.expired(), self.assertRaises(AccessDenied):
            self.dispatch('/api/submit', body)

    def test_expired_missing_import_and_begin_never_create_records(self):
        state = self.source.state()
        begin = self.packet('facts.source.begin', {'idempotencyKey': 'client-source-begin',
            'mode': 'merge', 'scopeMembers': {}, 'scopeAll': True,
            'expectedMetadataRevision': state['metadataRevision'], 'expectedDataRevision': state['dataRevision']})
        before = self.counts()
        with self.expired(), self.assertRaisesRegex(ValueError, 'OPERATION_ADMISSION_EXPIRED'):
            self.dispatch('/api/source-load', begin)
        self.assertEqual(before, self.counts())
        accepted = self.dispatch('/api/source-load', begin)['result']
        before = self.counts()
        self.assert_wrong_routes_refused(begin)
        with self.expired():
            replay = self.dispatch('/api/source-load', begin)['result']
        self.assertEqual(replay['batchId'], accepted['batchId'])
        self.assertTrue(replay['duplicate'])
        self.assertEqual(before, self.counts())
        batch = self.source.stage([self.source.row('member-a', '5')])
        preview = self.source.preview(batch)
        request = self.packet('facts.transfer.import.request', {'idempotencyKey': 'missing-import-intent',
            'batchId': batch, 'previewToken': preview['previewToken']})
        before = self.counts()
        with self.expired(), self.assertRaisesRegex(ValueError, 'OPERATION_ADMISSION_EXPIRED'):
            self.dispatch('/api/source-load', request)
        self.assertEqual(before, self.counts())
        self.assertFalse(self.case.store.read_current(self.scope, self.case.coordinate).present)

    def test_expired_source_publication_only_returns_an_existing_batch_receipt(self):
        batch = self.source.stage([self.source.row('member-a', '6.00000001')])
        preview = self.source.preview(batch)
        body = self.packet('facts.source.publish', {'batchId': batch, 'previewToken': preview['previewToken']})
        before = self.counts()
        with self.expired(), self.assertRaisesRegex(ValueError, 'OPERATION_ADMISSION_EXPIRED'):
            self.dispatch('/api/source-action', body)
        self.assertEqual(before, self.counts())
        original = self.dispatch('/api/source-action', body)
        before = self.counts()
        with self.expired():
            self.assertEqual(self.dispatch('/api/source-action', body), original)
        self.assertEqual(before, self.counts())

    def stage_snapshot(self):
        with self.case.psycopg.connect(self.case.test_dsn) as db:
            values={table:db.execute('SELECT * FROM epm.'+table+' WHERE workspace_id=%s AND application_id=%s ORDER BY batch_id'+(',chunk_index' if table=='source_batch_chunk' else ',row_ordinal' if table=='source_batch_row' else ''),
                (self.scope.workspace_id,self.scope.application_id)).fetchall()
                for table in ('source_batch','source_batch_chunk','source_batch_row')}
        return values,self.counts()

    def begin_staging(self):
        state=self.source.state()
        body=self.packet('facts.source.begin',{'idempotencyKey':'staging-original-intent',
            'mode':'merge','scopeMembers':{},'scopeAll':True,
            'expectedMetadataRevision':state['metadataRevision'],
            'expectedDataRevision':state['dataRevision']})
        return self.dispatch('/api/source-load',body)['result']['batchId']

    def csv_packet(self,batch,index=0,member='member-a',value='0'):
        return self.packet('facts.source.csv.append',{'batchId':batch,'chunkIndex':index,
            'csvText':'axis.custom-axis,literalType,value,sourceRef\n'+
                member+',AmountLiteral,'+value+',original-row\n'})

    def manifest_packet(self,batch,digest):
        return self.packet('facts.source.manifest.attach',{'batchId':batch,
            'requestKey':'original-manifest-intent','originKind':'file','originRef':'fixture.csv',
            'schemaVersion':'openepm.source.v1','schema':{'columns':['axis.custom-axis','literalType','value','sourceRef']},
            'contentDigest':digest})

    def test_staging_status_observes_all_four_original_steps_without_effects(self):
        from jsonschema import Draft202012Validator
        from epm_core.source_staging_status import READ, read_contract

        current = self.source.state()
        begin = self.packet('facts.source.begin', {'idempotencyKey': 'staging-original-intent',
            'mode': 'merge', 'scopeMembers': {}, 'scopeAll': True,
            'expectedMetadataRevision': current['metadataRevision'],
            'expectedDataRevision': current['dataRevision']})
        schema = read_contract()
        bodies = []

        def check(packet):
            original = packet['program']
            program = {'languageVersion': 2, 'function': READ, 'arguments': {
                'originalProgram': original, 'operationId': packet['idempotencyKey']}}
            body = {'workspaceId': self.scope.workspace_id, 'applicationId': self.scope.application_id,
                    'program': program}
            Draft202012Validator(schema['programSchema']).validate(program)
            before = self.stage_snapshot()
            with self.expired(), self.assertRaisesRegex(ValueError, 'SOURCE_STAGING_STATUS_UNAVAILABLE'):
                self.dispatch('/api/source-load', body)
            self.assertEqual(self.stage_snapshot(), before)
            accepted = self.dispatch('/api/source-load', packet)['result']
            staged = self.stage_snapshot()
            with self.expired():
                browser = self.dispatch('/api/source-load', body)
                self.assertEqual(browser, self.application.source('fixture', program))
                self.assertEqual(browser['result']['originalFunction'], original['function'])
                Draft202012Validator(schema['resultSchema']).validate(browser)
                self.assertEqual(browser['result']['outcome'],
                    {key: accepted[key] for key in browser['result']['outcome']})
            self.assertEqual(self.stage_snapshot(), staged)
            bodies.append(body)
            return accepted

        batch = check(begin)['batchId']
        progress = check(self.csv_packet(batch))
        check(self.packet('facts.source.seal', {'batchId': batch,
            'expectedRows': progress['rowCount'], 'expectedContentDigest': progress['contentDigest']}))
        check(self.manifest_packet(batch, progress['contentDigest']))

        # The native MCP source adapter retains the original batch and chunk
        # inputs without a Browser admission wrapper.
        append = bodies[1]['program']
        native = {**append, 'arguments': {'originalProgram': append['arguments']['originalProgram']}}
        self.assertEqual(self.application.source('fixture', native)['result']['outcome']['chunkIndex'], 0)
        changed = copy.deepcopy(bodies[1])
        changed['program']['arguments']['originalProgram']['arguments']['csvText'] += '\n'
        with self.assertRaisesRegex(ValueError, 'OPERATION_ADMISSION_MISMATCH'):
            self.dispatch('/api/source-load', changed)
        self.assertEqual(self.source.state(), current)
        self.downgrade()
        before = self.stage_snapshot()
        for body in bodies:
            with self.assertRaises(AccessDenied):
                self.dispatch('/api/source-load', body)
            with self.assertRaises(AccessDenied):
                self.application.source('fixture', body['program'])
        self.assertEqual(self.stage_snapshot(), before)

    def test_expired_csv_chunk_replays_exact_native_rows_without_staging(self):
        batch=self.begin_staging();body=self.csv_packet(batch)
        accepted=self.dispatch('/api/source-load',body)['result']
        before=self.stage_snapshot();self.assert_wrong_routes_refused(body)
        with self.expired():
            actual=self.dispatch('/api/source-load',body)['result']
            self.assertEqual(actual,{**accepted,'duplicate':True})
            self.assertEqual(self.stage_snapshot(),before)
            missing=self.csv_packet(batch,index=1,member='member-b')
            with self.assertRaisesRegex(ValueError,'OPERATION_ADMISSION_EXPIRED'):
                self.dispatch('/api/source-load',missing)
            changed=copy.deepcopy(body);changed['program']['arguments']['csvText']=changed['program']['arguments']['csvText'].replace(',0,',',1,')
            with self.assertRaisesRegex(ValueError,'OPERATION_ADMISSION_MISMATCH'):
                self.dispatch('/api/source-load',changed)
            # A separately signed conflicting chunk also fails the native digest.
            conflict=self.csv_packet(batch,value='1')
            with self.assertRaisesRegex(ValueError,'SOURCE_CHUNK_IDEMPOTENCY_CONFLICT'):
                self.dispatch('/api/source-load',conflict)
        self.assertEqual(self.stage_snapshot(),before)
        # Native duplicate append reports current cumulative totals after a later
        # chunk. A client must not mistake this for its earlier step's exact ack.
        second=self.dispatch('/api/source-load',self.csv_packet(batch,index=1,member='member-b',value='2'))['result']
        with self.expired():
            replay=self.dispatch('/api/source-load',body)['result']
        self.assertEqual(replay['chunkIndex'],0)
        self.assertEqual((replay['rowCount'],replay['contentDigest']),(second['rowCount'],second['contentDigest']))
        self.downgrade()
        before=self.stage_snapshot()
        with self.expired(),self.assertRaises(AccessDenied):self.dispatch('/api/source-load',body)
        self.assertEqual(self.stage_snapshot(),before)

    def test_expired_seal_only_reads_already_ready_exact_batch(self):
        batch=self.begin_staging()
        chunk=self.dispatch('/api/source-load',self.csv_packet(batch))['result']
        body=self.packet('facts.source.seal',{'batchId':batch,'expectedRows':chunk['rowCount'],
            'expectedContentDigest':chunk['contentDigest']})
        before=self.stage_snapshot()
        with self.expired(),self.assertRaisesRegex(ValueError,'OPERATION_ADMISSION_EXPIRED'):
            self.dispatch('/api/source-load',body)
        self.assertEqual(self.stage_snapshot(),before)
        accepted=self.dispatch('/api/source-load',body)
        before=self.stage_snapshot();self.assert_wrong_routes_refused(body)
        with self.expired():
            self.assertEqual(self.dispatch('/api/source-load',body),accepted)
            mismatch=self.packet('facts.source.seal',{'batchId':batch,'expectedRows':2,
                'expectedContentDigest':chunk['contentDigest']})
            with self.assertRaisesRegex(ValueError,'SOURCE_BATCH_CONTENT_MISMATCH'):
                self.dispatch('/api/source-load',mismatch)
        self.assertEqual(self.stage_snapshot(),before)
        self.source.publish(batch,self.source.preview(batch))
        before=self.stage_snapshot()
        with self.expired(),self.assertRaisesRegex(ValueError,'SOURCE_BATCH_NOT_SEALABLE'):
            self.dispatch('/api/source-load',body)
        self.assertEqual(self.stage_snapshot(),before)
        self.downgrade()
        with self.expired(),self.assertRaises(AccessDenied):
            self.dispatch('/api/source-load',body)
        self.assertEqual(self.stage_snapshot(),before)

    def test_expired_manifest_exact_outer_request_key_and_foreign_batch_refusal(self):
        batch=self.begin_staging();body=self.manifest_packet(batch,'c'*64)
        before=self.stage_snapshot()
        with self.expired(),self.assertRaisesRegex(ValueError,'OPERATION_ADMISSION_EXPIRED'):
            self.dispatch('/api/source-load',body)
        self.assertEqual(self.stage_snapshot(),before)
        accepted=self.dispatch('/api/source-load',body)['result']
        self.assertEqual(accepted['requestKey'],body['idempotencyKey'])
        before=self.stage_snapshot();self.assert_wrong_routes_refused(body)
        with self.expired():
            result=self.dispatch('/api/source-load',body)['result']
            self.assertEqual(result,{**accepted,'duplicate':True})
            changed=copy.deepcopy(body);changed['program']['arguments']['schema']={'columns':['changed']}
            with self.assertRaisesRegex(ValueError,'OPERATION_ADMISSION_MISMATCH'):
                self.dispatch('/api/source-load',changed)
            for changed_scope in (ApplicationScope('other-workspace',self.scope.application_id),
                                  ApplicationScope(self.scope.workspace_id,'other-app')):
                with self.assertRaisesRegex(ValueError,'OPERATION_ADMISSION_MISMATCH'):
                    self.language.reconcile_expired_operation(changed_scope,body['program'],
                        idempotency_key=body['idempotencyKey'],transport=('browserPath','/api/source-load'))
        self.assertEqual(self.stage_snapshot(),before)
        from epm_core.postgres_source_upload_manifest import PostgresSourceUploadManifest
        args=body['program']['arguments']
        with self.assertRaisesRegex(ValueError,'SOURCE_UPLOAD_IDEMPOTENCY_CONFLICT'):
            PostgresSourceUploadManifest(self.case.runtime_dsn,identity=self.case.test_identity).create(
                self.scope,batch,request_key=body['idempotencyKey'],origin_kind=args['originKind'],
                origin_ref=args['originRef'],schema_version=args['schemaVersion'],
                declared_schema={'columns':['changed']},content_digest=args['contentDigest'],replay_only=True)
        # A valid caller signature cannot turn another actor's native batch into
        # an owned upload, even when the attacker knows its identifier.
        from epm_core.postgres_access import VerifiedIdentity
        from epm_core.postgres_source_batch import PostgresSourceBatch
        other=VerifiedIdentity(self.case.test_identity.issuer,'other-actor',issued_at=1)
        with self.case.psycopg.connect(self.case.test_dsn) as db:
            db.execute("""INSERT INTO epm.application_access_grant
                (workspace_id,application_id,issuer,subject_id,role)
                VALUES(%s,%s,%s,%s,'Editor')""",
                (self.scope.workspace_id,self.scope.application_id,other.issuer,other.subject_id))
        state=self.source.state()
        foreign_batch=PostgresSourceBatch(self.case.runtime_dsn,identity=other,
            preview_secret=self.language.preview_secret).begin(self.scope,
                idempotency_key='foreign-actor-owned-batch',mode='merge',scope_members={},scope_all=True,
                expected_metadata_revision=state['metadataRevision'],expected_data_revision=state['dataRevision'])
        foreign=self.csv_packet(foreign_batch['batchId'])
        before=self.stage_snapshot()
        with self.expired(),self.assertRaisesRegex(ValueError,'SOURCE_BATCH_UNAVAILABLE'):
            self.dispatch('/api/source-load',foreign)
        self.assertEqual(self.stage_snapshot(),before)
        self.downgrade()
        with self.expired(),self.assertRaises(AccessDenied):self.dispatch('/api/source-load',body)


if __name__ == '__main__':
    unittest.main()
