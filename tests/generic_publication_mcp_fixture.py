"""Actual signed JSON publication and pinned history after restart/recovery."""
import secrets

_PINS={}


def typed_values(rows):
    return {r['series_key']:[type(r['value']).__name__,r['value']] for r in rows}


async def qualify(issuer,private,workspace,*,client,call,token,program):
    operator=token(private,issuer,'epm-disposable-mcp','operator')
    reader_token=token(private,issuer,'epm-disposable-mcp','generic-view')
    app='signed-generic-'+secrets.token_hex(4);other='signed-generic-other-'+secrets.token_hex(4)
    scope={'workspace_id':workspace,'application_id':app};foreign={**scope,'application_id':other}
    async with client(5192,operator) as lifecycle:
        for target in (app,other):
            await call(lifecycle,'execute_v2_workspace_program',{'program':program('workspace.application.create',{
                'applicationId':target,'name':'Disposable generic '+target,'kind':'blank'}),
                'idempotency_key':'generic-create-'+target})
    async def execute(session,target,raw,key):
        return (await call(session,'execute_v2_generic_fact_program',{**target,'program':raw,'idempotency_key':key}))['result']
    async def grant(session,action):
        await call(session,'set_v2_application_access',{**scope,'program':program('security.application.access.set',{
            'subjectId':'generic-view','action':action,'role':'Reader' if action=='grant' else None}),
            'idempotency_key':'generic-reader-'+action+'-'+app})
    async with client(5194,operator) as admin:
        for target in (scope,foreign):
            caps=(await call(admin,'read_v2_program',{**target,'program':program('application.capabilities.read',{})}))['result']
            assert caps['enabledCapabilities']==[]
        table=(await execute(admin,scope,program('facts.generic.table.create',{
            'name':'Planning annotations','shortDescription':'Synthetic generic qualification',
            'semanticDefinition':'Application-owned nonfinancial JSON','expectedMetadataRevision':0}),'generic-table'))['tableId']
        other_table=(await execute(admin,foreign,program('facts.generic.table.create',{
            'name':'Unlike opaque data','shortDescription':'Independent application',
            'semanticDefinition':'Different shape and keys','expectedMetadataRevision':0}),'generic-other-table'))['tableId']
        other_program=program('facts.generic.value.set',{'tableId':other_table,'seriesKey':'unlike/key',
            'value':{'nested':{'active':True},'list':[1,'two']},'expectedChangeId':'','expectedDataRevision':0})
        await execute(admin,foreign,other_program,'generic-other-value')
        initial={'a':0,'b':False,'c':'','d':{'original':[1]}}
        first_program=program('facts.generic.value.bulk',{'tableId':table,'expectedDataRevision':0,
            'changes':[{'action':'Set','seriesKey':k,'value':v,'expectedChangeId':''} for k,v in initial.items()]})
        first=await execute(admin,scope,first_program,'generic-initial-values')
        changes={r['seriesKey']:r['changeId'] for r in first['changes']}
        await grant(admin,'grant')
    def scan(cursor=None,limit=2):return program('facts.generic.value.snapshot.scan',{'tableId':table,'cursor':cursor,'limit':limit})
    async with client(5194,reader_token) as reader:
        first_page=(await call(reader,'read_v2_program',{**scope,'program':scan()}))['result']
        assert first_page['hasMore'] and typed_values(first_page['rows'])=={'a':['int',0],'b':['bool',False]}
        original_cursor=first_page['nextCursor']
    async with client(5194,operator) as admin:
        changed=await execute(admin,scope,program('facts.generic.value.bulk',{'tableId':table,'expectedDataRevision':1,'changes':[
            {'action':'Set','seriesKey':'c','value':{'new':True},'expectedChangeId':changes['c']},
            {'action':'Delete','seriesKey':'d','expectedChangeId':changes['d']},
            {'action':'Set','seriesKey':'e','value':[],'expectedChangeId':''}]}),'generic-change-and-delete')
        assert changed['dataRevision']==2
        recreated=await execute(admin,scope,program('facts.generic.value.set',{'tableId':table,'seriesKey':'d',
            'value':False,'expectedChangeId':'','expectedDataRevision':2}),'generic-recreate')
        assert recreated['dataRevision']==3
        assert await execute(admin,scope,first_program,'generic-initial-values')==first
        stale=await admin.call_tool('execute_v2_generic_fact_program',{**scope,'program':program('facts.generic.value.set',{
            'tableId':table,'seriesKey':'c','value':'stale','expectedChangeId':changes['c'],'expectedDataRevision':3}),
            'idempotency_key':'generic-stale-cas'})
        assert stale.is_error and 'STALE_CELL_CHANGE_ID' in str(stale.content)
        denied=await admin.call_tool('read_v2_program',{**foreign,'program':program('facts.generic.value.read',{'tableId':table,'seriesKey':'a'})})
        assert denied.is_error and 'FACT_TABLE_UNAVAILABLE' in str(denied.content)
        await grant(admin,'revoke')
    async with client(5194,reader_token) as reader:
        denied=await reader.call_tool('read_v2_program',{**scope,'program':scan(original_cursor)})
        assert denied.is_error and 'APPLICATION_GRANT_REQUIRED' in str(denied.content)
    async with client(5194,operator) as admin:
        # A distinct request key is required for restoration after the revoke.
        await call(admin,'set_v2_application_access',{**scope,'program':program('security.application.access.set',{
            'subjectId':'generic-view','action':'grant','role':'Reader'}),'idempotency_key':'generic-reader-restore-'+app})
    _PINS[app]={'cursor':original_cursor,'firstRows':first_page['rows'],'firstProgram':first_program,'firstReceipt':first}
    result={'applicationId':app,'otherApplicationId':other,'tableId':table,'otherTableId':other_table,
        'snapshotRevision':first_page['snapshotRevision'],'consolidationDisabled':True,'cursorCapabilitiesOnlyInMemory':True,
        'currentValues':{'a':['int',0],'b':['bool',False],'c':['dict',{'new':True}],'d':['bool',False],'e':['list',[]]},
        'originalValues':{k:[type(v).__name__,v] for k,v in initial.items()},
        'deleteRecreateAndBulkOneRevision':True,'staleCASAndForeignTableRejected':True,'readerRevocationRechecked':True,
        'exactReceiptReplayAfterLaterWrites':True,'otherValue':{'nested':{'active':True},'list':[1,'two']}}
    await readback(issuer,private,workspace,result,client=client,call=call,token=token,program=program)
    return result


async def readback(issuer,private,workspace,result,*,client,call,token,program):
    scope={'workspace_id':workspace,'application_id':result['applicationId']};foreign={**scope,'application_id':result['otherApplicationId']}
    pins=_PINS[result['applicationId']]
    async with client(5194,token(private,issuer,'epm-disposable-mcp','generic-view')) as reader:
        current=(await call(reader,'read_v2_program',{**scope,'program':program('facts.generic.value.snapshot.scan',{
            'tableId':result['tableId'],'cursor':None,'limit':200})}))['result']
        assert typed_values(current['rows'])==result['currentValues']
        rows=list(pins['firstRows']);cursor=pins['cursor']
        while cursor:
            page=(await call(reader,'read_v2_program',{**scope,'program':program('facts.generic.value.snapshot.scan',{
                'tableId':result['tableId'],'cursor':cursor,'limit':2})}))['result']
            assert page['snapshotRevision']==result['snapshotRevision']
            rows+=page['rows'];cursor=page['nextCursor']
        assert len(rows)==4 and typed_values(rows)==result['originalValues']
        denied=await reader.call_tool('execute_v2_generic_fact_program',{**scope,'program':pins['firstProgram'],
            'idempotency_key':'reader-must-not-replay-admin-write'})
        assert denied.is_error and 'APPLICATION_GRANT_REQUIRED' in str(denied.content)
    async with client(5194,token(private,issuer,'epm-disposable-mcp','operator')) as admin:
        replay=(await call(admin,'execute_v2_generic_fact_program',{**scope,'program':pins['firstProgram'],
            'idempotency_key':'generic-initial-values'}))['result']
        assert replay==pins['firstReceipt']
        other=(await call(admin,'read_v2_program',{**foreign,'program':program('facts.generic.value.read',{
            'tableId':result['otherTableId'],'seriesKey':'unlike/key'})}))['result']
        assert other['value']==result['otherValue']
