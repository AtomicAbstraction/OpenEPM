"""Technical process-lifecycle fixture; no application or database operations."""
import json
import os
from pathlib import Path
import subprocess
import sys
import time


for line in sys.stdin:
    request = json.loads(line)
    arguments = request['arguments']
    mode = arguments.get('mode', 'echo')
    marker = arguments.get('marker')
    if mode == 'crash':
        os._exit(7)
    if mode == 'bad_frame':
        print('{invalid', flush=True)
        continue
    if mode == 'wrong_id':
        print(json.dumps({'id':'wrong', 'ok':True, 'result':{}}), flush=True)
        continue
    if mode == 'missing_result':
        print(json.dumps({'id':request['id'], 'ok':True}), flush=True)
        continue
    if mode == 'diagnostic_error':
        print(json.dumps({'id': request['id'], 'ok': False,
            'error': arguments.get('errorCode', 'PYTHON_SOURCE_VALIDATION_FAILED'),
            'diagnostics': arguments['diagnostics']}), flush=True)
        continue
    if mode == 'postgres_wait':
        sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
        from epm_core.postgres_connection import connect_postgres
        from epm_core.postgres_execution_scope import tool_execution_scope
        assert os.environ.get('EPM_TEST_POSTGRES_DISPOSABLE') == '1'
        with tool_execution_scope(time.monotonic()+25):
            with connect_postgres(arguments['dsn'],
                    application_name=arguments['applicationName']) as db:
                Path(marker).write_text(str(db.info.backend_pid))
                db.execute('SET TRANSACTION READ ONLY')
                db.execute('SELECT pg_sleep(20)')
        continue
    if marker:
        Path(marker).write_text(str(os.getpid()))
    if mode == 'delayed_effect':
        subprocess.Popen([sys.executable, '-c',
            'import time,sys;from pathlib import Path;time.sleep(1);Path(sys.argv[1]).write_text("late")',
            arguments['effect']], stdout=subprocess.DEVNULL)
    if mode in ('sleep', 'delayed_effect', 'effect_then_sleep'):
        if mode == 'effect_then_sleep':
            Path(arguments['effect']).write_text('durable technical effect')
        time.sleep(arguments.get('seconds', 2))
    print(json.dumps({'id': request['id'], 'ok': True,
        'result': {'pid': os.getpid(), 'value': arguments.get('value')}}), flush=True)
