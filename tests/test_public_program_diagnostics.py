"""Program repair hints survive transport without echoing private caller data."""
import json
import time
from types import SimpleNamespace
import unittest
from unittest import mock

from mcp.server.mcpserver.exceptions import ToolError
from epm_core import postgres_capability_contract as capability
from epm_core.postgres_capability_contract import assert_public_program_admitted
from epm_core.postgres_access import VerifiedIdentity
from epm_core.postgres_mcp_execution import DEADLINE_CODE, FAILURE_CODE
from epm_core.public_program_diagnostics import (
    ProgramValidationError, validate_program_diagnostic)
from epm_core.mcp_diagnostics import DiagnosticToolError
import platform_postgres_mcp_server as bound
import platform_postgres_router_mcp_server as routed
import platform_postgres_web_http as web
import tests.test_python_diagnostic_transport as transport
from tests.test_mcp_execution import fixture_worker, request


class PublicProgramDiagnosticTransportTests(transport.PythonDiagnosticTransportTests):
    def setUp(self):
        self.error = ProgramValidationError('arguments')

    def test_real_worker_returns_structured_error_and_remains_usable(self):
        worker = fixture_worker('technical_fixture')
        self.addCleanup(worker.stop)
        with self.assertRaises(DiagnosticToolError) as caught:
            worker.call(request(mode='diagnostic_error', errorCode=self.error.code,
                diagnostics=self.error.diagnostics), time.monotonic() + 2)
        self.assertEqual(self.error.diagnostics, caught.exception.details)
        self.assertEqual('next request', worker.call(request(value='next request'),
            time.monotonic() + 2)['value'])


class PublicProgramDiagnosticTests(unittest.TestCase):
    def test_unknown_names_share_fixed_rediscovery_without_echo_or_suggestions(self):
        expected = None
        for name in ('unknown.function', ' ', 'private.secret.function',
                     'metadata.member.resolve.private-secret'):
            raw = {'languageVersion': 2, 'function': name,
                   'arguments': {'private secret key': 'private secret value'}}
            with self.subTest(name=name), self.assertRaises(ProgramValidationError) as caught:
                assert_public_program_admitted(raw)
            details = caught.exception.diagnostics
            self.assertEqual((details['violation'], details['path']),
                             ('unknown_function', '$.function'))
            self.assertEqual(details, validate_program_diagnostic(details))
            if expected is None:
                expected = details
            self.assertEqual(details, expected)
            self.assertNotIn('function', details)
            self.assertNotIn('private', json.dumps(details))
            self.assertIn('authorized application discovery', details['recovery'])
            self.assertIn('original durable status first', details['recovery'])

    def test_obsolete_or_malformed_versions_require_rediscovery_without_conversion(self):
        valid = {'languageVersion': 2, 'function': 'application.state.read', 'arguments': {}}
        candidates = [{**valid, 'languageVersion': version}
                      for version in (1, 3, '2', 2.0, True, None)]
        candidates.append({key: value for key, value in valid.items() if key != 'languageVersion'})
        expected = None
        for raw in candidates:
            with self.subTest(raw=raw), self.assertRaises(ProgramValidationError) as caught:
                assert_public_program_admitted(raw)
            details = caught.exception.diagnostics
            self.assertEqual((details['violation'], details['path'], details['expected']),
                             ('version', '$.languageVersion', 'integer 2'))
            if expected is None:
                expected = details
            self.assertEqual(details, expected)
            self.assertIn('rebuild the program from a returned contract', details['recovery'])
            self.assertIn('original durable status first', details['recovery'])
            self.assertNotIn('Set languageVersion', details['recovery'])
        self.assertIs(assert_public_program_admitted(valid), valid)

    def test_recognition_preserves_classified_control_prepublic_and_native_owners(self):
        # Nested keys on the legacy owners are business data. The grant owner
        # now publishes its own exact structural contract.
        nested = {'function': 'private.secret.function',
                  'languageVersion': 1, 'sourceLayer': 'acquisition'}
        cases = {'security.application.access.set': {
            'subjectId': 'example-subject', 'action': 'grant', 'role': 'Reader'},
            'facts.composite.batch': nested, 'facts.expression.calculate': nested}
        for name, arguments in cases.items():
            raw = {'languageVersion': 2, 'function': name, 'arguments': arguments}
            with self.subTest(name=name), mock.patch.object(capability,
                    'required_capabilities', wraps=capability.required_capabilities) as classify:
                self.assertIs(assert_public_program_admitted(raw), raw)
            classify.assert_called_once_with(name)

    def test_json_and_retirement_guards_keep_precedence_over_recognition(self):
        with mock.patch.object(capability, 'required_capabilities') as classify:
            with self.assertRaises(ProgramValidationError) as caught:
                assert_public_program_admitted({'languageVersion': 2,
                    'function': 'private.secret.function', 'arguments': {'value': float('nan')}})
            self.assertEqual(caught.exception.diagnostics['violation'], 'json')
            for name in ('facts.planning.scenario.copy.prepare', 'currency.translation.publish'):
                with self.subTest(name=name), self.assertRaisesRegex(
                        ValueError, '^APPLICATION_FUNCTION_RETIRED$') as retired:
                    assert_public_program_admitted({'languageVersion': 2,
                        'function': name, 'arguments': {}})
                self.assertNotIsInstance(retired.exception, ProgramValidationError)
            classify.assert_not_called()

    def test_only_exact_unclassified_error_becomes_unknown_function(self):
        raw = {'languageVersion': 2, 'function': 'application.state.read', 'arguments': {}}
        for message in ('APPLICATION_CAPABILITY_ARGUMENTS_INVALID',
                        'APPLICATION_FUNCTION_UNCLASSIFIED:unexpected-context'):
            failure = ValueError(message)
            with self.subTest(message=message), mock.patch.object(capability,
                    'required_capabilities', side_effect=failure):
                with self.assertRaises(ValueError) as caught:
                    assert_public_program_admitted(raw)
                self.assertIs(caught.exception, failure)

    def test_recovery_diagnostics_reject_worker_forgery(self):
        for violation in ('version', 'unknown_function'):
            details = ProgramValidationError(violation).diagnostics
            for field, value in (('function', 'private.secret.function'),
                    ('path', '$.private'), ('expected', 'private value'),
                    ('recovery', 'execute another effect'), ('retryable', True)):
                with self.subTest(violation=violation, field=field), self.assertRaisesRegex(
                        ValueError, '^PROGRAM_DIAGNOSTIC_INVALID$'):
                    validate_program_diagnostic({**details, field: value})

    def test_worker_rejects_diagnostic_code_mismatch_without_retrying(self):
        for violation in ('version', 'unknown_function'):
            worker = fixture_worker('technical_fixture')
            self.addCleanup(worker.stop)
            with self.subTest(violation=violation), self.assertRaisesRegex(ToolError,
                    FAILURE_CODE + '; inspect durable status and reuse the same request key'):
                worker.call(request(mode='diagnostic_error', errorCode='FORGED_ERROR_CODE',
                    diagnostics=ProgramValidationError(violation).diagnostics),
                    time.monotonic() + 2)
            self.assertIsNone(worker.process)

    def test_browser_admission_rejects_unknown_and_old_programs_before_effect_work(self):
        app = web.PostgresWebApp(SimpleNamespace(access_dsn='unused', runtime_dsn='unused',
            preview_secret=bytes(32), security_dsn=None, approved_python_profiles=()),
            public_origin='http://127.0.0.1:5195')
        identity = VerifiedIdentity('https://issuer.example', 'subject', issued_at=1)
        for version, function, violation in ((2, 'private.secret.function', 'unknown_function'),
                (1, 'application.state.read', 'version')):
            raw = {'languageVersion': version, 'function': function, 'arguments': {}}
            body = {'workspaceId': 'workspace', 'applicationId': 'application', 'program': raw}
            for path in ('/api/read', '/api/preview', '/api/operation-admission', '/api/submit'):
                packet = dict(body)
                if path == '/api/submit':
                    packet.update(idempotencyKey='not-yet-admitted', previewToken='unused',
                                  dependsOnJobIds=[], confirmed=True)
                with self.subTest(path=path, violation=violation), \
                     mock.patch.object(web, 'connect_postgres') as connect, \
                     mock.patch.object(web, 'issue_operation_admission') as issue, \
                     mock.patch.object(web.PostgresLanguageV2, 'execute_read') as read, \
                     mock.patch.object(web.PostgresLanguageV2, 'preview') as preview, \
                     mock.patch.object(web.PostgresLanguageV2, 'submit') as submit:
                    with self.assertRaises(ProgramValidationError) as caught:
                        app._dispatch(path, b'', packet, identity)
                    self.assertEqual(caught.exception.diagnostics['violation'], violation)
                    for handler in (connect, issue, read, preview, submit):
                        handler.assert_not_called()

    def test_wrong_browser_handler_boundary_remains_a_route_failure(self):
        app = web.PostgresWebApp(SimpleNamespace(access_dsn='unused', runtime_dsn='unused',
            preview_secret=bytes(32), security_dsn='unused', approved_python_profiles=()),
            public_origin='http://127.0.0.1:5195')
        body = {'workspaceId': 'workspace', 'applicationId': 'application', 'program': {
            'languageVersion': 2, 'function': 'security.application.access.set', 'arguments': {}}}
        with self.assertRaisesRegex(ValueError, '^PROCESSING_OPERATION_HANDLER_MISMATCH:') as caught:
            app._dispatch('/api/read', b'', body,
                VerifiedIdentity('https://issuer.example', 'subject', issued_at=1))
        self.assertNotIsInstance(caught.exception, ProgramValidationError)

    def test_unknown_outcome_errors_keep_original_durable_recovery_guidance(self):
        for adapter in (bound, routed):
            for code in (DEADLINE_CODE, FAILURE_CODE):
                error = ToolError(code + '; inspect durable status and reuse the same request key')
                with self.subTest(adapter=adapter.__name__, code=code), self.assertRaises(ToolError) as caught:
                    adapter._call(mock.Mock(side_effect=error))
                self.assertIs(caught.exception, error)
                self.assertNotIsInstance(caught.exception, DiagnosticToolError)

    def test_qualified_argument_shapes_have_fixed_paths_without_caller_values(self):
        def program(function, arguments):
            return {'languageVersion': 2, 'function': function, 'arguments': arguments}
        cases = [
            (program('metadata.member.list', {}), '$.arguments.dimension', 'required'),
            (program('metadata.dimension.list', {'limit': True}), '$.arguments.limit', 'type'),
            (program('metadata.dimension.list', {'limit': 2.0}), '$.arguments.limit', 'type'),
            (program('metadata.dimension.list', {'limit': 501}), '$.arguments.limit', 'maximum'),
            (program('metadata.dimension.list', {'private secret key': 'private secret value'}), '$.arguments', 'additionalProperties'),
            (program('metadata.dimension.list', {'afterDimensionId': 'private secret member'}), '$.arguments.expectedMetadataRevision', 'required'),
            (program('metadata.member.resolve', {'dimension': 'private secret dimension', 'reference': []}), '$.arguments.reference', 'type'),
            (program('application.state.read', {'private secret key': True}), '$.arguments', 'additionalProperties'),
        ]
        for value, path, keyword in cases:
            with self.subTest(path=path, keyword=keyword), self.assertRaises(ProgramValidationError) as caught:
                assert_public_program_admitted(value)
            diagnostic = caught.exception.diagnostics
            self.assertEqual((path, keyword), (diagnostic['path'], diagnostic['keyword']))
            self.assertEqual(diagnostic, validate_program_diagnostic(diagnostic))
            self.assertNotIn('private secret', json.dumps(diagnostic))
            response = web._error_payload({}, 400, caught.exception.code, details=diagnostic)
            self.assertIn(path, response['message'])
            self.assertFalse(response['retryable'])

    def test_native_semantics_and_partial_schemas_are_not_replaced_by_preflight(self):
        for value in (
            {'languageVersion': 2, 'function': 'metadata.member.resolve',
             'arguments': {'dimension': ' ' * 210 + 'd' + ' ' * 210, 'reference': 'm'}},
            {'languageVersion': 2, 'function': 'metadata.dimension.list',
             'arguments': {'limit': 1, 'afterDimensionId': None, 'expectedMetadataRevision': None}},
            # Existence/ambiguity/current authority and trimmed reference bounds
            # remain the native owner's decision, not schema-derived guesses.
            {'languageVersion': 2, 'function': 'metadata.dimension.resolve',
             'arguments': {'reference': 'not-an-established-id'}},
            {'languageVersion': 2, 'function': 'facts.expression.calculate', 'arguments': {}},
        ):
            self.assertEqual(value, assert_public_program_admitted(value))

    def test_worker_schema_diagnostics_reject_forged_paths_and_text(self):
        value = ProgramValidationError('structure', function='metadata.member.list',
            path='$.arguments.dimension', keyword='required').diagnostics
        for field, replacement in (
            ('path', '$.arguments.private_secret'), ('function', 'private.secret.function'),
            ('expected', 'private secret value'), ('recovery', 'write shared data'),
            ('keyword', 'invented'),
        ):
            with self.subTest(field=field), self.assertRaisesRegex(ValueError, 'PROGRAM_DIAGNOSTIC_INVALID'):
                validate_program_diagnostic({**value, field: replacement})

    def test_browser_message_exposes_safe_repair_through_existing_error_display(self):
        error = ProgramValidationError('arguments')
        payload = web._error_payload({}, 400, error.code, details=error.diagnostics)
        self.assertIn('$.arguments', payload['message'])
        self.assertIn('expected object', payload['message'])
        self.assertIn('including {}', payload['message'])
        self.assertFalse(payload['retryable'])

    def test_shape_failures_name_a_safe_path_and_corrective_step(self):
        valid = {'languageVersion': 2, 'function': 'application.state.read', 'arguments': {}}
        cases = [([], '$'), ({**valid, 'languageVersion': 2.0}, '$.languageVersion'),
                 ({'function': 'application.state.read', 'arguments': {}}, '$.languageVersion'),
                 ({**valid, 'function': 42}, '$.function'),
                 ({**valid, 'arguments': 'private secret data'}, '$.arguments'),
                 ({**valid, 'private secret key': 'private secret data'}, '$'),
                 ({**valid, 'arguments': {'value': float('nan')}}, '$.arguments')]
        for program, path in cases:
            with self.subTest(program=program), self.assertRaises(ProgramValidationError) as caught:
                assert_public_program_admitted(program)
            details = caught.exception.diagnostics
            self.assertEqual(details['path'], path)
            self.assertTrue(details['expected'])
            self.assertTrue(details['recovery'])
            self.assertNotIn('private secret', json.dumps(details))
        self.assertEqual(assert_public_program_admitted(valid), valid)

    def test_both_mcp_adapters_keep_structured_error_and_failure_status(self):
        for adapter in (bound, routed):
            for violation in ('version', 'unknown_function'):
                error = ProgramValidationError(violation)
                with self.subTest(adapter=adapter.__name__, violation=violation), \
                        self.assertRaises(DiagnosticToolError) as caught:
                    adapter._call(mock.Mock(side_effect=error))
                result = caught.exception.result()
                self.assertTrue(result.is_error)
                self.assertEqual(result.structured_content['code'], 'APPLICATION_PROGRAM_INVALID')
                self.assertEqual(result.structured_content['details'], error.diagnostics)
                self.assertNotIn('retry', result.structured_content['message'])
                self.assertEqual(json.loads(result.content[0].text), result.structured_content)


class PublicArgumentDiagnosticTransportTests(PublicProgramDiagnosticTransportTests):
    def setUp(self):
        self.error = ProgramValidationError('structure', function='metadata.member.list',
            path='$.arguments.dimension', keyword='required')


class UnknownFunctionDiagnosticTransportTests(PublicProgramDiagnosticTransportTests):
    def setUp(self):
        with self.assertRaises(ProgramValidationError) as caught:
            assert_public_program_admitted({'languageVersion': 2,
                'function': 'private.secret.function', 'arguments': {}})
        self.error = caught.exception


class ObsoleteVersionDiagnosticTransportTests(PublicProgramDiagnosticTransportTests):
    def setUp(self):
        with self.assertRaises(ProgramValidationError) as caught:
            assert_public_program_admitted({'languageVersion': 1,
                'function': 'application.state.read', 'arguments': {}})
        self.error = caught.exception


if __name__ == '__main__':
    unittest.main()
