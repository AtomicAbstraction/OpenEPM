"""Signed recovery after disposable derived-state loss, restart and restore."""
import secrets

_PINS = {}


def _technical(compose, workspace, app):
    # Read-only checks under the real scoped nonowner runtime, not owner writes.
    code = """import os,sys,json,psycopg
from epm_core.persistence_contract import ApplicationScope
from epm_core.postgres_numeric_store import PostgresNumericFactStore
with psycopg.connect(os.environ['EPM_PG_RUNTIME_DSN']) as db:
 PostgresNumericFactStore._set_scope(db,ApplicationScope(sys.argv[1],sys.argv[2]))
 result={}
 for table in ('numeric_fact_event','text_fact_event','line_detail_event','generic_fact_event'):
  result[table]=db.execute("SELECT count(*),md5(coalesce(string_agg(to_jsonb(e)::text,'' ORDER BY to_jsonb(e)::text),'')) FROM epm."+table+" e WHERE workspace_id=%s AND application_id=%s",sys.argv[1:3]).fetchone()
 result['detail']=db.execute('SELECT total::text,jsonb_array_length(items),change_id,last_revision FROM epm.line_detail_current WHERE workspace_id=%s AND application_id=%s',sys.argv[1:3]).fetchall()
 for table in ('coordinate_member','coordinate_projection'):
  result[table]=db.execute("SELECT count(*),md5(coalesce(string_agg(to_jsonb(e)::text,'' ORDER BY to_jsonb(e)::text),'')) FROM epm."+table+" e WHERE workspace_id=%s AND application_id=%s",sys.argv[1:3]).fetchone()
 result['state']=db.execute('SELECT commit_revision,data_revision,metadata_revision,policy_revision,schema_epoch FROM epm.application_state WHERE workspace_id=%s AND application_id=%s',sys.argv[1:3]).fetchone()
 result['activeGeneration']=db.execute('SELECT active_projection_generation FROM epm.application_state WHERE workspace_id=%s AND application_id=%s',sys.argv[1:3]).fetchone()[0]
 assert not db.execute('SELECT epm.fact_reconstruction_allowed(%s,%s)',sys.argv[1:3]).fetchone()[0]
 print(json.dumps(result))
"""
    import json
    return json.loads(compose('exec', '-T', 'router', 'python', '-c', code, workspace, app))


async def qualify(issuer, private, workspace, *, client, call, token, program, published, compose):
    app = 'signed-rebuild-' + secrets.token_hex(4)
    scope = {'workspace_id': workspace, 'application_id': app}
    operator = token(private, issuer, 'epm-disposable-mcp', 'operator')
    async with client(5192, operator) as lifecycle:
        await call(lifecycle, 'execute_v2_workspace_program', {'program': program('workspace.application.create',
            {'applicationId': app, 'name': app, 'kind': 'blank'}), 'idempotency_key': 'rebuild-create-' + app})
    async with client(5194, operator) as admin:
        revision = 0
        for fn, args in [('metadata.dimension.create', {'dimensionId': 'Metric', 'name': 'Metric', 'modelRole': 'Custom'})] + [
                ('metadata.member.create', {'dimensionId': 'Metric', 'memberId': m, 'name': m})
                for m in ('Zero', 'Number', 'Empty', 'Detail', 'Cleared')]:
            await call(admin, 'execute_v2_metadata_program', {**scope, 'program': program(fn,
                {**args, 'expectedMetadataRevision': revision}), 'idempotency_key': 'rebuild-meta-' + str(revision)})
            revision += 1
        async def source(fn, args):
            return (await call(admin, 'execute_v2_source_program', {**scope, 'program': program(fn, args)}))['result']
        batch = await source('facts.source.begin', {'idempotencyKey': 'rebuild-source', 'mode': 'merge',
            'scopeMembers': {}, 'scopeAll': True, 'expectedMetadataRevision': revision, 'expectedDataRevision': 0})
        rows = []
        for member, value in [('Zero', {'type': 'AmountLiteral', 'decimal': '0'}),
                              ('Number', {'type': 'AmountLiteral', 'decimal': '7.00000001'}),
                              ('Cleared', {'type': 'AmountLiteral', 'decimal': '9'}),
                              ('Empty', {'type': 'TextLiteral', 'text': ''}),
                              ('Detail', {'type': 'LineDetailLiteral', 'items': [
                                  {'description': 'Plus', 'decimal': '1.00000001'},
                                  {'description': 'Minus', 'decimal': '-1.00000001'}]})]:
            rows.append({'members': {'Metric': member}, 'value': value, 'sourceRef': 'signed-rebuild-' + member})
        chunk = await source('facts.source.append', {'batchId': batch['batchId'], 'chunkIndex': 0, 'rows': rows})
        await source('facts.source.seal', {'batchId': batch['batchId'], 'expectedRows': len(rows),
            'expectedContentDigest': chunk['contentDigest']})
        preview = await source('facts.source.preview', {'batchId': batch['batchId']})
        await source('facts.source.publish', {'batchId': batch['batchId'], 'previewToken': preview['previewToken']})
        async def generic(fn, args, key):
            return (await call(admin, 'execute_v2_generic_fact_program', {**scope, 'program': program(fn, args),
                'idempotency_key': key}))['result']
        table = (await generic('facts.generic.table.create', {'name': 'Recovery annotations', 'shortDescription': '',
            'semanticDefinition': 'Synthetic exact JSON', 'expectedMetadataRevision': revision}, 'rebuild-table'))['tableId']
        await generic('facts.generic.value.set', {'tableId': table, 'seriesKey': 'opaque',
            'value': {'integer': 10**120, 'false': False, 'empty': '', 'array': [None, [], {}]},
            'expectedChangeId': '', 'expectedDataRevision': 1}, 'rebuild-json')
        raw_page = (await call(admin, 'read_v2_program', {**scope, 'program': program('facts.cube.scan',
            {'members': {}, 'includeMissing': True})}))['result']
        cleared = next(r for r in raw_page['rows'] if r['members']['Metric'] == 'Cleared')
        clear = program('facts.numeric.batch', {'mutations': [{'coordinate': {'Metric': 'Cleared'}, 'op': 'clear',
            'expectedChangeId': cleared['changeId']}]})
        preview = await call(admin, 'preview_v2_program', {**scope, 'program': clear})
        queued = await call(admin, 'submit_v2_program', {**scope, 'program': clear,
            'preview_token': preview['previewToken'], 'idempotency_key': 'rebuild-clear'})
        await published(admin, scope, queued['jobId'])
        await call(admin, 'set_v2_application_access', {**scope, 'program': program('security.application.access.set',
            {'subjectId': 'rebuild-view', 'action': 'grant', 'role': 'Reader'}), 'idempotency_key': 'rebuild-reader-' + app})
    pins = await _read(issuer, private, workspace, app, table, client=client, call=call, token=token, program=program)
    before = _technical(compose, workspace, app)
    assert before['detail'][0][0] == '0.00000000' and before['detail'][0][1] == 2
    # Deliberate loss ONLY in this harness-created disposable database. Business
    # setup and actual repair use signed MCP, never this owner fault injector.
    literal = lambda value: "'" + value.replace("'", "''") + "'"
    # Logical names are read-only active-generation views. Faults target only
    # this disposable application's active physical generation, never stages.
    tables = ('numeric_cell_projection', 'text_cell_projection', 'line_detail_projection',
              'generic_fact_projection', 'coordinate_projection_state', 'coordinate_member_projection')
    active = '(SELECT active_projection_generation FROM epm.application_state WHERE workspace_id=' + literal(workspace) + \
             ' AND application_id=' + literal(app) + ')'
    statements = ['BEGIN'] + ['ALTER TABLE epm.' + t + ' DISABLE TRIGGER ALL' for t in tables]
    statements += ['DELETE FROM epm.' + t + ' WHERE workspace_id=' + literal(workspace) +
                   ' AND application_id=' + literal(app) + ' AND projection_generation=' + active for t in tables]
    statements += ['ALTER TABLE epm.' + t + ' ENABLE TRIGGER ALL' for t in tables] + ['COMMIT']
    compose('exec', '-T', 'db', 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1',
        '-c', ';'.join(statements))
    async with client(5194, operator) as admin:
        raw = program('facts.projections.rebuild', {'reason': 'Recover disposable lost current projections'})
        preview = await call(admin, 'preview_v2_program', {**scope, 'program': raw})
        assert preview['workClass'] == 'long'
        accepted = await call(admin, 'submit_v2_program', {**scope, 'program': raw,
            'preview_token': preview['previewToken'], 'idempotency_key': 'rebuild-publish'})
        await published(admin, scope, accepted['jobId'])
        state = await call(admin, 'read_v2_job', {**scope, 'job_id': accepted['jobId']})
        assert state['result']['historyPreserved'] is True
        caps = (await call(admin, 'read_v2_program', {**scope, 'program': program('application.capabilities.read', {})}))['result']
        assert caps['enabledCapabilities'] == []
    after = _technical(compose, workspace, app)
    assert {k: v for k, v in before.items() if k not in ('state','activeGeneration')} == {k: v for k, v in after.items() if k not in ('state','activeGeneration')}
    assert after['state'][0] == before['state'][0] + 1 and after['state'][1:] == before['state'][1:]
    assert after['activeGeneration'] > before['activeGeneration']
    assert state['result']['targetGeneration'] == after['activeGeneration']
    _PINS[app] = {'read': pins, 'technical': after, 'raw': raw, 'preview': preview, 'job': accepted, 'table': table}
    result = {'applicationId': app, 'consolidationDisabled': True, 'allFourFamilies': True,
        'lostProjectionsRebuilt': True, 'originalHistoryAndChangeIds': True, 'nativeJSON121DigitInteger': True,
        'coordinateMembershipRebuilt': True,
        'authorizedStagedRecovery': True, 'targetGeneration': after['activeGeneration'],
        'sourceCommitRevision': before['state'][0], 'committedRevision': after['state'][0]}
    await readback(issuer, private, workspace, result, client=client, call=call, token=token, program=program)
    return result


async def _read(issuer, private, workspace, app, table, *, client, call, token, program):
    scope = {'workspace_id': workspace, 'application_id': app}
    async with client(5194, token(private, issuer, 'epm-disposable-mcp', 'rebuild-view')) as reader:
        async def read(fn, args):
            return (await call(reader, 'read_v2_program', {**scope, 'program': program(fn, args)}))['result']
        raw = await read('facts.cube.scan', {'members': {}, 'includeMissing': True})
        rows = {r['members']['Metric']: (r['kind'], r['amount'], r['text']) for r in raw['rows']}
        assert rows == {'Zero': ('numeric', '0.00000000', None), 'Number': ('numeric', '7.00000001', None),
            'Cleared': ('missing', None, None), 'Empty': ('text', None, ''), 'Detail': ('numeric', '0.00000000', None)}
        generic = await read('facts.generic.value.snapshot.scan', {'tableId': table, 'limit': 10, 'cursor': None})
        value = generic['rows'][0]['value']
        assert value['integer'] == 10**120 and type(value['false']) is bool and value['array'] == [None, [], {}]
        return {'rawRows': raw['rows'], 'genericRows': generic['rows']}


async def readback(issuer, private, workspace, result, *, client, call, token, program):
    app = result['applicationId']; pins = _PINS[app]
    actual = await _read(issuer, private, workspace, app, pins['table'], client=client, call=call, token=token, program=program)
    assert actual == pins['read']
    scope = {'workspace_id': workspace, 'application_id': app}
    async with client(5194, token(private, issuer, 'epm-disposable-mcp', 'operator')) as admin:
        replay = await call(admin, 'submit_v2_program', {**scope, 'program': pins['raw'],
            'preview_token': pins['preview']['previewToken'], 'idempotency_key': 'rebuild-publish'})
        assert replay['duplicate'] and replay['jobId'] == pins['job']['jobId'] and replay['status'] == 'published'
    async with client(5194, token(private, issuer, 'epm-disposable-mcp', 'rebuild-view')) as reader:
        try:
            await call(reader, 'preview_v2_program', {**scope, 'program': pins['raw']})
        except Exception:
            pass
        else:
            raise AssertionError('Reader unexpectedly authorized reconstruction')
