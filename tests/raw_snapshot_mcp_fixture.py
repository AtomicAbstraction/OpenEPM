"""Signed raw-source membership and original cursor recovery after later writes."""
import secrets

_PINS = {}


def values(rows):
    return {r['members']['Metric']: (r['kind'], r['amount'], r['text']) for r in rows}


async def qualify(issuer, private, workspace, *, client, call, token, program, published, compose):
    app = 'signed-raw-snapshot-' + secrets.token_hex(4)
    scope = {'workspace_id': workspace, 'application_id': app}
    operator = token(private, issuer, 'epm-disposable-mcp', 'operator')
    async with client(5192, operator) as lifecycle:
        await call(lifecycle, 'execute_v2_workspace_program', {'program': program('workspace.application.create', {
            'applicationId': app, 'name': app, 'kind': 'blank'}), 'idempotency_key': 'raw-create-'+app})
    members = ['Source', 'CalculatedOnly', 'NumericClear', 'TextClear', 'EmptyText']
    async with client(5194, operator) as admin:
        rev = 0
        for fn, args in [('metadata.dimension.create', {'dimensionId': 'Metric', 'name': 'Metric', 'modelRole': 'Custom'})] + [
                ('metadata.member.create', {'dimensionId': 'Metric', 'memberId': m, 'name': m}) for m in members]:
            await call(admin, 'execute_v2_metadata_program', {**scope, 'program': program(fn, {
                **args, 'expectedMetadataRevision': rev}), 'idempotency_key': 'raw-meta-'+str(rev)})
            rev += 1
        async def job(fn, args, key):
            raw = program(fn, args)
            preview = await call(admin, 'preview_v2_program', {**scope, 'program': raw})
            result = await call(admin, 'submit_v2_program', {**scope, 'program': raw,
                'preview_token': preview['previewToken'], 'idempotency_key': key})
            await published(admin, scope, result['jobId'])
            return result
        async def batch(fn, data, ids, key):
            text = fn == 'facts.text.batch'
            await job(fn, {'mutations': [{'coordinate': {'Metric': m}, 'op': 'clear' if v is None else 'set',
                'expectedChangeId': ids.get(m, ''), **({} if v is None else {'value': {'type': 'TextLiteral', 'text': v}
                    if text else {'type': 'AmountLiteral', 'decimal': v}})} for m, v in data.items()]}, key)
        await batch('facts.numeric.batch', {'Source': '0', 'NumericClear': '7'}, {}, 'raw-numeric-first')
        await batch('facts.text.batch', {'TextClear': '', 'EmptyText': ''}, {}, 'raw-text-first')
        calc = await job('facts.expression.calculate', {'sourceMembers': {'Metric': 'Source'},
            'targetMembers': {'Metric': 'CalculatedOnly'}, 'expression': {'op': 'SourceAmount'},
            'resultKey': 'raw.calculated.only'}, 'raw-calculation')
        original = (await call(admin, 'read_v2_program', {**scope, 'program': program('facts.cube.scan', {
            'members': {}, 'includeMissing': True})}))['result']
        assert set(values(original['rows'])) == {'Source', 'NumericClear', 'TextClear', 'EmptyText'}
        numeric_ids = {r['members']['Metric']: r['numericChangeId'] for r in original['rows']}
        text_ids = {r['members']['Metric']: r['textChangeId'] for r in original['rows']}
        await batch('facts.numeric.batch', {'NumericClear': None}, numeric_ids, 'raw-numeric-clear')
        await batch('facts.text.batch', {'TextClear': None}, text_ids, 'raw-text-clear')
        await call(admin, 'set_v2_application_access', {**scope, 'program': program('security.application.access.set', {
            'subjectId': 'raw-snapshot-view', 'action': 'grant', 'role': 'Reader'}), 'idempotency_key': 'raw-reader-'+app})
        caps = (await call(admin, 'read_v2_program', {**scope, 'program': program('application.capabilities.read', {})}))['result']
        assert caps['enabledCapabilities'] == []
    selection = {'grain': {'mode': 'full_coordinate', 'dimensions': ['Metric']},
        'selectors': {'Metric': {'kind': 'Members', 'memberIds': members}}, 'includeMissing': True}
    async with client(5194, token(private, issuer, 'epm-disposable-mcp', 'raw-snapshot-view')) as reader:
        async def read(fn, args):
            return (await call(reader, 'read_v2_program', {**scope, 'program': program(fn, args)}))['result']
        before = await read('facts.cube.scan', {'members': {}, 'includeMissing': True})
        expected = {'Source': ('numeric', '0.00000000', None), 'NumericClear': ('missing', None, None),
                    'TextClear': ('missing', None, None), 'EmptyText': ('text', None, '')}
        assert values(before['rows']) == expected
        selected = await read('facts.cube.select', selection)
        assert selected['rows'] == before['rows']
        first = await read('facts.cube.scan', {'members': {}, 'includeMissing': True, 'limit': 1})
        select_first = await read('facts.cube.select', {**selection, 'limit': 1})
        assert first['nextCursor'] and select_first['nextCursor']
    numeric_ids = {r['members']['Metric']: r['numericChangeId'] for r in before['rows']}
    text_ids = {r['members']['Metric']: r['textChangeId'] for r in before['rows']}
    async with client(5194, operator) as admin:
        # batch/job closures use this freshly connected admin session.
        await batch('facts.numeric.batch', {'Source': '9', 'CalculatedOnly': '99', 'NumericClear': '8'}, numeric_ids, 'raw-numeric-after')
        await batch('facts.text.batch', {'TextClear': 'new', 'EmptyText': 'changed'}, text_ids, 'raw-text-after')
    _PINS[app] = {'snapshot': before['snapshotRevision'], 'rows': before['rows'], 'first': first,
                  'selectFirst': select_first, 'selection': selection}
    result = {'applicationId': app, 'calculationJobId': calc['jobId'], 'consolidationDisabled': True,
        'rawRowsBefore': 4, 'rawRowsAfter': 5, 'calculatedOnlyExcludedBeforeRawWrite': True,
        'zeroEmptyAndBothTombstones': True, 'exactOriginalCursorsOnlyInMemory': True}
    await readback(issuer, private, workspace, result, client=client, call=call, token=token, program=program)
    return result


async def readback(issuer, private, workspace, result, *, client, call, token, program):
    scope = {'workspace_id': workspace, 'application_id': result['applicationId']}
    pins = _PINS[result['applicationId']]
    async with client(5194, token(private, issuer, 'epm-disposable-mcp', 'raw-snapshot-view')) as reader:
        async def read(fn, args):
            return (await call(reader, 'read_v2_program', {**scope, 'program': program(fn, args)}))['result']
        current = await read('facts.cube.scan', {'members': {}, 'includeMissing': True})
        assert values(current['rows']) == {'Source': ('numeric', '9.00000000', None),
            'CalculatedOnly': ('numeric', '99.00000000', None), 'NumericClear': ('numeric', '8.00000000', None),
            'TextClear': ('text', None, 'new'), 'EmptyText': ('text', None, 'changed')}
        historical = await read('facts.cube.scan', {'members': {}, 'includeMissing': True, 'snapshotRevision': pins['snapshot']})
        assert historical['rows'] == pins['rows'] and historical['source'] == 'postgres_event_history'
        selected = await read('facts.cube.select', {**pins['selection'], 'snapshotRevision': pins['snapshot']})
        assert selected['rows'] == pins['rows']
        for fn, first in [('facts.cube.scan', pins['first']), ('facts.cube.select', pins['selectFirst'])]:
            rows = list(first['rows'])
            cursor = first['nextCursor']
            while cursor:
                page = await read(fn, {'cursor': cursor})
                assert page['snapshotRevision'] == pins['snapshot']
                rows += page['rows']
                cursor = page['nextCursor']
            assert rows == pins['rows']
