from contextlib import ExitStack
from datetime import datetime, timezone
import copy
import unittest
from unittest import mock

from epm_core.persistence_contract import ApplicationScope
from epm_core.postgres_access import VerifiedIdentity
from epm_core.postgres_source_upload_manifest import (
    PostgresSourceUploadManifest, _canonical_schema, _record)


SCOPE = ApplicationScope('workspace-a', 'application-a')
BATCH = 'a' * 32
CONTENT = 'b' * 64


class Result:
    def __init__(self, row=None, rowcount=1):
        self.row = row
        self.rowcount = rowcount

    def fetchone(self):
        return self.row


class Transaction:
    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


class DB:
    def __init__(self, results):
        self.results = list(results)
        self.calls = []

    def transaction(self):
        return Transaction()

    def execute(self, sql, params=None):
        self.calls.append((sql, params))
        return self.results.pop(0)


class Connection:
    def __init__(self, db):
        self.db = db

    def __enter__(self):
        return self.db

    def __exit__(self, *args):
        return False


def manifest_row(**changes):
    row = {
        'workspace_id': 'workspace-a', 'application_id': 'application-a',
        'batch_id': BATCH, 'issuer': 'issuer', 'subject_id': 'subject',
        'manifest_request_key': 'manifest-request-1',
        'manifest_origin_kind': 'file',
        'manifest_origin_ref': 'sha256/source.csv',
        'manifest_schema_version': 'openepm.source.v1',
        'manifest_schema': {'columns': ['account', 'value']},
        'manifest_schema_digest': 'c' * 64,
        'manifest_content_digest': CONTENT,
        'manifest_digest': 'd' * 64,
        'manifest_creator_issuer': 'issuer',
        'manifest_creator_subject_id': 'subject',
        'manifest_created_at': datetime(2026, 1, 1, tzinfo=timezone.utc),
        'manifest_retention_status': 'retained',
        'manifest_retention_reason': 'initial retention',
        'manifest_retention_issuer': 'issuer',
        'manifest_retention_subject_id': 'subject',
        'manifest_retention_updated_at': datetime(
            2026, 1, 1, tzinfo=timezone.utc),
    }
    row.update(changes)
    return row


class SourceUploadManifestRepositoryTest(unittest.TestCase):
    def test_retired_notebook_origin_cannot_be_authored_but_historical_receipts_are_unchanged(self):
        repository = PostgresSourceUploadManifest('runtime-dsn',
            identity=VerifiedIdentity('issuer', 'subject'))
        with mock.patch('epm_core.postgres_source_upload_manifest.connect_postgres') as connection:
            with self.assertRaisesRegex(ValueError, 'SOURCE_UPLOAD_MANIFEST_INVALID'):
                repository.create(SCOPE, BATCH, **{**self.arguments(), 'origin_kind': 'notebook'})
            connection.assert_not_called()
        self.assertEqual('notebook', _record(manifest_row(manifest_origin_kind='notebook'))['originKind'])

    def repository(self, db):
        repository = PostgresSourceUploadManifest(
            'runtime-dsn', identity=VerifiedIdentity('issuer', 'subject'))
        stack = ExitStack()
        stack.enter_context(mock.patch(
            'epm_core.postgres_source_upload_manifest.connect_postgres',
            return_value=Connection(db)))
        stack.enter_context(mock.patch(
            'epm_core.postgres_source_upload_manifest.configure_statement_timeout'))
        stack.enter_context(mock.patch(
            'epm_core.postgres_source_upload_manifest.PostgresNumericFactStore._set_scope'))
        access = stack.enter_context(mock.patch(
            'epm_core.postgres_source_upload_manifest.PostgresAccessChecker.check_in_transaction'))
        return repository, stack, access

    @staticmethod
    def arguments():
        return {
            'request_key': 'manifest-request-1', 'origin_kind': 'file',
            'origin_ref': 'sha256/source.csv',
            'schema_version': 'openepm.source.v1',
            'declared_schema': {'columns': ['account', 'value']},
            'content_digest': CONTENT,
        }

    def test_schema_is_canonical_detached_and_bounded(self):
        source = {'b': [2, 1], 'a': {'type': 'decimal'}}
        canonical, digest = _canonical_schema(source)
        source['a']['type'] = 'changed'
        self.assertEqual(canonical['a']['type'], 'decimal')
        self.assertEqual(digest, _canonical_schema(
            {'a': {'type': 'decimal'}, 'b': [2, 1]})[1])
        with self.assertRaisesRegex(ValueError, 'SOURCE_UPLOAD_SCHEMA_INVALID'):
            _canonical_schema([])
        with self.assertRaisesRegex(ValueError, 'SOURCE_UPLOAD_SCHEMA_INVALID'):
            _canonical_schema({'large': 'x' * 65536})

    def test_create_persists_verified_creator_and_returns_identity(self):
        batch = {'issuer': 'issuer', 'subject_id': 'subject',
                 'manifest_digest': None}
        stored = manifest_row()
        db = DB([Result(None), Result(batch), Result(stored)])
        repository, stack, access = self.repository(db)
        with stack:
            result = repository.create(SCOPE, BATCH, **self.arguments())
        self.assertFalse(result['duplicate'])
        self.assertEqual(result['creator'], {
            'issuer': 'issuer', 'subjectId': 'subject'})
        access.assert_called_once_with(db, repository.identity, SCOPE, 'write')
        update_sql, params = db.calls[2]
        self.assertIn('manifest_creator_issuer=%s', update_sql)
        self.assertEqual(params[8:10], ('issuer', 'subject'))

    def test_exact_replay_is_idempotent_and_changed_request_conflicts(self):
        args = self.arguments()
        schema, schema_digest = _canonical_schema(args['declared_schema'])
        from epm_core.postgres_jobs import _canonical_digest
        exact_digest = _canonical_digest({
            'scope': ['workspace-a', 'application-a'], 'batchId': BATCH,
            'origin': {'kind': args['origin_kind'], 'ref': args['origin_ref']},
            'schemaVersion': args['schema_version'], 'schema': schema,
            'schemaDigest': schema_digest, 'contentDigest': CONTENT,
            'creator': ['issuer', 'subject'],
        })
        exact = manifest_row(manifest_schema_digest=schema_digest,
                             manifest_digest=exact_digest)
        db = DB([Result(exact)])
        repository, stack, _ = self.repository(db)
        with stack:
            replay = repository.create(SCOPE, BATCH, **args)
        self.assertTrue(replay['duplicate'])

        conflict = copy.deepcopy(exact)
        conflict['batch_id'] = 'e' * 32
        db = DB([Result(conflict)])
        repository, stack, _ = self.repository(db)
        with stack, self.assertRaisesRegex(
                ValueError, 'SOURCE_UPLOAD_IDEMPOTENCY_CONFLICT'):
            repository.create(SCOPE, BATCH, **args)

    def test_create_hides_foreign_batch_and_rejects_authored_subject_spoof(self):
        foreign = {'issuer': 'issuer', 'subject_id': 'other-subject',
                   'manifest_digest': None}
        db = DB([Result(None), Result(foreign)])
        repository, stack, _ = self.repository(db)
        with stack, self.assertRaisesRegex(
                ValueError, 'SOURCE_UPLOAD_BATCH_UNAVAILABLE'):
            repository.create(SCOPE, BATCH, **self.arguments())
        with self.assertRaises(TypeError):
            repository.create(SCOPE, BATCH, creator_subject='spoofed',
                              **self.arguments())

    def test_read_rechecks_permission_and_retention_changes_metadata_only(self):
        current = manifest_row()
        updated = manifest_row(manifest_retention_status='held',
                               manifest_retention_reason='legal hold')
        db = DB([Result(), Result(current)])
        repository, stack, access = self.repository(db)
        with stack:
            read = repository.read(SCOPE, BATCH)
        self.assertEqual(read['manifestDigest'], 'd' * 64)
        access.assert_called_once_with(db, repository.identity, SCOPE, 'read')

        db = DB([Result(current), Result(updated)])
        repository, stack, access = self.repository(db)
        with stack:
            held = repository.set_retention(
                SCOPE, BATCH, expected_status='retained', status='held',
                reason='legal hold')
        self.assertEqual(held['retention']['status'], 'held')
        self.assertEqual(held['manifestDigest'], current['manifest_digest'])
        access.assert_called_once_with(db, repository.identity, SCOPE, 'admin')
        self.assertNotIn('DELETE', db.calls[1][0].upper())


if __name__ == '__main__':
    unittest.main()
