"""Exercise structured failures across real worker and HTTP boundaries."""
import asyncio
import hashlib
import json
import time
import unittest
from types import SimpleNamespace
from unittest import mock

from mcp.server.mcpserver.exceptions import ToolError
from epm_core.mcp_diagnostics import DiagnosticToolError
from epm_core.postgres_mcp_execution import FAILURE_CODE
from epm_core.postgres_verified_principal import VerifiedPrincipal
from epm_core.python_source_validation import validate_python_source
from openepm.diagnostics import SourceValidationError
from tests.test_mcp_execution import fixture_worker, request
import platform_postgres_web_http as web


class PythonDiagnosticTransportTests(unittest.TestCase):
    def setUp(self):
        try:
            validate_python_source('def build(:\n pass')
        except SourceValidationError as error:
            self.error = error

    def test_real_worker_returns_structured_error_and_remains_usable(self):
        worker = fixture_worker('technical_fixture')
        self.addCleanup(worker.stop)
        with self.assertRaises(DiagnosticToolError) as caught:
            worker.call(request(mode='diagnostic_error',
                diagnostics=self.error.diagnostics), time.monotonic() + 2)
        self.assertEqual(self.error.diagnostics, caught.exception.details)
        self.assertEqual('next request', worker.call(request(value='next request'),
            time.monotonic() + 2)['value'])

    def test_worker_rejects_unbounded_or_unknown_diagnostic_fields(self):
        for diagnostics in ({}, dict(self.error.diagnostics, secret='private'),
                            dict(self.error.diagnostics, diagnostics=[])):
            with self.subTest(diagnostics=diagnostics):
                worker = fixture_worker('technical_fixture')
                self.addCleanup(worker.stop)
                with self.assertRaisesRegex(ToolError, FAILURE_CODE):
                    worker.call(request(mode='diagnostic_error', diagnostics=diagnostics),
                                time.monotonic() + 2)
                self.assertIsNone(worker.process)

    def test_private_web_child_keeps_syntax_error_payload(self):
        configuration = {'accessDsn': 'unused', 'runtimeDsn': 'unused',
            'secretHex': '00' * 32, 'publicOrigin': 'http://127.0.0.1:5195',
            'securityDsn': None, 'lifecycleDsn': None, 'pythonProfiles': []}
        principal = {'issuer': 'issuer', 'subject': 'author', 'groups': (),
                     'issuedAt': 0}
        with mock.patch.object(web, 'principal_claims', return_value=principal), \
                mock.patch.object(web.PostgresWebApp, '_dispatch', side_effect=self.error):
            result = web._web_request({'configuration': configuration,
                'path': '/api/python-program', 'query': '', 'body': {}},
                {'authorization': 'Bearer token', 'origin': configuration['publicOrigin']})
        self.assertEqual(400, result['status'])
        self.assertEqual({'error': self.error.code, 'details': self.error.diagnostics},
                         result['payload'])

    def test_public_web_error_keeps_valid_diagnostics_and_safe_message(self):
        app = web.PostgresWebApp(SimpleNamespace(access_dsn='unused', runtime_dsn='unused',
            preview_secret=bytes(32), security_dsn=None, approved_python_profiles=()),
            public_origin='http://127.0.0.1:5195')
        principal = VerifiedPrincipal(issuer='issuer', subject='author', groups=(),
            login_id='author', login_id_sha256=hashlib.sha256(b'author').hexdigest(),
            audience_kind='web', audience='web')
        sent = []

        async def receive():
            return {'type': 'http.request', 'body': b'{}'}

        async def send(message):
            sent.append(message)

        with mock.patch.object(web, 'authenticate_http', new_callable=mock.AsyncMock,
                               return_value=principal), \
                mock.patch.object(web, 'execute_web_request', new_callable=mock.AsyncMock,
                    return_value={'status': 400, 'payload': {'error': self.error.code,
                                             'details': self.error.diagnostics}}):
            asyncio.run(app({'type': 'http', 'path': '/api/python-program',
                'method': 'POST', 'headers': [(b'authorization', b'Bearer token'),
                    (b'origin', b'http://127.0.0.1:5195'),
                    (b'content-type', b'application/json')]}, receive, send))
        self.assertEqual(400, sent[0]['status'])
        payload = json.loads(sent[1]['body'])
        self.assertEqual(self.error.code, payload['code'])
        self.assertEqual(self.error.diagnostics, payload['details'])
        self.assertFalse(payload['retryable'])


if __name__ == '__main__':
    unittest.main()
