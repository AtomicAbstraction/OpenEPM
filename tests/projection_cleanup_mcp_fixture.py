"""Signed administrative cleanup after a real second reconstruction."""
import json

_PINS={}


def _counts(compose,workspace,app,generation,service='db'):
    from psycopg import sql
    assert type(generation) is int and generation>=0
    tables=('numeric_cell_projection','text_cell_projection','line_detail_projection',
        'generic_fact_projection','coordinate_member_projection','coordinate_projection_state')
    parts=[sql.SQL('{} , (SELECT count(*) FROM epm.{} WHERE workspace_id={} AND application_id={} AND projection_generation={})').format(
        sql.Literal(t),sql.Identifier(t),sql.Literal(workspace),sql.Literal(app),sql.Literal(generation)) for t in tables]
    query=sql.SQL('SELECT jsonb_build_object({})').format(sql.SQL(',').join(parts)).as_string()
    return json.loads(compose('exec','-T',service,'psql','-U','postgres','-d','postgres','-At','-v','ON_ERROR_STOP=1','-c',query))


async def qualify(issuer,private,workspace,reconstruction,*,client,call,token,program,published,compose):
    from tests.fact_reconstruction_mcp_fixture import _technical,readback as source_readback
    app=reconstruction['applicationId'];scope={'workspace_id':workspace,'application_id':app}
    operator=token(private,issuer,'epm-disposable-mcp','operator')
    async with client(5194,operator) as admin:
        # A genuine second rebuild retires a populated first generation. The
        # first fixture's owner fault had emptied generation zero, so it would
        # not establish that a cleanup operation actually deletes all families.
        rebuild=program('facts.projections.rebuild',{'reason':'Retire populated disposable recovery generation'})
        preview=await call(admin,'preview_v2_program',{**scope,'program':rebuild})
        accepted=await call(admin,'submit_v2_program',{**scope,'program':rebuild,
            'preview_token':preview['previewToken'],'idempotency_key':'cleanup-source-rebuild'})
        await published(admin,scope,accepted['jobId'])
        source=await call(admin,'read_v2_job',{**scope,'job_id':accepted['jobId']})
        current=source['result']['targetGeneration'];retired=reconstruction['targetGeneration']
        assert current>retired
        before=_technical(compose,workspace,app)
        old_counts=_counts(compose,workspace,app,retired)
        assert all(v>0 for v in old_counts.values()),old_counts
        cleanup=program('facts.projections.cleanup',{'rebuildJobId':accepted['jobId'],
            'generationKind':'retired','reason':'Remove only the retired disposable derived generation'})
        cleanup_preview=await call(admin,'preview_v2_program',{**scope,'program':cleanup})
        queued=await call(admin,'submit_v2_program',{**scope,'program':cleanup,
            'preview_token':cleanup_preview['previewToken'],'idempotency_key':'cleanup-retired-generation'})
        await published(admin,scope,queued['jobId'])
        job=await call(admin,'read_v2_job',{**scope,'job_id':queued['jobId']})
        result=job['result'];assert result['targetGeneration']==retired
        assert result['historyPreserved'] and result['activeGenerationRetained']
        assert sum(result['projections'].values())==sum(old_counts.values())
    after=_technical(compose,workspace,app)
    assert {k:v for k,v in before.items() if k!='state'}=={k:v for k,v in after.items() if k!='state'}
    assert after['state'][0]==before['state'][0]+1 and after['state'][1:]==before['state'][1:]
    assert all(v==0 for v in _counts(compose,workspace,app,retired).values())
    await source_readback(issuer,private,workspace,reconstruction,client=client,call=call,token=token,program=program)
    reconstruction['postCleanupActiveGeneration']=current
    _PINS[app]={'program':cleanup,'preview':cleanup_preview,'job':queued,'result':result,
        'retired':retired,'source':reconstruction,'oldCounts':old_counts}
    out={'applicationId':app,'retiredGeneration':retired,'activeGenerationAtCompletion':current,
        'allSixPhysicalStoresEmptied':True,'historyCASCurrentValuesPreserved':True,
        'actualSignedAdministratorWorkflow':True,'rebuildJobId':accepted['jobId'],
        'cleanupJobId':queued['jobId'],'deletedRows':sum(old_counts.values())}
    await readback(issuer,private,workspace,out,client=client,call=call,token=token,program=program,compose=compose)
    return out


async def readback(issuer,private,workspace,result,*,client,call,token,program,compose):
    from tests.fact_reconstruction_mcp_fixture import readback as source_readback
    app=result['applicationId'];pins=_PINS[app];scope={'workspace_id':workspace,'application_id':app}
    async with client(5194,token(private,issuer,'epm-disposable-mcp','operator')) as admin:
        replay=await call(admin,'submit_v2_program',{**scope,'program':pins['program'],
            'preview_token':pins['preview']['previewToken'],'idempotency_key':'cleanup-retired-generation'})
        assert replay['duplicate'] and replay['status']=='published' and replay['jobId']==pins['job']['jobId']
        actual=await call(admin,'read_v2_job',{**scope,'job_id':pins['job']['jobId']})
        assert actual['result']==pins['result']
    if compose is not None:
        assert all(v==0 for v in _counts(compose,workspace,app,pins['retired']).values())
    await source_readback(issuer,private,workspace,pins['source'],client=client,call=call,token=token,program=program)


def physical_readback(factory,service,workspace,result):
    """Owner READ ONLY against the actual restored DB, not the source DB."""
    from psycopg import sql
    assert service=='recovery-db'
    app=result['applicationId'];pins=_PINS[app]
    assert all(v==0 for v in _counts(factory,workspace,app,pins['retired'],service).values())
    query=sql.SQL("SELECT phase||':'||target_generation::text FROM epm.projection_cleanup_manifest WHERE workspace_id={} AND application_id={} AND job_id={}").format(
        sql.Literal(workspace),sql.Literal(app),sql.Literal(pins['job']['jobId'])).as_string()
    actual=factory('exec','-T',service,'psql','-U','postgres','-d','postgres','-At','-v','ON_ERROR_STOP=1','-c',query)
    assert actual=='published:'+str(pins['retired']),actual
