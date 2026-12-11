"""Signed full-bound ordinary batch, exact effects and original snapshot recovery."""
import secrets

_PINS={}
MAX='99999999999999999999.99999999'


def values(rows):
    return {(r['members']['Metric'],r['members']['Bucket']):(r['kind'],r['amount']) for r in rows}


async def qualify(issuer,private,workspace,*,client,call,token,program,published,compose):
    app='signed-numeric-bulk-'+secrets.token_hex(4);scope={'workspace_id':workspace,'application_id':app}
    operator=token(private,issuer,'epm-disposable-mcp','operator')
    async with client(5192,operator) as lifecycle:
        await call(lifecycle,'execute_v2_workspace_program',{'program':program('workspace.application.create',{
            'applicationId':app,'name':app,'kind':'blank'}),'idempotency_key':'numeric-bulk-create-'+app})
    points=[{'Metric':'M'+str(m),'Bucket':'B'+str(b)} for m in range(25) for b in range(20)]
    original={};current={};initial=[]
    for n,p in enumerate(points):
        amount=MAX if n==0 else '-'+MAX if n==1 else '0' if n==2 else '100' if n==3 else '7'
        original[(p['Metric'],p['Bucket'])]=('numeric',amount if n<2 else amount+'.00000000')
        initial.append({'coordinate':p,'op':'set','expectedChangeId':'','value':{'type':'AmountLiteral','decimal':amount}})
    async with client(5194,operator) as admin:
        rev=0
        for axis,count in (('Metric',25),('Bucket',20)):
            await call(admin,'execute_v2_metadata_program',{**scope,'program':program('metadata.dimension.create',{
                'dimensionId':axis,'name':axis,'modelRole':'Custom','expectedMetadataRevision':rev}),'idempotency_key':'bulk-meta-'+str(rev)})
            rev+=1
            for n in range(count):
                member=('M' if axis=='Metric' else 'B')+str(n)
                await call(admin,'execute_v2_metadata_program',{**scope,'program':program('metadata.member.create',{
                    'dimensionId':axis,'memberId':member,'name':member,'expectedMetadataRevision':rev}),'idempotency_key':'bulk-meta-'+str(rev)})
                rev+=1
        caps=(await call(admin,'read_v2_program',{**scope,'program':program('application.capabilities.read',{})}))['result']
        assert caps['enabledCapabilities']==[]
        first_program=program('facts.numeric.batch',{'mutations':initial})
        first_preview=await call(admin,'preview_v2_program',{**scope,'program':first_program})
        first=await call(admin,'submit_v2_program',{**scope,'program':first_program,'preview_token':first_preview['previewToken'],'idempotency_key':'bulk-first'})
        await published(admin,scope,first['jobId'])
        await call(admin,'set_v2_application_access',{**scope,'program':program('security.application.access.set',{
            'subjectId':'numeric-bulk-view','action':'grant','role':'Reader'}),'idempotency_key':'bulk-reader-'+app})
    async with client(5194,token(private,issuer,'epm-disposable-mcp','numeric-bulk-view')) as reader:
        first_page=(await call(reader,'read_v2_program',{**scope,'program':program('facts.cube.scan',{'members':{},'limit':250,'includeMissing':True})}))['result']
        assert len(first_page['rows'])==250 and first_page['nextCursor']
        second=(await call(reader,'read_v2_program',{**scope,'program':program('facts.cube.scan',{'cursor':first_page['nextCursor'],'limit':250})}))['result']
        old_rows=first_page['rows']+second['rows'];assert len(old_rows)==500 and values(old_rows)==original,(len(old_rows),[(k,values(old_rows).get(k),v) for k,v in original.items() if values(old_rows).get(k)!=v][:5])
    ids={(r['members']['Metric'],r['members']['Bucket']):r['numericChangeId'] for r in old_rows}
    changes=[]
    for n,p in enumerate(points):
        op='set' if n in (0,1,4) else 'clear' if n==2 else 'add'
        amount='-'+MAX if n==0 else MAX if n==1 else '-100' if n==3 else '7' if n==4 else '1'
        row={'coordinate':p,'op':op,'expectedChangeId':ids[(p['Metric'],p['Bucket'])]}
        if op!='clear':row['value']={'type':'AmountLiteral','decimal':amount}
        changes.append(row)
        current[(p['Metric'],p['Bucket'])]=('missing',None) if n==2 else ('numeric','-'+MAX if n==0 else MAX if n==1 else '0.00000000' if n==3 else '7.00000000' if n==4 else '8.00000000')
    async with client(5194,operator) as admin:
        raw=program('facts.numeric.batch',{'mutations':changes});preview=await call(admin,'preview_v2_program',{**scope,'program':raw})
        job=await call(admin,'submit_v2_program',{**scope,'program':raw,'preview_token':preview['previewToken'],'idempotency_key':'bulk-second'})
        await published(admin,scope,job['jobId'])
        for jobid in (first['jobId'],job['jobId']):
            state=await call(admin,'read_v2_job',{**scope,'job_id':jobid})
            assert state['status']=='published' and state['result']['changedCount']==500
    # Read-only technical assertion in this disposable stack; business writes
    # above exclusively use signed MCP programs and fixed application code.
    code="""import os,sys,json,psycopg
from epm_core.persistence_contract import ApplicationScope
from epm_core.postgres_numeric_store import PostgresNumericFactStore
with psycopg.connect(os.environ['EPM_PG_RUNTIME_DSN']) as db:
 PostgresNumericFactStore._set_scope(db,ApplicationScope(sys.argv[1],sys.argv[2]))
 rows=db.execute("SELECT compiler_version,normalized_program->>'version' FROM epm.job WHERE workspace_id=%s AND application_id=%s AND job_id=ANY(%s)",(sys.argv[1],sys.argv[2],sys.argv[3:])).fetchall()
 assert len(rows)==2 and all(r==('numeric-fixed-v1','1') for r in rows),rows
 print('numeric-fixed-v1/version1 verified for both durable jobs')
"""
    compose('exec','-T','router','python','-c',code,workspace,app,first['jobId'],job['jobId'])
    _PINS[app]={'program':first_program,'previewToken':first_preview['previewToken'],'cursor':first_page['nextCursor'],
        'firstRows':first_page['rows'],'original':original,'current':current,'snapshot':first_page['snapshotRevision']}
    result={'applicationId':app,'firstJobId':first['jobId'],'secondJobId':job['jobId'],'batchSize':500,
        'compilerVersion':'numeric-fixed-v1','consolidationDisabled':True,'originalSnapshotRevision':first_page['snapshotRevision'],
        'originalAndCurrentRowsVerified':500,'exactExtremeSetAddClearZeroAndNoop':True,'cursorAndPreviewCapabilitiesOnlyInMemory':True}
    await readback(issuer,private,workspace,result,client=client,call=call,token=token,program=program)
    return result


async def readback(issuer,private,workspace,result,*,client,call,token,program):
    scope={'workspace_id':workspace,'application_id':result['applicationId']};pins=_PINS[result['applicationId']]
    async with client(5194,token(private,issuer,'epm-disposable-mcp','numeric-bulk-view')) as reader:
        now=(await call(reader,'read_v2_program',{**scope,'program':program('facts.cube.scan',{'members':{},'limit':500,'includeMissing':True})}))['result']
        assert len(now['rows'])==500 and values(now['rows'])==pins['current']
        old=(await call(reader,'read_v2_program',{**scope,'program':program('facts.cube.scan',{'cursor':pins['cursor'],'limit':250})}))['result']
        assert old['snapshotRevision']==pins['snapshot'] and values(pins['firstRows']+old['rows'])==pins['original']
        denied=await reader.call_tool('submit_v2_program',{**scope,'program':pins['program'],'preview_token':pins['previewToken'],'idempotency_key':'bulk-first'})
        assert denied.is_error and 'APPLICATION_GRANT_REQUIRED' in str(denied.content)
    async with client(5194,token(private,issuer,'epm-disposable-mcp','operator')) as admin:
        replay=await call(admin,'submit_v2_program',{**scope,'program':pins['program'],'preview_token':pins['previewToken'],'idempotency_key':'bulk-first'})
        assert replay['jobId']==result['firstJobId'] and replay['status']=='published'
