"""Connection configuration, real stalled startup and disposable recovery."""
import ast
from contextlib import contextmanager
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
from threading import Event, Thread
import time
import unittest
from unittest import mock

import psycopg
from psycopg.rows import dict_row

from epm_core.postgres_connection import connect_postgres, connection_policy


@contextmanager
def stalled_startup():
    """Accept a local socket but never answer its PostgreSQL startup packet."""
    accepted, closed, stop = Event(), Event(), Event()
    with socket.socket() as listener:
        listener.bind(('127.0.0.1', 0))
        listener.listen()
        listener.settimeout(.1)
        port = listener.getsockname()[1]

        def serve():
            while not stop.is_set():
                try:
                    client, _ = listener.accept()
                except socket.timeout:
                    continue
                with client:
                    accepted.set()
                    client.settimeout(.1)
                    while not stop.is_set():
                        try:
                            if not client.recv(65536):
                                closed.set()
                                return
                        except socket.timeout:
                            continue
                return

        thread = Thread(target=serve)
        thread.start()
        try:
            yield port, accepted, closed
        finally:
            stop.set()
            thread.join(3)
            if thread.is_alive():
                raise AssertionError('Disposable listener did not stop')


class ConnectionContractTests(unittest.TestCase):
    def test_deployment_owner_direct_cli_can_load_core_outside_checkout(self):
        root = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory() as directory:
            for name in ('apply_postgres_migrations.py',
                    'bootstrap_postgres_service_roles.py', 'bootstrap_postgres_operator.py'):
                with self.subTest(script=name):
                    result = subprocess.run([sys.executable,
                        str(root / 'scripts' / name), '--help'], cwd=directory,
                        capture_output=True, text=True, timeout=10)
                    self.assertEqual(result.returncode, 0, result.stderr)
                    self.assertIn('usage:', result.stdout)

    def test_native_security_transaction_and_adapter_options_survive(self):
        dsn = 'postgresql://epm_user:synthetic_secret@localhost/epm?sslmode=verify-full'
        options = dict(autocommit=True, row_factory=dict_row,
            prepare_threshold=None, options='-c role=epm_runtime',
            sslrootcert='/synthetic/root.crt', application_name='epm-test')
        for timeout in (None, 0, -1, 1, 2, 3, 60):
            with self.subTest(timeout=timeout), mock.patch(
                    'epm_core.postgres_connection.psycopg.connect') as native:
                result = connect_postgres(dsn, connect_timeout=timeout, **options)
                self.assertIs(result, native.return_value)
                native.assert_called_once_with(dsn, connect_timeout=2, **options)

    def test_native_failure_type_is_not_retried_or_changed_to_validation(self):
        error = psycopg.OperationalError('synthetic unavailable')
        with mock.patch('epm_core.postgres_connection.psycopg.connect',
                side_effect=error) as native:
            with self.assertRaises(psycopg.OperationalError) as caught:
                connect_postgres('host=127.0.0.1')
            self.assertIs(caught.exception, error)
            self.assertEqual(native.call_count, 1)

    def test_catalog_names_attempt_scope_and_does_not_promise_total_deadline(self):
        from epm_core.postgres_language_v2 import PostgresLanguageV2
        actual = PostgresLanguageV2.catalog()['processingPolicy']['connection']
        self.assertEqual(actual, connection_policy())
        self.assertEqual(actual['attemptTimeoutSeconds'], 2)
        self.assertFalse(actual['totalOperationDeadline'])
        self.assertFalse(actual['automaticRetry'])

    def test_delivered_python_connections_share_the_server_gate(self):
        root = Path(__file__).resolve().parents[1]
        paths = list((root / 'epm_core').glob('*.py'))
        paths += list(root.glob('platform_postgres*.py'))
        paths += [root / 'scripts' / name for name in (
            'apply_postgres_migrations.py', 'bootstrap_postgres_operator.py',
            'bootstrap_postgres_service_roles.py', 'check_postgres_worker_health.py')]
        bypasses = []
        for path in paths:
            if path.name == 'postgres_connection.py':
                continue
            for node in ast.walk(ast.parse(path.read_text())):
                if (isinstance(node, ast.Call)
                        and isinstance(node.func, ast.Attribute)
                        and isinstance(node.func.value, ast.Name)
                        and node.func.value.id == 'psycopg'
                        and node.func.attr == 'connect'):
                    bypasses.append(f'{path.name}:{node.lineno}')
        self.assertEqual(bypasses, [])


@unittest.skipUnless(os.environ.get('EPM_TEST_POSTGRES_DISPOSABLE') == '1',
    'Real local socket and database qualification is opt-in')
class ConnectionStartupTests(unittest.TestCase):
    def assert_stall_bounded(self, *, service=False, timeout='0'):
        with stalled_startup() as (port, accepted, closed), tempfile.TemporaryDirectory() as directory:
            dsn = f'host=127.0.0.1 port={port} dbname=epm user=epm sslmode=disable'
            env = {'PGCONNECT_TIMEOUT': '0'}
            if service:
                profile = Path(directory) / 'pg_service.conf'
                profile.write_text('[epm_disposable]\n' + dsn.replace(' ', '\n')
                    + f'\nconnect_timeout={timeout}\n')
                env.update(PGSERVICEFILE=str(profile), PGSERVICE='epm_disposable')
                dsn = 'service=epm_disposable'
            else:
                dsn += f' connect_timeout={timeout}'
            with mock.patch.dict(os.environ, env):
                started = time.monotonic()
                with self.assertRaises(psycopg.errors.ConnectionTimeout):
                    connect_postgres(dsn)
                elapsed = time.monotonic() - started
            self.assertTrue(accepted.is_set())
            self.assertTrue(closed.wait(1), 'Failed startup leaked its socket')
            self.assertGreaterEqual(elapsed, 1.8)
            self.assertLess(elapsed, 4)

    def test_disabled_timeout_cannot_disable_server_budget(self):
        self.assert_stall_bounded(timeout='0')

    def test_long_timeout_cannot_extend_server_budget(self):
        self.assert_stall_bounded(timeout='30')

    def test_service_shorter_effective_timeout_is_preserved(self):
        self.assert_stall_bounded(service=True, timeout='1')

    def test_service_disabled_timeout_cannot_disable_server_budget(self):
        self.assert_stall_bounded(service=True, timeout='0')

    def test_failover_after_stall_reaches_disposable_database(self):
        from psycopg.conninfo import conninfo_to_dict, make_conninfo
        params = conninfo_to_dict(os.environ['EPM_TEST_POSTGRES_DSN'])
        self.assertEqual(params['host'], '127.0.0.1')
        with stalled_startup() as (port, accepted, closed):
            params.update(host='127.0.0.1,127.0.0.1',
                port=f"{port},{params.get('port', '5432')}", sslmode='disable')
            started = time.monotonic()
            with connect_postgres(make_conninfo(**params), autocommit=True,
                    row_factory=dict_row) as db:
                db.execute('SET default_transaction_read_only=on')
                self.assertEqual(db.execute('SELECT 77 AS value').fetchone(), {'value': 77})
            self.assertTrue(accepted.is_set())
            self.assertTrue(closed.wait(1))
            self.assertLess(time.monotonic() - started, 4)
        with connect_postgres(os.environ['EPM_TEST_POSTGRES_DSN']) as db:
            db.execute('SET TRANSACTION READ ONLY')
            self.assertEqual(db.execute('SELECT 1').fetchone(), (1,))
