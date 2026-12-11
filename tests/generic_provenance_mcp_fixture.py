"""Signed generic event-reference provenance, immutable replay and restored reads.

All business writes use actual signed MCP. Native inspection is fixed read-only
SQL under the running owned router's nonowner scoped runtime DSN.
"""
import hashlib
import json
import secrets

_PINS={}


def _technical(native_read,workspace,app,operations):
    code='''import hashlib,json,os,sys,psycopg
from psycopg.rows import dict_row
from epm_core.persistence_contract import ApplicationScope
from epm_core.postgres_numeric_store import PostgresNumericFactStore
workspace,app,encoded=sys.argv[1:4]
with psycopg.connect(os.environ['EPM_PG_RUNTIME_DSN'],row_factory=dict_row) as db:
 db.execute('SET TRANSACTION READ ONLY')
 PostgresNumericFactStore._set_scope(db,ApplicationScope(workspace,app))
 keys=(workspace,app)
 receipts=db.execute('SELECT operation_id,actor_id,committed_revision,sealed,provenance,result FROM epm.operation_receipt WHERE workspace_id=%s AND application_id=%s AND operation_id=ANY(%s) ORDER BY operation_id',(*keys,json.loads(encoded))).fetchall()
 events=db.execute('SELECT event_id,table_id,series_key,operation_id,action,before_change_id,resulting_change_id,actor_id,committed_revision,before_value::text AS before_json,after_value::text AS after_json FROM epm.generic_fact_event WHERE workspace_id=%s AND application_id=%s ORDER BY committed_revision,event_id',keys).fetchall()
 role=db.execute('SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user').fetchone()
 assert role=={'rolsuper':False,'rolbypassrls':False}
 print(json.dumps({'receipts':receipts,'events':events},default=str))
'''
    return json.loads(native_read(code,workspace,app,json.dumps(list(operations))))


def _validate(actual,requests,issuer):
    receipts={row['operation_id']:row for row in actual['receipts']}
    events={row['event_id']:row for row in actual['events']}
    assert set(receipts)==set(requests)
    referenced=[]
    logical_values={}
    for key,request in requests.items():
        receipt=receipts[key];raw=request['program'];args=raw['arguments']
        provenance=receipt['provenance']
        assert set(provenance)=={'version','encoding','languageVersion','function','issuer','subjectId','arguments'}
        assert provenance['version']==1 and provenance['encoding']=='generic-event-references-v1'
        assert provenance['languageVersion']==2 and provenance['function']==raw['function']
        assert provenance['issuer']==issuer and provenance['subjectId']==request['subject']
        assert receipt['sealed'] is True and receipt['actor_id']==request['subject']
        assert receipt['result']==request['result']
        if '.table.' in raw['function']:
            assert provenance['arguments']==args
            continue
        normalized=(args['changes'] if raw['function'].endswith('.bulk') else [
            {'action':'Delete' if raw['function'].endswith('.delete') else 'Set',
             'seriesKey':args['seriesKey'],'expectedChangeId':args['expectedChangeId'],
             **({'value':args['value']} if 'value' in args else {})}])
        stored=provenance['arguments']
        assert set(stored)=={'tableId','expectedDataRevision','changes'}
        assert stored['tableId']==args['tableId'] and stored['expectedDataRevision']==args['expectedDataRevision']
        assert len(stored['changes'])==len(normalized)
        outputs=request['result']['changes'] if raw['function'].endswith('.bulk') else [request['result']]
        for wanted,reference,output in zip(normalized,stored['changes'],outputs):
            expected_keys={'action','seriesKey','expectedChangeId','eventId'}
            if wanted['action']=='Set':expected_keys.add('valueField')
            assert set(reference)==expected_keys
            for field in ('action','seriesKey','expectedChangeId'):assert reference[field]==wanted[field]
            event=events[reference['eventId']];referenced.append(reference['eventId'])
            assert event['operation_id']==key and event['table_id']==args['tableId']
            assert event['series_key']==wanted['seriesKey'] and event['before_change_id']==wanted['expectedChangeId']
            assert event['actor_id']==request['subject'] and event['committed_revision']==receipt['committed_revision']
            assert output['seriesKey']==wanted['seriesKey']
            assert output['deleted']==(wanted['action']=='Delete')
            assert output['changeId']==('' if wanted['action']=='Delete' else event['resulting_change_id'])
            logical_key=(args['tableId'],wanted['seriesKey'])
            expected_before=logical_values.get(logical_key)
            if expected_before is None:
                assert event['before_json'] is None
            else:
                assert json.dumps(json.loads(event['before_json']),sort_keys=True)==json.dumps(expected_before,sort_keys=True)
            if wanted['action']=='Set':
                assert reference['valueField']=='after_value'
                assert event['action']==('Update' if wanted['expectedChangeId'] else 'Create')
                assert json.dumps(json.loads(event['after_json']),sort_keys=True)==json.dumps(wanted['value'],sort_keys=True)
                logical_values[logical_key]=wanted['value']
            else:
                assert event['action']=='Delete' and event['after_json'] is None
                assert event['before_json'] is not None
                del logical_values[logical_key]
    assert len(referenced)==len(set(referenced))==len(events)
    # Authored bulk order is deliberately unlike key order; all refs above must
    # preserve it. Huge JSON occurs only in native events, never duplicated into
    # provenance's argument descriptors.
    assert str(10**120) not in json.dumps([r['provenance'] for r in receipts.values()])


async def qualify(issuer,private,workspace,*,client,call,token,program,native_read):
    app='signed-provenance-'+secrets.token_hex(4)
    scope={'workspace_id':workspace,'application_id':app}
    operator=token(private,issuer,'epm-disposable-mcp','operator')
    author=token(private,issuer,'epm-disposable-mcp','provenance-author')
    async with client(5192,operator) as lifecycle:
        await call(lifecycle,'execute_v2_workspace_program',{'program':program('workspace.application.create',
            {'applicationId':app,'name':app,'kind':'blank'}),'idempotency_key':'provenance-create-'+app})
    requests={}
    async def execute(session,subject,fn,args,key):
        raw=program(fn,args)
        result=(await call(session,'execute_v2_generic_fact_program',{**scope,'program':raw,'idempotency_key':key}))['result']
        requests[key]={'program':raw,'subject':subject,'result':result}
        return result
    async with client(5194,operator) as admin:
        table=(await execute(admin,'operator','facts.generic.table.create',{'name':'Exact provenance',
            'shortDescription':'Synthetic signed data','semanticDefinition':'Event-referenced JSON',
            'expectedMetadataRevision':0},'provenance-table'))['tableId']
        await execute(admin,'operator','facts.generic.table.update',{'tableId':table,'name':'Exact renamed provenance',
            'shortDescription':'Synthetic signed update','semanticDefinition':'Event-referenced JSON',
            'status':'Active','expectedMetadataRevision':1},'provenance-table-update')
        empty=(await execute(admin,'operator','facts.generic.table.create',{'name':'Empty retired table',
            'shortDescription':'','semanticDefinition':'Synthetic metadata delete',
            'expectedMetadataRevision':2},'provenance-empty-table'))['tableId']
        await execute(admin,'operator','facts.generic.table.delete',{'tableId':empty,'expectedMetadataRevision':3},
            'provenance-empty-delete')
        for subject,role in [('provenance-author','Editor'),('provenance-reader','Reader')]:
            await call(admin,'set_v2_application_access',{**scope,'program':program('security.application.access.set',
                {'subjectId':subject,'action':'grant','role':role}),'idempotency_key':'provenance-grant-'+subject})
    huge={'integer':10**120,'false':False,'empty':'','array':[None,[],{}]}
    async with client(5194,author) as writer:
        first=await execute(writer,'provenance-author','facts.generic.value.set',{'tableId':table,'seriesKey':'alive',
            'value':huge,'expectedChangeId':'','expectedDataRevision':0},'provenance-first')
    async with client(5194,operator) as admin:
        await execute(admin,'operator','facts.generic.value.bulk',{'tableId':table,'expectedDataRevision':1,'changes':[
            {'action':'Set','seriesKey':'z-last','value':False,'expectedChangeId':''},
            {'action':'Delete','seriesKey':'alive','expectedChangeId':first['changeId']},
            {'action':'Set','seriesKey':'a-first','value':[],'expectedChangeId':''}]},'provenance-ordered-bulk')
    async with client(5194,author) as writer:
        recreated=await execute(writer,'provenance-author','facts.generic.value.set',{'tableId':table,'seriesKey':'alive',
            'value':{'integer':10**120+1,'label':'recreated'},'expectedChangeId':'','expectedDataRevision':2},'provenance-recreate')
    async with client(5194,operator) as admin:
        await execute(admin,'operator','facts.generic.value.delete',{'tableId':table,'seriesKey':'alive',
            'expectedChangeId':recreated['changeId'],'expectedDataRevision':3},'provenance-single-delete')
        await execute(admin,'operator','facts.generic.value.set',{'tableId':table,'seriesKey':'alive',
            'value':huge,'expectedChangeId':'','expectedDataRevision':4},'provenance-final-recreate')
        stale=await admin.call_tool('execute_v2_generic_fact_program',{**scope,'program':program('facts.generic.value.set',
            {'tableId':table,'seriesKey':'alive','value':'stale','expectedChangeId':first['changeId'],
             'expectedDataRevision':5}),'idempotency_key':'provenance-stale'})
        assert stale.is_error and 'STALE_CELL_CHANGE_ID' in str(stale.content)
    technical=_technical(native_read,workspace,app,requests)
    _validate(technical,requests,issuer)
    assert len(technical['events'])==7
    _PINS[app]={'requests':requests,'technical':technical,'table':table,'huge':huge}
    result={'applicationId':app,'receiptCount':len(requests),'eventCount':7,
        'encoding':'generic-event-references-v1','signedMetadataSetBulkDeleteRecreate':True,
        'verifiedIssuerAndTwoSubjects':True,'orderedCASAndEventReferences':True,
        'nativeJSON121DigitInteger':True,'nativeReadOnlyScopedNonowner':True,
        'noDuplicatedValuesInProvenance':True,'oldReceiptReplayAfterLaterWrites':True,
        'technicalSnapshotSha256':hashlib.sha256(json.dumps(technical,sort_keys=True,separators=(',',':')).encode()).hexdigest()}
    await readback(issuer,private,workspace,result,client=client,call=call,token=token,program=program,native_read=native_read)
    return result


async def readback(issuer,private,workspace,result,*,client,call,token,program,native_read):
    app=result['applicationId'];pins=_PINS[app]
    scope={'workspace_id':workspace,'application_id':app}
    # Every original receipt is replayed through its original signed identity,
    # despite now-stale revision/CAS inputs, and must remain frozen.
    for subject in ('operator','provenance-author'):
        async with client(5194,token(private,issuer,'epm-disposable-mcp',subject)) as writer:
            for key,request in pins['requests'].items():
                if request['subject']!=subject:continue
                replay=(await call(writer,'execute_v2_generic_fact_program',{**scope,
                    'program':request['program'],'idempotency_key':key}))['result']
                assert replay==request['result']
    async with client(5194,token(private,issuer,'epm-disposable-mcp','provenance-reader')) as reader:
        current=(await call(reader,'read_v2_program',{**scope,'program':program('facts.generic.value.snapshot.scan',
            {'tableId':pins['table'],'limit':10,'cursor':None})}))['result']
        values={r['series_key']:r['value'] for r in current['rows']}
        assert values=={'alive':pins['huge'],'a-first':[],'z-last':False}
        assert type(values['alive']['integer']) is int and type(values['alive']['false']) is bool
        assert type(values['z-last']) is bool
        original=pins['requests']['provenance-first']
        denied=await reader.call_tool('execute_v2_generic_fact_program',{**scope,
            'program':original['program'],'idempotency_key':'provenance-first'})
        assert denied.is_error and 'APPLICATION_GRANT_REQUIRED' in str(denied.content)
    actual=_technical(native_read,workspace,app,pins['requests'])
    _validate(actual,pins['requests'],issuer)
    assert actual==pins['technical']
