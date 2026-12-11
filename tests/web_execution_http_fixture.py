"""Real signed browser API/control faults in a disposable packaged deployment."""
import asyncio
from time import monotonic
import httpx
from tests.mcp_execution_mcp_fixture import control

async def qualify(issuer,private,workspace,application,*,compose,token,program):
    if not workspace.startswith('signed-w-') or not application.startswith('signed-'):
        raise ValueError('Disposable signed application required')
    base='http://127.0.0.1:5195'
    headers={'Authorization':'Bearer '+token(private,issuer,'epm-disposable-web','operator')}
    container=compose('ps','-q','web')
    module='platform_postgres_web_http'
    read={'workspaceId':workspace,'applicationId':application,
        'program':program('application.capabilities.read',{})}
    async with httpx.AsyncClient(timeout=40,headers=headers) as http:
        for _ in range(8):
            response=await http.get(base+'/api/applications')
            assert response.status_code==200,response.text
        response=await http.post(base+'/api/read',json=read)
        assert response.status_code==200,response.text
        assert response.json()['result']['enabledCapabilities']==[]
        # Cancellation from another origin is denied before any business dispatch.
        rejected=await http.post(base+'/api/cancel',json={
            'workspaceId':workspace,'applicationId':application,'jobId':'not-admitted'},
            headers={'Origin':'https://other.invalid'})
        assert rejected.status_code==403
        stopped=control(container,module=module)
        assert len(stopped)==8,stopped
        try:
            before=monotonic()
            pending=asyncio.create_task(http.get(base+'/api/applications'))
            await asyncio.sleep(.3)
            static=await http.get(base+'/')
            static_elapsed=monotonic()-before
            assert static.status_code==200
            assert static_elapsed<5,static_elapsed
            response=await pending
            business_elapsed=monotonic()-before
            assert response.status_code==503,response.text
            assert response.json()['error']=='WEB_OPERATION_OUTCOME_UNKNOWN'
            assert response.headers['cache-control']=='no-store'
            assert 29<=business_elapsed<35,business_elapsed
        finally:
            resumed=control(container,resume=stopped,module=module)
        assert len(set(stopped)-set(resumed))==1
        assert (await http.post(base+'/api/read',json=read)).status_code==200
        stopped=control(container,module=module,plane='control')
        assert len(stopped)==2,stopped
        try:
            before=monotonic()
            response=await http.get(base+'/api/applications')
            auth_elapsed=monotonic()-before
            assert response.status_code==503,response.text
            assert response.json()['error']=='HTTP_AUTHENTICATION_UNAVAILABLE_RETRY'
            assert response.headers['retry-after']=='1'
            assert 4.5<=auth_elapsed<9,auth_elapsed
        finally:
            resumed=control(container,resume=stopped,module=module,plane='control')
        assert len(set(stopped)-set(resumed))==1
        assert (await http.get(base+'/api/applications')).status_code==200
    return {'readDefaultPlanningCapabilities':True,'crossOriginCancelRejected':True,
        'businessDeadlineSeconds':round(business_elapsed,3),
        'staticWhileBusinessStoppedSeconds':round(static_elapsed,3),
        'authenticationDeadlineSeconds':round(auth_elapsed,3),
        'businessAndControlProcessesReaped':True,'readAfterExecutorReplacement':True,
        'alreadyCommittedCancellationDeadlineQualified':False}
