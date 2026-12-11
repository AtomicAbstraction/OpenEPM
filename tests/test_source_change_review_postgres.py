"""Exact import review/publication in wholly owned disposable applications."""
import json
from hashlib import sha256
import os
import unittest
import uuid
from jsonschema import Draft202012Validator
from unittest import mock

from epm_core.postgres_language_v2 import PostgresLanguageV2
from tests import test_ordered_expression_profile_postgres as schema_fixture


def program(function, arguments):
    return {'languageVersion': 2, 'function': function, 'arguments': arguments}


class SourceChangeReviewPostgresTests(unittest.TestCase):
    schema_proof = None
    _schema_observation = classmethod(
        schema_fixture.OrderedExpressionProfilePostgresTests._schema_observation.__func__)
    _capture_schema_after = classmethod(
        schema_fixture.OrderedExpressionProfilePostgresTests._capture_schema_after.__func__)

    @classmethod
    def setUpClass(cls):
        if os.environ.get('EPM_TEST_POSTGRES_DISPOSABLE') != '1':
            raise unittest.SkipTest('Disposable PostgreSQL integration is opt-in')
        from tests.test_postgres_numeric_store import PostgresNumericStoreTests
        cls.fixture = type('OwnedSourceChangeReviewFixture', (PostgresNumericStoreTests,), {})
        cls.addClassCleanup(cls.fixture.doClassCleanups)
        cls.fixture.setUpClass()
        # Same exact six cases; this observation belongs to their own physical
        # fixture, not a later test database. Capture before the LIFO drop.
        cls.schema_proof = {
            'scope': 'source-review cases in their owned sparse fixture',
            'physicalFingerprintEqualityRequired': False,
            'fingerprintIncludesMutableSequenceAndFixtureRoleState': True,
            'before': None, 'after': None, 'appliedMigrationChainUnchanged': False}
        cls.addClassCleanup(cls._capture_schema_after)
        cls.schema_proof['before'] = cls._schema_observation()

    def setUp(self):
        self.case = self.fixture('runTest')
        self.addCleanup(self.case.tearDown)
        self.case.setUp()
        self.language = PostgresLanguageV2(self.case.runtime_dsn,
            identity=self.case.test_identity, preview_secret=b'isolated-import-review-secret-0000')

    def state(self):
        return self.language.execute_read(self.case.scope,
            program('application.state.read', {}))['result']

    def source(self, function, arguments):
        return self.language.execute_source(self.case.scope, program(function, arguments))['result']

    def stage(self, rows, *, mode='merge', members=None):
        state = self.state()
        batch = self.source('facts.source.begin', {
            'idempotencyKey': 'source-review-' + uuid.uuid4().hex,
            'mode': mode, 'scopeMembers': members or {}, 'scopeAll': members is None,
            'expectedMetadataRevision': state['metadataRevision'],
            'expectedDataRevision': state['dataRevision']})
        chunk = {'contentDigest': sha256(b'').hexdigest()}
        if rows:
            original = program('facts.source.append', {'batchId': batch['batchId'],
                'chunkIndex': 0, 'rows': rows})
            chunk = self.source(original['function'], original['arguments'])
            recovery = self.source('facts.source.staging.read', {'originalProgram': original})
            self.assertEqual(recovery, {'originalFunction': original['function'],
                'outcome': {key: chunk[key] for key in ('batchId', 'chunkIndex', 'rowCount', 'contentDigest')}})
        self.source('facts.source.seal', {'batchId': batch['batchId'],
            'expectedRows': len(rows), 'expectedContentDigest': chunk['contentDigest']})
        return batch['batchId']

    @staticmethod
    def row(member, value, *, text=False):
        return {'members': {'custom-axis': member}, 'sourceRef': 'row-' + member,
                'value': {'type': 'TextLiteral', 'text': value} if text else
                         {'type': 'AmountLiteral', 'decimal': value}}

    def preview(self, batch):
        from epm_core.postgres_source_batch import preview_program_contract

        envelope = self.language.execute_source(self.case.scope,
            program('facts.source.preview', {'batchId': batch}))
        Draft202012Validator(preview_program_contract()['resultSchema']).validate(envelope)
        return envelope['result']

    def publish(self, batch, preview):
        from epm_core.postgres_source_batch import source_lifecycle_program_contract

        raw = program('facts.source.publish', {'batchId': batch, 'previewToken': preview['previewToken']})
        envelope = self.language.execute_source(self.case.scope, raw)
        Draft202012Validator(source_lifecycle_program_contract(raw['function'])['resultSchema']).validate(envelope)
        return envelope['result']

    def seed(self):
        batch = self.stage([self.row('member-a', '100.00000001'),
                            self.row('member-b', '', text=True)])
        return self.publish(batch, self.preview(batch))

    @staticmethod
    def detail_row(member, items):
        return {'members': {'custom-axis': member}, 'sourceRef': 'detail-' + member,
                'value': {'type': 'LineDetailLiteral', 'items': items}}

    def metadata(self, function, arguments):
        return self.language.execute_metadata(self.case.scope,
            program(function, {**arguments,
                'expectedMetadataRevision': self.state()['metadataRevision']}),
            idempotency_key='review-metadata-' + uuid.uuid4().hex)['result']

    def test_detail_numeric_companions_and_empty_detail_omission_are_exact(self):
        seed = self.stage([self.row('member-a', '100.00000001')])
        self.publish(seed, self.preview(seed))
        batch = self.stage([self.detail_row('member-a', [])], mode='replace')
        preview = self.preview(batch)
        example = preview['review']['examples'][0]
        self.assertEqual(example['valueKind'], 'detail')
        self.assertEqual(example['before'], {'present': False})
        self.assertEqual(example['after'], {'present': True, 'items': [], 'amount': '0.00000000'})
        self.assertEqual(example['companionChanges'], [{'valueKind': 'numeric',
            'before': {'present': True, 'amount': '100.00000001'},
            'after': {'present': True, 'amount': '0.00000000'}}])
        self.assertEqual((preview['setCount'], preview['clearCount']), (1, 0))
        self.publish(batch, preview)
        detail = self.case.detail_store().read_current(self.case.scope, self.case.coordinate)
        self.assertTrue(detail.present)
        self.assertEqual(detail.items, ())
        self.assertEqual(self.case.store.read_current(self.case.scope, self.case.coordinate).wire_amount(), '0.00000000')
        # The ordinary import contract refuses direct detail -> numeric replacement.
        # Do not revive the historical period-window admission to make this pass.
        conflict = self.stage([self.row('member-a', '2')], mode='replace')
        with self.assertRaisesRegex(ValueError, 'SOURCE_TARGET_CONFLICT'):
            self.preview(conflict)
        clear = self.stage([], mode='replace')
        preview = self.preview(clear)
        self.assertEqual((preview['setCount'], preview['clearCount']), (0, 1))
        self.assertEqual(preview['review']['examples'], [{
            'action': 'clear', 'members': {'custom-axis': 'member-a'}, 'valueKind': 'numeric',
            'sourceRef': None, 'before': {'present': True, 'amount': '0.00000000'},
            'after': {'present': False}, 'companionChanges': [{'valueKind': 'detail',
                'before': {'present': True, 'items': [], 'amount': '0.00000000'},
                'after': {'present': False}}]}])
        self.publish(clear, preview)
        self.assertFalse(self.case.detail_store().read_current(self.case.scope, self.case.coordinate).present)
        self.assertFalse(self.case.store.read_current(self.case.scope, self.case.coordinate).present)

    def test_preview_rejects_a_fact_change_between_examples_and_final_fence(self):
        from epm_core.postgres_source_batch import PostgresSourceBatch
        self.seed()
        batch = self.stage([self.row('member-a', '3')])
        from decimal import Decimal
        from epm_core.persistence_contract import NumericMutation, MutationKind
        original = PostgresSourceBatch._change_review
        before = self.state()

        def intervening(client, db, scope, staged, state, clear_count, *, expected_access=None):
            review = original(client, db, scope, staged, state, clear_count,
                              expected_access=expected_access)
            current = self.case.store.read_current(scope, self.case.coordinate)
            self.case.store.apply(scope, [NumericMutation(self.case.coordinate,
                MutationKind.SET, Decimal('9'), current.change_id)],
                operation_id='preview-overlap-' + uuid.uuid4().hex, command_digest='f' * 64,
                actor_id=self.case.test_identity.subject_id,
                expected_metadata_revision=state['metadata_revision'],
                expected_data_revision=state['data_revision'])
            return review
        with mock.patch.object(PostgresSourceBatch, '_change_review', autospec=True,
                               side_effect=intervening) as race:
            with self.assertRaisesRegex(ValueError, 'STALE_SOURCE_BATCH_REVISION'):
                self.preview(batch)
        race.assert_called_once()
        after = self.state()
        self.assertEqual(after['dataRevision'], before['dataRevision'] + 1)
        self.assertEqual(after['commitRevision'], before['commitRevision'] + 1)
        self.assertEqual(after['metadataRevision'], before['metadataRevision'])
        self.assertEqual(after['securityRevision'], before['securityRevision'])
        self.assertEqual(self.case.store.read_current(self.case.scope, self.case.coordinate).wire_amount(), '9.00000000')

    def test_preview_withholds_examples_after_directory_membership_changes(self):
        from epm_core.postgres_access import VerifiedIdentity
        from epm_core.postgres_grants import PostgresGrantStore
        from epm_core.postgres_mcp_application import PostgresMCPApplication
        from epm_core.postgres_mcp_router import PostgresMCPRouter
        from epm_core.postgres_source_batch import PostgresSourceBatch
        from platform_postgres_web_http import PostgresWebApp, _error_payload, _value_error_response

        self.seed()
        scope = self.case.scope
        group = 'transfer-preview-' + uuid.uuid4().hex
        actor = VerifiedIdentity(self.case.test_identity.issuer, 'importer-' + uuid.uuid4().hex,
                                 (group,), issued_at=1)
        self.case.activate_fixture_identities(actor)

        def membership(active):
            with self.case.psycopg.connect(self.case.test_dsn) as db:
                revision = db.execute('''UPDATE epm.identity_directory_state SET revision=revision+1
                    WHERE singleton RETURNING revision''').fetchone()[0]
                db.execute('''INSERT INTO epm.identity_group_directory_state
                    (issuer,group_id,status,directory_revision) VALUES (%s,%s,'Active',%s)
                    ON CONFLICT (issuer,group_id) DO NOTHING''', (actor.issuer, group, revision))
                db.execute('''INSERT INTO epm.identity_group_membership_state
                    (issuer,subject_id,group_id,active,directory_revision) VALUES (%s,%s,%s,%s,%s)
                    ON CONFLICT (issuer,subject_id,group_id) DO UPDATE SET
                    active=EXCLUDED.active,directory_revision=EXCLUDED.directory_revision''',
                    (actor.issuer, actor.subject_id, group, active, revision))

        membership(True)
        PostgresGrantStore(self.case.security_dsn).apply_application_group_grant(
            scope, actor=self.case.test_identity, group_id=group, action='grant', role='Editor',
            operation_id='preview-grant-' + uuid.uuid4().hex, command_digest='c' * 64)
        admin = self.language
        secret = admin.preview_secret
        self.language = PostgresLanguageV2(self.case.runtime_dsn, identity=actor, preview_secret=secret)
        batch = self.stage([self.row('member-a', '3')])
        before = self.state()
        raw = program('facts.source.preview', {'batchId': batch})
        web = PostgresWebApp(PostgresMCPRouter(self.case.access_dsn, self.case.runtime_dsn,
            preview_secret=secret), public_origin='http://127.0.0.1:5195')
        mcp = PostgresMCPApplication(self.case.runtime_dsn, scope, preview_secret=secret)
        original = PostgresSourceBatch._change_review

        def review_and_withdraw(client, db, scope, staged, state, clear_count, *, expected_access=None):
            review = original(client, db, scope, staged, state, clear_count, expected_access=expected_access)
            self.assertEqual(review['examples'][0]['before']['amount'], '100.00000001')
            membership(False)
            return review

        def browser():
            return web._dispatch('/api/source-load', b'', {'workspaceId': scope.workspace_id,
                'applicationId': scope.application_id, 'program': raw}, actor)

        def agent():
            with mock.patch.object(mcp, '_identity', return_value=actor):
                return mcp.source('verified-fixture', raw)

        for channel in (browser, agent):
            with self.subTest(channel=channel.__name__):
                membership(True)
                self.assertEqual(channel()['result']['review']['examples'][0]['before']['amount'], '100.00000001')
                with mock.patch.object(PostgresSourceBatch, '_change_review', autospec=True,
                                       side_effect=review_and_withdraw) as race:
                    with self.assertRaisesRegex(ValueError, '^SOURCE_PREVIEW_AUTHORIZATION_STALE$') as refused:
                        channel()
                if channel is browser:
                    self.assertEqual(_value_error_response(refused.exception),
                                     (409, 'SOURCE_PREVIEW_AUTHORIZATION_STALE'))
                    payload = _error_payload({}, 409, 'SOURCE_PREVIEW_AUTHORIZATION_STALE')
                    self.assertIn('Refresh the application and preview again', payload['message'])
                    self.assertEqual(payload['details'], {})
                race.assert_called_once()
                with self.assertRaisesRegex(ValueError, '^APPLICATION_GRANT_REQUIRED$'):
                    channel()

        # The matching role after restoration is new authority. A preview
        # issued before the interruption cannot authorize publication.
        store = PostgresGrantStore(self.case.security_dsn)

        def grant(role, *, direct):
            parameters = {'actor': self.case.test_identity, 'action': 'grant',
                          'role': role, 'operation_id': 'preview-role-' + uuid.uuid4().hex,
                          'command_digest': 'b' * 64}
            if direct:
                return store.apply_application_grant(scope, target=actor, **parameters)
            return store.apply_application_group_grant(scope, group_id=group, **parameters)

        membership(True)
        for direct in (False, True):
            with self.subTest(direct_application_grant=direct):
                if direct:
                    grant('Reader', direct=False)
                    grant('Editor', direct=True)
                original_preview = self.preview(batch)
                revision = self.state()['securityRevision']
                grant('Reader', direct=direct)
                with self.assertRaisesRegex(ValueError, '^APPLICATION_GRANT_REQUIRED$'):
                    self.preview(batch)
                grant('Editor', direct=direct)
                self.assertEqual(self.state()['securityRevision'], revision + 2)
                with self.assertRaisesRegex(ValueError, '^SOURCE_PREVIEW_STALE_OR_MISMATCHED$'):
                    self.publish(batch, original_preview)
                fresh_preview = self.preview(batch)
                self.assertNotEqual(fresh_preview['previewToken'], original_preview['previewToken'])
                self.assertEqual(fresh_preview['batchId'], batch)

        self.language = admin
        after = self.state()
        for name in ('metadataRevision', 'dataRevision', 'commitRevision'):
            self.assertEqual(after[name], before[name])
        self.assertEqual(self.case.store.read_current(scope, self.case.coordinate).wire_amount(), '100.00000001')

    def test_bounded_examples_keep_true_counts_and_detail_companions_inside_byte_limit(self):
        for index in range(22):
            self.metadata('metadata.member.create', {'dimensionId': 'custom-axis',
                'memberId': f'bounded-{index:02d}', 'name': f'Bounded {index}'})
        rows = [self.row(f'bounded-{index:02d}', str(index)) for index in range(22)]
        batch = self.stage(rows)
        preview = self.preview(batch)
        self.assertEqual(preview['setCount'], 22)
        self.assertEqual(len(preview['review']['examples']), 20)
        self.assertFalse(preview['review']['setsComplete'])
        self.assertTrue(preview['review']['clearsComplete'])
        # Large exact detail values remain valid input; samples omit a whole
        # linked change instead of truncating its numeric/detail meaning.
        items = [{'description': f'{index:03d}' + 'x' * 77, 'decimal': '0.00000001'}
                 for index in range(500)]
        detail = self.stage([self.detail_row(f'bounded-{index:02d}', items)
                             for index in range(8)])
        review = self.preview(detail)['review']
        encoded = json.dumps(review['examples'], ensure_ascii=False, separators=(',', ':')).encode()
        self.assertLessEqual(len(encoded), review['sampleByteLimit'])
        self.assertLess(len(review['examples']), 8)
        self.assertFalse(review['setsComplete'])
        for example in review['examples']:
            self.assertEqual(len(example['after']['items']), 500)
            self.assertEqual(len(example['companionChanges']), 1)

    def test_replace_examples_match_exact_zero_empty_text_clear_and_replay(self):
        self.seed()
        batch = self.stage([self.row('member-a', '0.00000000')], mode='replace')
        before = self.state()
        preview = self.preview(batch)
        self.assertEqual(before, self.state(), 'preview must not publish facts')
        self.assertEqual((preview['setCount'], preview['clearCount']), (1, 1))
        review = preview['review']
        self.assertTrue(review['setsComplete'] and review['clearsComplete'])
        self.assertEqual(review['examples'], [
            {'action': 'set', 'members': {'custom-axis': 'member-a'}, 'valueKind': 'numeric',
             'sourceRef': 'row-member-a', 'before': {'present': True, 'amount': '100.00000001'},
             'after': {'present': True, 'amount': '0.00000000'}},
            {'action': 'clear', 'members': {'custom-axis': 'member-b'}, 'valueKind': 'text',
             'sourceRef': None, 'before': {'present': True, 'text': ''}, 'after': {'present': False}}])
        result = self.publish(batch, preview)
        replay = self.publish(batch, preview)
        self.assertEqual(result['committedRevision'], replay['committedRevision'])
        self.assertEqual((result['setCount'], result['clearCount']), (1, 1))
        from epm_core.persistence_contract import Coordinate
        from epm_core.postgres_text_store import PostgresTextFactStore
        numeric = self.case.store.read_current(self.case.scope, self.case.coordinate)
        self.assertTrue(numeric.present)
        self.assertEqual(numeric.wire_amount(), '0.00000000')
        text = PostgresTextFactStore(self.case.runtime_dsn, identity=self.case.test_identity).read_current(
            self.case.scope, Coordinate.from_mapping({'custom-axis': 'member-b'}))
        self.assertFalse(text.present)

    def test_merge_and_exact_replace_preserve_outside_scope_and_stale_target_rejects(self):
        self.seed()
        for mode in ('merge', 'replace'):
            batch = self.stage([self.row('member-a', '5.00000001')], mode=mode,
                members={'custom-axis': 'member-a'})
            preview = self.preview(batch)
            self.assertEqual(preview['clearCount'], 0)
            self.assertEqual(preview['review']['scopeMembers'], {'custom-axis': 'member-a'})
            self.publish(batch, preview)
        from epm_core.persistence_contract import Coordinate
        from epm_core.postgres_text_store import PostgresTextFactStore
        text = PostgresTextFactStore(self.case.runtime_dsn, identity=self.case.test_identity).read_current(
            self.case.scope, Coordinate.from_mapping({'custom-axis': 'member-b'}))
        self.assertTrue(text.present)
        self.assertEqual(text.value, '')
        pending = self.stage([self.row('member-a', '6')])
        preview = self.preview(pending)
        changed = self.stage([self.row('member-a', '7')])
        self.publish(changed, self.preview(changed))
        with self.assertRaisesRegex(ValueError, 'STALE_SOURCE_BATCH_REVISION'):
            self.publish(pending, preview)
        self.assertEqual(self.case.store.read_current(self.case.scope, self.case.coordinate).wire_amount(), '7.00000000')

    def test_write_permission_never_reveals_read_denied_clear_coordinate(self):
        seed = self.stage([self.row('member-a', '100.00000001'),
            self.detail_row('member-b', [{'description': 'hidden supporting detail', 'decimal': '7'}])])
        self.publish(seed, self.preview(seed))
        def metadata(function, args):
            return self.language.execute_metadata(self.case.scope,
                program(function, {**args, 'expectedMetadataRevision': self.state()['metadataRevision']}),
                idempotency_key='review-metadata-' + uuid.uuid4().hex)['result']
        for tag in ('Visible', 'Hidden', 'Writable'):
            metadata('metadata.security-tag.create', {'dimensionId': 'custom-axis',
                'tagId': tag, 'displayName': tag, 'shortDescription': '',
                'semanticDescription': 'Isolated import review permission fixture'})
        metadata('metadata.dimension.security-string.set', {'dimensionId': 'custom-axis',
            'securityString': 'read=Visible;write=Writable'})
        for member, read_tag in (('member-a', 'Visible'), ('member-b', 'Hidden')):
            metadata('metadata.member.security-tags.set', {'dimensionId': 'custom-axis',
                'memberId': member, 'readTags': [read_tag], 'writeTags': ['Writable']})
        from epm_core.postgres_security_language import PostgresSecurityLanguage
        security = PostgresSecurityLanguage(self.case.security_dsn, identity=self.case.test_identity)
        def execute(function, args):
            return security.execute(self.case.scope, program(function, args),
                idempotency_key='review-security-' + uuid.uuid4().hex)['result']
        execute('security.application.dimension-access.set', {
            'subjectId': self.case.test_identity.subject_id,
            'readTags': {'custom-axis': ['Visible']}, 'writeTags': {'custom-axis': ['Writable']},
            'expectedSecurityRevision': self.state()['securityRevision']})
        saved = execute('security.application.dimension-policy.save', {'policy': {
            'acrossDimensions': 'any_protected', 'withinDimension': 'any_tag',
            'untaggedMember': 'deny', 'untaggedDenyPrecedence': 'absolute',
            'memberTagCardinality': 'multiple', 'hierarchyTags': 'selected_member_only',
            'writeReadRelationship': 'independent', 'mixedSelection': 'filter_reads_reject_writes',
            'administratorTreatment': 'require_assignment', 'factSideAuthority': 'derived_query_aid_only'}})
        execute('security.application.dimension-policy.activate', {
            'expectedStateToken': saved['stateToken'], 'expectedSecurityRevision': saved['securityRevision']})
        batch = self.stage([self.row('member-a', '0')], mode='replace')
        review = self.preview(batch)['review']
        self.assertTrue(review['readRestricted'])
        self.assertFalse(review['clearsComplete'])
        self.assertNotIn('member-b', json.dumps(review['examples']))
        self.assertNotIn('hidden supporting detail', json.dumps(review['examples']))
        self.assertEqual(len(review['examples']), 1)


if __name__ == '__main__':
    unittest.main()
