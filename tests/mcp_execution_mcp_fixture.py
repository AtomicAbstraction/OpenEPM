"""Deadline/replay through signed MCP in an explicitly disposable deployment."""
import asyncio
import json
import os
import re
import secrets
import socket
import subprocess
import httpx
from time import monotonic


def control(container, *, resume=None, plane='tools', module='platform_postgres_workspace_mcp_server'):
    if (os.environ.get('EPM_TEST_COMPOSE_DISPOSABLE') != '1'
            or not re.fullmatch(r'[0-9a-f]{12,64}', container)
            or plane not in ('tools','control')
            or module not in ('platform_postgres_workspace_mcp_server','platform_postgres_web_http')):
        raise ValueError('Disposable signed deployment required')
    project = subprocess.run(['docker', 'inspect', '--format',
        '{{index .Config.Labels "com.docker.compose.project"}}', container],
        capture_output=True, text=True, check=True, timeout=10).stdout.strip()
    if not project.startswith('epm-signed-'):
        raise ValueError('Refusing process control outside disposable signed deployment')
    code = '''import json,os,signal,sys
from pathlib import Path
resume=json.loads(sys.argv[1])
plane=sys.argv[2].encode()
module=sys.argv[3].encode()
found=[]
for p in Path('/proc').glob('[0-9]*/cmdline'):
 try:parts=p.read_bytes().split(b'\\0')
 except (FileNotFoundError,ProcessLookupError,PermissionError):continue
 if b'epm_core.postgres_mcp_execution' not in parts or module not in parts or plane not in parts:continue
 pid=int(p.parent.name)
 if resume is None or pid in resume:
  try:os.kill(pid,signal.SIGSTOP if resume is None else signal.SIGCONT);found.append(pid)
  except ProcessLookupError:pass
print(json.dumps(found))
'''
    result = subprocess.run(['docker', 'exec', container, 'python', '-c', code,
        json.dumps(resume), plane, module], capture_output=True, text=True, check=True, timeout=10)
    return json.loads(result.stdout)


def slow_post(assertion):
    """Leave a real MCP POST body incomplete; never submit a business program."""
    started = monotonic()
    with socket.create_connection(('127.0.0.1',5192),timeout=5) as connection:
        headers = ('POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:5192\r\n'
            'Authorization: Bearer '+assertion+'\r\n'
            'Accept: application/json, text/event-stream\r\n'
            'Content-Type: application/json\r\nContent-Length: 1000\r\n\r\n{')
        connection.sendall(headers.encode())
        response = bytearray()
        while b'HTTP_REQUEST_DEADLINE_OUTCOME_UNKNOWN' not in response:
            remaining = 55-(monotonic()-started)
            if remaining <= 0:
                raise RuntimeError('Disposable incomplete POST exceeded its observation budget')
            connection.settimeout(remaining)
            chunk = connection.recv(4096)
            if not chunk:
                raise RuntimeError('Incomplete POST closed without the deadline response')
            response.extend(chunk)
            if len(response)>16384:
                raise RuntimeError('Unexpected incomplete POST response size')
        assert response.split(b'\r\n',1)[0].split()[1] == b'504'
        assert b'cache-control: no-store' in response.lower()
    elapsed = monotonic()-started
    assert 44 <= elapsed < 50, elapsed
    return round(elapsed,3)


async def qualify(issuer, private, workspace, *, compose, client, call, token, program):
    if not workspace.startswith('signed-w-'):
        raise ValueError('Disposable signed workspace required')
    assertion = token(private, issuer, 'epm-disposable-mcp', 'operator')
    application = 'signed-deadline-' + secrets.token_hex(4)
    arguments = {'program': program('workspace.application.create', {
        'applicationId': application, 'name': 'Deadline recovery '+application,
        'kind': 'blank'}), 'idempotency_key': 'deadline-create-'+application}
    container = compose('ps', '-q', 'workspace')
    async with client(5192, assertion, timeout=45) as lifecycle:
        for _ in range(8):
            await call(lifecycle, 'list_v2_workspace_functions', {})
        stopped = control(container)
        assert len(stopped) == 8, stopped
        try:
            started = monotonic()
            pending = asyncio.create_task(lifecycle.call_tool('execute_v2_workspace_program', arguments))
            await asyncio.sleep(.3)
            discovery = await lifecycle.list_tools()
            assert len(discovery.tools) == 5
            same_listener_seconds = monotonic()-started
            assert same_listener_seconds < 5
            async with client(5194, assertion) as router:
                catalog = await call(router, 'list_v2_applications', {})
                assert application not in json.dumps(catalog)
            other_listener_seconds = monotonic()-started
            assert other_listener_seconds < 10
            result = await pending
            elapsed = monotonic()-started
            assert result.is_error
            message = ' '.join(getattr(item, 'text', '') for item in result.content)
            assert 'MCP_TOOL_DEADLINE_OUTCOME_UNKNOWN' in message, message
            assert 29 <= elapsed < 35, elapsed
        finally:
            resumed = control(container, resume=stopped)
        assert len(set(stopped)-set(resumed)) == 1, (stopped, resumed)
        # Another listener/application remains usable while recovery is pending.
        async with client(5194, assertion) as router:
            catalog = await call(router, 'list_v2_applications', {})
            assert application not in json.dumps(catalog)
        created = await call(lifecycle, 'execute_v2_workspace_program', arguments)
        replay = await call(lifecycle, 'execute_v2_workspace_program', arguments)
        assert created['applicationId'] == application
        assert replay['applicationId'] == application
        authentication_application = 'signed-auth-deadline-'+secrets.token_hex(4)
        authentication_arguments = {'program':program('workspace.application.create',{
            'applicationId':authentication_application,
            'name':'Deadline recovery '+authentication_application,'kind':'blank'}),
            'idempotency_key':'deadline-create-'+authentication_application}
        stopped_control = control(container, plane='control')
        assert len(stopped_control) == 2
        try:
            authentication_started = monotonic()
            async with httpx.AsyncClient(timeout=12) as raw:
                response = await raw.post('http://127.0.0.1:5192/mcp',
                    headers={'Authorization':'Bearer '+assertion,
                        'Accept':'application/json, text/event-stream'},
                    json={'jsonrpc':'2.0','id':'auth-deadline','method':'tools/call',
                        'params':{'name':'execute_v2_workspace_program','arguments':authentication_arguments}})
            authentication_elapsed = monotonic()-authentication_started
            assert response.status_code == 503, response.status_code
            assert response.json()['error'] == 'HTTP_AUTHENTICATION_UNAVAILABLE_RETRY'
            assert response.headers['cache-control'] == 'no-store'
            assert response.headers['retry-after'] == '1'
            assert 4.5 <= authentication_elapsed < 9
        finally:
            resumed_control = control(container, resume=stopped_control, plane='control')
        assert len(set(stopped_control)-set(resumed_control)) == 1
        async with client(5194, assertion) as router:
            catalog = await call(router, 'list_v2_applications', {})
            assert catalog['nextAfter'] is None
            assert authentication_application not in json.dumps(catalog)
        created_auth = await call(lifecycle, 'execute_v2_workspace_program', authentication_arguments)
        replay_auth = await call(lifecycle, 'execute_v2_workspace_program', authentication_arguments)
        assert created_auth['applicationId'] == replay_auth['applicationId'] == authentication_application
    async with client(5194, assertion) as router:
        scope = {'workspace_id': workspace, 'application_id': application}
        catalog = await call(router, 'list_v2_functions', scope)
        policy = catalog['processingPolicy']['mcpTool']
        assert policy['executionSeconds'] == 30
        assert policy['processesPerListener'] == 8
        assert not policy['timeoutImpliesRollback']
        assert not policy['automaticRetry']
        admission = catalog['processingPolicy']['httpAdmission']
        assert admission['authenticationSeconds'] == 8
        assert admission['startupSeconds'] == 30
        assert admission['controlProcessesPerListener'] == 2
        assert admission['postSeconds'] == 45
        capabilities = await call(router, 'read_v2_program', {**scope,
            'program': program('application.capabilities.read', {})})
        assert capabilities['result']['enabledCapabilities'] == []
    slow_post_seconds = await asyncio.to_thread(slow_post, assertion)
    return {'applicationId': application, 'elapsedSeconds': round(elapsed, 3),
        'deadlineCode': 'MCP_TOOL_DEADLINE_OUTCOME_UNKNOWN',
        'stoppedWorkerWasTerminated': True, 'sameKeyRecoveryAndReplay': True,
        'newApplicationConsolidationDisabled': True, 'freshCatalogPolicy': True,
        'otherListenerAccessible': True,
        'otherListenerWhileStoppedSeconds': round(other_listener_seconds, 3),
        'sameListenerDiscoveryWhileBusinessStoppedSeconds': round(same_listener_seconds, 3),
        'authenticationApplicationId':authentication_application,
        'authenticationDeadlineSeconds':round(authentication_elapsed,3),
        'authenticationUnavailable503BeforeDispatch':True,
        'authenticationSameKeyRecoveryAndReplay':True,
        'incompletePostDeadlineSeconds':slow_post_seconds,
        'alreadyCommittedDeadlineCaseQualified': False}


async def readback(issuer, private, workspace, result, *, client, call, token, program):
    assertion = token(private, issuer, 'epm-disposable-mcp', 'operator')
    for application in (result['applicationId'],result['authenticationApplicationId']):
        async with client(5192, assertion) as lifecycle:
            replay = await call(lifecycle, 'execute_v2_workspace_program', {
                'program': program('workspace.application.create', {
                    'applicationId': application, 'name': 'Deadline recovery '+application,
                    'kind': 'blank'}), 'idempotency_key': 'deadline-create-'+application})
            assert replay['applicationId'] == application
        async with client(5194, assertion) as router:
            scope = {'workspace_id': workspace, 'application_id': application}
            state = await call(router, 'read_v2_program', {**scope,
                'program': program('application.capabilities.read', {})})
            assert state['result']['enabledCapabilities'] == []
