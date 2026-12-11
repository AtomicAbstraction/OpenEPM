"""Signed reads around owner-only disposable generation visibility probes.

The exact clone and pointer flip below are explicitly owner fault setup in the
harness-created application. Authorized staged recovery is qualified separately
before this probe; this probe alone does not prove authorized publication.
"""
import json

_PINS={}


def _inspect(native_read,workspace,app,inactive):
    code='''import json,os,sys,psycopg
from psycopg.rows import dict_row
from epm_core.persistence_contract import ApplicationScope
from epm_core.postgres_numeric_store import PostgresNumericFactStore
workspace,app,inactive=sys.argv[1],sys.argv[2],int(sys.argv[3])
physical={'numeric_cell_current':'numeric_cell_projection','text_cell_current':'text_cell_projection',
 'line_detail_current':'line_detail_projection','generic_fact_current':'generic_fact_projection',
 'coordinate_member':'coordinate_member_projection','coordinate_projection':'coordinate_projection_state'}
with psycopg.connect(os.environ['EPM_PG_RUNTIME_DSN'],row_factory=dict_row) as db:
 db.execute('SET TRANSACTION READ ONLY')
 PostgresNumericFactStore._set_scope(db,ApplicationScope(workspace,app))
 scope=(workspace,app)
 state=db.execute('SELECT active_projection_generation,commit_revision,metadata_revision,data_revision,policy_revision,schema_epoch FROM epm.application_state WHERE workspace_id=%s AND application_id=%s',scope).fetchone()
 role=db.execute('SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user').fetchone()
 assert role=={'rolsuper':False,'rolbypassrls':False}
 result={'state':state,'views':{},'backing':{},'history':{}}
 for logical,backing in physical.items():
  options=db.execute('SELECT reloptions FROM pg_class WHERE oid=%s::regclass',('epm.'+logical,)).fetchone()['reloptions']
  assert 'security_invoker=true' in options
  assert db.execute("SELECT count(*) AS n FROM pg_attribute WHERE attrelid=%s::regclass AND attname='projection_generation' AND NOT attisdropped",('epm.'+logical,)).fetchone()['n']==0
  result['views'][logical]=db.execute("SELECT count(*) AS n,md5(coalesce(string_agg(to_jsonb(r)::text,'' ORDER BY to_jsonb(r)::text),'')) AS hash FROM epm."+logical+' r WHERE workspace_id=%s AND application_id=%s',scope).fetchone()
  visible=db.execute('SELECT projection_generation,count(*) AS n FROM epm.'+backing+' WHERE workspace_id=%s AND application_id=%s GROUP BY projection_generation',scope).fetchall()
  assert len(visible)==1 and visible[0]['projection_generation']==state['active_projection_generation'] and visible[0]['n']>0
  result['backing'][backing]=visible
  assert db.execute('SELECT count(*) AS n FROM epm.'+backing+' WHERE workspace_id=%s AND application_id=%s AND projection_generation=%s',(*scope,inactive)).fetchone()['n']==0
 # Caller settings must not authorize hidden generations.
 for setting in ('epm.projection_generation','epm.active_projection_generation'):
  db.execute('SELECT set_config(%s,%s,true)',(setting,str(inactive)))
  for backing in physical.values():
   assert db.execute('SELECT count(*) AS n FROM epm.'+backing+' WHERE workspace_id=%s AND application_id=%s AND projection_generation=%s',(*scope,inactive)).fetchone()['n']==0
 for table in ('numeric_fact_event','text_fact_event','line_detail_event','generic_fact_event','operation_receipt','coordinate','coordinate_layout'):
  result['history'][table]=db.execute("SELECT count(*) AS n,md5(coalesce(string_agg(to_jsonb(r)::text,'' ORDER BY to_jsonb(r)::text),'')) AS hash FROM epm."+table+' r WHERE workspace_id=%s AND application_id=%s',scope).fetchone()
 print(json.dumps(result))
'''
    return json.loads(native_read(code,workspace,app,str(inactive)))


async def qualify(issuer,private,workspace,reconstruction,*,client,call,token,program,compose,native_read):
    from tests.projection_generation_fixture import clone_generation_sql,flip_generation_sql
    from tests.fact_reconstruction_mcp_fixture import readback as source_readback
    app=reconstruction['applicationId']
    original=reconstruction.get('postCleanupActiveGeneration',reconstruction['targetGeneration'])
    target=original+1
    before=_inspect(native_read,workspace,app,target)
    assert before['state']['active_projection_generation']==original
    # These owner commands are permitted only because this application and
    # entire database were just created by the disposable signed harness.
    compose('exec','-T','db','psql','-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1',
        '-c',clone_generation_sql(workspace,app,target))
    staged=_inspect(native_read,workspace,app,target)
    assert staged==before
    await source_readback(issuer,private,workspace,reconstruction,client=client,call=call,token=token,program=program)
    compose('exec','-T','db','psql','-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1',
        '-c',flip_generation_sql(workspace,app,target))
    after=_inspect(native_read,workspace,app,original)
    assert after['state']['active_projection_generation']==target
    assert after['state']['commit_revision']==before['state']['commit_revision']+1
    for field in ('metadata_revision','data_revision','policy_revision','schema_epoch'):
        assert after['state'][field]==before['state'][field]
    assert after['views']==before['views'] and after['history']==before['history']
    await source_readback(issuer,private,workspace,reconstruction,client=client,call=call,token=token,program=program)
    _PINS[app]={'technical':after,'source':reconstruction,'inactive':original}
    return {'applicationId':app,'activeProjectionGeneration':target,'sixReadOnlyLogicalViews':True,
        'inactiveBackingHiddenBeforeAndAfter':True,'callerGenerationSettingsCannotExposeStages':True,
        'sameValuesHistoryAndChangeIds':True,'signedReaderAcrossOwnerFaultFlip':True,
        'ownerDisposableProbeOnly':True,'authorizedActivationQualifiedByThisProbe':False,
        'sourceCommitRevision':before['state']['commit_revision'],'postProbeCommitRevision':after['state']['commit_revision']}


async def readback(issuer,private,workspace,result,*,client,call,token,program,native_read):
    from tests.fact_reconstruction_mcp_fixture import readback as source_readback
    app=result['applicationId'];pins=_PINS[app]
    await source_readback(issuer,private,workspace,pins['source'],client=client,call=call,token=token,program=program)
    assert _inspect(native_read,workspace,app,pins['inactive'])==pins['technical']
