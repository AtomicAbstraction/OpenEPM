"""Signed typed-role/custom layout filters, stable keys and recovery readback."""
import secrets
_PINS={}


def values(rows):return {r['members']['Metric']:(r['kind'],r['amount'],r['text']) for r in rows}


async def qualify(issuer,private,workspace,*,client,call,token,program,published,compose):
    app='signed-layout-'+secrets.token_hex(4);scope={'workspace_id':workspace,'application_id':app}
    operator=token(private,issuer,'epm-disposable-mcp','operator')
    async with client(5192,operator) as lifecycle:
        await call(lifecycle,'execute_v2_workspace_program',{'program':program('workspace.application.create',{
            'applicationId':app,'name':app,'kind':'blank'}),'idempotency_key':'layout-create-'+app})
    async with client(5194,operator) as admin:
        rev=0
        async def metadata(fn,args):
            nonlocal rev
            await call(admin,'execute_v2_metadata_program',{**scope,'program':program(fn,{**args,'expectedMetadataRevision':rev}),
                'idempotency_key':'layout-meta-'+str(rev)});rev+=1
        for axis,role,members in [('Metric','Custom',['A','B','Empty']),('EntityAxis','Entity',['EA','EB'])]:
            await metadata('metadata.dimension.create',{'dimensionId':axis,'name':axis,'modelRole':role})
            for member in members:await metadata('metadata.member.create',{'dimensionId':axis,'memberId':member,'name':member})
        async def write(fn,changes,key):
            raw=program(fn,{'mutations':changes});preview=await call(admin,'preview_v2_program',{**scope,'program':raw})
            job=await call(admin,'submit_v2_program',{**scope,'program':raw,'preview_token':preview['previewToken'],'idempotency_key':key})
            await published(admin,scope,job['jobId'])
        def number(member,value,change=''):
            return {'coordinate':{'Metric':member,'EntityAxis':'EA'},'op':'clear' if value is None else 'set',
                'expectedChangeId':change,**({} if value is None else {'value':{'type':'AmountLiteral','decimal':value}})}
        def text(value,change=''):
            return {'coordinate':{'Metric':'Empty','EntityAxis':'EB'},'op':'set','expectedChangeId':change,
                'value':{'type':'TextLiteral','text':value}}
        await write('facts.numeric.batch',[number('A','0'),number('B','7')],'layout-numeric')
        await write('facts.text.batch',[text('')],'layout-empty')
        # Registry creation is allowed after population because Currency is not a fact axis.
        await metadata('metadata.dimension.create',{'dimensionId':'CurrencyRegistry','name':'CurrencyRegistry','modelRole':'Currency'})
        await metadata('metadata.member.create',{'dimensionId':'CurrencyRegistry','memberId':'CU','name':'CU'})
        await call(admin,'set_v2_application_access',{**scope,'program':program('security.application.access.set',{
            'subjectId':'layout-view','action':'grant','role':'Reader'}),'idempotency_key':'layout-reader-'+app})
        caps=(await call(admin,'read_v2_program',{**scope,'program':program('application.capabilities.read',{})}))['result']
        assert caps['enabledCapabilities']==[]
    async with client(5194,token(private,issuer,'epm-disposable-mcp','layout-view')) as reader:
        async def read(fn,args):return (await call(reader,'read_v2_program',{**scope,'program':program(fn,args)}))['result']
        before=await read('facts.cube.scan',{'members':{},'includeMissing':True})
        assert values(before['rows'])=={'A':('numeric','0.00000000',None),'B':('numeric','7.00000000',None),'Empty':('text',None,'')}
        filtered=await read('facts.cube.scan',{'members':{'EntityAxis':'EA'}})
        assert set(values(filtered['rows']))=={'A','B'}
        selection={'grain':{'mode':'full_coordinate','dimensions':['EntityAxis','Metric']},
            'selectors':{'EntityAxis':{'kind':'Members','memberIds':['EA']},'Metric':{'kind':'Members','memberIds':['A']}}}
        assert values((await read('facts.cube.select',selection))['rows'])=={'A':('numeric','0.00000000',None)}
        assert (await read('facts.cube.scan',{'members':{'CurrencyRegistry':'CU'}}))['rows']==[]
        first=await read('facts.cube.scan',{'members':{},'includeMissing':True,'limit':1});assert first['nextCursor']
    ids={r['members']['Metric']:r['changeId'] for r in before['rows']}
    async with client(5194,operator) as admin:
        await write('facts.numeric.batch',[number('A','5',ids['A']),number('B',None,ids['B'])],'layout-after-numeric')
        await write('facts.text.batch',[text('changed',ids['Empty'])],'layout-after-text')
    # Read-only technical checks in this disposable runtime; all business writes use MCP.
    code="""import os,sys,psycopg
from psycopg.rows import dict_row
from epm_core.persistence_contract import ApplicationScope
from epm_core.postgres_numeric_store import PostgresNumericFactStore
with psycopg.connect(os.environ['EPM_PG_RUNTIME_DSN'],row_factory=dict_row) as db:
 PostgresNumericFactStore._set_scope(db,ApplicationScope(sys.argv[1],sys.argv[2]))
 layout=db.execute('SELECT l.* FROM epm.coordinate_layout l JOIN epm.application_state s USING(workspace_id,application_id,schema_epoch) WHERE l.workspace_id=%s AND l.application_id=%s',sys.argv[1:3]).fetchone()
 assert layout['schema_epoch']==2 and layout['dimensions']==['EntityAxis','Metric'] and layout['custom_dimensions']==['Metric'] and layout['role_dimensions']=={'Entity':'EntityAxis'},layout
 rows=db.execute('SELECT * FROM epm.coordinate_projection WHERE workspace_id=%s AND application_id=%s',sys.argv[1:3]).fetchall()
 assert len(rows)==3 and {r['custom_members'][0]:r['entity_member'] for r in rows}=={'A':'EA','B':'EA','Empty':'EB'}
 assert all(r['schema_epoch']==2 and r['fact_table_id']=='cube' and r['account_member'] is None and r['scenario_member'] is None for r in rows)
"""
    compose('exec','-T','router','python','-c',code,workspace,app)
    _PINS[app]={'snapshot':before['snapshotRevision'],'rows':before['rows'],'first':first,'selection':selection}
    result={'applicationId':app,'schemaEpoch':2,'projectionRows':3,'stableSeriesKeys':True,'consolidationDisabled':True,
        'typedAndCustomFilters':True,'nonFactRegistryAfterPopulation':True,'noInventedFinanceAxes':True,'originalCursorOnlyInMemory':True}
    await readback(issuer,private,workspace,result,client=client,call=call,token=token,program=program)
    return result


async def readback(issuer,private,workspace,result,*,client,call,token,program):
    scope={'workspace_id':workspace,'application_id':result['applicationId']};pins=_PINS[result['applicationId']]
    async with client(5194,token(private,issuer,'epm-disposable-mcp','layout-view')) as reader:
        async def read(fn,args):return (await call(reader,'read_v2_program',{**scope,'program':program(fn,args)}))['result']
        current=await read('facts.cube.scan',{'members':{},'includeMissing':True})
        assert values(current['rows'])=={'A':('numeric','5.00000000',None),'B':('missing',None,None),'Empty':('text',None,'changed')}
        assert {r['seriesKey'] for r in current['rows']}=={r['seriesKey'] for r in pins['rows']}
        historical=await read('facts.cube.scan',{'members':{},'includeMissing':True,'snapshotRevision':pins['snapshot']})
        assert historical['rows']==pins['rows']
        rows=list(pins['first']['rows']);cursor=pins['first']['nextCursor']
        while cursor:
            page=await read('facts.cube.scan',{'cursor':cursor});assert page['snapshotRevision']==pins['snapshot']
            rows+=page['rows'];cursor=page['nextCursor']
        assert rows==pins['rows']
        selected=await read('facts.cube.select',pins['selection'])
        assert values(selected['rows'])=={'A':('numeric','5.00000000',None)}
