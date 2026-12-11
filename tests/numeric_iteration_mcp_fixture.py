"""Signed generic FP&A fixed-point execution and recovered receipt readback."""
import asyncio
from copy import deepcopy
import secrets
from tests.numeric_iteration_fixture import program as iteration_program


async def qualify(issuer,private,workspace,*,compose,client,call,token,program,published):
    operator=token(private,issuer,'epm-disposable-mcp','operator')
    editor=token(private,issuer,'epm-disposable-mcp','iteration-planner')
    app='signed-iteration-'+secrets.token_hex(4)
    async with client(5192,operator) as lifecycle:
        await call(lifecycle,'execute_v2_workspace_program',{'program':program('workspace.application.create',{
            'applicationId':app,'name':'Disposable generic iteration '+app,'kind':'blank'}),
            'idempotency_key':'iteration-create-'+app})
    scope={'workspace_id':workspace,'application_id':app}
    async def grant(admin,role,key):
        return await call(admin,'set_v2_application_access',{**scope,'program':program('security.application.access.set',{
            'subjectId':'iteration-planner','action':'grant','role':role}),'idempotency_key':key+'-'+app})
    async with client(5194,operator) as admin:
        for revision,(fn,args) in enumerate((('metadata.dimension.create',{'dimensionId':'Metric','name':'Metric','modelRole':'Custom'}),
                ('metadata.member.create',{'dimensionId':'Metric','memberId':'A','name':'A'}),
                ('metadata.member.create',{'dimensionId':'Metric','memberId':'B','name':'B'}))):
            await call(admin,'execute_v2_metadata_program',{**scope,'program':program(fn,{**args,'expectedMetadataRevision':revision}),
                'idempotency_key':'iteration-meta-'+str(revision)})
        await grant(admin,'Editor','iteration-editor')
    raw=iteration_program(axis='Metric',member='A')
    async with client(5194,editor) as planner:
        catalog=await call(planner,'list_v2_functions',scope)
        assert 'facts.numeric.iterate' in catalog['functions']
        capabilities=await call(planner,'read_v2_program',{**scope,'program':program('application.capabilities.read',{})})
        assert capabilities['result']['enabledCapabilities']==[]
        bad=iteration_program('1','1',maximum=4,tolerance='0',axis='Metric',member='A')
        nonconvergent=await call(planner,'preview_v2_program',{**scope,'program':bad})
        assert not nonconvergent['admissionAllowed'] and not nonconvergent['converged']
        assert nonconvergent['errorCode']=='NUMERIC_ITERATION_NOT_CONVERGED' and 'previewToken' not in nonconvergent
        preview=await call(planner,'preview_v2_program',{**scope,'program':raw})
        assert preview['converged'] and preview['iterations']==11
        assert preview['finalValues'][0]['amount']=='111.11111111'
        empty=await call(planner,'read_v2_program',{**scope,'program':program('facts.cube.scan',{'members':{},'limit':10})})
        assert empty['result']['rows']==[]
        job=await call(planner,'submit_v2_program',{**scope,'program':raw,'preview_token':preview['previewToken'],
            'idempotency_key':'iteration-first'})
        await published(planner,scope,job['jobId'])
        changed=deepcopy(raw);changed['arguments']['convergence']['tolerance']['decimal']='0'
        assert (await planner.call_tool('submit_v2_program',{**scope,'program':changed,'preview_token':'receipt-only',
            'idempotency_key':'iteration-first'})).is_error
        pending_raw=iteration_program(axis='Metric',member='B')
        pending_preview=await call(planner,'preview_v2_program',{**scope,'program':pending_raw})
    compose('pause','worker')
    try:
        async with client(5194,editor) as planner:
            cancelled=await call(planner,'submit_v2_program',{**scope,'program':pending_raw,'preview_token':pending_preview['previewToken'],
                'idempotency_key':'iteration-cancel'})
            await call(planner,'cancel_v2_job',{**scope,'job_id':cancelled['jobId']})
            fenced=await call(planner,'submit_v2_program',{**scope,'program':pending_raw,'preview_token':pending_preview['previewToken'],
                'idempotency_key':'iteration-revoke'})
        async with client(5194,operator) as admin:
            await grant(admin,'Reader','iteration-downgrade')
        async with client(5194,editor) as planner:
            assert (await planner.call_tool('submit_v2_program',{**scope,'program':raw,'preview_token':'receipt-only',
                'idempotency_key':'iteration-first'})).is_error
            assert (await planner.call_tool('preview_v2_program',{**scope,'program':pending_raw})).is_error
    finally:compose('unpause','worker')
    async with client(5194,editor) as planner:
        for _ in range(100):
            failure=await call(planner,'read_v2_job',{**scope,'job_id':fenced['jobId']})
            if failure['status'] in ('failed','published','needs_inspection'):break
            await asyncio.sleep(.2)
        assert (failure['status'],failure['error_code'])==('failed','APPLICATION_GRANT_REQUIRED'),failure
    async with client(5194,operator) as admin:
        await grant(admin,'Editor','iteration-restored')
    result={'applicationId':app,'jobId':job['jobId'],'cancelledJobId':cancelled['jobId'],'failedJobId':fenced['jobId'],
        'program':raw,'expectedAmount':'111.11111111','iterations':11,'consolidationDisabled':True,
        'previewHasNoEffects':True,'nonconvergenceHasNoAdmissionToken':True,'changedPolicyReplayDenied':True,
        'readerWriteAndReplayDenied':True,'revocationFencesPublication':True,'queuedCancellation':True}
    await readback(issuer,private,workspace,result,client=client,call=call,token=token,program=program)
    return result


async def readback(issuer,private,workspace,result,*,client,call,token,program):
    editor=token(private,issuer,'epm-disposable-mcp','iteration-planner')
    scope={'workspace_id':workspace,'application_id':result['applicationId']}
    async with client(5194,editor) as planner:
        replay=await call(planner,'submit_v2_program',{**scope,'program':result['program'],'preview_token':'receipt-only',
            'idempotency_key':'iteration-first'})
        assert replay['jobId']==result['jobId'] and replay['status']=='published'
        job=await call(planner,'read_v2_job',{**scope,'job_id':result['jobId']})
        convergence=job['result']['convergence']
        assert convergence['converged'] and convergence['iterations']==result['iterations']
        assert convergence['finalValues'][0]['amount']==result['expectedAmount']
        assert job['result']['statementCount']==11 and len(convergence['diagnostics'])==11
        cancelled=await call(planner,'read_v2_job',{**scope,'job_id':result['cancelledJobId']})
        assert cancelled['status']=='cancelled'
        failed=await call(planner,'read_v2_job',{**scope,'job_id':result['failedJobId']})
        assert (failed['status'],failed['error_code'])==('failed','APPLICATION_GRANT_REQUIRED')
        cube=await call(planner,'read_v2_program',{**scope,'program':program('facts.cube.scan',{'members':{},'limit':10})})
        assert [(r['members']['Metric'],r['amount']) for r in cube['result']['rows']]==[('A',result['expectedAmount'])]
