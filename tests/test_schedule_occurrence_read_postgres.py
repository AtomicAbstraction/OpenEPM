"""Current schedule history reuses native task visibility in disposable SQL.

Source owners and schedule definitions use maintained public core fixtures;
identity injection is the explicit adapter seam, not external authentication.
"""
import os
import unittest
import uuid
from unittest import mock

from epm_core.application_schedule import CANCELLATION_POLICY, FORMAT
from epm_core.postgres_access import AccessDenied, VerifiedIdentity
from epm_core.postgres_application_schedules import PostgresApplicationSchedules
from epm_core.postgres_tasks import PostgresTaskService


def program(function, arguments):
    return {'languageVersion': 2, 'function': function, 'arguments': arguments}


class ScheduleOccurrenceReadPostgresTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if os.environ.get('EPM_TEST_POSTGRES_DISPOSABLE') != '1':
            raise unittest.SkipTest('Disposable PostgreSQL integration is opt-in')
        from tests.test_postgres_numeric_store import PostgresNumericStoreTests
        cls.fixture = type('OwnedScheduleReadFixture', (PostgresNumericStoreTests,), {})
        cls.addClassCleanup(cls.fixture.doClassCleanups)
        cls.fixture.setUpClass()

    def setUp(self):
        from openepm import ApplicationRule
        from scripts.programmable_source_authoring import application_rule_source
        from tests.source_definition_authoring_fixture import author_definition, publication
        self.case = self.fixture('runTest')
        self.addCleanup(self.case.tearDown)
        self.case.setUp()
        self.scope = self.case.scope
        self.language = self.case.scale_language()
        self.schedules = PostgresApplicationSchedules(self.case.runtime_dsn,
            identity=self.case.test_identity)
        self.tasks = PostgresTaskService(self.case.runtime_dsn, identity=self.case.test_identity)
        definition = ApplicationRule('occurrence.read.rule').then('facts.numeric.batch', {
            'mutations': [{'coordinate': {'custom-axis': 'member-a'}, 'op': 'set',
                'value': {'type': 'AmountLiteral', 'decimal': '7.00000001'},
                'expectedChangeId': ''}]}, checkpoint_name='write').to_definition(name='Occurrence read fixture')
        authored = author_definition(self.case, self.language,
            application_rule_source('occurrence.read.rule', definition),
            kind='ApplicationRule', definition_id='occurrence.read.rule')
        self.rule = publication(authored)
        self.current = self.create_schedule('read.first')

    def revisions(self):
        state = self.language.execute_read(self.scope, program('application.state.read', {}))['result']
        return {'expectedMetadataRevision': state['metadataRevision'],
                'expectedPolicyRevision': state['policyRevision'],
                'expectedSchemaEpoch': state['schemaEpoch']}

    def schedule_definition(self, schedule_id):
        from epm_core.postgres_execution_delegations import PostgresExecutionDelegations
        delegated = PostgresExecutionDelegations(self.case.runtime_dsn,
            identity=self.case.test_identity).execute(self.scope,
            program('execution.delegation.create', {
                'delegationId': schedule_id + '.authority',
                'issuer': self.case.test_identity.issuer,
                'subjectId': self.case.test_identity.subject_id,
                'operationScope': ['application.rule.run'],
                'validFrom': '2020-01-01T00:00:00Z', 'validUntil': '2035-01-01T00:00:00Z',
                'scheduleId': schedule_id, **self.revisions()}),
            idempotency_key='authority-' + uuid.uuid4().hex)
        return {'format': FORMAT, 'scheduleId': schedule_id,
            'target': {'kind': 'ApplicationRule', 'ruleId': 'occurrence.read.rule', **self.rule},
            'bindings': {}, 'pov': [], 'recurrence': {'kind': 'FixedInterval',
                'intervalSeconds': 3600, 'firstDueAt': '2026-01-01T00:00:00Z',
                'catchUpPolicy': 'all', 'maxCatchUp': 3},
            'retryPolicy': {'maxAttempts': 3, 'backoffSeconds': 60, 'needsInspectionAfter': True},
            'cancellationPolicy': CANCELLATION_POLICY,
            'delegation': {'delegationId': schedule_id + '.authority', 'stateToken': delegated['stateToken']}}

    def create_schedule(self, schedule_id):
        definition = self.schedule_definition(schedule_id)
        saved = self.language.execute_application_schedule(self.scope,
            program('schedule.save', {'definition': definition, **self.revisions()}),
            idempotency_key='save-' + uuid.uuid4().hex)['result']
        active = self.set_active(schedule_id, saved['stateToken'], True)
        materialized = self.schedules.materialize_due(self.scope, schedule_id)
        self.assertEqual(len(materialized['occurrences']), 3)
        return active

    def set_active(self, schedule_id, token, active):
        return self.language.execute_application_schedule(self.scope,
            program('schedule.activate' if active else 'schedule.deactivate', {
                'scheduleId': schedule_id, 'expectedStateToken': token, **self.revisions()}),
            idempotency_key='lifecycle-' + uuid.uuid4().hex)['result']

    def read(self, *, service=None, schedule_id='read.first', token=None, limit=100, after=None):
        args = {'expectedStateToken': token or self.current['stateToken'], 'limit': limit}
        if after is not None:
            args['afterSequence'] = after
        return (service or self.schedules).read(self.scope, schedule_id, occurrences=args)

    def grant(self, identity, role):
        # Grant fault injection affects only this owned disposable application.
        with self.case.psycopg.connect(self.case.test_dsn) as db:
            db.execute('DELETE FROM epm.application_access_grant WHERE workspace_id=%s AND application_id=%s AND issuer=%s AND subject_id=%s',
                (self.scope.workspace_id, self.scope.application_id, identity.issuer, identity.subject_id))
            if role is not None:
                db.execute('INSERT INTO epm.application_access_grant(workspace_id,application_id,issuer,subject_id,role) VALUES(%s,%s,%s,%s,%s)',
                    (self.scope.workspace_id, self.scope.application_id, identity.issuer, identity.subject_id, role))

    def test_public_adapter_pages_use_exact_native_tasks_and_do_not_admit_work(self):
        from epm_core.postgres_application_schedule_worker import PostgresApplicationScheduleWorker
        from epm_core.postgres_mcp_application import PostgresMCPApplication
        from epm_core.postgres_mcp_router import PostgresMCPRouter
        from platform_postgres_web_http import PostgresWebApp
        worker = PostgresApplicationScheduleWorker(worker_dsn=self.case.worker_dsn,
            runtime_dsn=self.case.runtime_dsn, preview_secret=self.language.preview_secret,
            worker_id='occurrence-read-worker')
        submitted = worker.advance_once()
        self.assertEqual(submitted['status'], 'submitted')
        first = self.read(limit=1)['occurrences']
        second = self.read(limit=1, after=first['nextAfterSequence'])['occurrences']
        third = self.read(limit=1, after=second['nextAfterSequence'])['occurrences']
        items = first['items'] + second['items'] + third['items']
        self.assertEqual([x['sequence'] for x in items], sorted([x['sequence'] for x in items], reverse=True))
        self.assertEqual(len({x['occurrenceId'] for x in items}), 3)
        self.assertTrue(first['hasMore'] and second['hasMore'])
        self.assertEqual((third['hasMore'], third['nextAfterSequence']), (False, None))
        for item in items:
            self.assertEqual(self.tasks.read(self.scope, item['taskId'])['status'], item['status'])
            self.assertEqual(item['taskId'], 'v:' + item['occurrenceId'])
            self.assertTrue(item['currentPin'])
        child = next(x for x in items if x['occurrenceId'] == submitted['occurrenceId'])
        self.assertEqual((child['workflowId'], child['nativeStatus'], child['status']),
                         (submitted['workflowId'], 'submitted', 'Running'))
        request = program('schedule.read', {'scheduleId': 'read.first',
            'occurrences': {'expectedStateToken': self.current['stateToken'], 'limit': 100}})
        before = self.revisions()
        router = PostgresMCPRouter(self.case.access_dsn, self.case.runtime_dsn,
            preview_secret=self.language.preview_secret, security_dsn=self.case.security_dsn)
        web = PostgresWebApp(router, public_origin='http://127.0.0.1:5195', lifecycle_dsn=self.case.lifecycle_dsn)
        browser = web._dispatch('/api/application-schedule', b'', {
            'workspaceId': self.scope.workspace_id, 'applicationId': self.scope.application_id,
            'program': request}, self.case.test_identity)
        application = PostgresMCPApplication(self.case.runtime_dsn, self.scope,
            preview_secret=self.language.preview_secret)
        with mock.patch.object(application, '_identity', return_value=self.case.test_identity):
            mcp = application.application_schedule('fixture', request)
        self.assertEqual(browser, mcp)
        self.assertEqual(browser['result'], self.read())
        self.assertEqual(before, self.revisions())
        self.assertFalse(self.case.store.read_current(self.scope, self.case.coordinate).present)

    def test_published_schedule_examples_execute_through_both_adapters(self):
        from copy import deepcopy
        from jsonschema import Draft202012Validator
        from epm_core.postgres_mcp_application import PostgresMCPApplication
        from epm_core.postgres_mcp_router import PostgresMCPRouter
        from epm_core.public_program_diagnostics import ProgramValidationError
        from platform_postgres_web_http import PostgresWebApp

        router = PostgresMCPRouter(self.case.access_dsn, self.case.runtime_dsn,
            preview_secret=self.language.preview_secret, security_dsn=self.case.security_dsn)
        web = PostgresWebApp(router, public_origin='http://127.0.0.1:5195', lifecycle_dsn=self.case.lifecycle_dsn)
        application = PostgresMCPApplication(self.case.runtime_dsn, self.scope,
            preview_secret=self.language.preview_secret, security_dsn=self.case.security_dsn)
        scope = {'workspaceId': self.scope.workspace_id, 'applicationId': self.scope.application_id}
        identity = self.case.test_identity
        control = self.fixture('runTest')
        self.addCleanup(control.tearDown)
        control.setUp()
        control_scope = {'workspaceId': control.scope.workspace_id, 'applicationId': control.scope.application_id}
        control_application = PostgresMCPApplication(control.runtime_dsn, control.scope,
            preview_secret=self.language.preview_secret, security_dsn=control.security_dsn)

        def control_state():
            return web._dispatch('/api/read', b'', {**control_scope,
                'program': program('application.state.read', {})}, identity)

        unchanged = control_state()
        with mock.patch.object(application, '_identity', return_value=identity):
            def browser(path, **fields):
                return web._dispatch(path, b'', {**scope, **fields}, identity)

            def example(function, index, arguments, *, effect=False):
                discovery = {'view': 'functions', 'function': function}
                mcp_catalog = application.catalog('fixture', discovery=discovery)
                browser_catalog = browser('/api/catalog', discovery=discovery)
                spec = mcp_catalog['functions'][function]['programContract']
                self.assertEqual(spec, browser_catalog['functions'][function]['programContract'])
                schemas = mcp_catalog['operationContracts'][function]['structuralSchemas']
                self.assertEqual(schemas, browser_catalog['operationContracts'][function]['structuralSchemas'])
                request = deepcopy(spec['examples'][index]['program'])
                request['arguments'].update(arguments)
                Draft202012Validator(schemas['programSchema']).validate(request)
                if effect:
                    admission = browser('/api/operation-admission', program=request)
                    key = admission['operationId']
                    if function == 'schedule.save' and index == 0:
                        with self.assertRaisesRegex(ValueError, '^OPERATION_ADMISSION_MISMATCH$'):
                            web._dispatch('/api/application-schedule', b'', {**control_scope,
                                'program': request, 'idempotencyKey': key, 'confirmed': True}, identity)
                        with mock.patch.object(control_application, '_identity', return_value=identity):
                            with self.assertRaisesRegex(ValueError, '^OPERATION_ADMISSION_MISMATCH$'):
                                control_application.application_schedule('fixture', request, idempotency_key=key)
                    result = browser('/api/application-schedule', program=request, idempotencyKey=key, confirmed=True)
                    settled = application.application_schedule('fixture', request, idempotency_key=key)
                    self.assertEqual(key, result['result']['operationId'])
                else:
                    result = browser('/api/application-schedule', program=request)
                    settled = application.application_schedule('fixture', request)
                self.assertEqual(result, settled)
                Draft202012Validator(schemas['resultSchema']).validate(result)
                return result['result']

            before = self.revisions()
            first = example('schedule.list', 0, {'limit': 1})
            self.assertIsNone(first['nextAfterScheduleId'])
            schedule_id = first['schedules'][0]['scheduleId']
            read = example('schedule.read', 0, {'scheduleId': schedule_id})
            self.assertTrue(read['defined'])
            self.assertFalse(example('schedule.read', 0, {'scheduleId': 'missing'})['defined'])
            occurrence = {'expectedStateToken': read['schedule']['stateToken'], 'limit': 1}
            page = example('schedule.read', 1, {'scheduleId': schedule_id, 'occurrences': occurrence})['occurrences']
            self.assertTrue(page['hasMore'])
            continued = example('schedule.read', 2, {'scheduleId': schedule_id,
                'occurrences': {**occurrence, 'afterSequence': page['nextAfterSequence']}})['occurrences']
            self.assertLess(continued['items'][0]['sequence'], page['items'][0]['sequence'])
            invalid = program('schedule.read', {'scheduleId': schedule_id, 'occurrences': {'limit': ['private']}})
            with self.assertRaises(ProgramValidationError) as browser_error:
                browser('/api/application-schedule', program=invalid)
            with self.assertRaises(ProgramValidationError) as mcp_error:
                application.application_schedule('fixture', invalid)
            self.assertEqual(browser_error.exception.diagnostics, mcp_error.exception.diagnostics)
            self.assertNotIn('private', repr(mcp_error.exception.diagnostics))
            self.assertEqual(before, self.revisions())

            definition = self.schedule_definition('read.second')
            created = example('schedule.save', 0, {'definition': definition, **self.revisions()}, effect=True)
            other = example('schedule.activate', 0, {'scheduleId': 'read.second',
                'expectedStateToken': created['stateToken'], **self.revisions()}, effect=True)
            first = example('schedule.list', 0, {'limit': 1})
            later = example('schedule.list', 1, {'limit': 1, 'afterScheduleId': first['nextAfterScheduleId']})
            self.assertEqual(later['schedules'][0]['scheduleId'], 'read.second')
            self.assertIsNone(later['nextAfterScheduleId'])
            saved = example('schedule.deactivate', 0, {'scheduleId': 'read.second',
                'expectedStateToken': other['stateToken'], **self.revisions()}, effect=True)
            definition = later['schedules'][0]['definition']
            definition['recurrence']['intervalSeconds'] += 60
            replacement = example('schedule.save', 1, {'definition': definition,
                'expectedStateToken': saved['stateToken'], **self.revisions()}, effect=True)
            active = example('schedule.activate', 0, {'scheduleId': 'read.second',
                'expectedStateToken': replacement['stateToken'], **self.revisions()}, effect=True)
            self.assertEqual(active['status'], 'Active')
            self.assertEqual(active['policyRevision'], saved['policyRevision'] + 2)
            stale = program('schedule.read', {'scheduleId': 'read.second',
                'occurrences': {'expectedStateToken': other['stateToken'], 'limit': 1}})
            with self.assertRaisesRegex(ValueError, '^APPLICATION_SCHEDULE_STALE_CONTEXT$'):
                browser('/api/application-schedule', program=stale)
            with self.assertRaisesRegex(ValueError, '^APPLICATION_SCHEDULE_STALE_CONTEXT$'):
                application.application_schedule('fixture', stale)
            self.assertFalse(self.case.store.read_current(self.scope, self.case.coordinate).present)
        with mock.patch.object(control_application, '_identity', return_value=identity):
            no_schedules = program('schedule.list', {'limit': 1})
            control_page = control_application.application_schedule('fixture', no_schedules)
            self.assertEqual({'schedules': [], 'nextAfterScheduleId': None}, control_page['result'])
            self.assertEqual(control_page, web._dispatch('/api/application-schedule', b'', {
                **control_scope, 'program': no_schedules}, identity))
        self.assertEqual(unchanged, control_state())

    def test_current_owner_admin_visibility_matches_task_read_and_revocation(self):
        other = VerifiedIdentity(self.case.test_identity.issuer, 'other', issued_at=1)
        service = PostgresApplicationSchedules(self.case.runtime_dsn, identity=other)
        tasks = PostgresTaskService(self.case.runtime_dsn, identity=other)
        visible = self.read()['occurrences']['items']
        self.grant(other, 'Reader')
        page = self.read(service=service)['occurrences']
        self.assertEqual((page['items'], page['hasMore'], page['nextAfterSequence']), ([], False, None))
        with self.assertRaisesRegex(ValueError, 'TASK_UNAVAILABLE'):
            tasks.read(self.scope, visible[0]['taskId'])
        with self.assertRaisesRegex(ValueError, 'APPLICATION_SCHEDULE_OCCURRENCE_CURSOR_INVALID'):
            self.read(service=service, after=visible[0]['sequence'])
        self.grant(other, 'Administrator')
        self.assertEqual(self.read(service=service)['occurrences']['items'], visible)
        self.assertEqual(tasks.read(self.scope, visible[0]['taskId'])['status'], visible[0]['status'])
        self.grant(other, 'Reader')
        self.assertEqual(self.read(service=service)['occurrences']['items'], [])
        self.grant(self.case.test_identity, 'Reader')
        self.assertEqual(self.read()['occurrences']['items'], visible)
        self.grant(self.case.test_identity, None)
        with self.assertRaises(AccessDenied):
            self.read()

    def test_public_decision_and_schedule_reads_follow_current_directory_authority(self):
        from epm_core import postgres_application_decisions as decisions
        from epm_core.postgres_mcp_application import PostgresMCPApplication
        from epm_core.postgres_mcp_router import PostgresMCPRouter
        from epm_core.postgres_security_language import PostgresSecurityLanguage
        from platform_postgres_web_http import PostgresWebApp

        owner = self.case.test_identity
        group = 'application-read-currentness'
        actor = VerifiedIdentity(owner.issuer, 'group-reviewer', (group,), issued_at=1)
        self.case.activate_fixture_identities(actor)
        with self.case.psycopg.connect(self.case.test_dsn) as db:
            db.execute('''INSERT INTO epm.identity_group_directory_state
                (issuer,group_id,status,directory_revision) VALUES (%s,%s,'Active',1)''',
                (owner.issuer, group))

        def membership(active):
            # The isolated provider projection commits without the workspace lock.
            with self.case.psycopg.connect(self.case.test_dsn) as db:
                revision = db.execute('''UPDATE epm.identity_directory_state
                    SET revision=revision+1 WHERE singleton RETURNING revision''').fetchone()[0]
                db.execute('''INSERT INTO epm.identity_group_membership_state
                    (issuer,subject_id,group_id,active,directory_revision) VALUES (%s,%s,%s,%s,%s)
                    ON CONFLICT (issuer,subject_id,group_id) DO UPDATE SET
                    active=excluded.active,directory_revision=excluded.directory_revision''',
                    (actor.issuer, actor.subject_id, group, active, revision))

        security = PostgresSecurityLanguage(self.case.security_dsn, identity=owner)
        security.execute(self.scope, program('security.application.group-access.set', {
            'groupId': group, 'action': 'grant', 'role': 'Administrator'}),
            idempotency_key='application-currentness-group-grant')
        router = PostgresMCPRouter(self.case.access_dsn, self.case.runtime_dsn,
            preview_secret=self.language.preview_secret, security_dsn=self.case.security_dsn)
        web = PostgresWebApp(router, public_origin='http://127.0.0.1:5195', lifecycle_dsn=self.case.lifecycle_dsn)
        application = PostgresMCPApplication(self.case.runtime_dsn, self.scope,
            preview_secret=self.language.preview_secret, security_dsn=self.case.security_dsn)

        def browser(path, request, identity=actor, **extra):
            return web._dispatch(path, b'', {'workspaceId': self.scope.workspace_id,
                'applicationId': self.scope.application_id, 'program': request, **extra}, identity)

        def mcp_read(_, request):
            return application.read('verified', request)

        def mcp_schedule(_, request):
            return application.application_schedule('verified', request)

        authored = program(decisions.CREATE, {'decisionId': 'review-policy',
            'title': 'Approved schedule review policy', 'text': 'Review every occurrence.',
            'provenance': 'UserDecision'})
        admission = browser('/api/operation-admission', authored, owner)
        browser('/api/application-decision', authored, owner, idempotencyKey=admission['operationId'])

        detail = program(decisions.READ, {'decisionId': 'review-policy'})
        decision_page = program(decisions.LIST, {'limit': 1})
        stale_decision_page = program(decisions.LIST, {'limit': 1, 'expectedCollectionToken': 'a' * 64})
        schedule = program('schedule.read', {'scheduleId': 'read.first'})
        history = program('schedule.read', {'scheduleId': 'read.first',
            'occurrences': {'expectedStateToken': self.current['stateToken'], 'limit': 1}})
        schedule_page = program('schedule.list', {'limit': 1})
        cases = (
            ('/api/read', detail, mcp_read, decisions, '_record',
             lambda value: value['text'] == 'Review every occurrence.'),
            ('/api/read', decision_page, mcp_read, decisions, '_record',
             lambda value: value['items'][0]['decisionId'] == 'review-policy'),
            ('/api/read', stale_decision_page, mcp_read, decisions, 'collection_token', None),
            ('/api/application-schedule', schedule, mcp_schedule, PostgresApplicationSchedules, '_result',
             lambda value: value['schedule']['scheduleId'] == 'read.first'),
            ('/api/application-schedule', schedule_page, mcp_schedule, PostgresApplicationSchedules, '_result',
             lambda value: value['schedules'][0]['scheduleId'] == 'read.first'),
            ('/api/application-schedule', history, mcp_schedule, PostgresApplicationSchedules, '_occurrence_page',
             lambda value: len(value['occurrences']['items']) == 1 and value['occurrences']['hasMore']),
        )

        def revoke_after_projection(target, method):
            project = getattr(target, method)

            def revoke(*args, **kwargs):
                result = project(*args, **kwargs)
                membership(False)
                return result

            if method == '_result':
                return mock.patch.object(target, method, staticmethod(revoke))
            return mock.patch.object(target, method, new=revoke)

        before = browser('/api/read', program('application.state.read', {}), owner)
        with mock.patch.object(application, '_identity', return_value=actor):
            for path, request, mcp, target, method, positive in cases:
                for read in (browser, mcp):
                    with self.subTest(function=request['function'], projection=method, channel=read.__name__):
                        membership(True)
                        if positive is None:
                            with self.assertRaisesRegex(ValueError, '^APPLICATION_DECISION_LIST_STALE$'):
                                read(path, request)
                        else:
                            self.assertTrue(positive(read(path, request)['result']))
                        with revoke_after_projection(target, method):
                            with self.assertRaisesRegex(AccessDenied, '^APPLICATION_GRANT_REQUIRED$'):
                                read(path, request)
                        with self.assertRaisesRegex(AccessDenied, '^APPLICATION_GRANT_REQUIRED$'):
                            read(path, request)
        self.assertEqual(browser('/api/read', program('application.state.read', {}), owner), before)

        security.execute(self.scope, program('security.application.access.set', {
            'subjectId': actor.subject_id, 'action': 'grant', 'role': 'Reader'}),
            idempotency_key='application-currentness-reader-grant')
        with mock.patch.object(application, '_identity', return_value=actor):
            for read in (browser, mcp_schedule):
                membership(True)
                with revoke_after_projection(PostgresApplicationSchedules, '_occurrence_page'):
                    with self.assertRaisesRegex(ValueError, '^APPLICATION_SCHEDULE_STALE_CONTEXT$'):
                        read('/api/application-schedule', history)
                result = read('/api/application-schedule', history)['result']
                self.assertTrue(result['defined'])
                self.assertEqual((result['occurrences']['items'], result['occurrences']['hasMore']), ([], False))

    def test_old_pin_history_is_distinct_and_cursor_is_schedule_scoped(self):
        before = self.read()['occurrences']['items']
        deactivated = self.set_active('read.first', self.current['stateToken'], False)
        with self.assertRaisesRegex(ValueError, 'APPLICATION_SCHEDULE_STALE_CONTEXT'):
            self.read()
        page = self.read(token=deactivated['stateToken'])['occurrences']
        self.assertTrue(all(not item['currentPin'] for item in page['items']))
        self.assertTrue(all(item['scheduleStateToken'] == self.current['stateToken'] for item in page['items']))
        self.assertTrue(all(item['nativeStatus'] == 'cancelled' and item['status'] == 'Interrupted' for item in page['items']))
        self.assertEqual([x['occurrenceId'] for x in before], [x['occurrenceId'] for x in page['items']])
        other = self.create_schedule('read.second')
        other_page = self.read(schedule_id='read.second', token=other['stateToken'])['occurrences']
        with self.assertRaisesRegex(ValueError, 'APPLICATION_SCHEDULE_OCCURRENCE_CURSOR_INVALID'):
            self.read(token=deactivated['stateToken'], after=other_page['items'][0]['sequence'])
        with self.assertRaisesRegex(ValueError, 'APPLICATION_SCHEDULE_OCCURRENCE_CURSOR_INVALID'):
            self.read(token=deactivated['stateToken'], after=9223372036854775807)
        self.assertEqual(self.schedules.read(self.scope, 'missing', occurrences={
            'expectedStateToken': self.current['stateToken'], 'limit': 1}), {'defined': False, 'schedule': None})

    def test_concurrent_definition_rotation_refuses_mixed_pin_page(self):
        original = self.schedules._occurrence_page
        def intervening(db, scope, schedule_id, state_token, request, access):
            page = original(db, scope, schedule_id, state_token, request, access)
            self.set_active(schedule_id, state_token, False)
            return page
        with mock.patch.object(self.schedules, '_occurrence_page', side_effect=intervening):
            with self.assertRaisesRegex(ValueError, 'APPLICATION_SCHEDULE_STALE_CONTEXT'):
                self.read()
