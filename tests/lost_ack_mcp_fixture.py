"""Actual signed application commits, deliberately lost replies and reconciliation."""
import asyncio
from copy import deepcopy
import json
import os
import secrets
import subprocess
from tests.lost_ack_proxy import lost_ack_proxy

# Preview capabilities stay in process memory, never qualification JSON.
_requests={}
_source_requests={}

async def dropped(port,assertion,tool,arguments,*,client):
    scope={k:arguments[k] for k in ('workspace_id','application_id')}
    key=arguments.get('idempotency_key')
    if key is None:
        program=arguments.get('program',{})
        if program.get('function')!='facts.source.publish':
            raise ValueError('Lost-ack request identity is unavailable')
        key=program.get('arguments',{}).get('batchId')
    with lost_ack_proxy(port,tool,key,scope) as (proxy,fault):
        failed=False
        try:
            async with client(proxy,assertion,timeout=10) as session:
                await session.call_tool(tool,arguments)
        except Exception:failed=True
        assert failed,'Client unexpectedly received an acknowledgement'
        assert fault.completed.is_set() and fault.error is None,fault.error
        assert fault.attempts==1 and isinstance(fault.result,dict)
        return fault.result

async def qualify(issuer,private,workspace,*,compose,client,call,token,program,
                  published,ports=None):
    if os.environ.get('EPM_TEST_COMPOSE_DISPOSABLE')!='1' or not workspace.startswith('signed-w-'):
        raise ValueError('Explicit disposable signed workspace required')
    container=compose('ps','-q','router')
    project=subprocess.check_output(['docker','inspect','-f',
        '{{index .Config.Labels "com.docker.compose.project"}}',container],text=True).strip()
    if not project.startswith('epm-signed-'):raise ValueError('Refusing shared listener')
    # Local signed-JWT qualification has no external directory provider. Seed
    # only the non-operator fixture identity in this owned disposable database;
    # all application grants and business effects still cross public MCP.
    issuer_sql=issuer.replace("'","''")
    identity_fixture=compose('exec','-T','db','psql','-U','postgres','-d','postgres',
        '-v','ON_ERROR_STOP=1','-Atc',f"""
WITH current_revision AS (
 UPDATE epm.identity_directory_state
 SET revision=revision+1,updated_at=transaction_timestamp()
 WHERE singleton RETURNING revision)
INSERT INTO epm.identity_user_directory_state(
 issuer,subject_id,status,directory_revision)
SELECT '{issuer_sql}','ack-editor','Active',revision FROM current_revision
ON CONFLICT(issuer,subject_id) DO UPDATE SET status='Active',
 directory_revision=EXCLUDED.directory_revision,
 updated_at=transaction_timestamp()
RETURNING subject_id||':'||status
""")
    assert identity_fixture.splitlines()[0]=='ack-editor:Active',identity_fixture
    operator=token(private,issuer,'epm-disposable-mcp','operator')
    editor=token(private,issuer,'epm-disposable-mcp','ack-editor')
    ports=ports or {'workspace':5192,'router':5194}
    async def admitted(session,scope,value):
        return (await call(session,'issue_v2_operation_admission',{
            **scope,'program':value}))['operationId']
    results=[]
    for revoked in (False,True):
        app='signed-ack-'+secrets.token_hex(4)
        scope={'workspace_id':workspace,'application_id':app}
        async with client(ports['workspace'],operator) as lifecycle:
            await call(lifecycle,'execute_v2_workspace_program',{'program':program('workspace.application.create',{
                'applicationId':app,'name':'Disposable acknowledgement '+app,
                'kind':'multidimensional'}),
                'idempotency_key':'ack-create-'+app})
        metadata_request={'program':program('metadata.member.create',{
            'dimensionId':'Account','memberId':'A','name':'A',
            'expectedMetadataRevision':1}),**scope,
            'idempotency_key':None}
        async with client(ports['router'],operator) as admin:
            metadata_request['idempotency_key']=await admitted(
                admin,scope,metadata_request['program'])
        committed=await dropped(ports['router'],operator,
            'execute_v2_metadata_program',metadata_request,client=client)
        async with client(ports['router'],operator) as admin:
            replay=await call(admin,'execute_v2_metadata_program',metadata_request)
            assert replay==committed
            members=await call(admin,'read_v2_program',{**scope,'program':program(
                'metadata.member.list',{'dimension':'Account'})})
            assert members['result']['metadataRevision']==2
            assert [row['member_id'] for row in members['result']['rows']]==['A']
            changed=deepcopy(metadata_request)
            changed['program']['arguments']['name']='Changed intent'
            conflict=await admin.call_tool('execute_v2_metadata_program',changed)
            assert conflict.is_error
            definitions=[('Account','B'),('Entity','Entity'),('Year','FY26'),
                ('Period','P1'),('View','Periodic'),('Value','Local'),
                ('Scenario','Plan'),('DataType','Numeric')]
            for revision,(dimension,member) in enumerate(definitions,start=2):
                value=program('metadata.member.create',{
                    'dimensionId':dimension,'memberId':member,'name':member,
                    'expectedMetadataRevision':revision})
                await call(admin,'execute_v2_metadata_program',{**scope,
                    'program':value,
                    'idempotency_key':await admitted(admin,scope,value)})
            # Original metadata receipt survives unrelated later metadata.
            assert await call(admin,'execute_v2_metadata_program',metadata_request)==committed
            grant=program('security.application.access.set',{
                'subjectId':'ack-editor','action':'grant','role':'Editor'})
            await call(admin,'set_v2_application_access',{**scope,
                'program':grant,'idempotency_key':await admitted(admin,scope,grant)})
        coordinate={'Account':'A','Entity':'Entity','Year':'FY26','Period':'P1',
            'View':'Periodic','Value':'Local','Scenario':'Plan','DataType':'Numeric'}
        write=program('facts.numeric.batch',{'mutations':[{'coordinate':coordinate,'op':'add',
            'value':{'type':'AmountLiteral','decimal':'1.25000001'},'expectedChangeId':''}]})
        async with client(ports['router'],editor) as session:
            before=await call(session,'read_v2_program',{**scope,'program':program('facts.cube.scan',{'members':{},'limit':10})})
            assert before['result']['rows']==[]
            preview=await call(session,'preview_v2_program',{**scope,'program':write})
            operation_id=await admitted(session,scope,write)
        request={**scope,'program':write,'preview_token':preview['previewToken'],
            'idempotency_key':operation_id}
        compose('pause','worker')
        try:
            accepted=await dropped(ports['router'],editor,
                'submit_v2_program',request,client=client)
            job=accepted['jobId']
            async with client(ports['router'],editor) as session:
                again=await call(session,'submit_v2_program',request)
                assert again['jobId']==job and again['duplicate'] is True
                state=await call(session,'read_v2_job',{**scope,'job_id':job})
                assert state['status'] in ('accepted','ready')
                other=deepcopy(write);other['arguments']['mutations'][0]['value']['decimal']='2.00000000'
                other_preview=await call(session,'preview_v2_program',{**scope,'program':other})
                conflict=await session.call_tool('submit_v2_program',{**request,'program':other,
                    'preview_token':other_preview['previewToken']})
                assert conflict.is_error
            if revoked:
                async with client(ports['router'],operator) as admin:
                    downgrade=program('security.application.access.set',{
                        'subjectId':'ack-editor','action':'grant','role':'Reader'})
                    await call(admin,'set_v2_application_access',{**scope,
                        'program':downgrade,
                        'idempotency_key':await admitted(admin,scope,downgrade)})
                async with client(ports['router'],editor) as reader:
                    denied=await reader.call_tool('submit_v2_program',request)
                    assert denied.is_error
                    assert (await call(reader,'read_v2_job',{**scope,'job_id':job}))['status'] in ('accepted','ready')
        finally:compose('unpause','worker')
        async with client(ports['router'],editor) as session:
            if not revoked:await published(session,scope,job)
            else:
                for _ in range(100):
                    state=await call(session,'read_v2_job',{**scope,'job_id':job})
                    if state['status'] in ('failed','cancelled','needs_inspection','published'):break
                    await asyncio.sleep(.2)
                assert state['status']=='failed',state
            cube=await call(session,'read_v2_program',{**scope,'program':program('facts.cube.scan',{'members':{},'limit':10})})
            assert [row['amount'] for row in cube['result']['rows']]==([] if revoked else ['1.25000001'])
            historical=await call(session,'read_v2_program',{**scope,'program':program('facts.cube.scan',{
                'members':{},'limit':10,'snapshotRevision':before['result']['snapshotRevision']})})
            assert historical['result']['rows']==[]
            events=await call(session,'read_v2_events',{**scope,'after_sequence':0,'limit':100})
            assert not events['hasMore']
            assert {row['job_id'] for row in events['events']}=={job}
            assert sum(row['status']=='published' for row in events['events'])==(0 if revoked else 1)
        if revoked:
            async with client(ports['router'],operator) as admin:
                restore=program('security.application.access.set',{
                    'subjectId':'ack-editor','action':'grant','role':'Editor'})
                await call(admin,'set_v2_application_access',{**scope,
                    'program':restore,
                    'idempotency_key':await admitted(admin,scope,restore)})
        async with client(ports['router'],editor) as session:
            assert (await call(session,'submit_v2_program',request))['jobId']==job
            final=await call(session,'read_v2_job',{**scope,'job_id':job})
            assert final['status']==('failed' if revoked else 'published')
            unchanged=await call(session,'read_v2_program',{**scope,'program':program('facts.cube.scan',{'members':{},'limit':10})})
            assert unchanged==cube
        import_replay=False
        imported_amount=None
        import_revision=None
        if not revoked:
            async with client(ports['router'],operator) as admin:
                async def source(function,arguments,*,require_admission=True):
                    value=program(function,arguments)
                    request={**scope,'program':value}
                    if require_admission:
                        request['idempotency_key']=await admitted(admin,scope,value)
                    return await call(admin,'execute_v2_source_program',request)
                batch=(await source('facts.source.begin',{
                    'idempotencyKey':'ack-source-import','mode':'merge',
                    'scopeMembers':{},'scopeAll':True,
                    'expectedMetadataRevision':10,'expectedDataRevision':1}))['result']
                chunk=(await source('facts.source.append',{
                    'batchId':batch['batchId'],'chunkIndex':0,'rows':[{
                        'members':{**coordinate,'Account':'B'},'value':{
                            'type':'AmountLiteral','decimal':'3.00000002'},
                        'sourceRef':'ack-source-B'}]}))['result']
                await source('facts.source.seal',{
                    'batchId':batch['batchId'],'expectedRows':1,
                    'expectedContentDigest':chunk['contentDigest']})
                source_preview=(await source('facts.source.preview',{
                    'batchId':batch['batchId']},require_admission=False))['result']
                source_program=program('facts.source.publish',{
                    'batchId':batch['batchId'],
                    'previewToken':source_preview['previewToken']})
                source_request={**scope,'program':source_program,
                    'idempotency_key':await admitted(admin,scope,source_program)}
                imported=await dropped(ports['router'],operator,
                    'execute_v2_source_program',
                    source_request,client=client)
                replayed=await call(admin,'execute_v2_source_program',source_request)
                assert replayed==imported
                _source_requests[(workspace,app)]=source_request
                import_replay=True
                imported_amount='3.00000002'
                import_revision=imported['result']['committedRevision']

        code="""import json,os,sys,psycopg
from epm_core.persistence_contract import ApplicationScope
from epm_core.postgres_numeric_store import PostgresNumericFactStore
with psycopg.connect(os.environ['EPM_PG_RUNTIME_DSN']) as db:
 PostgresNumericFactStore._set_scope(db,ApplicationScope(sys.argv[1],sys.argv[2]))
 rows=db.execute("SELECT c.members->>'Account',count(*) FROM epm.numeric_fact_event e JOIN epm.coordinate c USING(workspace_id,application_id,coordinate_id) WHERE e.workspace_id=%s AND e.application_id=%s GROUP BY c.members->>'Account' ORDER BY 1",sys.argv[1:3]).fetchall()
 print(json.dumps(rows))
"""
        event_counts=dict(json.loads(compose(
            'exec','-T','router','python','-c',code,workspace,app)))
        assert event_counts==({} if revoked else {
            'A':1,**({'B':1} if import_replay else {})}),event_counts
        _requests[(workspace,app)]=request
        results.append({'applicationId':app,'jobId':job,'authorityDowngraded':revoked,
            'metadataReceipt':committed,'metadataRequest':metadata_request,
            'snapshotBefore':before['result']['snapshotRevision'],'finalStatus':final['status'],
            'errorCode':final['error_code'],'lostUpstreamAttempts':2,'exactSameKeyReplay':True,
            'changedIntentRejected':True,'oneJobEventIdentity':True,
            'historicalEmptyPreserved':True,'numericOperation':'add',
            'numericEventCount':event_counts.get('A',0),
            'sourceImportReplay':import_replay,
            'sourceImportEventCount':event_counts.get('B',0),
            'sourceImportAmount':imported_amount,
            'sourceImportCommittedRevision':import_revision})
    return {'cases':results,'actualBusinessCommitBeforeReplyLoss':True,'metadataAndAdmissionRepliesDropped':True,
        'identityFixture':'owned-disposable-directory-row',
        'addNotDoubled':True,'sourceImportNotDoubled':True,
        'serverDeadlineBeforeCommitQualified':False,'networkPartitionMatrixQualified':False}

async def readback(issuer,private,workspace,result,*,client,call,token,program,
                   ports=None):
    operator=token(private,issuer,'epm-disposable-mcp','operator')
    editor=token(private,issuer,'epm-disposable-mcp','ack-editor')
    ports=ports or {'router':5194}
    for case in result['cases']:
        scope={'workspace_id':workspace,'application_id':case['applicationId']}
        async with client(ports['router'],operator) as admin:
            assert await call(admin,'execute_v2_metadata_program',case['metadataRequest'])==case['metadataReceipt']
        async with client(ports['router'],editor) as session:
            assert (await call(session,'submit_v2_program',_requests[(workspace,case['applicationId'])]))['jobId']==case['jobId']
            state=await call(session,'read_v2_job',{**scope,'job_id':case['jobId']})
            assert state['status']==case['finalStatus']
            cube=await call(session,'read_v2_program',{**scope,'program':program('facts.cube.scan',{'members':{},'limit':10})})
            expected=({} if case['authorityDowngraded'] else {
                'A':'1.25000001',**({'B':case['sourceImportAmount']}
                if case['sourceImportReplay'] else {})})
            assert {row['members']['Account']:row['amount']
                    for row in cube['result']['rows']}==expected
        if case['sourceImportReplay']:
            async with client(ports['router'],operator) as admin:
                replay=await call(admin,'execute_v2_source_program',
                    _source_requests[(workspace,case['applicationId'])])
                assert (replay['result']['changedCount'],
                    replay['result']['committedRevision'])==(1,
                    case['sourceImportCommittedRevision'])
