"""Signed full-bound text/JSON publication and exact pinned-history recovery."""
import secrets

_PINS={}
BIG=10**120


def text_values(rows):return {(r['members']['Metric'],r['members']['Bucket']):(r['kind'],r['text']) for r in rows}


def json_values(rows):
    result={}
    for r in rows:
        value=r['value']
        if isinstance(value,dict):
            assert type(value['zero']) is int and type(value['false']) is bool and value['n']==BIG
        result[r['series_key']]=[type(value).__name__,value]
    return result


async def qualify(issuer,private,workspace,*,client,call,token,program,published,compose):
    app='signed-text-json-'+secrets.token_hex(4);scope={'workspace_id':workspace,'application_id':app}
    operator=token(private,issuer,'epm-disposable-mcp','operator');reader_token=token(private,issuer,'epm-disposable-mcp','text-json-view')
    async with client(5192,operator) as lifecycle:
        await call(lifecycle,'execute_v2_workspace_program',{'program':program('workspace.application.create',{
            'applicationId':app,'name':app,'kind':'blank'}),'idempotency_key':'text-json-create-'+app})
    async def execute(session,raw,key):return (await call(session,'execute_v2_generic_fact_program',{**scope,'program':raw,'idempotency_key':key}))['result']
    async def grant(session,action,key):
        await call(session,'set_v2_application_access',{**scope,'program':program('security.application.access.set',{
            'subjectId':'text-json-view','action':action,'role':'Reader' if action=='grant' else None}),'idempotency_key':key+'-'+app})
    points=[{'Metric':'M'+str(m),'Bucket':'B'+str(b)} for m in range(25) for b in range(20)]
    long='字'*32767+'\n';old_text={(p['Metric'],p['Bucket']):('text',long if n==0 else '') for n,p in enumerate(points)}
    initial_json={'n':BIG,'zero':0,'false':False,'empty':'','list':[None,[],{}]}
    old_json={f'R{n:03}':['dict',initial_json] for n in range(100)}
    async with client(5194,operator) as admin:
        rev=0
        for axis,count in (('Metric',25),('Bucket',20)):
            await call(admin,'execute_v2_metadata_program',{**scope,'program':program('metadata.dimension.create',{
                'dimensionId':axis,'name':axis,'modelRole':'Custom','expectedMetadataRevision':rev}),'idempotency_key':'text-json-meta-'+str(rev)});rev+=1
            for n in range(count):
                member=('M' if axis=='Metric' else 'B')+str(n)
                await call(admin,'execute_v2_metadata_program',{**scope,'program':program('metadata.member.create',{
                    'dimensionId':axis,'memberId':member,'name':member,'expectedMetadataRevision':rev}),'idempotency_key':'text-json-meta-'+str(rev)});rev+=1
        table=(await execute(admin,program('facts.generic.table.create',{'name':'Opaque planning data','shortDescription':'',
            'semanticDefinition':'Exact nonfinancial JSON','expectedMetadataRevision':rev}),'text-json-table'))['tableId']
        first_json=program('facts.generic.value.bulk',{'tableId':table,'expectedDataRevision':0,
            'changes':[{'action':'Set','seriesKey':k,'value':initial_json,'expectedChangeId':''} for k in old_json]})
        json_receipt=await execute(admin,first_json,'text-json-first')
        ids={r['seriesKey']:r['changeId'] for r in json_receipt['changes']}
        first_text=program('facts.text.batch',{'mutations':[{'coordinate':p,'op':'set','expectedChangeId':'',
            'value':{'type':'TextLiteral','text':long if n==0 else ''}} for n,p in enumerate(points)]})
        first_preview=await call(admin,'preview_v2_program',{**scope,'program':first_text})
        first=await call(admin,'submit_v2_program',{**scope,'program':first_text,'preview_token':first_preview['previewToken'],'idempotency_key':'text-first'})
        await published(admin,scope,first['jobId']);await grant(admin,'grant','text-json-reader')
        caps=(await call(admin,'read_v2_program',{**scope,'program':program('application.capabilities.read',{})}))['result'];assert caps['enabledCapabilities']==[]
    def jscan(cursor=None,limit=50):return program('facts.generic.value.snapshot.scan',{'tableId':table,'cursor':cursor,'limit':limit})
    async with client(5194,reader_token) as reader:
        tfirst=(await call(reader,'read_v2_program',{**scope,'program':program('facts.cube.scan',{'members':{},'limit':250,'includeMissing':True})}))['result']
        tsecond=(await call(reader,'read_v2_program',{**scope,'program':program('facts.cube.scan',{'cursor':tfirst['nextCursor'],'limit':250})}))['result']
        old_rows=tfirst['rows']+tsecond['rows'];assert len(old_rows)==500 and text_values(old_rows)==old_text
        jfirst=(await call(reader,'read_v2_program',{**scope,'program':jscan()}))['result']
        jsecond=(await call(reader,'read_v2_program',{**scope,'program':jscan(jfirst['nextCursor'])}))['result']
        assert len(jfirst['rows']+jsecond['rows'])==100 and json_values(jfirst['rows']+jsecond['rows'])==old_json
    text_ids={(r['members']['Metric'],r['members']['Bucket']):r['textChangeId'] for r in old_rows}
    text_changes=[];current_text={}
    for n,p in enumerate(points):
        row={'coordinate':p,'op':'set' if n in (1,2) else 'clear','expectedChangeId':text_ids[(p['Metric'],p['Bucket'])]}
        if n in (1,2):row['value']={'type':'TextLiteral','text':'changed字\n' if n==1 else ''}
        text_changes.append(row);current_text[(p['Metric'],p['Bucket'])]=('text','changed字\n' if n==1 else '') if n in (1,2) else ('missing',None)
    current_json={f'R{n:03}':['bool',False] if n%2 else ['int',0] for n in range(50,100)}
    current_json['R000']=['dict',initial_json]
    async with client(5194,operator) as admin:
        raw=program('facts.text.batch',{'mutations':text_changes});preview=await call(admin,'preview_v2_program',{**scope,'program':raw})
        second=await call(admin,'submit_v2_program',{**scope,'program':raw,'preview_token':preview['previewToken'],'idempotency_key':'text-second'})
        await published(admin,scope,second['jobId'])
        changes=[{'action':'Delete','seriesKey':f'R{n:03}','expectedChangeId':ids[f'R{n:03}']} if n<50 else
            {'action':'Set','seriesKey':f'R{n:03}','value':False if n%2 else 0,'expectedChangeId':ids[f'R{n:03}']} for n in range(100)]
        mixed=await execute(admin,program('facts.generic.value.bulk',{'tableId':table,'expectedDataRevision':3,'changes':changes}),'text-json-mixed')
        assert mixed['dataRevision']==4 and all(r['deleted'] and r['changeId']=='' for r in mixed['changes'][:50])
        await execute(admin,program('facts.generic.value.set',{'tableId':table,'seriesKey':'R000','expectedDataRevision':4,
            'expectedChangeId':'','value':initial_json}),'text-json-recreate')
        await grant(admin,'revoke','text-json-reader-revoke')
    async with client(5194,reader_token) as reader:
        for raw in (program('facts.cube.scan',{'cursor':tfirst['nextCursor'],'limit':250}),jscan(jfirst['nextCursor'])):
            denied=await reader.call_tool('read_v2_program',{**scope,'program':raw});assert denied.is_error and 'APPLICATION_GRANT_REQUIRED' in str(denied.content)
    async with client(5194,operator) as admin:await grant(admin,'grant','text-json-reader-restore')
    # Only technical readback here; all business mutations above use signed MCP.
    code="""import os,sys,psycopg
from epm_core.persistence_contract import ApplicationScope
from epm_core.postgres_numeric_store import PostgresNumericFactStore
with psycopg.connect(os.environ['EPM_PG_RUNTIME_DSN']) as db:
 PostgresNumericFactStore._set_scope(db,ApplicationScope(sys.argv[1],sys.argv[2]))
 rows=db.execute("SELECT compiler_version,normalized_program->>'version' FROM epm.job WHERE workspace_id=%s AND application_id=%s AND job_id=ANY(%s)",(sys.argv[1],sys.argv[2],sys.argv[3:])).fetchall()
 assert len(rows)==2 and all(r==('text-fixed-v1','1') for r in rows),rows
"""
    compose('exec','-T','router','python','-c',code,workspace,app,first['jobId'],second['jobId'])
    _PINS[app]={'textCursor':tfirst['nextCursor'],'textFirst':tfirst['rows'],'textSnapshot':tfirst['snapshotRevision'],
        'jsonCursor':jfirst['nextCursor'],'jsonFirst':jfirst['rows'],'jsonSnapshot':jfirst['snapshotRevision'],
        'oldText':old_text,'currentText':current_text,'oldJson':old_json,'currentJson':current_json,
        'firstText':first_text,'firstTextPreview':first_preview['previewToken'],'firstJson':first_json,'jsonReceipt':json_receipt}
    result={'applicationId':app,'tableId':table,'firstJobId':first['jobId'],'secondJobId':second['jobId'],
        'textBatchSize':500,'jsonBatchSize':100,'compilerVersion':'text-fixed-v1','consolidationDisabled':True,
        'maximum32768CharacterTextAndEmptyMissing':True,'exact121DigitJsonBeforeAndCurrent':True,
        'mixedDeleteSetRecreateAndInputOrdering':True,'currentReaderRevocationForBothCursors':True,'capabilitiesOnlyInMemory':True}
    await readback(issuer,private,workspace,result,client=client,call=call,token=token,program=program)
    return result


async def readback(issuer,private,workspace,result,*,client,call,token,program):
    scope={'workspace_id':workspace,'application_id':result['applicationId']};pins=_PINS[result['applicationId']]
    def jscan(cursor=None,limit=50):return program('facts.generic.value.snapshot.scan',{'tableId':result['tableId'],'cursor':cursor,'limit':limit})
    async with client(5194,token(private,issuer,'epm-disposable-mcp','text-json-view')) as reader:
        now=(await call(reader,'read_v2_program',{**scope,'program':program('facts.cube.scan',{'members':{},'limit':500,'includeMissing':True})}))['result']
        assert len(now['rows'])==500 and text_values(now['rows'])==pins['currentText']
        old=(await call(reader,'read_v2_program',{**scope,'program':program('facts.cube.scan',{'cursor':pins['textCursor'],'limit':250})}))['result']
        assert old['snapshotRevision']==pins['textSnapshot'] and text_values(pins['textFirst']+old['rows'])==pins['oldText']
        current=(await call(reader,'read_v2_program',{**scope,'program':jscan(limit=200)}))['result'];assert len(current['rows'])==51 and json_values(current['rows'])==pins['currentJson']
        old=(await call(reader,'read_v2_program',{**scope,'program':jscan(pins['jsonCursor'])}))['result']
        assert old['snapshotRevision']==pins['jsonSnapshot'] and json_values(pins['jsonFirst']+old['rows'])==pins['oldJson']
        denied=await reader.call_tool('submit_v2_program',{**scope,'program':pins['firstText'],'preview_token':pins['firstTextPreview'],'idempotency_key':'text-first'})
        assert denied.is_error and 'APPLICATION_GRANT_REQUIRED' in str(denied.content)
        denied=await reader.call_tool('execute_v2_generic_fact_program',{**scope,'program':pins['firstJson'],'idempotency_key':'text-json-first'})
        assert denied.is_error and 'APPLICATION_GRANT_REQUIRED' in str(denied.content)
    async with client(5194,token(private,issuer,'epm-disposable-mcp','operator')) as admin:
        replay=await call(admin,'submit_v2_program',{**scope,'program':pins['firstText'],'preview_token':pins['firstTextPreview'],'idempotency_key':'text-first'})
        assert replay['jobId']==result['firstJobId'] and replay['status']=='published'
        replay=(await call(admin,'execute_v2_generic_fact_program',{**scope,'program':pins['firstJson'],'idempotency_key':'text-json-first'}))['result'];assert replay==pins['jsonReceipt']
