"""Fresh signed clients execute and recover the packaged ordered language."""
import secrets

from tests.numeric_sequence_fixture import fixture_program


async def qualify(issuer, private, workspace_id, *, client, call, token, program, published, expressions=False):
    assertion=token(private,issuer,'epm-disposable-mcp','operator')
    application_id=('signed-expression-' if expressions else 'signed-ordered-')+secrets.token_hex(4)
    async with client(5192,assertion) as lifecycle:
        await call(lifecycle,'execute_v2_workspace_program',{
            'program':program('workspace.application.create',{
                'applicationId':application_id,'name':'Disposable generic ordered planning '+application_id,'kind':'blank'}),
            'idempotency_key':'ordered-application-create-'+application_id})
    scope={'workspace_id':workspace_id,'application_id':application_id}
    request=fixture_program()
    if expressions:
        from tests.numeric_sequence_expression_fixture import fixture_program as expression_program
        request=expression_program()
    for row in request['arguments']['statements']:
        member=row['coordinate']['custom-axis']
        row['coordinate']={'Metric':'A' if member=='member-a' else 'B'}
    async with client(5194,assertion) as router:
        capabilities=await call(router,'read_v2_program',{**scope,'program':program('application.capabilities.read',{})})
        assert capabilities['result']['enabledCapabilities']==[]
        catalog=await call(router,'list_v2_functions',scope)
        assert 'facts.numeric.sequence' in catalog['functions']
        for revision,(function,args) in enumerate((
            ('metadata.dimension.create',{'dimensionId':'Metric','name':'Metric','modelRole':'Custom'}),
            ('metadata.member.create',{'dimensionId':'Metric','memberId':'A','name':'A'}),
            ('metadata.member.create',{'dimensionId':'Metric','memberId':'B','name':'B'}))):
            await call(router,'execute_v2_metadata_program',{**scope,'program':program(function,{
                **args,'expectedMetadataRevision':revision}),'idempotency_key':'ordered-metadata-'+str(revision)})
        preview=await call(router,'preview_v2_program',{**scope,'program':request})
        assert preview['statementCount']==(13 if expressions else 8) and preview['targetCount']==2
        if expressions:
            assert preview['compilerVersion']=='ordered-numeric-expressions-v2'
            assert preview['statementResults'][6]['amount']=='0.00000001'
            assert preview['statementResults'][8]['amount']=='0.00000000'
        else:
            assert preview['statementResults'][6]=={'statementIndex':6,'present':True,'amount':'0.00000000'}
        job=await call(router,'submit_v2_program',{**scope,'program':request,
            'preview_token':preview['previewToken'],'idempotency_key':'ordered-statements'})
        await published(router,scope,job['jobId'])
        duplicate=await call(router,'submit_v2_program',{**scope,'program':request,
            'preview_token':preview['previewToken'],'idempotency_key':'ordered-statements'})
        assert duplicate['jobId']==job['jobId']
        await call(router,'set_v2_application_access',{**scope,'program':program('security.application.access.set',{
            'subjectId':'ordered-reader','action':'grant','role':'Reader'}),'idempotency_key':'ordered-reader-grant-'+application_id})
    result={'applicationId':application_id,'jobId':job['jobId'],'statementCount':13 if expressions else 8,
        'expected':{'A':'0.50000000','B':'-0.16666667'} if expressions else {'A':'105.00000002','B':'-0.00000001'},
        'expressions':expressions,'consolidationDisabled':True,
        'idempotentReplay':True}
    await readback(issuer,private,workspace_id,result,client=client,call=call,token=token,program=program)
    return result


async def readback(issuer,private,workspace_id,result,*,client,call,token,program):
    assertion=token(private,issuer,'epm-disposable-mcp','ordered-reader')
    scope={'workspace_id':workspace_id,'application_id':result['applicationId']}
    async with client(5194,assertion) as reader:
        response=await call(reader,'read_v2_program',{**scope,'program':program('facts.cube.scan',{'members':{},'limit':10})})
        assert {row['members']['Metric']:row['amount'] for row in response['result']['rows']}==result['expected']
        request=fixture_program()
        for row in request['arguments']['statements']:
            row['coordinate']={'Metric':'A' if row['coordinate']['custom-axis']=='member-a' else 'B'}
        denied=await reader.call_tool('preview_v2_program',{**scope,'program':request})
        assert denied.is_error
    result['freshReaderReadbackAndWriteDenial']=True
