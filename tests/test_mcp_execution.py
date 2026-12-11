"""Real process isolation, capacity, fault recovery and honest timeout outcomes."""
from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
import uuid
import psycopg

from mcp.server.mcpserver.exceptions import ToolError
from epm_core.postgres_mcp_execution import (
    _Worker, _Pool, _execute, _process_pool_size, WEB_MODULE,
    DEADLINE_CODE, CAPACITY_CODE, FAILURE_CODE,
)
from epm_core.postgres_execution_policy import tool_execution_policy


def fixture_worker(module):
    return _Worker(module, command=[sys.executable,
        str(Path(__file__).with_name('mcp_process_fixture.py'))])


def request(**arguments):
    return {'id': uuid.uuid4().hex, 'tool': 'technical_fixture',
        'arguments': arguments, 'headers': {}}


class MCPExecutionTests(unittest.TestCase):
    def test_tool_pool_size_is_bounded_and_deployment_configurable(self):
        from epm_core.postgres_runtime_configuration import configured_tool_processes
        self.assertEqual(8, configured_tool_processes(8, {}))
        self.assertEqual(2, configured_tool_processes(8, {
            'EPM_MCP_TOOL_PROCESSES_PER_LISTENER': '2'}))
        for value in ('0', '9', '-1', '2.0', ''):
            with self.subTest(value=value), self.assertRaises(ValueError):
                configured_tool_processes(8, {
                    'EPM_MCP_TOOL_PROCESSES_PER_LISTENER': value})

    def worker(self):
        worker = fixture_worker('technical_fixture')
        self.addCleanup(worker.stop)
        return worker

    def await_marker(self, marker):
        deadline = time.monotonic() + 2
        while not marker.exists() and time.monotonic() < deadline:
            time.sleep(.01)
        self.assertTrue(marker.exists())

    def test_process_reuse_keeps_responses_bound_to_each_request(self):
        worker = self.worker()
        first = worker.call(request(value='first'), time.monotonic()+2)
        second = worker.call(request(value='second'), time.monotonic()+2)
        self.assertEqual(first['pid'], second['pid'])
        self.assertEqual((first['value'], second['value']), ('first', 'second'))
        self.assertNotEqual(first['pid'], os.getpid())

    def test_rendered_web_uses_a_memory_bounded_isolated_process_pool(self):
        self.assertEqual(_process_pool_size(WEB_MODULE, 'tools'), 2)
        self.assertEqual(_process_pool_size(WEB_MODULE, 'control'), 2)
        self.assertEqual(_process_pool_size(
            'platform_postgres_router_mcp_server', 'tools'), 8)

    def test_linux_parent_lifetime_is_process_bound_not_thread_bound(self):
        source = Path(__file__).parents[1]/'epm_core/postgres_mcp_execution.py'
        text = source.read_text()
        self.assertIn('os.pidfd_open(parent_pid)', text)
        self.assertNotIn('libc.prctl(1, signal.SIGKILL', text)

    def test_deadline_kills_process_group_preventing_delayed_technical_effect(self):
        worker = self.worker()
        with tempfile.TemporaryDirectory() as directory:
            effect = Path(directory)/'effect'
            marker = Path(directory)/'started'
            started = time.monotonic()
            with self.assertRaisesRegex(ToolError, DEADLINE_CODE):
                worker.call(request(mode='delayed_effect', marker=str(marker),
                    effect=str(effect)), started+.3)
            self.assertLess(time.monotonic()-started, 1.5)
            self.assertTrue(marker.exists())
            old_pid = int(marker.read_text())
            with self.assertRaises(ProcessLookupError):
                os.kill(old_pid, 0)
            time.sleep(1.1)
            self.assertFalse(effect.exists())
            fresh = worker.call(request(value='recovered'), time.monotonic()+2)
            self.assertNotEqual(fresh['pid'], old_pid)

    def test_timeout_does_not_claim_rollback_of_an_already_persisted_effect(self):
        worker = self.worker()
        with tempfile.TemporaryDirectory() as directory:
            effect = Path(directory)/'effect'
            with self.assertRaisesRegex(ToolError, DEADLINE_CODE):
                worker.call(request(mode='effect_then_sleep', effect=str(effect)),
                    time.monotonic()+.3)
            self.assertEqual(effect.read_text(), 'durable technical effect')
            self.assertIsNone(worker.process)
            self.assertFalse(tool_execution_policy()['timeoutImpliesRollback'])

    def test_another_process_progresses_while_one_is_stalled(self):
        pool = _Pool('technical_fixture', size=2, worker_factory=fixture_worker)
        self.addCleanup(pool.close)
        with tempfile.TemporaryDirectory() as directory, ThreadPoolExecutor(2) as threads:
            marker = Path(directory)/'started'
            stalled = threads.submit(pool.call,
                request(mode='sleep', marker=str(marker)), time.monotonic()+.8)
            self.await_marker(marker)
            started = time.monotonic()
            healthy = pool.call(request(value='independent'), time.monotonic()+.5)
            self.assertEqual(healthy['value'], 'independent')
            self.assertLess(time.monotonic()-started, .5)
            with self.assertRaisesRegex(ToolError, DEADLINE_CODE):
                stalled.result(timeout=2)
            self.assertEqual(pool.available.qsize(), 2)

    def test_startup_probe_warms_every_reserved_worker(self):
        pool = _Pool('technical_fixture', size=2, worker_factory=fixture_worker)
        self.addCleanup(pool.close)
        requests = [request(value=f'warm-{index}') for index in range(2)]
        results = pool.call_all(requests, time.monotonic()+2)
        self.assertEqual({'warm-0', 'warm-1'}, {result['value'] for result in results})
        self.assertEqual(2, len({result['pid'] for result in results}))
        self.assertEqual(2, pool.available.qsize())

    def test_slot_wait_expires_without_dispatch_or_a_durable_queue_promise(self):
        pool = _Pool('technical_fixture', size=1, worker_factory=fixture_worker)
        self.addCleanup(pool.close)
        with tempfile.TemporaryDirectory() as directory, ThreadPoolExecutor(1) as threads:
            marker = Path(directory)/'started'
            effect = Path(directory)/'not_dispatched'
            stalled = threads.submit(pool.call,
                request(mode='sleep', marker=str(marker)), time.monotonic()+.6)
            self.await_marker(marker)
            with self.assertRaisesRegex(ToolError, CAPACITY_CODE):
                pool.call(request(mode='effect_then_sleep', effect=str(effect)),
                    time.monotonic()+.1)
            self.assertFalse(effect.exists())
            with self.assertRaisesRegex(ToolError, DEADLINE_CODE):
                stalled.result(timeout=2)
            self.assertEqual(pool.available.qsize(), 1)

    def test_crashed_or_malformed_worker_is_replaced_without_retrying_operation(self):
        for mode in ('crash', 'bad_frame', 'wrong_id', 'missing_result'):
            with self.subTest(mode=mode):
                worker = self.worker()
                with self.assertRaisesRegex(ToolError, FAILURE_CODE):
                    worker.call(request(mode=mode), time.monotonic()+2)
                self.assertIsNone(worker.process)
                self.assertEqual(worker.call(request(value='fresh'),
                    time.monotonic()+2)['value'], 'fresh')

    def test_dispatch_cannot_call_undecorated_functions_or_supply_context(self):
        def helper(**kwargs):
            raise AssertionError('Undecorated function executed')
        module = SimpleNamespace(helper=helper)
        with self.assertRaisesRegex(ToolError, 'MCP_TOOL_TARGET_INVALID'):
            _execute(module, {'tool': 'helper', 'arguments': {}, 'headers': {}})
        helper._epm_fixed_tool = True
        with self.assertRaisesRegex(ToolError, 'MCP_TOOL_REQUEST_INVALID'):
            _execute(module, {'tool': 'helper', 'arguments': {'ctx': {}}, 'headers': {}})
        self.assertEqual({'ready': True}, _execute(module, {
            'id': 'private-startup', 'kind': 'warmup', 'deadline': time.monotonic()+1}))
        with self.assertRaisesRegex(ToolError, 'MCP_TOOL_WARMUP_INVALID'):
            _execute(module, {'id': 'invalid', 'kind': 'warmup',
                'deadline': time.monotonic()+1, 'arguments': {}})

    def test_registered_sdk_tools_are_async_and_core_policy_has_no_sdk_import(self):
        import ast
        import asyncio
        import inspect
        import platform_postgres_router_mcp_server as router
        tools = asyncio.run(router.server.list_tools())
        self.assertEqual(len(tools), 39)
        names={tool.name for tool in tools}
        self.assertIn('read_openepm_published_skill', names)
        self.assertTrue({
            'read_v2_program',
            'read_v2_session_identity',
            'read_v2_capacity_metrics',
            'execute_v2_python_program_run',
            'read_v2_python_program_build_artifact',
            'execute_v2_application_schedule',
            'execute_v2_application_decision',
            'execute_v2_application_assignment',
            'execute_v2_application_workflow',
            'execute_v2_application_workflow_occurrence',
            'read_v2_task_logs',
            'issue_v2_operation_admission',
        }.issubset(names))
        self.assertTrue({
            'interrupt_v2_task','rerun_v2_task',
            'execute_v2_generic_fact_program'}.isdisjoint(names))
        self.assertTrue({
            'execute_v2_statement_definition',
            'execute_v2_inventory_unrealized_schedule',
            'cancel_v2_full_sequence',
            'execute_v2_ownership_program',
            'execute_v2_ic_elimination_program',
            'create_v2_policy_draft',
            'execute_v2_period_nci_basis_program',
            'execute_v2_period_nci_policy_program',
            'record_v2_policy_period_nci_cases',
            'record_v2_policy_acquisition_cases',
            'review_v2_policy_acquisition_cases',
            'execute_v2_policy_activation',
            'approve_v2_policy_acquisition_cases',
            'capture_v2_policy_source_artifact',
            'execute_v2_planning_assignment',
            'execute_v2_application_taskflow',
            'execute_v2_forecast_definition',
            'execute_v2_forecast_occurrence_control',
            'execute_v2_forecast_schedule',
            'execute_v2_journal_program',
            'execute_v2_planning_operation_policy',
        }.isdisjoint(names))
        self.assertIn('execute_v2_calendar_program', names)
        for tool in router.server._tool_manager._tools.values():
            self.assertTrue(inspect.iscoroutinefunction(tool.fn))
        source = Path(__file__).parents[1]/'epm_core/postgres_execution_policy.py'
        self.assertFalse(any(isinstance(node, (ast.Import, ast.ImportFrom))
            for node in ast.walk(ast.parse(source.read_text()))))


@unittest.skipUnless(os.environ.get('EPM_TEST_POSTGRES_DISPOSABLE') == '1',
    'Disposable PostgreSQL execution checks are opt-in')
class MCPExecutionDatabaseTests(unittest.TestCase):
    def setUp(self):
        from psycopg.conninfo import conninfo_to_dict
        self.dsn = os.environ['EPM_TEST_POSTGRES_DSN']
        self.assertEqual(conninfo_to_dict(self.dsn)['host'], '127.0.0.1')

    def test_session_caps_preserve_shorter_limits_and_first_transaction_isolation(self):
        from epm_core.postgres_connection import connect_postgres
        from epm_core.postgres_execution_scope import tool_execution_scope, remaining_milliseconds
        with tool_execution_scope(time.monotonic()+2):
            with connect_postgres(self.dsn, options='-c statement_timeout=150 '
                    '-c transaction_timeout=5000 -c client_connection_check_interval=25') as db:
                self.assertFalse(db.autocommit)
                self.assertEqual(db.info.transaction_status, psycopg.pq.TransactionStatus.IDLE)
                db.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
                settings = dict(db.execute("SELECT name,setting::bigint FROM pg_settings WHERE name IN "
                    "('statement_timeout','transaction_timeout','client_connection_check_interval')").fetchall())
                self.assertEqual(settings['statement_timeout'], 150)
                self.assertEqual(settings['client_connection_check_interval'], 25)
                self.assertGreater(settings['transaction_timeout'], 0)
                self.assertLessEqual(settings['transaction_timeout'], 2000)
        self.assertIsNone(remaining_milliseconds())

    def test_server_aborts_a_long_read_with_the_remaining_tool_budget(self):
        from epm_core.postgres_connection import connect_postgres
        from epm_core.postgres_execution_scope import tool_execution_scope
        started = time.monotonic()
        with self.assertRaises(psycopg.Error) as caught:
            with tool_execution_scope(started+.25):
                with connect_postgres(self.dsn) as db:
                    db.execute('SET TRANSACTION READ ONLY')
                    db.execute('SELECT pg_sleep(2)')
        self.assertLess(time.monotonic()-started, 1.5)
        self.assertIn('timeout', str(caught.exception))

    def test_terminated_client_releases_real_postgres_backend_during_long_read(self):
        worker = fixture_worker('technical_fixture')
        self.addCleanup(worker.stop)
        application = 'epm-disposable-executor-'+uuid.uuid4().hex
        with tempfile.TemporaryDirectory() as directory:
            marker = Path(directory)/'backend'
            with self.assertRaisesRegex(ToolError, DEADLINE_CODE):
                worker.call(request(mode='postgres_wait', dsn=self.dsn,
                    applicationName=application, marker=str(marker)), time.monotonic()+.6)
            self.assertTrue(marker.exists())
            backend = int(marker.read_text())
            started = time.monotonic()
            with psycopg.connect(self.dsn, autocommit=True, connect_timeout=2) as observer:
                observer.execute('SET default_transaction_read_only=on')
                while observer.execute('SELECT EXISTS(SELECT 1 FROM pg_stat_activity '
                        'WHERE pid=%s AND application_name=%s)', (backend, application)).fetchone()[0]:
                    if time.monotonic()-started > 1.5:
                        self.fail('Disconnected long-running backend did not terminate')
                    time.sleep(.02)
