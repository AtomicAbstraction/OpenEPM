"""Signed selector pages, metadata/data races and restored in-memory cursors."""
from copy import deepcopy
import secrets
from jsonschema import Draft202012Validator

_PINS={}


def request(program,axis='Metric',*,limit=100,scenario=True):
    selectors={axis:{'kind':'Leaves' if scenario else 'Descendants','rootMemberId':'Root',
        'includeSelf':not scenario}}
    if scenario:selectors['Scenario']={'kind':'Members','memberIds':['Plan']}
    return program('facts.cube.select',{'grain':{'mode':'full_coordinate','dimensions':[axis,'Scenario'] if scenario else [axis]},
        'selectors':selectors,'includeMissing':True,'limit':limit})


def values(rows,axis):
    return {r['members'][axis]:[r['kind'],r['amount'],r['text']] for r in rows}


async def qualify(issuer,private,workspace,*,client,call,token,program,published):
    operator=token(private,issuer,'epm-disposable-mcp','operator')
    reader_token=token(private,issuer,'epm-disposable-mcp','selection-view')
    app='signed-select-'+secrets.token_hex(4);other='signed-select-other-'+secrets.token_hex(4)
    scopes=[{'workspace_id':workspace,'application_id':a} for a in (app,other)]
    async with client(5192,operator) as lifecycle:
        for target in (app,other):
            await call(lifecycle,'execute_v2_workspace_program',{'program':program('workspace.application.create',{
                'applicationId':target,'name':'Disposable selected cube '+target,'kind':'blank'}),
                'idempotency_key':'select-create-'+target})
    async def write_data(session,scope,rows,key,fn='facts.numeric.batch'):
        raw=program(fn,{'mutations':rows});preview=await call(session,'preview_v2_program',{**scope,'program':raw})
        job=await call(session,'submit_v2_program',{**scope,'program':raw,'preview_token':preview['previewToken'],'idempotency_key':key})
        await published(session,scope,job['jobId'])
    async def query(session,scope,raw):
        catalog=await call(session,'list_v2_functions',scope)
        contract=catalog['functions']['facts.cube.select']['programContract']
        Draft202012Validator(contract['programSchema']).validate(raw)
        result=(await call(session,'read_v2_program',{**scope,'program':raw}))['result']
        Draft202012Validator(contract['resultSchema']).validate(result)
        assert result['aggregation']=='none'
        return result
    async def grant(session,action,key):
        return await call(session,'set_v2_application_access',{**scopes[0],'program':program('security.application.access.set',{
            'subjectId':'selection-view','action':action,'role':'Reader' if action=='grant' else None}),
            'idempotency_key':key+'-'+app})
    async with client(5194,operator) as admin:
        for scope in scopes:
            capabilities=await call(admin,'read_v2_program',{**scope,'program':program('application.capabilities.read',{})})
            assert capabilities['result']['enabledCapabilities']==[]
        definitions=[('metadata.dimension.create',{'dimensionId':'Metric','name':'Metric','modelRole':'Custom'})]
        definitions += [('metadata.member.create',{'dimensionId':'Metric','memberId':m,'name':m}) for m in ('Root','Branch1','Branch2','A','B','Clear')]
        definitions += [('metadata.dimension.create',{'dimensionId':'Scenario','name':'Scenario','modelRole':'Custom'})]
        definitions += [('metadata.member.create',{'dimensionId':'Scenario','memberId':m,'name':m}) for m in ('Plan','Actual')]
        definitions += [('metadata.dimension.create',{'dimensionId':'Currency','name':'Currency','modelRole':'Currency'}),
                        ('metadata.member.create',{'dimensionId':'Currency','memberId':'CU','name':'CU'})]
        definitions += [('metadata.relationship.create',{'dimensionId':'Metric','relationshipId':'select-edge-'+str(n),'parentMemberId':p,'childMemberId':c})
            for n,(p,c) in enumerate((('Root','Branch1'),('Root','Branch2'),('Branch1','A'),('Branch2','A'),('Root','B'),('Branch2','Clear')))]
        for revision,(fn,args) in enumerate(definitions):
            await call(admin,'execute_v2_metadata_program',{**scopes[0],'program':program(fn,{**args,'expectedMetadataRevision':revision}),
                'idempotency_key':'select-meta-'+str(revision)})
        metadata_revision=len(definitions)
        async def build(key):
            return await call(admin,'execute_v2_metadata_program',{**scopes[0],'program':program('metadata.hierarchy.build',{
                'dimensionId':'Metric','expectedMetadataRevision':metadata_revision}),'idempotency_key':key})
        first_hierarchy=(await build('select-hierarchy-one'))['result']
        await write_data(admin,scopes[0],[{'coordinate':{'Metric':m,'Scenario':s},'op':'set','expectedChangeId':'',
            'value':{'type':'AmountLiteral','decimal':v}} for m,s,v in (('A','Plan','0'),('Clear','Plan','3'),('A','Actual','7'),('B','Actual','8'))],'select-inputs')
        await write_data(admin,scopes[0],[{'coordinate':{'Metric':'B','Scenario':'Plan'},'op':'set','expectedChangeId':'',
            'value':{'type':'TextLiteral','text':''}}],'select-empty-text','facts.text.batch')
        raw=(await call(admin,'read_v2_program',{**scopes[0],'program':program('facts.cube.scan',{'members':{'Metric':'Clear','Scenario':'Plan'},'limit':10})}))['result']
        await write_data(admin,scopes[0],[{'coordinate':{'Metric':'Clear','Scenario':'Plan'},'op':'clear','expectedChangeId':raw['rows'][0]['changeId']}],'select-clear')
        await grant(admin,'grant','select-reader')
    expected_old={'A':['numeric','0.00000000',None],'B':['text',None,''],'Clear':['missing',None,None]}
    async with client(5194,reader_token) as reader:
        raw=request(program,limit=1);first=await query(reader,scopes[0],raw)
        assert first['hasMore'] and first['hierarchyStateTokens']=={
            'Metric':first_hierarchy['stateToken']}
        original_cursor=first['nextCursor'];original_first=first['rows']
    async with client(5194,operator) as admin:
        current=await query(admin,scopes[0],request(program));assert values(current['rows'],'Metric')==expected_old
        a=next(r for r in current['rows'] if r['members']['Metric']=='A');b=next(r for r in current['rows'] if r['members']['Metric']=='B')
        await write_data(admin,scopes[0],[{'coordinate':a['members'],'op':'set','expectedChangeId':a['numericChangeId'],
            'value':{'type':'AmountLiteral','decimal':'10'}}],'select-new-value')
        await write_data(admin,scopes[0],[{'coordinate':b['members'],'op':'set','expectedChangeId':b['textChangeId'],
            'value':{'type':'TextLiteral','text':'updated'}}],'select-new-text','facts.text.batch')
        rows=list(original_first);cursor=original_cursor
        while cursor:
            response=await query(admin,scopes[0],program('facts.cube.select',{'cursor':cursor}))
            assert response['hierarchyStateTokens']=={'Metric':first_hierarchy['stateToken']}
            assert response['snapshotRevision']==first['snapshotRevision']
            assert response['source']=='postgres_event_history'
            rows+=response['rows'];cursor=response['nextCursor']
        assert len(rows)==3 and values(rows,'Metric')==expected_old
        assert len({r['seriesKey'] for r in rows})==3
        second_hierarchy=(await call(admin,'execute_v2_metadata_program',{**scopes[0],
            'program':program('metadata.hierarchy.build',{'dimensionId':'Metric',
            'expectedMetadataRevision':metadata_revision,
            'expectedStateToken':first_hierarchy['stateToken']}),
            'idempotency_key':'select-hierarchy-two'}))['result']
    async with client(5194,reader_token) as reader:
        retired=await reader.call_tool('read_v2_program',{**scopes[0],
            'program':program('facts.cube.select',{'cursor':original_cursor})})
        assert retired.is_error and 'CUBE_SELECTION_HIERARCHY_UNAVAILABLE' in str(retired.content)
        fresh=await query(reader,scopes[0],request(program,limit=1))
        assert fresh['hierarchyStateTokens']=={'Metric':second_hierarchy['stateToken']}
        revoked_cursor=fresh['nextCursor']
    async with client(5194,operator) as admin:await grant(admin,'revoke','select-reader-revoke')
    async with client(5194,reader_token) as reader:
        denied=await reader.call_tool('read_v2_program',{**scopes[0],'program':program('facts.cube.select',{'cursor':revoked_cursor})})
        assert denied.is_error and 'APPLICATION_GRANT_REQUIRED' in str(denied.content)
    async with client(5194,operator) as admin:
        await grant(admin,'grant','select-reader-restored')
        definitions=[('metadata.dimension.create',{'dimensionId':'Bucket','name':'Bucket','modelRole':'Custom'}),
            ('metadata.member.create',{'dimensionId':'Bucket','memberId':'Root','name':'Root'}),
            ('metadata.member.create',{'dimensionId':'Bucket','memberId':'Only','name':'Only'}),
            ('metadata.relationship.create',{'dimensionId':'Bucket','relationshipId':'other-edge','parentMemberId':'Root','childMemberId':'Only'})]
        for revision,(fn,args) in enumerate(definitions):
            await call(admin,'execute_v2_metadata_program',{**scopes[1],'program':program(fn,{**args,'expectedMetadataRevision':revision}),
                'idempotency_key':'select-other-meta-'+str(revision)})
        other_hierarchy=(await call(admin,'execute_v2_metadata_program',{**scopes[1],
            'program':program('metadata.hierarchy.build',{
            'dimensionId':'Bucket','expectedMetadataRevision':4}),
            'idempotency_key':'select-other-hierarchy-one'}))['result']
        await write_data(admin,scopes[1],[{'coordinate':{'Bucket':m},'op':'set','expectedChangeId':'',
            'value':{'type':'AmountLiteral','decimal':v}} for m,v in (('Root','9'),('Only','5'))],'select-other-values')
        other_request=request(program,'Bucket',scenario=False,limit=1)
        other_first=await query(admin,scopes[1],other_request)
        await call(admin,'execute_v2_metadata_program',{**scopes[1],'program':program('metadata.member.create',{
            'dimensionId':'Bucket','memberId':'Extra','name':'Extra','expectedMetadataRevision':4}),'idempotency_key':'select-other-meta-change'})
        stale=await admin.call_tool('read_v2_program',{**scopes[1],'program':program('facts.cube.select',{'cursor':other_first['nextCursor']})})
        assert stale.is_error and 'STALE_METADATA_REVISION' in str(stale.content)
        stale=await admin.call_tool('read_v2_program',{**scopes[1],'program':other_request})
        assert stale.is_error and 'CUBE_SELECTION_HIERARCHY_STALE' in str(stale.content)
        await call(admin,'execute_v2_metadata_program',{**scopes[1],'program':program('metadata.hierarchy.build',{
            'dimensionId':'Bucket','expectedMetadataRevision':5,
            'expectedStateToken':other_hierarchy['stateToken']}),
            'idempotency_key':'select-other-hierarchy-two'})
    async with client(5194,reader_token) as reader:
        denied=await reader.call_tool('read_v2_program',{**scopes[1],'program':other_request})
        assert denied.is_error and 'APPLICATION_GRANT_REQUIRED' in str(denied.content)
    _PINS[app]={'staleCursor':original_cursor,'staleOtherCursor':other_first['nextCursor']}
    result={'applicationId':app,'otherApplicationId':other,'request':request(program),'otherRequest':request(program,'Bucket',scenario=False),
        'snapshotRevision':first['snapshotRevision'],
        'originalHierarchyStateToken':first_hierarchy['stateToken'],
        'currentHierarchyStateToken':second_hierarchy['stateToken'],
        'oldValues':expected_old,'currentValues':{'A':['numeric','10.00000000',None],'B':['text',None,'updated'],'Clear':['missing',None,None]},
        'sharedDescendantDeduplicated':True,'zeroEmptyTextTombstoneDistinct':True,'explicitFullGrainExcludesCurrencyRegistry':True,
        'cursorSurvivesDataWritesButNotHierarchyReplacement':True,'metadataChangeAndStaleHierarchyFail':True,
        'currentReaderRevocationAndUnlikeScopeDenial':True,'consolidationDisabled':True,'cursorCapabilitiesOnlyInMemory':True}
    await readback(issuer,private,workspace,result,client=client,call=call,token=token,program=program)
    return result


async def readback(issuer,private,workspace,result,*,client,call,token,program):
    scope={'workspace_id':workspace,'application_id':result['applicationId']};other={**scope,'application_id':result['otherApplicationId']}
    pins=_PINS[result['applicationId']]
    async with client(5194,token(private,issuer,'epm-disposable-mcp','selection-view')) as reader:
        current=(await call(reader,'read_v2_program',{**scope,'program':result['request']}))['result']
        assert values(current['rows'],'Metric')==result['currentValues']
        assert current['hierarchyStateTokens']=={'Metric':result['currentHierarchyStateToken']}
        retired=await reader.call_tool('read_v2_program',{**scope,
            'program':program('facts.cube.select',{'cursor':pins['staleCursor']})})
        assert retired.is_error and 'CUBE_SELECTION_HIERARCHY_UNAVAILABLE' in str(retired.content)
    async with client(5194,token(private,issuer,'epm-disposable-mcp','operator')) as admin:
        current=(await call(admin,'read_v2_program',{**other,'program':result['otherRequest']}))['result']
        assert values(current['rows'],'Bucket')=={'Root':['numeric','9.00000000',None],'Only':['numeric','5.00000000',None]}
        assert len(current['hierarchyStateTokens']['Bucket'])==64
        stale=await admin.call_tool('read_v2_program',{**other,'program':program('facts.cube.select',{'cursor':pins['staleOtherCursor']})})
        assert stale.is_error and 'STALE_METADATA_REVISION' in str(stale.content)
