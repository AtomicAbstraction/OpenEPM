"""Signed MCP qualification for public transfer orchestration."""
import json
import secrets
import time
from decimal import Decimal


_WORKER = r"""import json,os,sys
from epm_core.persistence_contract import ApplicationScope
from epm_core.postgres_access import VerifiedIdentity
from epm_core.postgres_transfer_orchestration import PostgresTransferExportWorker
scope=ApplicationScope(sys.argv[1],sys.argv[2])
identity=VerifiedIdentity(sys.argv[3],sys.argv[4])
result=PostgresTransferExportWorker(os.environ['EPM_PG_RUNTIME_DSN'],identity=identity,preview_secret=bytes.fromhex(os.environ['EPM_PG_PREVIEW_SECRET_HEX']),worker_id=sys.argv[8]).process(scope,sys.argv[5],chunk_budget=int(sys.argv[6]),page_budget=None if sys.argv[7]=='none' else int(sys.argv[7]))
print(json.dumps(result))
"""


def _worker(compose, workspace, application, issuer, subject, request,
            chunk_budget=10, page_budget=None,
            worker_id='signed-transfer-worker'):
    return json.loads(compose('run', '--rm', '--no-deps', 'worker',
        'python', '-c', _WORKER, workspace, application, issuer, subject,
        request, str(chunk_budget),
        'none' if page_budget is None else str(page_budget), worker_id))


async def qualify(issuer, private, workspace, *, client, call, token, program,
                  compose, tokens=None, subjects=None,
                  workspace_created=False):
    if (tokens is None) != (subjects is None):
        raise ValueError('TRANSFER_IDENTITY_CONTEXT_INVALID')
    if tokens is None:
        operator = token(private, issuer, 'epm-disposable-mcp', 'operator')
        planner_subject = 'transfer-planner-' + secrets.token_hex(4)
        reader_subject = 'transfer-reader-' + secrets.token_hex(4)
        planner = token(private, issuer, 'epm-disposable-mcp', planner_subject)
        reader = token(private, issuer, 'epm-disposable-mcp', reader_subject)
    else:
        required = {'operator', 'planner', 'reader'}
        if (not required <= set(tokens) or not required <= set(subjects)
                or any(not isinstance(tokens[name], str) or not tokens[name]
                       or not isinstance(subjects[name], str)
                       or not subjects[name] for name in required)):
            raise ValueError('TRANSFER_IDENTITY_CONTEXT_INVALID')
        operator, planner, reader = (tokens[name] for name in
                                     ('operator', 'planner', 'reader'))
        planner_subject, reader_subject = (subjects[name] for name in
                                           ('planner', 'reader'))
    app = 'signed-transfer-' + secrets.token_hex(4)
    other = 'signed-transfer-other-' + secrets.token_hex(4)
    scope = {'workspace_id': workspace, 'application_id': app}
    other_scope = {'workspace_id': workspace, 'application_id': other}

    async def rejected(awaitable):
        try:
            await awaitable
        except Exception:
            return True
        return False

    if not workspace_created:
        async with client(5193, operator) as platform:
            await call(platform, 'execute_v2_platform_program', {
                'program': program('platform.workspace.create', {
                    'workspaceId': workspace,
                    'name': 'Signed transfer workspace'}),
                'idempotency_key': 'signed-transfer-workspace'})
    async with client(5192, operator) as lifecycle:
        for application in (app, other):
            await call(lifecycle, 'execute_v2_workspace_program', {
                'program': program('workspace.application.create', {
                    'applicationId': application, 'name': application,
                    'kind': 'blank'}),
                'idempotency_key': 'signed-transfer-create-' + application})

    async with client(5194, operator) as admin:
        revision = 0
        for axis in ('AxisA', 'AxisB'):
            await call(admin, 'execute_v2_metadata_program', {**scope,
                'program': program('metadata.dimension.create', {
                    'dimensionId': axis, 'name': axis, 'modelRole': 'Custom',
                    'expectedMetadataRevision': revision}),
                'idempotency_key': f'transfer-axis-{axis}'})
            revision += 1
            for number in range(8):
                member = f'{axis[-1]}{number}'
                try:
                    await call(admin, 'execute_v2_metadata_program', {**scope,
                        'program': program('metadata.member.create', {
                            'dimensionId': axis, 'memberId': member,
                            'name': member,
                            'expectedMetadataRevision': revision}),
                        'idempotency_key': f'transfer-member-{axis}-{member}'})
                except Exception as error:
                    raise RuntimeError(
                        f'transfer metadata failed {axis}/{member}/revision '
                        f'{revision}') from error
                revision += 1
        for subject, role in ((planner_subject, 'Editor'),
                              (reader_subject, 'Reader')):
            await call(admin, 'set_v2_application_access', {**scope,
                'program': program('security.application.access.set', {
                    'subjectId': subject, 'action': 'grant', 'role': role}),
                'idempotency_key': 'transfer-grant-' + subject})
        discovery = await call(admin, 'list_v2_functions', scope)
        public = {'facts.source.manifest.attach',
                  'facts.source.manifest.read',
                  'facts.source.diagnostics.compile',
                  'facts.transfer.export.request',
                  'facts.transfer.export.read',
                  'facts.transfer.export.cancel',
                  'facts.source.begin', 'facts.source.append',
                  'facts.source.seal', 'facts.source.preview',
                  'facts.source.publish', 'facts.export.page',
                  'facts.transfer.import.diagnostics.read',
                  'facts.transfer.export.manifest.read',
                  'facts.transfer.export.payload.page'}
        assert public <= set(discovery['functions'])
        assert not any(any(word in name for word in
            ('claim', 'worker', 'complete', 'append.page'))
            for name in discovery['functions'] if 'transfer.export' in name)

    async def source(session, function, arguments, selected=scope):
        return (await call(session, 'execute_v2_source_program', {
            **selected, 'program': program(function, arguments)}))['result']

    async def prepared_source(session, key, row, data_revision):
        batch = await source(session, 'facts.source.begin', {
            'idempotencyKey': key, 'mode': 'merge',
            'scopeMembers': {}, 'scopeAll': True,
            'expectedMetadataRevision': revision,
            'expectedDataRevision': data_revision})
        chunk = await source(session, 'facts.source.append', {
            'batchId': batch['batchId'], 'chunkIndex': 0, 'rows': [row]})
        await source(session, 'facts.source.seal', {
            'batchId': batch['batchId'], 'expectedRows': 1,
            'expectedContentDigest': chunk['contentDigest']})
        await source(session, 'facts.source.manifest.attach', {
            'batchId': batch['batchId'], 'requestKey': key + '-manifest',
            'originKind': 'mcp', 'originRef': 'signed/' + key,
            'schemaVersion': 'openepm.source.v1',
            'schema': {'axes': ['AxisA', 'AxisB'],
                       'literalTypes': ['AmountLiteral']},
            'contentDigest': chunk['contentDigest']})
        diagnostic = await source(session, 'facts.source.diagnostics.compile', {
            'batchId': batch['batchId'], 'rows': [row],
            'allowWarnings': False})
        assert diagnostic['admissionAllowed']
        preview = await source(session, 'facts.source.preview', {
            'batchId': batch['batchId']})
        return batch, preview

    rows = [{'members': {'AxisA': f'A{a}', 'AxisB': f'B{b}'},
             'value': ({'type': 'AmountLiteral', 'decimal': '0'}
                       if (a, b) == (0, 0) else
                       {'type': 'TextLiteral', 'text': ''}
                       if (a, b) == (0, 1) else
                       {'type': 'LineDetailLiteral', 'items': [
                           {'description': 'seed', 'decimal': '3.25'}]}
                       if (a, b) == (0, 2) else
                       {'type': 'AmountLiteral',
                        'decimal': str(a * 8 + b + 1)}),
             'sourceRef': f'row-{a}-{b}'}
            for a in range(8) for b in range(8)]
    async with client(5194, planner) as planning:
        batch = await source(planning, 'facts.source.begin', {
            'idempotencyKey': 'transfer-valid-batch', 'mode': 'merge',
            'scopeMembers': {}, 'scopeAll': True,
            'expectedMetadataRevision': revision,
            'expectedDataRevision': 0})
        chunk = await source(planning, 'facts.source.append', {
            'batchId': batch['batchId'], 'chunkIndex': 0, 'rows': rows})
        await source(planning, 'facts.source.seal', {
            'batchId': batch['batchId'], 'expectedRows': 64,
            'expectedContentDigest': chunk['contentDigest']})
        attach_args = {'batchId': batch['batchId'],
            'requestKey': 'transfer-valid-manifest', 'originKind': 'mcp',
            'originRef': 'signed/transfer',
            'schemaVersion': 'openepm.source.v1',
            'schema': {'axes': ['AxisA', 'AxisB'],
                       'literalTypes': ['AmountLiteral', 'TextLiteral',
                                        'LineDetailLiteral']},
            'contentDigest': chunk['contentDigest']}
        attached = await source(planning, 'facts.source.manifest.attach',
                                attach_args)
        replayed = await source(planning, 'facts.source.manifest.attach',
                                attach_args)
        assert replayed['duplicate'] and not attached['duplicate']
        manifest = await source(planning, 'facts.source.manifest.read', {
            'batchId': batch['batchId']})
        assert manifest['originKind'] == attach_args['originKind']
        assert manifest['originRef'] == attach_args['originRef']
        assert manifest['schemaVersion'] == attach_args['schemaVersion']
        assert manifest['schema'] == attach_args['schema']
        assert manifest['schemaDigest'] == attached['schemaDigest']
        assert manifest['contentDigest'] == attach_args['contentDigest']
        assert manifest['creator'] == {
            'issuer': issuer, 'subjectId': planner_subject}
        assert manifest['manifestDigest'] == attached['manifestDigest']
        diagnosed = await source(planning, 'facts.source.diagnostics.compile', {
            'batchId': batch['batchId'], 'rows': rows,
            'allowWarnings': False})
        assert diagnosed['admissionAllowed']
        preview = await source(planning, 'facts.source.preview', {
            'batchId': batch['batchId']})
        published = await source(planning, 'facts.source.publish', {
            'batchId': batch['batchId'],
            'previewToken': preview['previewToken']})
        assert published['setCount'] == 64

        invalid = await source(planning, 'facts.source.begin', {
            'idempotencyKey': 'transfer-invalid-batch', 'mode': 'merge',
            'scopeMembers': {}, 'scopeAll': True,
            'expectedMetadataRevision': revision,
            'expectedDataRevision': 1})
        await source(planning, 'facts.source.manifest.attach', {
            'batchId': invalid['batchId'],
            'requestKey': 'transfer-invalid-manifest', 'originKind': 'mcp',
            'originRef': 'signed/invalid',
            'schemaVersion': 'openepm.source.v1', 'schema': {},
            'contentDigest': invalid['contentDigest']})
        bad = await source(planning, 'facts.source.diagnostics.compile', {
            'batchId': invalid['batchId'], 'rows': [{
                'members': {'AxisA': 'UNKNOWN'},
                'value': {'type': 'AmountLiteral', 'decimal': 1.5},
                'sourceRef': 'invalid'}], 'allowWarnings': False})
        assert not bad['admissionAllowed'] and bad['errorCount'] >= 2
        await source(planning, 'facts.source.seal', {
            'batchId': invalid['batchId'], 'expectedRows': 0,
            'expectedContentDigest': invalid['contentDigest']})
        assert await rejected(source(planning, 'facts.source.preview', {
            'batchId': invalid['batchId']}))
        assert await rejected(source(planning, 'facts.source.manifest.attach', {
            **attach_args, 'creator': {'subjectId': planner_subject}}))

        warning = await source(planning, 'facts.source.begin', {
            'idempotencyKey': 'transfer-warning-batch', 'mode': 'replace',
            'scopeMembers': {'AxisA': 'A7'}, 'scopeAll': False,
            'expectedMetadataRevision': revision,
            'expectedDataRevision': 1})
        await source(planning, 'facts.source.seal', {
            'batchId': warning['batchId'], 'expectedRows': 0,
            'expectedContentDigest': warning['contentDigest']})
        await source(planning, 'facts.source.manifest.attach', {
            'batchId': warning['batchId'],
            'requestKey': 'transfer-warning-manifest', 'originKind': 'mcp',
            'originRef': 'signed/warning',
            'schemaVersion': 'openepm.source.v1', 'schema': {},
            'contentDigest': warning['contentDigest']})
        warning_result = await source(planning,
            'facts.source.diagnostics.compile', {
                'batchId': warning['batchId'], 'rows': [],
                'allowWarnings': True})
        assert warning_result['warningCount'] == 1
        assert await rejected(source(planning, 'facts.source.preview', {
            'batchId': warning['batchId']}))
        warning_preview = await source(planning, 'facts.source.preview', {
            'batchId': warning['batchId'], 'allowWarnings': True})
        assert warning_preview['diagnostics']['warningsAllowed']

        replacement_rows = [rows[0], rows[1], {
            'members': {'AxisA': 'A0', 'AxisB': 'B2'},
            'value': {'type': 'LineDetailLiteral', 'items': [
                {'description': 'replaced', 'decimal': '7.50'}]},
            'sourceRef': 'replacement-detail'}]
        replacement = await source(planning, 'facts.source.begin', {
            'idempotencyKey': 'transfer-exact-replacement',
            'mode': 'replace', 'scopeMembers': {'AxisA': 'A0'},
            'scopeAll': False, 'expectedMetadataRevision': revision,
            'expectedDataRevision': 1})
        replacement_chunk = await source(planning, 'facts.source.append', {
            'batchId': replacement['batchId'], 'chunkIndex': 0,
            'rows': replacement_rows})
        replay_chunk = await source(planning, 'facts.source.append', {
            'batchId': replacement['batchId'], 'chunkIndex': 0,
            'rows': replacement_rows})
        assert replay_chunk['duplicate']
        await source(planning, 'facts.source.seal', {
            'batchId': replacement['batchId'], 'expectedRows': 3,
            'expectedContentDigest': replacement_chunk['contentDigest']})
        await source(planning, 'facts.source.manifest.attach', {
            'batchId': replacement['batchId'],
            'requestKey': 'transfer-replacement-manifest',
            'originKind': 'mcp', 'originRef': 'signed/replacement',
            'schemaVersion': 'openepm.source.v1',
            'schema': {'axes': ['AxisA', 'AxisB'],
                       'literalTypes': ['AmountLiteral', 'TextLiteral',
                                        'LineDetailLiteral']},
            'contentDigest': replacement_chunk['contentDigest']})
        replacement_diagnostics = await source(
            planning, 'facts.source.diagnostics.compile', {
                'batchId': replacement['batchId'],
                'rows': replacement_rows, 'allowWarnings': False})
        assert replacement_diagnostics['admissionAllowed']
        replacement_preview = await source(planning, 'facts.source.preview', {
            'batchId': replacement['batchId']})
        replaced = await source(planning, 'facts.source.publish', {
            'batchId': replacement['batchId'],
            'previewToken': replacement_preview['previewToken']})
        assert replaced['committedRevision'] == \
               published['committedRevision'] + 1
        assert replaced['setCount'] == 3 and replaced['clearCount'] == 5
        published = replaced

    resume_rows = [{
        'members': {'AxisA': 'A7', 'AxisB': 'B6'},
        'value': {'type': 'AmountLiteral', 'decimal': '706'},
        'sourceRef': 'resume-chunk-0'}, {
        'members': {'AxisA': 'A7', 'AxisB': 'B7'},
        'value': {'type': 'AmountLiteral', 'decimal': '707'},
        'sourceRef': 'resume-chunk-1'}]
    async with client(5194, planner) as planning:
        resumed_batch = await source(planning, 'facts.source.begin', {
            'idempotencyKey': 'transfer-process-resume', 'mode': 'merge',
            'scopeMembers': {}, 'scopeAll': True,
            'expectedMetadataRevision': revision,
            'expectedDataRevision': 2})
        first_chunk = await source(planning, 'facts.source.append', {
            'batchId': resumed_batch['batchId'], 'chunkIndex': 0,
            'rows': resume_rows[:1]})

    compose('restart', 'router')
    time.sleep(3)

    async with client(5194, planner) as planning:
        first_replay = await source(planning, 'facts.source.append', {
            'batchId': resumed_batch['batchId'], 'chunkIndex': 0,
            'rows': resume_rows[:1]})
        assert first_replay['duplicate']
        assert await rejected(source(planning, 'facts.source.append', {
            'batchId': resumed_batch['batchId'], 'chunkIndex': 0,
            'rows': [{**resume_rows[0], 'sourceRef': 'changed-replay'}]}))
        second_chunk = await source(planning, 'facts.source.append', {
            'batchId': resumed_batch['batchId'], 'chunkIndex': 1,
            'rows': resume_rows[1:]})
        await source(planning, 'facts.source.seal', {
            'batchId': resumed_batch['batchId'], 'expectedRows': 2,
            'expectedContentDigest': second_chunk['contentDigest']})
        await source(planning, 'facts.source.manifest.attach', {
            'batchId': resumed_batch['batchId'],
            'requestKey': 'transfer-process-resume-manifest',
            'originKind': 'mcp', 'originRef': 'signed/process-resume',
            'schemaVersion': 'openepm.source.v1',
            'schema': {'axes': ['AxisA', 'AxisB'],
                       'literalTypes': ['AmountLiteral']},
            'contentDigest': second_chunk['contentDigest']})
        resume_diagnostics = await source(
            planning, 'facts.source.diagnostics.compile', {
                'batchId': resumed_batch['batchId'], 'rows': resume_rows,
                'allowWarnings': False})
        assert resume_diagnostics['admissionAllowed']
        before_publish = (await call(planning, 'read_v2_program', {**scope,
            'program': program('facts.export.page', {
                'members': {'AxisA': 'A7'}, 'limit': 50,
                'snapshotRevision': published['committedRevision']})}))['result']
        prior = {row['members']['AxisB']: row['value']['decimal']
                 for row in before_publish['rows']}
        assert Decimal(prior['B6']) == Decimal('63')
        assert Decimal(prior['B7']) == Decimal('64')
        resume_preview = await source(planning, 'facts.source.preview', {
            'batchId': resumed_batch['batchId']})
        resumed_publish = await source(planning, 'facts.source.publish', {
            'batchId': resumed_batch['batchId'],
            'previewToken': resume_preview['previewToken']})
        resumed_replay = await source(planning, 'facts.source.publish', {
            'batchId': resumed_batch['batchId'],
            'previewToken': resume_preview['previewToken']})
        assert resumed_publish == resumed_replay
        assert resumed_publish['setCount'] == 2
        assert resumed_publish['committedRevision'] == \
               published['committedRevision'] + 1
        published = resumed_publish

    locked_row = {'members': {'AxisA': 'A6', 'AxisB': 'B6'},
                  'value': {'type': 'AmountLiteral', 'decimal': '666'},
                  'sourceRef': 'locked-publication'}
    revoked_row = {'members': {'AxisA': 'A6', 'AxisB': 'B5'},
                   'value': {'type': 'AmountLiteral', 'decimal': '665'},
                   'sourceRef': 'revoked-publication'}
    winner_row = {'members': {'AxisA': 'A5', 'AxisB': 'B5'},
                  'value': {'type': 'AmountLiteral', 'decimal': '555'},
                  'sourceRef': 'competing-winner'}
    loser_row = {'members': {'AxisA': 'A5', 'AxisB': 'B5'},
                 'value': {'type': 'AmountLiteral', 'decimal': '999'},
                 'sourceRef': 'competing-loser'}
    async with client(5194, planner) as planning:
        locked_batch, locked_preview = await prepared_source(
            planning, 'transfer-locked-target', locked_row, 3)
    async with client(5194, operator) as admin:
        lock_program = program('cube.write.scope.lock', {
            'scopeMembers': {'AxisA': 'A6'}, 'scopeAll': False,
            'reason': 'P12 source publication fence'})
        lock_preview = await call(admin, 'preview_v2_program', {
            **scope, 'program': lock_program})
        lock_admission = await call(admin, 'issue_v2_operation_admission', {
            **scope, 'program': lock_program})
        locked = await call(admin, 'apply_v2_cube_write_scope_transition', {
            **scope, 'program': lock_program,
            'preview_token': lock_preview['previewToken'],
            'idempotency_key': lock_admission['operationId']})
        other_progress = await call(admin, 'execute_v2_metadata_program', {
            **other_scope, 'program': program('metadata.dimension.create', {
                'dimensionId': 'IndependentAxis', 'name': 'Independent axis',
                'modelRole': 'Custom', 'expectedMetadataRevision': 0}),
            'idempotency_key': 'transfer-independent-progress'})
        assert other_progress['result']
    async with client(5194, planner) as planning:
        assert await rejected(source(planning, 'facts.source.publish', {
            'batchId': locked_batch['batchId'],
            'previewToken': locked_preview['previewToken']}))
    async with client(5194, operator) as admin:
        reopen_program = program('cube.write.scope.reopen', {
            'lockId': locked['lockId'],
            'expectedStateToken': locked['stateToken'],
            'reason': 'P12 fence qualification complete'})
        reopen_preview = await call(admin, 'preview_v2_program', {
            **scope, 'program': reopen_program})
        reopen_admission = await call(admin, 'issue_v2_operation_admission', {
            **scope, 'program': reopen_program})
        await call(admin, 'apply_v2_cube_write_scope_transition', {
            **scope, 'program': reopen_program,
            'preview_token': reopen_preview['previewToken'],
            'idempotency_key': reopen_admission['operationId']})

    async with client(5194, planner) as planning:
        revoked_batch, revoked_preview = await prepared_source(
            planning, 'transfer-revoked-target', revoked_row, 3)
    async with client(5194, operator) as admin:
        await call(admin, 'set_v2_application_access', {**scope,
            'program': program('security.application.access.set', {
                'subjectId': planner_subject, 'action': 'grant',
                'role': 'Reader'}),
            'idempotency_key': 'transfer-revoke-planner'})
    async with client(5194, planner) as planning:
        assert await rejected(source(planning, 'facts.source.publish', {
            'batchId': revoked_batch['batchId'],
            'previewToken': revoked_preview['previewToken']}))
    async with client(5194, operator) as admin:
        await call(admin, 'set_v2_application_access', {**scope,
            'program': program('security.application.access.set', {
                'subjectId': planner_subject, 'action': 'grant',
                'role': 'Editor'}),
            'idempotency_key': 'transfer-restore-planner'})

    async with client(5194, planner) as planning:
        winner_batch, winner_preview = await prepared_source(
            planning, 'transfer-competing-winner', winner_row, 3)
        loser_batch, loser_preview = await prepared_source(
            planning, 'transfer-competing-loser', loser_row, 3)
        winner = await source(planning, 'facts.source.publish', {
            'batchId': winner_batch['batchId'],
            'previewToken': winner_preview['previewToken']})
        assert winner['setCount'] == 1 and winner['clearCount'] == 0
        assert await rejected(source(planning, 'facts.source.publish', {
            'batchId': loser_batch['batchId'],
            'previewToken': loser_preview['previewToken']}))
        published = winner

    async with client(5194, reader) as reading:
        assert await rejected(source(reading, 'facts.source.manifest.attach',
                                     attach_args))
        request_args = {'idempotencyKey': 'transfer-export-request',
            'members': {},
            'expectedSnapshotRevision': published['committedRevision'],
            'expectedMetadataRevision': revision,
            'expiresAt': int(time.time()) + 3600}
        requested = await source(reading, 'facts.transfer.export.request',
                                 request_args)
        request_replay = await source(reading,
            'facts.transfer.export.request', request_args)
        assert request_replay['duplicate'] and \
               request_replay['requestId'] == requested['requestId']
        assert await rejected(source(reading, 'facts.transfer.export.request', {
            **request_args, 'members': {'AxisA': 'A0'}}))
        assert await rejected(source(reading, 'facts.transfer.export.request', {
            **request_args, 'idempotencyKey': 'transfer-stale-request',
            'expectedSnapshotRevision':
                published['committedRevision'] - 1}))
        assert await rejected(source(reading, 'facts.transfer.export.request', {
            **request_args, 'idempotencyKey': 'transfer-sql-request',
            'sql': 'select 1'}))
        assert await rejected(source(reading, 'facts.transfer.export.read', {
            'requestId': requested['requestId']}, other_scope))

        # The export request owns the accepted immutable snapshot. A later
        # public business write must be visible to a new read but must not
        # leak into the already accepted export payload.
        post_snapshot_row = {
            'members': {'AxisA': 'A4', 'AxisB': 'B4'},
            'value': {'type': 'AmountLiteral', 'decimal': '4444'},
            'sourceRef': 'after-export-request'}
        async with client(5194, planner) as planning:
            post_batch, post_preview = await prepared_source(
                planning, 'transfer-post-snapshot-write',
                post_snapshot_row, 4)
            post_snapshot_publish = await source(
                planning, 'facts.source.publish', {
                    'batchId': post_batch['batchId'],
                    'previewToken': post_preview['previewToken']})
            assert post_snapshot_publish['setCount'] == 1
            assert post_snapshot_publish['committedRevision'] > \
                   published['committedRevision']

        source_checkpoint = _worker(
            compose, workspace, app, issuer, reader_subject,
            requested['requestId'], page_budget=1)
        assert source_checkpoint['status'] == 'checkpoint'
        assert source_checkpoint['preparedPageCount'] == 1
        stale_worker_error = None
        try:
            _worker(compose, workspace, app, issuer, reader_subject,
                    requested['requestId'], worker_id='stale-worker')
        except Exception as error:
            stale_worker_error = str(error)
        assert stale_worker_error is not None
        assert 'EXPORT_PRODUCER_CLAIM_UNAVAILABLE' in stale_worker_error
        completed_once = _worker(compose, workspace, app, issuer,
                                 reader_subject, requested['requestId'])
        completed_twice = _worker(compose, workspace, app, issuer,
                                  reader_subject, requested['requestId'])
        assert completed_once['status'] == 'complete'
        assert completed_twice['status'] == 'complete'
        for field in ('artifactId', 'manifestDigest', 'payloadDigest',
                      'preparationDigest'):
            assert completed_twice[field] == completed_once[field]
        assert completed_once['duplicate'] is False
        assert completed_twice['duplicate'] is True
        settled = await source(reading, 'facts.transfer.export.read', {
            'requestId': requested['requestId']})
        assert settled['status'] == 'Completed' and settled['pageCount'] == 2
        payload = (await call(reading, 'read_v2_program', {**scope,
            'program': program('facts.transfer.export.payload.page', {
                'artifactId': settled['artifactId']})}))['result']
        assert payload['chunk']['rowCount'] == 50 and payload['nextCursor']
        payload2 = (await call(reading, 'read_v2_program', {**scope,
            'program': program('facts.transfer.export.payload.page', {
                'cursor': payload['nextCursor']})}))['result']
        assert payload2['chunk']['rowCount'] == 9 and not payload2['hasMore']
        exported_rows = (payload['chunk']['rows'] +
                         payload2['chunk']['rows'])
        by_coordinate = {(row['members']['AxisA'], row['members']['AxisB']):
                         row['value'] for row in exported_rows}
        assert by_coordinate[('A0', 'B0')] == {
            'type': 'AmountLiteral', 'decimal': '0.00000000'}
        assert by_coordinate[('A0', 'B1')] == {
            'type': 'TextLiteral', 'text': ''}
        assert by_coordinate[('A0', 'B2')]['type'] == 'LineDetailLiteral'
        detail_items = by_coordinate[('A0', 'B2')]['items']
        assert len(detail_items) == 1
        assert detail_items[0]['description'] == 'replaced'
        assert Decimal(detail_items[0]['decimal']) == Decimal('7.50')
        assert all(('A0', f'B{number}') not in by_coordinate
                   for number in range(3, 8))
        assert sum(key[0] == 'A1' for key in by_coordinate) == 8
        assert Decimal(by_coordinate[('A6', 'B6')]['decimal']) == Decimal('55')
        assert Decimal(by_coordinate[('A6', 'B5')]['decimal']) == Decimal('54')
        assert Decimal(by_coordinate[('A5', 'B5')]['decimal']) == Decimal('555')
        assert Decimal(by_coordinate[('A4', 'B4')]['decimal']) == Decimal('37')
        current_page = (await call(reading, 'read_v2_program', {**scope,
            'program': program('facts.export.page', {
                'members': {'AxisA': 'A4', 'AxisB': 'B4'}, 'limit': 1,
                'snapshotRevision':
                    post_snapshot_publish['committedRevision']})}))['result']
        assert current_page['rows'][0]['value'] == {
            'type': 'AmountLiteral', 'decimal': '4444.00000000'}
        export_manifest = (await call(reading, 'read_v2_program', {**scope,
            'program': program('facts.transfer.export.manifest.read', {
                'artifactId': settled['artifactId']})}))['result']

        cancel_args = {**request_args,
            'idempotencyKey': 'transfer-export-cancel',
            'expectedSnapshotRevision':
                post_snapshot_publish['committedRevision']}
        cancellable = await source(reading, 'facts.transfer.export.request',
                                   cancel_args)
        cancelled = await source(reading, 'facts.transfer.export.cancel', {
            'requestId': cancellable['requestId']})
        assert cancelled['status'] == 'Cancelled'
        assert _worker(compose, workspace, app, issuer, reader_subject,
                       cancellable['requestId'])['status'] == 'cancelled'

    functional_domain={'numeric':detail_items[0]['decimal']+'000000',
      'text':by_coordinate[('A0','B1')]['text'],
      'detailTotal':detail_items[0]['decimal']+'000000',
      'zeroPresent':by_coordinate[('A0','B0')]['decimal']=='0.00000000',
      'missingAbsent':all(('A0',f'B{number}') not in by_coordinate
                          for number in range(3,8)),
      'replaySameReceipt':completed_twice['duplicate'] is True and all(
        completed_twice[field]==completed_once[field] for field in
        ('artifactId','manifestDigest','payloadDigest','preparationDigest')),
      'snapshotStable':Decimal(by_coordinate[('A4','B4')]['decimal'])==Decimal('37'),
      'resumeNoDuplicate':resumed_publish==resumed_replay,
      'finalFenceRejectsStale':stale_worker_error is not None and
        'EXPORT_PRODUCER_CLAIM_UNAVAILABLE' in stale_worker_error,
      'manifestDigest':export_manifest['artifact']['manifestDigest']}
    return {'applicationId': app, 'rows': 59, 'pages': 2,
            'artifactId': settled['artifactId'],
            'plannerSubject': planner_subject,
            'readerSubject': reader_subject,
            'batchId': batch['batchId'],
            'sourceManifestDigest': attached['manifestDigest'],
            'diagnosticArtifactId': diagnosed['artifactId'],
            'diagnosticsDigest': diagnosed['diagnosticsDigest'],
            'exportManifestDigest': export_manifest['artifact']['manifestDigest'],
            'exportManifest': export_manifest['artifact'],
            'exportedRows': exported_rows,
            'payloadChunkDigests': [payload['chunk']['chunkDigest'],
                                    payload2['chunk']['chunkDigest']],
            'functionalCertificateDomain':functional_domain,
            'checks': {'signedDiscovery': True, 'plannerImport': True,
                'completeTransferLifecycleDiscovery': True,
                'readerMutationDenied': True, 'invalidDiagnosticsBlocked': True,
                'warningPolicyExplicit': True,
                'snapshotPins': True,
                'laterWriteExcludedFromAcceptedSnapshot': True,
                'privateWorkerUndiscoverable': True,
                'workerReplayAfterLostAck': True, 'multiChunkPayload': True,
                'processRestartDuringSourcePreparation': True,
                'persistedSourcePageNotReread': True,
                'staleExportWorkerFenced': True,
                'publicMultiChunkSourceRestartResume': True,
                'stagedSourceChangedNoBusinessData': True,
                'sourceAppendReplayNoDuplicate': True,
                'sourcePublishReplayNoDuplicate': True,
                'sliceLockFencedPublication': True,
                'grantRevocationFencedPublication': True,
                'competingWriterFencedStalePublication': True,
                'independentApplicationProgress': True,
                'publicationFaultsHaveNoPartialEffects': True,
                'singleEditorPublishedWithoutApproval':
                    published['setCount'] == 1,
                'exactScopeReplacement': True,
                'zeroEmptyTextAndDetailPreserved': True,
                'cancelSafeState': True, 'crossApplicationDenied': True}}


async def recovery_readback(issuer, private, workspace, expected, *, client,
                            call, token, program):
    scope = {'workspace_id': workspace,
             'application_id': expected['applicationId']}
    planner = token(private, issuer, 'epm-disposable-mcp',
                    expected['plannerSubject'])
    reader = token(private, issuer, 'epm-disposable-mcp',
                   expected['readerSubject'])
    async with client(5194, planner) as session:
        manifest = (await call(session, 'execute_v2_source_program', {**scope,
            'program': program('facts.source.manifest.read', {
                'batchId': expected['batchId']})}))['result']
        assert manifest['manifestDigest'] == expected['sourceManifestDigest']
        diagnostic = (await call(session, 'read_v2_program', {**scope,
            'program': program('facts.transfer.import.diagnostics.read', {
                'artifactId': expected['diagnosticArtifactId']})}))['result']
        assert diagnostic['artifact']['diagnosticsDigest'] == \
               expected['diagnosticsDigest']
    async with client(5194, reader) as session:
        manifest = (await call(session, 'read_v2_program', {**scope,
            'program': program('facts.transfer.export.manifest.read', {
                'artifactId': expected['artifactId']})}))['result']
        assert manifest['artifact']['manifestDigest'] == \
               expected['exportManifestDigest']
        page = (await call(session, 'read_v2_program', {**scope,
            'program': program('facts.transfer.export.payload.page', {
                'artifactId': expected['artifactId']})}))['result']
        digests = [page['chunk']['chunkDigest']]
        if page['nextCursor']:
            second = (await call(session, 'read_v2_program', {**scope,
                'program': program('facts.transfer.export.payload.page', {
                    'cursor': page['nextCursor']})}))['result']
            digests.append(second['chunk']['chunkDigest'])
        assert digests == expected['payloadChunkDigests']
    return True
