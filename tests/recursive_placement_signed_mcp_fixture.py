"""Real signed-MCP qualification for recursive shared-member rollup paths."""
from __future__ import annotations
import asyncio
import hashlib,json
import secrets

LIVE_COMMAND=('EPM_TEST_COMPOSE_DISPOSABLE=1 '
              'EPM_TEST_SIGNED_RECURSIVE_ROLLUP_ONLY=1 '
              'python -m tests.qualify_postgres_compose_signed')


def _error(result,code):
    assert result.is_error and code in str(result.content),(code,result.content)


async def qualify(issuer,private,workspace,*,client,call,token,program,compose,
                  certificate_mode=False):
    operator=token(private,issuer,'epm-disposable-mcp','operator')
    author_subject='recursive-author-'+secrets.token_hex(4)
    reader_subject='recursive-reader-'+secrets.token_hex(4)
    outsider_subject='recursive-outsider-'+secrets.token_hex(4)
    author=token(private,issuer,'epm-disposable-mcp',author_subject)
    reader=token(private,issuer,'epm-disposable-mcp',reader_subject)
    outsider=token(private,issuer,'epm-disposable-mcp',outsider_subject)
    app='signed-recursive-'+secrets.token_hex(4)
    other='signed-recursive-other-'+secrets.token_hex(4)
    scope={'workspace_id':workspace,'application_id':app}
    other_scope={'workspace_id':workspace,'application_id':other}
    async with client(5193,operator) as platform:
        await call(platform,'execute_v2_platform_program',{
          'program':program('platform.workspace.create',{
            'workspaceId':workspace,'name':'Signed recursive rollup'}),
          'idempotency_key':'recursive-workspace'})
    async with client(5192,operator) as lifecycle:
        for application in (app,other):
            await call(lifecycle,'execute_v2_workspace_program',{
              'program':program('workspace.application.create',{
                'applicationId':application,'name':application,'kind':'blank'}),
              'idempotency_key':'recursive-create-'+application})

    revision=0
    async with client(5194,operator) as admin:
        discovery=await call(admin,'list_v2_functions',scope)
        assert discovery['enabledCapabilities']==[]
        assert 'facts.planning.rollup.sum' in discovery['functions']
        assert 'consolidation.full.aggregate' not in discovery['functions']
        for subject,role,key in ((author_subject,'Editor','author'),
                                 (reader_subject,'Reader','reader')):
            await call(admin,'set_v2_application_access',{**scope,
              'program':program('security.application.access.set',{
                'subjectId':subject,'action':'grant','role':role}),
              'idempotency_key':'recursive-grant-'+key})
        await call(admin,'set_v2_application_access',{**other_scope,
          'program':program('security.application.access.set',{
            'subjectId':reader_subject,'action':'grant','role':'Reader'}),
          'idempotency_key':'recursive-other-reader-grant'})
        async def metadata(function,args,key):
            nonlocal revision
            result=await call(admin,'execute_v2_metadata_program',{**scope,
              'program':program(function,{**args,
                'expectedMetadataRevision':revision}),
              'idempotency_key':'recursive-meta-'+key})
            if function!='metadata.hierarchy.build':revision+=1
            return result
        entity_members=('Total','North','South','Shared')+(
          ('Zero','Missing') if certificate_mode else ())
        for dimension,members in (('Entity',entity_members),
                                   ('Scenario',('Plan',))):
            await metadata('metadata.dimension.create',{
              'dimensionId':dimension,'name':dimension,'modelRole':None},
              'dimension-'+dimension)
            for member in members:
                await metadata('metadata.member.create',{
                  'dimensionId':dimension,'memberId':member,'name':member},
                  'member-'+dimension+'-'+member)
        edges=(('root-north','Total','North'),
               ('north-shared','North','Shared'),
               ('root-south','Total','South'),
               ('south-shared','South','Shared'))
        for relationship,parent,child in edges:
            await metadata('metadata.relationship.create',{
              'dimensionId':'Entity','relationshipId':relationship,
              'parentMemberId':parent,'childMemberId':child},relationship)
        await metadata('metadata.hierarchy.build',{'dimensionId':'Entity'},
                       'hierarchy')

    source_amount='3' if certificate_mode else '5'
    expected_amount='3.00000000' if certificate_mode else '5.00000000'
    expected_total='6.00000000' if certificate_mode else '10.00000000'
    mutations=[{'coordinate':{
      'Entity':'Shared','Scenario':'Plan'},'op':'set','expectedChangeId':'',
      'value':{'type':'AmountLiteral','decimal':source_amount}}]
    if certificate_mode:mutations.append({'coordinate':{
      'Entity':'Zero','Scenario':'Plan'},'op':'set','expectedChangeId':'',
      'value':{'type':'AmountLiteral','decimal':'0'}})
    source=program('facts.numeric.batch',{'mutations':mutations})
    paths=[['root-north','north-shared'],
           ['root-south','south-shared']]
    def rollup(result_key):return program('facts.planning.rollup.sum',{
      'dimension':'Entity','parent':'Total','otherMembers':{'Scenario':'Plan'},
      'placementPaths':paths,'resultKey':result_key})

    aggregate_certificate=None

    async with client(5194,author) as writer:
        preview=await call(writer,'preview_v2_program',{**scope,'program':source})
        seeded=await call(writer,'submit_v2_program',{**scope,'program':source,
          'preview_token':preview['previewToken'],
          'idempotency_key':'recursive-source'})
        from tests.qualify_postgres_compose_signed import _published
        await _published(writer,scope,seeded['jobId'])
        raw=(await call(writer,'read_v2_program',{**scope,
          'program':program('facts.cube.scan',{'members':{
            'Entity':'Shared','Scenario':'Plan'},'limit':10})}))['result']
        assert len(raw['rows'])==1
        assert raw['rows'][0]['amount']==expected_amount
        all_raw=(await call(writer,'read_v2_program',{**scope,
          'program':program('facts.cube.scan',{
            'members':{'Scenario':'Plan'},'limit':10})}))['result']
        raw_entities={row['members']['Entity']:row for row in all_raw['rows']}
        zero_present=(not certificate_mode or
          raw_entities['Zero']['amount']=='0.00000000')
        missing_absent=(not certificate_mode or 'Missing' not in raw_entities)
        if certificate_mode:
            state_before=(await call(writer,'read_v2_program',{**scope,
              'program':program('application.capabilities.read',{})}))['result']
            aggregate_query={'source':'raw_numeric','grain':{
              'inputDimensions':['Entity','Scenario'],'groupBy':[],
              'reduceDimensions':['Entity']},'selectors':{'Scenario':{
                'kind':'Members','memberIds':['Plan']}},'measures':[
                {'kind':'SumAmount'},{'kind':'CountPresent'}],
              'missing':'exclude','aggregation':'unique_coordinate_sum'}
            requested=(await call(writer,'read_v2_program',{**scope,
              'program':program('facts.cube.aggregate.request',{
                'query':aggregate_query,'limits':{'pageSize':1}})}))['result']
            aggregate_page=None
            for _ in range(100):
                aggregate_page=(await call(writer,'read_v2_program',{**scope,
                  'program':program('facts.cube.aggregate.read',{
                    'queryId':requested['queryId'],'pageSize':1})}))['result']
                if aggregate_page['status']=='sealed':break
                await asyncio.sleep(.2)
            assert aggregate_page['status']=='sealed'
            aggregate_replay=(await call(writer,'read_v2_program',{**scope,
              'program':program('facts.cube.aggregate.read',{
                'queryId':requested['queryId'],'pageSize':1})}))['result']
            assert aggregate_replay==aggregate_page
            aggregate_row=aggregate_page['rows'][0]
            state_after=(await call(writer,'read_v2_program',{**scope,
              'program':program('application.capabilities.read',{})}))['result']
            assert aggregate_row['sumAmount']=='3.00000000'
            assert aggregate_row['countPresent']=='2'
            aggregate_certificate={'sum':aggregate_row['sumAmount'],
              'countPresent':aggregate_row['countPresent'],
              'zeroCounted':zero_present,'missingExcluded':missing_absent,
              'businessRevisionDelta':state_after['dataRevision']-
                state_before['dataRevision'],
              'stablePageDigest':hashlib.sha256(json.dumps(aggregate_page['rows'],
                sort_keys=True,separators=(',',':')).encode()).hexdigest(),
              'cancelledResultAbsent':False,'outsiderDenied':False}
        source_change_id=raw['rows'][0]['changeId']
        request=rollup('signed.recursive.result')
        preview=await call(writer,'preview_v2_program',{**scope,'program':request})
        assert preview['amount']==expected_total and preview['sourceCount']==2
        accepted=await call(writer,'submit_v2_program',{**scope,
          'program':request,'preview_token':preview['previewToken'],
          'idempotency_key':'recursive-rollup'})
        replay=await call(writer,'submit_v2_program',{**scope,
          'program':request,'preview_token':preview['previewToken'],
          'idempotency_key':'recursive-rollup'})
        assert replay['duplicate'] and replay['jobId']==accepted['jobId']
        await _published(writer,scope,accepted['jobId'])
        page=(await call(writer,'read_v2_program',{**scope,
          'program':program('facts.calculation.scan',{
            'resultKey':'signed.recursive.result','limit':10})}))['result']
        from epm_core.postgres_planning_rollup import _path_id
        expected_context={'dimensionId':'Entity','parentMemberId':'Total',
          'paths':[{'pathId':_path_id(tuple(path)),'pathOrdinal':ordinal,
                    'relationshipIds':path,'leafMemberId':'Shared'}
                   for ordinal,path in enumerate(paths,1)],
          'semantics':'explicit_recursive_placement_paths'}
        expected_lineage=[{
          'relationshipId':path[-1],
          'parentMemberId':('North' if ordinal==1 else 'South'),
          'childMemberId':'Shared',
          'sourceMembers':{'Entity':'Shared','Scenario':'Plan'},
          'sourceAmount':expected_amount,'sourceChangeId':source_change_id,
          'pathId':_path_id(tuple(path)),'pathOrdinal':ordinal}
          for ordinal,path in enumerate(paths,1)]
        assert page['rows'][0]['amount']==expected_total
        assert page['placementPathContext']==expected_context
        assert page['placementLineage']==expected_lineage

    async with client(5194,reader) as view:
        catalog=await call(view,'list_v2_functions',scope)
        assert 'facts.planning.rollup.sum' not in catalog['functions']
        denied=await view.call_tool('preview_v2_program',{
          **scope,'program':rollup('signed.recursive.reader-denied')})
        _error(denied,'APPLICATION_GRANT_REQUIRED')
        visible=(await call(view,'read_v2_program',{**scope,
          'program':program('facts.calculation.scan',{
            'resultKey':'signed.recursive.result','limit':10})}))['result']
        assert visible['rows'][0]['amount']==expected_total
        other_result=await view.call_tool('read_v2_program',{**other_scope,
          'program':program('facts.calculation.scan',{
            'resultKey':'signed.recursive.result','limit':10})})
        _error(other_result,'PUBLICATION_UNAVAILABLE')
    async with client(5194,outsider) as denied_client:
        _error(await denied_client.call_tool('preview_v2_program',{**scope,
          'program':rollup('signed.recursive.outsider-denied')}),
          'APPLICATION_GRANT_REQUIRED')
        _error(await denied_client.call_tool('read_v2_program',{**scope,
          'program':program('facts.calculation.scan',{
            'resultKey':'signed.recursive.result'})}),
          'APPLICATION_GRANT_REQUIRED')
        if certificate_mode:
            aggregate_denied=await denied_client.call_tool('read_v2_program',{
              **scope,'program':program('facts.cube.aggregate.read',{
                'queryId':requested['queryId']})})
            _error(aggregate_denied,'APPLICATION_GRANT_REQUIRED')
            aggregate_certificate['outsiderDenied']=True

    # Cancellation and metadata fencing are deterministic while the packaged
    # worker is paused; every effect still goes through signed public MCP.
    compose('pause','worker')
    try:
        async with client(5194,author) as writer:
            if certificate_mode:
                cancellable=(await call(writer,'read_v2_program',{**scope,
                  'program':program('facts.cube.aggregate.request',{
                    'query':aggregate_query})}))['result']
                cancelled_aggregate=(await call(writer,'read_v2_program',{**scope,
                  'program':program('facts.cube.aggregate.cancel',{
                    'queryId':cancellable['queryId']})}))['result']
                cancelled_read=(await call(writer,'read_v2_program',{**scope,
                  'program':program('facts.cube.aggregate.read',{
                    'queryId':cancellable['queryId']})}))['result']
                assert cancelled_aggregate['status']=='cancelled'
                assert cancelled_read['status']=='cancelled'
                assert not cancelled_read.get('rows')
                aggregate_certificate['cancelledResultAbsent']=True
            cancelled_program=rollup('signed.recursive.cancelled')
            cancelled_preview=await call(writer,'preview_v2_program',{
              **scope,'program':cancelled_program})
            cancelled=await call(writer,'submit_v2_program',{**scope,
              'program':cancelled_program,
              'preview_token':cancelled_preview['previewToken'],
              'idempotency_key':'recursive-cancelled'})
            cancel=await call(writer,'cancel_v2_job',{**scope,
              'job_id':cancelled['jobId']})
            assert cancel['status']=='cancelled'
            stale_program=rollup('signed.recursive.stale')
            stale_preview=await call(writer,'preview_v2_program',{
              **scope,'program':stale_program})
            stale=await call(writer,'submit_v2_program',{**scope,
              'program':stale_program,'preview_token':stale_preview['previewToken'],
              'idempotency_key':'recursive-stale'})
        async with client(5194,operator) as admin:
            before=(await call(admin,'read_v2_program',{**scope,
              'program':program('application.capabilities.read',{})}))['result']
            deactivated=await call(admin,'execute_v2_metadata_program',{**scope,
              'program':program('metadata.relationship.status.set',{
                'relationshipId':'north-shared','status':'Inactive',
                'expectedMetadataRevision':before['metadataRevision']}),
              'idempotency_key':'recursive-deactivate'})
            after=(await call(admin,'read_v2_program',{**scope,
              'program':program('application.capabilities.read',{})}))['result']
            assert after['metadataRevision']==before['metadataRevision']+1
            assert after['commitRevision']==deactivated['result']['committedRevision']
    finally:
        compose('unpause','worker')

    async with client(5194,author) as writer:
        for _ in range(100):
            stale_state=await call(writer,'read_v2_job',{**scope,
              'job_id':stale['jobId']})
            if stale_state['status'] in ('failed','published'):break
            await asyncio.sleep(.2)
        assert stale_state['status']=='failed'
        assert stale_state.get('error_code')=='STALE_JOB_INPUT_REVISION'
        cancelled_state=await call(writer,'read_v2_job',{**scope,
          'job_id':cancelled['jobId']})
        assert cancelled_state['status']=='cancelled'
        for result_key in ('signed.recursive.cancelled','signed.recursive.stale'):
            assert (await writer.call_tool('read_v2_program',{**scope,
              'program':program('facts.calculation.scan',{
                'resultKey':result_key})})).is_error
    compose('restart','router')
    await asyncio.sleep(4)
    fresh_author=token(private,issuer,'epm-disposable-mcp',author_subject)
    async with client(5194,fresh_author) as restarted:
        page=(await call(restarted,'read_v2_program',{**scope,
          'program':program('facts.calculation.scan',{
            'resultKey':'signed.recursive.result','limit':10})}))['result']
        assert page['rows'][0]['amount']==expected_total
        assert len(page['placementLineage'])==2
    normalized_lineage=[{key:value for key,value in row.items()
      if key!='sourceChangeId'} for row in page['placementLineage']]
    lineage_digest=hashlib.sha256(json.dumps(normalized_lineage,
      sort_keys=True,separators=(',',':')).encode()).hexdigest()
    functional_domain=({'sharedLeafContributionCount':len(page['placementLineage']),
      'pathCount':len(page['placementPathContext']['paths']),
      'sum':page['rows'][0]['amount'],'zeroCounted':zero_present,
      'missingExcluded':missing_absent,'lineagePathDistinct':len({
        row['pathId'] for row in page['placementLineage']})==2,
      'stalePathRejected':stale_state['error_code']=='STALE_JOB_INPUT_REVISION',
      'lineageDigest':lineage_digest} if certificate_mode else None)
    return {'applicationId':app,'otherApplicationId':other,
      'compilerVersion':preview['compilerVersion'],'publishedJobId':accepted['jobId'],
      'cancelledJobId':cancelled['jobId'],'staleJobId':stale['jobId'],
      'repeatedPlacementAmount':expected_total,'replayExact':True,
      'readerMutationDenied':True,'outsiderDenied':True,
      'crossApplicationIsolated':True,'cancelNoEffect':True,
      'relationshipDeactivationStaledAcceptedJob':True,
      'routerRestartReadback':True,'genericPlanningVisible':True,
      'consolidationHidden':True,
      'functionalCertificateLineage':normalized_lineage,
      'functionalCertificateDomain':functional_domain,
      'aggregateFunctionalCertificateDomain':aggregate_certificate,
      'aggregateFunctionalCertificateEvidence':({
        'rows':aggregate_page['rows'],
        'dataRevisionBefore':state_before['dataRevision'],
        'dataRevisionAfter':state_after['dataRevision'],
        'cancelStatus':cancelled_aggregate['status'],
        'cancelReadStatus':cancelled_read['status'],
        'cancelReadRows':cancelled_read.get('rows'),
        'outsiderDenied':aggregate_certificate['outsiderDenied']}
        if certificate_mode else None)}
