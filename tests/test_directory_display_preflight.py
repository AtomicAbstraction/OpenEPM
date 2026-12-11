"""Input refusal must precede provider effects without rewriting old outcomes."""
from contextlib import nullcontext
from hashlib import sha256
import json
import unittest
from unittest import mock

from epm_core.keycloak_directory import KeycloakDirectoryError
from epm_core.postgres_access import VerifiedIdentity
from epm_core.postgres_identity_directory import PostgresIdentityDirectory
from epm_core.postgres_platform_provision import platform_operation_actor_digest


class DirectoryDisplayPreflightTests(unittest.TestCase):
    def exercise(self, *, valid, status=None):
        identity = VerifiedIdentity('issuer', 'operator')
        program = {'languageVersion': 2, 'function': 'identity.group.create', 'arguments': {
            'groupId': 'finance', 'displayName': 'Finance\nOperations',
            'shortDescription': 'First\nSecond', 'semanticDescription': 'Meaning\nDetails'}}
        previous = None if status is None else {
            'status': status, 'command_digest': sha256(json.dumps(program, sort_keys=True,
                ensure_ascii=False, separators=(',', ':')).encode()).hexdigest(),
            'actor_digest': platform_operation_actor_digest(identity), 'result': {'original': True}}

        class Database:
            def __init__(self):
                self.calls = []

            def __enter__(self):
                return self

            def __exit__(self, *args):
                pass

            def transaction(self):
                return nullcontext()

            def execute(self, sql, arguments=None):
                self.calls.append((sql, arguments))
                return self

            def fetchone(self):
                sql = self.calls[-1][0]
                if 'valid_display_name' in sql:
                    return {'valid_display_name': valid}
                if 'command_digest' in sql:
                    return previous
                raise AssertionError(sql)

        db = Database()
        service = PostgresIdentityDirectory('unused', identity=identity, directory=mock.Mock())
        with mock.patch('epm_core.postgres_identity_directory.connect_postgres', return_value=db), \
             mock.patch('epm_core.postgres_identity_directory.PostgresPlatformProvisioner._require_operator') as authorize, \
             mock.patch.object(service, '_apply', return_value={'groupId': 'created'}) as apply, \
             mock.patch.object(service, '_record_current_state', return_value={'groupId': 'created'}) as project:
            if not valid and status != 'Committed':
                expected = KeycloakDirectoryError if status else ValueError
                code = 'DIRECTORY_DISPLAY_NAME_OUTCOME_UNKNOWN' if status else 'DIRECTORY_DISPLAY_NAME_INVALID'
                with self.assertRaisesRegex(expected, '^' + code + '$'):
                    service.execute(program, idempotency_key='same-operation')
                apply.assert_not_called()
                project.assert_not_called()
                self.assertFalse(any('INSERT INTO' in sql or 'UPDATE ' in sql for sql, _ in db.calls))
                authorize.assert_called_once()
            elif status == 'Committed':
                self.assertEqual(service.execute(program, idempotency_key='same-operation'), {'original': True})
                apply.assert_not_called()
                self.assertFalse(any('valid_display_name' in sql for sql, _ in db.calls))
            else:
                self.assertEqual(service.execute(program, idempotency_key='same-operation'), {'groupId': 'created'})
                apply.assert_called_once()
                self.assertEqual(apply.call_args.args[1], program['arguments'])
                project.assert_called_once()
                queries = [sql for sql, _ in db.calls]
                self.assertLess(next(i for i, sql in enumerate(queries) if 'valid_display_name' in sql),
                                next(i for i, sql in enumerate(queries) if 'INSERT INTO' in sql))
                self.assertEqual(authorize.call_count, 2)

    def test_new_invalid_name_has_no_receipt_or_provider_effect(self):
        self.exercise(valid=False)

    def test_pending_invalid_name_is_not_reported_as_unapplied(self):
        self.exercise(valid=False, status='Pending')

    def test_committed_original_replays_before_new_validation(self):
        self.exercise(valid=False, status='Committed')

    def test_valid_and_pending_valid_requests_preserve_publication_order(self):
        for status in (None, 'Pending'):
            with self.subTest(status=status):
                self.exercise(valid=True, status=status)
