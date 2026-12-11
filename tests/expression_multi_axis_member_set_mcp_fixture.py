"""Real signed-MCP v30 publication and restart-readback journey."""
from __future__ import annotations

import asyncio
import secrets


def _targets(four=False):
    result = [
        {'dimensionId': 'Scenario', 'memberIds': ['Plan', 'Forecast']},
        {'dimensionId': 'Region', 'memberIds': ['South', 'West']},
        {'dimensionId': 'Channel', 'memberIds': ['Online', 'Retail']}]
    if four:
        result.append({'dimensionId': 'Point',
                       'memberIds': ['TargetA', 'TargetB']})
    return result


async def qualify(issuer, private, workspace, *, client, call, token, program,
                  published, compose):
    operator = token(private, issuer, 'epm-disposable-mcp', 'operator')
    author = token(private, issuer, 'epm-disposable-mcp', 'v30-author')
    outsider = token(private, issuer, 'epm-disposable-mcp', 'v30-outsider')
    app = 'signed-v30-multi-axis-' + secrets.token_hex(4)
    async with client(5192, operator) as lifecycle:
        await call(lifecycle, 'execute_v2_workspace_program', {
            'program': program('workspace.application.create', {
                'applicationId': app, 'name': 'Signed v30 ' + app,
                'kind': 'blank'}), 'idempotency_key': 'v30-create-' + app})
    scope = {'workspace_id': workspace, 'application_id': app}
    revision = 0
    async with client(5194, operator) as admin:
        for dimension, members in (
                ('Scenario', ('Actual', 'Plan', 'Forecast')),
                ('Region', ('North', 'South', 'West')),
                ('Channel', ('Direct', 'Online', 'Retail')),
                ('Point', ('Source', 'TargetA', 'TargetB'))):
            await call(admin, 'execute_v2_metadata_program', {**scope,
                'program': program('metadata.dimension.create', {
                    'dimensionId': dimension, 'name': dimension,
                    'modelRole': 'Custom',
                    'expectedMetadataRevision': revision}),
                'idempotency_key': 'v30-dimension-' + dimension})
            revision += 1
            for member in members:
                await call(admin, 'execute_v2_metadata_program', {**scope,
                    'program': program('metadata.member.create', {
                        'dimensionId': dimension, 'memberId': member,
                        'name': member, 'expectedMetadataRevision': revision}),
                    'idempotency_key': 'v30-member-' + dimension + '-' + member})
                revision += 1
        await call(admin, 'set_v2_application_access', {**scope,
            'program': program('security.application.access.set', {
                'subjectId': 'v30-author', 'action': 'grant',
                'role': 'Editor'}), 'idempotency_key': 'v30-author-grant'})
        source = {'Scenario': 'Actual', 'Region': 'North',
                  'Channel': 'Direct', 'Point': 'Source'}
        raw = program('facts.numeric.batch', {'mutations': [{
            'coordinate': source, 'op': 'set',
            'value': {'type': 'AmountLiteral', 'decimal': '2.34567891'},
            'expectedChangeId': ''}]})
        preview = await call(admin, 'preview_v2_program', {**scope,
                                                           'program': raw})
        seeded = await call(admin, 'submit_v2_program', {**scope,
            'program': raw, 'preview_token': preview['previewToken'],
            'idempotency_key': 'v30-seed'})
        await published(admin, scope, seeded['jobId'])

    async def calculate(connection, key, *, four=False):
        value = program('facts.expression.calculate', {
            'sourceMembers': source, 'targetMemberSets': _targets(four),
            'expression': {'op': 'Multiply',
                'left': {'op': 'SourceAmount'},
                'right': {'op': 'RatioLiteral', 'decimal': '1.5'}},
            'resultKey': key})
        preview = await call(connection, 'preview_v2_program', {**scope,
            'program': value})
        assert preview['compilerVersion'] == 'typed-numeric-expression-v30'
        accepted = await call(connection, 'submit_v2_program', {**scope,
            'program': value, 'preview_token': preview['previewToken'],
            'idempotency_key': key})
        await published(connection, scope, accepted['jobId'])
        replay = await call(connection, 'submit_v2_program', {**scope,
            'program': value, 'preview_token': preview['previewToken'],
            'idempotency_key': key})
        assert replay['jobId'] == accepted['jobId'] and replay['duplicate']
        return accepted

    async with client(5194, outsider) as denied:
        probe = program('facts.expression.calculate', {
            'sourceMembers': source, 'targetMemberSets': _targets(),
            'expression': {'op': 'SourceAmount'},
            'resultKey': 'v30.outsider.denied'})
        assert (await denied.call_tool('preview_v2_program', {
            **scope, 'program': probe})).is_error

    async with client(5194, author) as writer:
        three = await calculate(writer, 'v30.signed.three')
        four = await calculate(writer, 'v30.signed.four', four=True)
        page = (await call(writer, 'read_v2_program', {**scope,
            'program': program('facts.calculation.scan', {
                'resultKey': 'v30.signed.four', 'limit': 5})}))['result']
        rows = list(page['rows'])
        while page.get('nextCursor'):
            page = (await call(writer, 'read_v2_program', {**scope,
                'program': program('facts.calculation.scan', {
                    'cursor': page['nextCursor']})}))['result']
            rows.extend(page['rows'])
        assert len(rows) == 16
        assert {row['amount'] for row in rows} == {'3.51851836'}

    # Final authorization is checked after admission, not merely at preview.
    compose('pause', 'worker')
    try:
        async with client(5194, author) as writer:
            fenced_program = program('facts.expression.calculate', {
                'sourceMembers': source, 'targetMemberSets': _targets(),
                'expression': {'op': 'SourceAmount'},
                'resultKey': 'v30.signed.fenced'})
            fenced_preview = await call(writer, 'preview_v2_program', {**scope,
                'program': fenced_program})
            fenced = await call(writer, 'submit_v2_program', {**scope,
                'program': fenced_program,
                'preview_token': fenced_preview['previewToken'],
                'idempotency_key': 'v30-signed-fenced'})
        async with client(5194, operator) as admin:
            await call(admin, 'set_v2_application_access', {**scope,
                'program': program('security.application.access.set', {
                    'subjectId': 'v30-author', 'action': 'grant',
                    'role': 'Reader'}), 'idempotency_key': 'v30-author-read-only'})
    finally:
        compose('unpause', 'worker')
    async with client(5194, author) as writer:
        for _ in range(100):
            status = await call(writer, 'read_v2_job', {**scope,
                'job_id': fenced['jobId']})
            if status['status'] in ('failed', 'published'):
                break
            await asyncio.sleep(.2)
        assert status['status'] == 'failed', status
        assert (await writer.call_tool('read_v2_program', {**scope,
            'program': program('facts.calculation.scan', {
                'resultKey': 'v30.signed.fenced'})})).is_error

    # Standard public MCP cancellation applies while an expression job is
    # still queued.  Restore Editor, queue under a paused worker, cancel as the
    # owning subject, then prove the terminal state and absent publication.
    async with client(5194, operator) as admin:
        await call(admin, 'set_v2_application_access', {**scope,
            'program': program('security.application.access.set', {
                'subjectId': 'v30-author', 'action': 'grant',
                'role': 'Editor'}), 'idempotency_key': 'v30-author-restore'})
    compose('pause', 'worker')
    try:
        async with client(5194, author) as writer:
            cancelled_program = program('facts.expression.calculate', {
                'sourceMembers': source, 'targetMemberSets': _targets(),
                'expression': {'op': 'SourceAmount'},
                'resultKey': 'v30.signed.cancelled'})
            cancelled_preview = await call(writer, 'preview_v2_program', {
                **scope, 'program': cancelled_program})
            cancelled = await call(writer, 'submit_v2_program', {**scope,
                'program': cancelled_program,
                'preview_token': cancelled_preview['previewToken'],
                'idempotency_key': 'v30-signed-cancelled'})
            cancel_state = await call(writer, 'cancel_v2_job', {**scope,
                'job_id': cancelled['jobId']})
            assert cancel_state['status'] == 'cancelled', cancel_state
    finally:
        compose('unpause', 'worker')
    async with client(5194, author) as writer:
        cancelled_state = await call(writer, 'read_v2_job', {**scope,
            'job_id': cancelled['jobId']})
        assert cancelled_state['status'] == 'cancelled', cancelled_state
        assert (await writer.call_tool('read_v2_program', {**scope,
            'program': program('facts.calculation.scan', {
                'resultKey': 'v30.signed.cancelled'})})).is_error
    return {'applicationId': app, 'threeAxisJobId': three['jobId'],
        'fourAxisJobId': four['jobId'], 'fourAxisRows': 16,
        'exactAmount': '3.51851836', 'outsiderDenied': True,
        'replayExact': True, 'authorizationFenceAtomic': True,
        'publicCancellationAtomic': True,
        'cancelledJobId': cancelled['jobId']}


async def readback(issuer, private, workspace, evidence, *, client, call,
                   token, program):
    assertion = token(private, issuer, 'epm-disposable-mcp', 'operator')
    scope = {'workspace_id': workspace,
             'application_id': evidence['applicationId']}
    async with client(5194, assertion) as admin:
        page = (await call(admin, 'read_v2_program', {**scope,
            'program': program('facts.calculation.scan', {
                'resultKey': 'v30.signed.four', 'limit': 5})}))['result']
        rows = list(page['rows'])
        while page.get('nextCursor'):
            page = (await call(admin, 'read_v2_program', {**scope,
                'program': program('facts.calculation.scan', {
                    'cursor': page['nextCursor']})}))['result']
            rows.extend(page['rows'])
    assert len(rows) == 16
    assert {row['amount'] for row in rows} == {'3.51851836'}
    return {'routerRestartReadback': True, 'rows': len(rows)}
