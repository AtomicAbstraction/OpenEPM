"""Real signed-MCP qualification for compiler v31."""
from __future__ import annotations

import asyncio
from itertools import product
import secrets


def _reduce(key,axes):
    return {'languageVersion':2,'function':'facts.expression.calculate',
        'arguments':{'sourceMembers':{},'reduceMemberSets':{'selections':[
            {'dimensionId':axis,'sourceMemberIds':[axis+'1',axis+'2'],
             'targetMemberId':axis+'T'} for axis in axes],
            'measures':['SumAmount','CountPresent']},
            'expression':{'op':'SourceAmount'},'resultKey':key}}


async def qualify(issuer,private,workspace,*,client,call,token,program,
                  published,compose):
    operator=token(private,issuer,'epm-disposable-mcp','operator')
    author=token(private,issuer,'epm-disposable-mcp','v31-author')
    outsider=token(private,issuer,'epm-disposable-mcp','v31-outsider')
    app='signed-v31-reduction-'+secrets.token_hex(4)
    async with client(5192,operator) as lifecycle:
        await call(lifecycle,'execute_v2_workspace_program',{'program':program(
            'workspace.application.create',{'applicationId':app,
             'name':'Signed v31 '+app,'kind':'blank'}),
             'idempotency_key':'v31-create-'+app})
    scope={'workspace_id':workspace,'application_id':app};revision=0
    axes=('AxisA','AxisB','AxisC','AxisD')
    async with client(5194,operator) as admin:
        for dimension,members in [('Point',('G1','G2'))]+[(axis,
                (axis+'1',axis+'2',axis+'T')) for axis in axes]:
            await call(admin,'execute_v2_metadata_program',{**scope,
                'program':program('metadata.dimension.create',{
                    'dimensionId':dimension,'name':dimension,
                    'modelRole':'Custom','expectedMetadataRevision':revision}),
                'idempotency_key':'v31-dimension-'+dimension});revision+=1
            for member in members:
                await call(admin,'execute_v2_metadata_program',{**scope,
                    'program':program('metadata.member.create',{
                        'dimensionId':dimension,'memberId':member,'name':member,
                        'expectedMetadataRevision':revision}),
                    'idempotency_key':'v31-member-'+dimension+'-'+member});revision+=1
        await call(admin,'set_v2_application_access',{**scope,'program':program(
            'security.application.access.set',{'subjectId':'v31-author',
             'action':'grant','role':'Editor'}),'idempotency_key':'v31-grant'})
        mutations=[]
        for point,a,b,c,d in product(('G1','G2'),*(
                (axis+'1',axis+'2') for axis in axes)):
            if (point,a,b,c,d)==('G2','AxisA2','AxisB2','AxisC2','AxisD2'):
                continue
            mutations.append({'coordinate':{'Point':point,'AxisA':a,'AxisB':b,
                'AxisC':c,'AxisD':d},'op':'set','value':{
                'type':'AmountLiteral','decimal':('0' if
                (point,a,b,c,d)==('G1','AxisA1','AxisB1','AxisC1','AxisD1')
                else '1')},'expectedChangeId':''})
        seed=program('facts.numeric.batch',{'mutations':mutations})
        preview=await call(admin,'preview_v2_program',{**scope,'program':seed})
        accepted=await call(admin,'submit_v2_program',{**scope,'program':seed,
            'preview_token':preview['previewToken'],'idempotency_key':'v31-seed'})
        await published(admin,scope,accepted['jobId'])

    async with client(5194,outsider) as denied:
        assert (await denied.call_tool('preview_v2_program',{**scope,
            'program':_reduce('v31.outsider.denied',axes[:3])})).is_error

    async def calculate(connection,key,selected):
        value=_reduce(key,selected)
        preview=await call(connection,'preview_v2_program',{**scope,
            'program':value})
        assert preview['compilerVersion']=='typed-numeric-expression-v31'
        accepted=await call(connection,'submit_v2_program',{**scope,
            'program':value,'preview_token':preview['previewToken'],
            'idempotency_key':key})
        await published(connection,scope,accepted['jobId'])
        replay=await call(connection,'submit_v2_program',{**scope,
            'program':value,'preview_token':preview['previewToken'],
            'idempotency_key':key})
        assert replay['duplicate'] and replay['jobId']==accepted['jobId']
        return accepted

    async with client(5194,author) as writer:
        three=await calculate(writer,'v31.signed.three',axes[:3])
        four=await calculate(writer,'v31.signed.four',axes)
        page=(await call(writer,'read_v2_program',{**scope,'program':program(
            'facts.calculation.scan',{'resultKey':'v31.signed.four',
                                      'limit':1})}))['result']
        rows=list(page['rows'])
        while page.get('nextCursor'):
            page=(await call(writer,'read_v2_program',{**scope,'program':program(
                'facts.calculation.scan',{'cursor':page['nextCursor']})}))['result']
            rows.extend(page['rows'])
        assert {r['members']['Point']:(r['amount'],r['countPresent'])
                for r in rows}=={'G1':('15.00000000',16),
                                 'G2':('15.00000000',15)}

    compose('pause','worker')
    try:
        async with client(5194,author) as writer:
            fenced_program=_reduce('v31.signed.fenced',axes[:3])
            preview=await call(writer,'preview_v2_program',{**scope,
                'program':fenced_program})
            fenced=await call(writer,'submit_v2_program',{**scope,
                'program':fenced_program,'preview_token':preview['previewToken'],
                'idempotency_key':'v31-fenced'})
        async with client(5194,operator) as admin:
            await call(admin,'set_v2_application_access',{**scope,
                'program':program('security.application.access.set',{
                    'subjectId':'v31-author','action':'grant','role':'Reader'}),
                'idempotency_key':'v31-reader'})
    finally:compose('unpause','worker')
    async with client(5194,author) as reader:
        for _ in range(100):
            status=await call(reader,'read_v2_job',{**scope,
                'job_id':fenced['jobId']})
            if status['status'] in ('failed','published'):break
            await asyncio.sleep(.2)
        assert status['status']=='failed',status
        assert (await reader.call_tool('read_v2_program',{**scope,
            'program':program('facts.calculation.scan',{
                'resultKey':'v31.signed.fenced','limit':100})})).is_error

    async with client(5194,operator) as admin:
        await call(admin,'set_v2_application_access',{**scope,
            'program':program('security.application.access.set',{
                'subjectId':'v31-author','action':'grant','role':'Editor'}),
            'idempotency_key':'v31-restore'})
    compose('pause','worker')
    try:
        async with client(5194,author) as writer:
            cancelled_program=_reduce('v31.signed.cancelled',axes[:3])
            preview=await call(writer,'preview_v2_program',{**scope,
                'program':cancelled_program})
            cancelled=await call(writer,'submit_v2_program',{**scope,
                'program':cancelled_program,
                'preview_token':preview['previewToken'],
                'idempotency_key':'v31-cancelled'})
            state=await call(writer,'cancel_v2_job',{**scope,
                'job_id':cancelled['jobId']})
            assert state['status']=='cancelled'
    finally:compose('unpause','worker')
    async with client(5194,author) as writer:
        state=await call(writer,'read_v2_job',{**scope,
            'job_id':cancelled['jobId']})
        assert state['status']=='cancelled',state
        assert (await writer.call_tool('read_v2_program',{**scope,
            'program':program('facts.calculation.scan',{
                'resultKey':'v31.signed.cancelled','limit':100})})).is_error
    return {'applicationId':app,'threeAxisJobId':three['jobId'],
        'fourAxisJobId':four['jobId'],'fourAxisGroups':2,
        'exactSumAndCount':True,'presentZeroCounted':True,
        'missingOmitted':True,'outsiderDenied':True,'replayExact':True,
        'authorizationFenceAtomic':True,'publicCancellationAtomic':True,
        'cancelledJobId':cancelled['jobId']}


async def _scan_all(connection,scope,call,program):
    page=(await call(connection,'read_v2_program',{**scope,'program':program(
        'facts.cube.scan',{'members':{},'limit':500})}))['result']
    rows=list(page['rows'])
    while page.get('nextCursor'):
        page=(await call(connection,'read_v2_program',{**scope,
            'program':program('facts.cube.scan',{
                'cursor':page['nextCursor']})}))['result']
        rows.extend(page['rows'])
    return rows


async def qualify_source_limit(issuer,private,workspace,*,client,call,token,
                               program,published):
    operator=token(private,issuer,'epm-disposable-mcp','operator')
    author=token(private,issuer,'epm-disposable-mcp','v31-limit-author')
    reader=token(private,issuer,'epm-disposable-mcp','v31-limit-reader')
    outsider=token(private,issuer,'epm-disposable-mcp','v31-limit-outsider')
    app='signed-v31-source-limit-'+secrets.token_hex(4)
    async with client(5192,operator) as lifecycle:
        await call(lifecycle,'execute_v2_workspace_program',{'program':program(
            'workspace.application.create',{'applicationId':app,
             'name':'Signed v31 source limit '+app,'kind':'blank'}),
             'idempotency_key':'v31-limit-create-'+app})
    scope={'workspace_id':workspace,'application_id':app};revision=0
    points=[f'Point-{index:02d}' for index in range(23)]
    groups=[f'Group-{index:02d}' for index in range(22)]
    reduce_axes=('AxisA','AxisB','AxisC')
    source_members={axis:axis+'-Source' for axis in reduce_axes}
    target_members={axis:axis+'-Target' for axis in reduce_axes}
    definitions=[('Point',points),('AxisD',groups)]+[(axis,
        (source_members[axis],target_members[axis])) for axis in reduce_axes]
    async with client(5194,operator) as admin:
        for dimension,members in definitions:
            await call(admin,'execute_v2_metadata_program',{**scope,
                'program':program('metadata.dimension.create',{
                    'dimensionId':dimension,'name':dimension,
                    'modelRole':'Custom','expectedMetadataRevision':revision}),
                'idempotency_key':'v31-limit-dimension-'+dimension});revision+=1
            for member in members:
                await call(admin,'execute_v2_metadata_program',{**scope,
                    'program':program('metadata.member.create',{
                        'dimensionId':dimension,'memberId':member,'name':member,
                        'expectedMetadataRevision':revision}),
                    'idempotency_key':'v31-limit-member-'+member});revision+=1
        for subject,role in (('v31-limit-author','Editor'),
                             ('v31-limit-reader','Reader')):
            await call(admin,'set_v2_application_access',{**scope,
                'program':program('security.application.access.set',{
                    'subjectId':subject,'action':'grant','role':role}),
                'idempotency_key':'v31-limit-grant-'+subject})
        coordinates=[{'Point':point,'AxisD':group,**source_members}
            for point,group in product(points,groups)][5:]
        assert len(coordinates)==501
        seed_jobs=[]
        for offset in (0,500):
            batch=program('facts.numeric.batch',{'mutations':[{
                'coordinate':coordinate,'op':'set','expectedChangeId':'',
                'value':{'type':'AmountLiteral','decimal':'1'}}
                for coordinate in coordinates[offset:offset+500]]})
            preview=await call(admin,'preview_v2_program',{**scope,
                'program':batch})
            accepted=await call(admin,'submit_v2_program',{**scope,
                'program':batch,'preview_token':preview['previewToken'],
                'idempotency_key':f'v31-limit-seed-{offset}'})
            await published(admin,scope,accepted['jobId'])
            seed_jobs.append(accepted['jobId'])
    reduction={'languageVersion':2,'function':'facts.expression.calculate',
        'arguments':{'sourceMembers':{},'reduceMemberSets':{'selections':[
            {'dimensionId':axis,'sourceMemberIds':[source_members[axis]],
             'targetMemberId':target_members[axis]} for axis in reduce_axes],
            'measures':['SumAmount','CountPresent']},
            'expression':{'op':'SourceAmount'},
            'resultKey':'v31.signed.source.limit.501'}}
    for denied_token,error_code in ((reader,'APPLICATION_GRANT_REQUIRED'),
                                    (outsider,'APPLICATION_GRANT_REQUIRED')):
        async with client(5194,denied_token) as denied_client:
            denied=await denied_client.call_tool('preview_v2_program',{**scope,
                'program':reduction})
            assert denied.is_error and error_code in str(denied.content),denied
    async with client(5194,reader) as reader_client:
        rows=await _scan_all(reader_client,scope,call,program)
        assert len(rows)==501
        assert all(row['amount']=='1.00000000' for row in rows)
    async with client(5194,author) as writer:
        before=(await call(writer,'read_v2_program',{**scope,
            'program':program('application.capabilities.read',{})}))['result']
        rejected=await writer.call_tool('preview_v2_program',{**scope,
            'program':reduction})
        assert rejected.is_error and (
            'EXPRESSION_MULTI_AXIS_REDUCTION_SOURCE_LIMIT' in
            str(rejected.content)),rejected
        after=(await call(writer,'read_v2_program',{**scope,
            'program':program('application.capabilities.read',{})}))['result']
        revision_fields=('metadataRevision','dataRevision','policyRevision',
                         'schemaEpoch','commitRevision')
        assert all(after[field]==before[field] for field in revision_fields)
        no_result=await writer.call_tool('read_v2_program',{**scope,
            'program':program('facts.calculation.scan',{
                'resultKey':'v31.signed.source.limit.501','limit':100})})
        assert no_result.is_error
    return {'applicationId':app,'presentSourceCount':len(rows),
        'seedJobIds':seed_jobs,'previewRejected':True,'noJobAdmitted':True,
        'noPublication':True,'revisionsUnchanged':True,'readerDenied':True,
        'outsiderDenied':True}


async def source_limit_readback(issuer,private,workspace,evidence,*,client,
                                call,token,program):
    reader=token(private,issuer,'epm-disposable-mcp','v31-limit-reader')
    scope={'workspace_id':workspace,
           'application_id':evidence['applicationId']}
    async with client(5194,reader) as reader_client:
        rows=await _scan_all(reader_client,scope,call,program)
        no_result=await reader_client.call_tool('read_v2_program',{**scope,
            'program':program('facts.calculation.scan',{
                'resultKey':'v31.signed.source.limit.501','limit':100})})
    assert len(rows)==501 and no_result.is_error
    return {'routerRestartReadback':True,'presentSourceCountAfterRestart':501,
            'noPublicationAfterRestart':True}


async def readback(issuer,private,workspace,evidence,*,client,call,token,program):
    operator=token(private,issuer,'epm-disposable-mcp','operator')
    scope={'workspace_id':workspace,'application_id':evidence['applicationId']}
    async with client(5194,operator) as admin:
        result=(await call(admin,'read_v2_program',{**scope,'program':program(
            'facts.calculation.scan',{'resultKey':'v31.signed.four',
                                      'limit':100})}))['result']
    assert {r['members']['Point']:(r['amount'],r['countPresent'])
        for r in result['rows']}=={'G1':('15.00000000',16),
                                  'G2':('15.00000000',15)}
    return {'routerRestartReadback':True,'rows':len(result['rows'])}
