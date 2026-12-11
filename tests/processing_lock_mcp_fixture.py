"""Signed MCP backpressure against a read-only lock in a disposable stack."""
from contextlib import contextmanager
import os
import re
import selectors
import subprocess
from time import monotonic


def assert_disposable_application(container,workspace,application):
    if (os.environ.get('EPM_TEST_COMPOSE_DISPOSABLE')!='1'
            or not re.fullmatch(r'[0-9a-f]{12,64}',container)
            or not workspace.startswith('signed-w-')
            or not application.startswith('signed-expression-')):
        raise ValueError('Disposable signed expression application required')
    project=subprocess.run(['docker','inspect','--format',
        '{{index .Config.Labels "com.docker.compose.project"}}',container],
        check=True,text=True,capture_output=True,timeout=10).stdout.strip()
    if not project.startswith('epm-signed-'):
        raise ValueError('Disposable signed Compose project required')


@contextmanager
def locked_application(container,workspace,application):
    assert_disposable_application(container,workspace,application)
    process=subprocess.Popen(['docker','exec','-i',container,'psql','-U','postgres','-d','postgres',
        '-qAt','-v','ON_ERROR_STOP=1','-v','workspace='+workspace,'-v','application='+application],
        stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,bufsize=0)
    try:
        process.stdin.write(b"BEGIN; SELECT 1 FROM epm.application_state WHERE workspace_id=:'workspace' AND application_id=:'application' FOR UPDATE; SELECT 'epm_budget_lock_ready';\n")
        process.stdin.flush()
        captured=b'';deadline=monotonic()+10
        with selectors.DefaultSelector() as selector:
            selector.register(process.stdout,selectors.EVENT_READ)
            while b'epm_budget_lock_ready\n' not in captured:
                if monotonic()>deadline or process.poll() is not None:
                    raise RuntimeError('Disposable row lock did not become ready')
                for key,_ in selector.select(.2):
                    captured+=os.read(key.fd,4096)
        if b'1\n' not in captured:
            raise RuntimeError('Disposable application state row was not locked')
        yield
    finally:
        if process.poll() is None:
            try:
                process.communicate(input=b'ROLLBACK;\n\\q\n',timeout=10)
            except (subprocess.TimeoutExpired,BrokenPipeError):
                process.kill();process.communicate(timeout=10)
        else:
            process.communicate(timeout=10)


async def qualify(issuer,private,workspace,result,*,compose,client,call,token,program,published):
    assertion=token(private,issuer,'epm-disposable-mcp','operator')
    scope={'workspace_id':workspace,'application_id':result['applicationId']}
    container=compose('ps','-q','db')
    async with client(5194,assertion) as router:
        catalog=await call(router,'list_v2_functions',scope)
        assert catalog['processingPolicy']['busyCode']=='PROCESSING_LOCK_BUSY_RETRY'
        assert catalog['processingPolicy']['lockWaitMilliseconds']==2000
        assert not catalog['processingPolicy']['busyIsQueued']
        connection=catalog['processingPolicy']['connection']
        assert connection['attemptTimeoutSeconds']==2
        assert not connection['totalOperationDeadline']
        assert not connection['automaticRetry']
        assert 'workspace' in catalog['functions']['security.application.access.set']['idempotencyScope']
        cube=await call(router,'read_v2_program',{**scope,'program':program('facts.cube.scan',{'members':{'Metric':'A'},'limit':10})})
        point=cube['result']['rows'][0]
        request=program('facts.numeric.sequence',{'statements':[{
            'coordinate':{'Metric':'A'},'op':'set','expectedChangeId':point['changeId'],
            'value':{'type':'AmountLiteral','decimal':point['amount']}}]})
        preview=await call(router,'preview_v2_program',{**scope,'program':request})
        arguments={**scope,'program':request,'preview_token':preview['previewToken'],
            'idempotency_key':'packaged-budget-retry-'+result['applicationId']}
        timings={}
        with locked_application(container,workspace,result['applicationId']):
            for name,payload in (('preview_v2_program',{**scope,'program':request}),('submit_v2_program',arguments)):
                started=monotonic();response=await router.call_tool(name,payload)
                timings[name]=round(monotonic()-started,3)
                assert response.is_error and 'PROCESSING_LOCK_BUSY_RETRY' in str(response.content),str(response.content)
                assert timings[name]<5
        job=await call(router,'submit_v2_program',arguments)
        await published(router,scope,job['jobId'])
        duplicate=await call(router,'submit_v2_program',arguments)
        assert duplicate['jobId']==job['jobId']
        current=await call(router,'read_v2_program',{**scope,'program':program('facts.cube.scan',{'members':{'Metric':'A'},'limit':10})})
        assert current['result']['rows'][0]['amount']==point['amount']
    return {'busyCode':'PROCESSING_LOCK_BUSY_RETRY','lockWaitMilliseconds':2000,
        'signedPreviewAndAdmissionBusyTimings':timings,'sameKeyRetryPublishedOnce':True,
        'amountPreserved':point['amount'],'readOnlyLockReleased':True,'jobId':job['jobId']}
