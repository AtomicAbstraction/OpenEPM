"""Signed MCP qualification for the populated-layout replacement journey.

All business-facing steps use the maintained real-Keycloak MCP harness. The
current journey observes deployment-worker progression through public reads;
retained fixed-owner snippets remain offline test subjects, not this journey's
execution path. Partial-claim recovery is qualified by the native worker suite.
"""
import json
import secrets
import time

from epm_core.populated_layout_mapping import (
    LayoutPins, SourceCoordinate, compile_populated_layout_plan,
)


def _native(compose, code, *arguments):
    return json.loads(compose('exec', '-T', 'router', 'python', '-c', code,
                              *arguments))


def _worker(compose, code, *arguments):
    return json.loads(compose('run', '--rm', '--no-deps', 'worker',
                              'python', '-c', code, *arguments))



_BUILD = r"""import json,os,sys
from epm_core.persistence_contract import ApplicationScope
from epm_core.postgres_access import durable_execution_identity
from epm_core.postgres_connection import connect_postgres
from epm_core.postgres_numeric_store import PostgresNumericFactStore
from psycopg.rows import dict_row
from epm_core.postgres_populated_layout_replacement import PostgresPopulatedLayoutReplacementWorker
from epm_core.postgres_populated_layout_materializer import PostgresPopulatedLayoutMaterializer
from epm_core.postgres_populated_layout_generation_validator import PostgresPopulatedLayoutGenerationValidator
scope=ApplicationScope(sys.argv[1],sys.argv[2]);request=sys.argv[3]
with connect_postgres(os.environ['EPM_PG_RUNTIME_DSN'],row_factory=dict_row) as db:
 db.execute('SET TRANSACTION READ ONLY')
 PostgresNumericFactStore._set_scope(db,scope)
 retained=db.execute('SELECT issuer,subject_id,verified_groups,authorization_scope_digest,token_issued_at,authority_kind FROM epm.layout_replacement_request WHERE workspace_id=%s AND application_id=%s AND request_id=%s',(scope.workspace_id,scope.application_id,request)).fetchone()
 if retained is None: raise RuntimeError('retained layout identity unavailable')
 identity=durable_execution_identity(retained)
if (identity.issuer,identity.subject_id)!=(sys.argv[4],sys.argv[5]): raise RuntimeError('retained layout identity mismatch')
claimant='signed-layout-builder'
worker=PostgresPopulatedLayoutReplacementWorker(os.environ['EPM_PG_WORKER_DSN'])
claim=worker.claim(scope,request,claimant=claimant,lease_seconds=120)
if claim is None: raise RuntimeError('replacement claim unavailable')
plan=json.loads(sys.argv[6])
for mapping in plan['coordinateMappings']:
 if not worker.stage(scope,request,claimant=claimant,claim_generation=claim['claim_generation'],source_coordinate_id=mapping['sourceCoordinateId'],target_members=mapping['targetMembers']): raise RuntimeError('stage rejected')
if not worker.settle(scope,request,claimant=claimant,claim_generation=claim['claim_generation'],outcome='Staged'): raise RuntimeError('settle rejected')
material=PostgresPopulatedLayoutMaterializer(os.environ['EPM_PG_RUNTIME_DSN'],os.environ['EPM_PG_WORKER_DSN'],identity=identity).materialize(scope,request,claimant='signed-layout-materializer',merge_policy='one_to_one')
validator=PostgresPopulatedLayoutGenerationValidator(os.environ['EPM_PG_RUNTIME_DSN'],identity=identity)
certificate=validator.validate(scope,request,merge_policy='one_to_one',affected_dependencies=[],compatibility_decisions=[])
persisted=validator.persist(scope,request,certificate)
print(json.dumps({'materialization':material,'certificate':certificate,'persisted':persisted}))
"""

_PARTIAL_BUILD = r"""import json,os,sys
from epm_core.persistence_contract import ApplicationScope
from epm_core.postgres_populated_layout_replacement import PostgresPopulatedLayoutReplacementWorker
scope=ApplicationScope(sys.argv[1],sys.argv[2]);request=sys.argv[3]
plan=json.loads(sys.argv[4]);claimant='signed-layout-builder'
worker=PostgresPopulatedLayoutReplacementWorker(os.environ['EPM_PG_WORKER_DSN'])
claim=worker.claim(scope,request,claimant=claimant,lease_seconds=120)
if claim is None: raise RuntimeError('replacement claim unavailable')
mapping=plan['coordinateMappings'][0]
if not worker.stage(scope,request,claimant=claimant,claim_generation=claim['claim_generation'],source_coordinate_id=mapping['sourceCoordinateId'],target_members=mapping['targetMembers']): raise RuntimeError('partial stage rejected')
print(json.dumps({'claimGeneration':claim['claim_generation'],'staged':1}))
"""

_RESUME_BUILD = r"""import json,os,sys
from epm_core.persistence_contract import ApplicationScope
from epm_core.postgres_access import durable_execution_identity
from epm_core.postgres_connection import connect_postgres
from epm_core.postgres_numeric_store import PostgresNumericFactStore
from psycopg.rows import dict_row
from epm_core.postgres_populated_layout_replacement import PostgresPopulatedLayoutReplacementWorker
from epm_core.postgres_populated_layout_materializer import PostgresPopulatedLayoutMaterializer
from epm_core.postgres_populated_layout_generation_validator import PostgresPopulatedLayoutGenerationValidator
scope=ApplicationScope(sys.argv[1],sys.argv[2]);request=sys.argv[3]
generation=int(sys.argv[4]);plan=json.loads(sys.argv[5])
with connect_postgres(os.environ['EPM_PG_RUNTIME_DSN'],row_factory=dict_row) as db:
 db.execute('SET TRANSACTION READ ONLY')
 PostgresNumericFactStore._set_scope(db,scope)
 retained=db.execute('SELECT issuer,subject_id,verified_groups,authorization_scope_digest,token_issued_at,authority_kind FROM epm.layout_replacement_request WHERE workspace_id=%s AND application_id=%s AND request_id=%s',(scope.workspace_id,scope.application_id,request)).fetchone()
 if retained is None: raise RuntimeError('retained layout identity unavailable')
 identity=durable_execution_identity(retained)
if (identity.issuer,identity.subject_id)!=(sys.argv[6],sys.argv[7]): raise RuntimeError('retained layout identity mismatch')
claimant='signed-layout-builder'
worker=PostgresPopulatedLayoutReplacementWorker(os.environ['EPM_PG_WORKER_DSN'])
stale=worker.stage(scope,request,claimant=claimant,claim_generation=generation+1,source_coordinate_id=plan['coordinateMappings'][1]['sourceCoordinateId'],target_members=plan['coordinateMappings'][1]['targetMembers'])
if stale: raise RuntimeError('stale worker was not fenced')
for mapping in plan['coordinateMappings'][1:]:
 if not worker.stage(scope,request,claimant=claimant,claim_generation=generation,source_coordinate_id=mapping['sourceCoordinateId'],target_members=mapping['targetMembers']): raise RuntimeError('resume stage rejected')
if not worker.settle(scope,request,claimant=claimant,claim_generation=generation,outcome='Staged'): raise RuntimeError('resume settle rejected')
material=PostgresPopulatedLayoutMaterializer(os.environ['EPM_PG_RUNTIME_DSN'],os.environ['EPM_PG_WORKER_DSN'],identity=identity).materialize(scope,request,claimant='signed-layout-materializer',merge_policy='one_to_one')
validator=PostgresPopulatedLayoutGenerationValidator(os.environ['EPM_PG_RUNTIME_DSN'],identity=identity)
certificate=validator.validate(scope,request,merge_policy='one_to_one',affected_dependencies=[],compatibility_decisions=[])
persisted=validator.persist(scope,request,certificate)
print(json.dumps({'staleWorkerFenced':not stale,'materialization':material,'certificate':certificate,'persisted':persisted}))
"""

_ACTIVATE = r"""import json,os,sys
from epm_core.persistence_contract import ApplicationScope
from epm_core.postgres_populated_layout_activation import PostgresPopulatedLayoutActivator
scope=ApplicationScope(sys.argv[1],sys.argv[2]);activation=sys.argv[3]
worker=PostgresPopulatedLayoutActivator(os.environ['EPM_PG_WORKER_DSN'],os.environ['EPM_PG_RUNTIME_DSN'])
claim=worker.claim(scope,activation,claimant='signed-layout-activator',lease_seconds=120)
if claim is None: raise RuntimeError('activation claim unavailable')
result=worker.publish(scope,activation,claimant='signed-layout-activator',claim_generation=claim['claim_generation'])
print(json.dumps(result))
"""


# The retained worker snippets above remain fixed-owner unit-test subjects.
# This current signed journey never invokes them: the deployment worker owns
# every newly admitted phase. Partial-claim races are qualified natively.
_REQUIRED_AXES = ('Account', 'Entity', 'Year', 'Period', 'View', 'Value', 'Scenario', 'DataType')
_MEMBERS = {'Account': ('Zero', 'Empty', 'Detail'), 'Entity': ('Entity-One',),
    'Year': ('Year-One',), 'Period': ('Period-One',), 'View': ('View-One',),
    'Value': ('Value-One',), 'Scenario': ('Scenario-One',), 'DataType': ('DataType-One',)}


def _require(condition, code):
    if not condition:
        raise AssertionError('SIGNED_LAYOUT_' + code)


def _seed_rows():
    base = {axis: members[0] for axis, members in _MEMBERS.items() if axis != 'Account'}
    return [
        {'members': {**base, 'Account': 'Zero'}, 'value': {'type': 'AmountLiteral', 'decimal': '0'}, 'sourceRef': 'zero'},
        {'members': {**base, 'Account': 'Empty'}, 'value': {'type': 'TextLiteral', 'text': ''}, 'sourceRef': 'empty'},
        {'members': {**base, 'Account': 'Detail'}, 'value': {'type': 'LineDetailLiteral', 'items': [
            {'description': 'one', 'decimal': '1.25000000'},
            {'description': 'two', 'decimal': '-0.25000000'}]}, 'sourceRef': 'detail'}]


def _plan(context, *, added_axis):
    axes = context.get('sourceAxes')
    _require(context.get('format') == 'openepm-populated-layout-source-v1'
        and context.get('complete') is True and context.get('coordinateCount') == 3
        and isinstance(axes, list) and len(axes) == 8
        and {x.get('dimensionId') for x in axes} == set(_REQUIRED_AXES)
        and all(x == {'dimensionId': x['dimensionId'], 'valueKind': 'member'} for x in axes), 'SOURCE_AXES')
    rows = context.get('sourceCoordinates')
    _require(isinstance(rows, list) and len(rows) == 3
        and sorted(json.dumps(x['sourceMembers'], sort_keys=True) for x in rows)
        == sorted(json.dumps(x['members'], sort_keys=True) for x in _seed_rows()), 'SOURCE_COORDINATES')
    pins = context['pins']
    mapping = []
    added_dimension_id = 'Department' if added_axis else None
    added_members = {value: 'Department-' + value for value in _MEMBERS['Account']}
    for row in rows:
        target = dict(row['sourceMembers'])
        if added_axis:
            target[added_dimension_id] = added_members[target['Account']]
        mapping.append({'sourceCoordinateId': row['sourceCoordinateId'],
            'sourceMembers': row['sourceMembers'], 'targetMembers': target})
    target_axes = [dict(x) for x in axes]
    metadata = None
    if added_axis:
        target_axes.append({'dimensionId': added_dimension_id, 'valueKind': 'member'})
        metadata = {'dimension': {'dimensionId': added_dimension_id, 'name': added_dimension_id,
            'modelRole': 'Custom', 'shortDescription': '', 'detailedDescription': '',
            'members': [{'memberId': member, 'name': member, 'shortDescription': '', 'detailedDescription': ''}
                        for member in added_members.values()]}}
    plan = compile_populated_layout_plan(
        pins=LayoutPins(pins['metadataRevision'], pins['dataRevision'], pins['policyRevision'],
            pins['schemaEpoch'], pins['sourceCommitRevision']),
        source_axes=axes, target_axes=target_axes,
        axis_mapping={x['dimensionId']: x['dimensionId'] for x in axes},
        source_coordinates=[SourceCoordinate(x['sourceCoordinateId'], x['sourceMembers']) for x in rows],
        coordinate_mappings=mapping, target_metadata=metadata).to_wire()
    arguments = {'expectedPins': pins, 'targetAxes': plan['targetAxes'],
        'axisMapping': plan['axisMapping'], 'coordinateMappings': plan['coordinateMappings']}
    if added_axis:
        arguments['targetMetadata'] = plan['targetMetadata']
    return plan, arguments


async def _admitted(session, call, program, scope, tool, function, arguments):
    intent = program(function, arguments)
    admission = await call(session, 'issue_v2_operation_admission', {**scope, 'program': intent})
    operation = admission.get('operationId')
    _require(isinstance(operation, str) and operation.startswith('oa1_'), 'ADMISSION')
    return await call(session, tool, {**scope, 'program': intent, 'idempotency_key': operation})


async def _discarded_response_recovery(read, function, arguments, identity_fields):
    """Drop a completed MCP response before the client consumes its identity.

    This is a client response-delivery fault, not a TCP outage or a database
    interruption. The fault observer retains the response only as an oracle;
    recovery receives solely the original immutable request and idempotency key.
    """
    from copy import deepcopy
    original = deepcopy(arguments)
    hidden = None
    class ResponseDiscarded(Exception):
        pass
    async def interrupted_call():
        nonlocal hidden
        hidden = await read(function, deepcopy(original))
        raise ResponseDiscarded()
    try:
        await interrupted_call()
    except ResponseDiscarded:
        pass
    recovered = await read(function, deepcopy(original))
    _require(arguments == original and isinstance(hidden, dict)
        and hidden.get('duplicate') is False and recovered.get('duplicate') is True
        and all(isinstance(hidden.get(key), str) and hidden[key]
            and recovered.get(key) == hidden[key] for key in identity_fields),
        'DISCARDED_RESPONSE_RECONCILIATION')
    return recovered, {
        'function': function, 'requestCalls': 2,
        'faultBoundary': 'completed MCP response discarded before client identity consumption',
        'recoveryInput': 'original exact request and idempotency key only',
        'originalIdentityRecovered': True, 'networkPacketLossClaimed': False,
    }


async def _typed_readback(read, *, revision, added_axis):
    """Read all three values through bounded snapshot-pinned public pages."""
    expected_schema = {'id': 'openepm.fact-transfer-page', 'version': 1,
        'coordinate': 'stable-dimension-member-map',
        'literalTypes': ['AmountLiteral', 'TextLiteral', 'LineDetailLiteral'],
        'sourceReference': 'required-stable-origin'}
    args = {'members': {}, 'limit': 2, 'snapshotRevision': revision}
    rows = []; cursors = set(); pins = None; pages = 0
    for _ in range(2):
        page = await read('facts.export.page', args); pages += 1
        _require(page.get('schema') == expected_schema
            and type(page.get('snapshotRevision')) is int and page['snapshotRevision'] == revision
            and type(page.get('metadataRevision')) is int and page['metadataRevision'] >= 0
            and type(page.get('securityRevision')) is int and page['securityRevision'] >= 0
            and isinstance(page.get('rows'), list) and 0 < len(page['rows']) <= 2
            and type(page.get('hasMore')) is bool, 'TYPED_EXPORT_PAGE')
        current = (page['snapshotRevision'], page['metadataRevision'], page['securityRevision'])
        if pins is None:
            pins = current
        _require(current == pins, 'TYPED_EXPORT_PINS')
        rows.extend(page['rows'])
        cursor = page.get('nextCursor')
        if not page['hasMore']:
            _require(cursor is None, 'TYPED_EXPORT_CURSOR')
            break
        _require(isinstance(cursor, str) and cursor and cursor not in cursors,
            'TYPED_EXPORT_CURSOR')
        cursors.add(cursor)
        args = {'limit': 2, 'cursor': cursor}
    else:
        _require(False, 'TYPED_EXPORT_INCOMPLETE')
    _require(pages == 2 and len(rows) == 3, 'TYPED_EXPORT_INCOMPLETE')
    actual = {}; references = set()
    for row in rows:
        _require(isinstance(row, dict) and set(row) == {'members', 'value', 'sourceRef'}
            and isinstance(row['members'], dict) and isinstance(row['sourceRef'], str)
            and row['sourceRef'].startswith('export:') and row['sourceRef'] not in references,
            'TYPED_EXPORT_ROW')
        references.add(row['sourceRef'])
        key = tuple(sorted(row['members'].items()))
        _require(key not in actual, 'TYPED_EXPORT_ROW')
        actual[key] = row['value']
    expected = {}
    for row in _seed_rows():
        members = dict(row['members']); account = members['Account']
        if added_axis:
            members['Department'] = 'Department-' + account
        value = row['value'] if account != 'Zero' else {'type': 'AmountLiteral', 'decimal': '0.00000000'}
        expected[tuple(sorted(members.items()))] = value
    _require(actual == expected, 'TYPED_EXPORT_VALUES')
    return {'pages': pages, 'rows': len(rows), 'snapshotRevision': revision,
        'exactCoordinatesAndLiteralKinds': True, 'exactSupportingItemsAndDescriptions': True}


async def _poll(read, *, function, identity, terminal, pending, validate,
                timeout=180, interval=.2, clock=time.monotonic, sleep=None):
    import asyncio
    sleep = asyncio.sleep if sleep is None else sleep
    deadline = clock() + timeout
    observations = []
    while True:
        _require(clock() < deadline, 'WORKER_TIMEOUT')
        result = await read(function, identity)
        _require(clock() < deadline, 'WORKER_TIMEOUT')
        validate(result)
        status = result.get('status')
        _require(status == terminal or status in pending, 'WORKER_TERMINAL_REFUSAL')
        if not observations or observations[-1] != status:
            observations.append(status)
        if status == terminal:
            return result, observations
        _require(clock() < deadline, 'WORKER_TIMEOUT')
        await sleep(interval)


def _validated(row, request, plan, preview):
    _require(row.get('requestId') == request['requestId']
        and row.get('targetGenerationId') == request['targetGenerationId']
        and row.get('planDigest') == preview['planDigest']
        and row.get('previewDigest') == preview['previewDigest']
        and row.get('pins') == plan['pins']
        and row.get('expectedCoordinateCount') == 3
        and row.get('dependencyDecisions') == []
        and row.get('automaticProgressionSupported') is True
        and row.get('errorCode') is None, 'REPLACEMENT_IDENTITY')
    if row.get('status') == 'Validated':
        certificate = row.get('certificate')
        _require(isinstance(certificate, dict) and certificate.get('activationEligible') is True
            and certificate.get('pins') == plan['pins']
            and isinstance(certificate.get('validationDigest'), str)
            and len(certificate['validationDigest']) == 64
            and all(x in '0123456789abcdef' for x in certificate['validationDigest'])
            and row.get('stagedCoordinateCount') == 3
            and isinstance(row.get('materialization'), dict)
            and row['materialization'].get('status') == 'Complete', 'CERTIFICATE')


def _activated(row, activation, request, certificate):
    _require(row.get('activationId') == activation['activationId']
        and row.get('requestId') == request['requestId']
        and row.get('targetGenerationId') == request['targetGenerationId']
        and row.get('certificate') == certificate and row.get('dependencyDecisions') == []
        and row.get('errorCode') is None, 'ACTIVATION_IDENTITY')
    if row.get('status') == 'Activated':
        receipt = row.get('receipt')
        _require(isinstance(receipt, dict) and receipt.get('activationId') == activation['activationId']
            and receipt.get('requestId') == request['requestId']
            and type(receipt.get('committedRevision')) is int and receipt['committedRevision'] >= 0
            and type(receipt.get('schemaEpoch')) is int and receipt['schemaEpoch'] == row.get('targetSchemaEpoch')
            and type(receipt.get('projectionGeneration')) is int
            and receipt['projectionGeneration'] == row.get('targetProjectionGeneration')
            and receipt.get('historyPreserved') is True, 'RECEIPT')
    else:
        _require(row.get('receipt') is None, 'PREMATURE_RECEIPT')


async def _paused_cancel(*, stop_worker, restart_worker, operation, refresh):
    # Stop only the existing run-owned service. Always resume with its existing
    # health/readiness callback, even when stop itself has an uncertain outcome.
    primary = None
    result = None
    try:
        stop_worker()
        result = await operation()
    except BaseException as error:
        primary = error
    finally:
        try:
            refresh(restart_worker())
        except BaseException:
            if primary is None:
                raise
            combined = AssertionError('SIGNED_LAYOUT_CANCEL_AND_RESTART_FAILED')
            primary_code = str(primary) if type(primary) is AssertionError else ''
            combined.primary_failure_code = (primary_code if primary_code in _FAILURE_CODES
                else 'SIGNED_LAYOUT_PUBLIC_JOURNEY_FAILED')
            raise combined from None
    if primary is not None:
        raise primary
    return result


async def _qualify_current(issuer, private, workspace, *, client, call, token, program,
                  compose, tokens=None, subjects=None, workspace_created=False,
                  added_axis=False, restart=None, stop_worker=None, restart_worker=None,
                  _progress=None):
    if not isinstance(added_axis, bool):
        raise TypeError('added_axis must be boolean')
    _require(isinstance(tokens, dict) and isinstance(subjects, dict)
        and all(isinstance(tokens.get(x), str) and tokens[x] for x in ('operator', 'planner', 'reader', 'outsider'))
        and all(isinstance(subjects.get(x), str) and subjects[x] for x in ('operator', 'planner', 'reader', 'outsider'))
        and len({subjects[x] for x in ('operator', 'planner', 'reader', 'outsider')}) == 4,
        'GOVERNED_REAL_IDENTITY_REQUIRED')
    _require(all(callable(x) for x in (restart, stop_worker, restart_worker)), 'OWNED_LIFECYCLE_REQUIRED')
    _mark(_progress, 'identity-binding')
    credentials = dict(tokens)
    def refresh(value):
        _require(isinstance(value, dict) and all(isinstance(value.get(x), str) and value[x]
            for x in ('operator', 'planner', 'reader', 'outsider')), 'REFRESHED_IDENTITY_REQUIRED')
        credentials.update({x: value[x] for x in ('operator', 'planner', 'reader', 'outsider')})
    app = 'signed-layout-replace-' + secrets.token_hex(4)
    other = 'signed-layout-other-' + secrets.token_hex(4)
    scope = {'workspace_id': workspace, 'application_id': app}
    other_scope = {'workspace_id': workspace, 'application_id': other}
    for actor in ('operator', 'planner', 'reader', 'outsider'):
        async with client(5194, credentials[actor]) as session:
            binding = await call(session, 'read_v2_session_identity', {})
            _require(binding.get('issuer') == issuer and binding.get('subject') == subjects[actor], 'IDENTITY_BINDING')
    if not workspace_created:
        _mark(_progress, 'workspace-create')
        async with client(5193, credentials['operator']) as platform:
            created = await call(platform, 'execute_v2_platform_program', {'program': program(
                'platform.workspace.create', {'workspaceId': workspace, 'name': 'Disposable signed layout qualification'}),
                'idempotency_key': 'signed-layout-workspace-create'})
            _require(created['workspaceId'] == workspace, 'WORKSPACE')
    _mark(_progress, 'application-create')
    async with client(5192, credentials['operator']) as lifecycle:
        for application in (app, other):
            created = await call(lifecycle, 'execute_v2_workspace_program', {'program': program(
                'workspace.application.create', {'applicationId': application, 'name': application,
                    'kind': 'multidimensional'}), 'idempotency_key': 'signed-layout-create-' + application})
            _require(created.get('kind') == 'multidimensional' and created.get('blueprintVersion') == 2
                and created.get('metadataRevision') == 1 and set(created.get('dimensions', [])) == set(_REQUIRED_AXES), 'BLUEPRINT')
    async with client(5194, credentials['operator']) as admin:
        async def read(function, arguments):
            return (await call(admin, 'read_v2_program', {**scope, 'program': program(function, arguments)}))['result']
        async def effect(tool, function, arguments):
            return await _admitted(admin, call, program, scope, tool, function, arguments)
        _mark(_progress, 'member-setup')
        for axis, members in _MEMBERS.items():
            for member in members:
                state = await read('application.state.read', {})
                await effect('execute_v2_metadata_program', 'metadata.member.create', {
                    'dimensionId': axis, 'memberId': member, 'name': member,
                    'expectedMetadataRevision': state['metadataRevision']})
        state = await read('application.state.read', {})
        async def source(function, arguments):
            return (await call(admin, 'execute_v2_source_program', {**scope, 'program': program(function, arguments)}))['result']
        _mark(_progress, 'source-begin')
        batch = await source('facts.source.begin', {'idempotencyKey': 'signed-layout-source', 'mode': 'merge',
            'scopeMembers': {}, 'scopeAll': True, 'expectedMetadataRevision': state['metadataRevision'],
            'expectedDataRevision': state['dataRevision']})
        rows = _seed_rows()
        _mark(_progress, 'source-append')
        chunk = await source('facts.source.append', {'batchId': batch['batchId'], 'chunkIndex': 0, 'rows': rows})
        _mark(_progress, 'source-seal')
        await source('facts.source.seal', {'batchId': batch['batchId'], 'expectedRows': len(rows),
            'expectedContentDigest': chunk['contentDigest']})
        _mark(_progress, 'source-preview')
        source_preview = await source('facts.source.preview', {'batchId': batch['batchId']})
        _mark(_progress, 'source-publish')
        await source('facts.source.publish', {'batchId': batch['batchId'], 'previewToken': source_preview['previewToken']})
        _mark(_progress, 'application-grants')
        for actor, role in (('reader', 'Reader'), ('planner', 'Administrator')):
            await effect('set_v2_application_access', 'security.application.access.set', {
                'subjectId': subjects[actor], 'action': 'grant', 'role': role})
        _mark(_progress, 'admin-discovery')
        discovery = await call(admin, 'list_v2_functions', scope)
        public = {'metadata.layout.populated.' + suffix for suffix in (
            'preview', 'source.read', 'replace.request', 'replace.read', 'replace.cancel',
            'activate.request', 'activate.read', 'activate.cancel')}
        _require(public <= set(discovery['functions'])
            and all(discovery['functions'][name]['permission'] == 'admin' for name in public)
            and not any('worker' in name or '.claim' in name or '.recover' in name
                for name in discovery['functions'] if 'layout.populated' in name), 'DISCOVERY')
        _mark(_progress, 'source-inventory')
        context = await read('metadata.layout.populated.source.read', {})
        plan, preview_args = _plan(context, added_axis=added_axis)
        async with client(5194, credentials['planner']) as planner:
            _mark(_progress, 'planner-preview')
            planner_preview = (await call(planner, 'read_v2_program', {**scope,
                'program': program('metadata.layout.populated.preview', preview_args)}))['result']
        _mark(_progress, 'grant-revoke')
        await effect('set_v2_application_access', 'security.application.access.set', {
            'subjectId': subjects['planner'], 'action': 'revoke', 'role': None})
        async with client(5194, credentials['planner']) as planner:
            _mark(_progress, 'revoked-request')
            denied = await planner.call_tool('read_v2_program', {**scope,
                'program': program('metadata.layout.populated.replace.request', {'preview': planner_preview,
                    'plan': plan, 'dependencyDecisions': [], 'idempotencyKey': 'signed-layout-revoked'})})
            _require(denied.is_error and 'APPLICATION_GRANT_REQUIRED' in str(denied.content), 'CURRENT_GRANT_REFUSAL')
        _mark(_progress, 'grant-restore')
        await effect('set_v2_application_access', 'security.application.access.set', {
            'subjectId': subjects['planner'], 'action': 'grant', 'role': 'Administrator'})
        async with client(5194, credentials['planner']) as planner:
            _mark(_progress, 'restored-read')
            restored = (await call(planner, 'read_v2_program', {**scope,
                'program': program('metadata.layout.populated.source.read', {})}))['result']
            _plan(restored, added_axis=added_axis)

    async def cancel_unclaimed():
        async with client(5194, credentials['operator']) as admin:
            async def read(function, arguments):
                return (await call(admin, 'read_v2_program', {**scope, 'program': program(function, arguments)}))['result']
            _mark(_progress, 'cancel-source')
            current = await read('metadata.layout.populated.source.read', {})
            cancel_plan, args = _plan(current, added_axis=added_axis)
            _mark(_progress, 'cancel-preview')
            preview = await read('metadata.layout.populated.preview', args)
            request_args = {'preview': preview, 'plan': cancel_plan, 'dependencyDecisions': [], 'idempotencyKey': 'signed-layout-cancel'}
            _mark(_progress, 'cancel-request')
            request = await read('metadata.layout.populated.replace.request', request_args)
            _mark(_progress, 'cancel-read')
            before = await read('metadata.layout.populated.replace.read', {'requestId': request['requestId']})
            _require(before.get('status') == 'Accepted' and before.get('stateVersion') == 0, 'PAUSED_CANCELLATION_STATE')
            _mark(_progress, 'cancel-control')
            result = await read('metadata.layout.populated.replace.cancel', {'requestId': request['requestId'],
                'expectedStatus': before['status'], 'expectedStateVersion': before['stateVersion']})
            _require(result.get('status') == 'Cancelled', 'CANCELLATION')
            _mark(_progress, 'cancel-verify')
            after = await read('metadata.layout.populated.replace.read', {'requestId': request['requestId']})
            _require(after.get('status') == 'Cancelled' and after.get('certificate') is None
                and after.get('materialization') is None and after.get('stagedCoordinateCount') == 0, 'CANCELLED_UNPUBLISHED')
            _require(await read('metadata.layout.populated.source.read', {}) == current, 'CANCELLATION_SOURCE_CHANGED')
            _mark(_progress, 'cancel-restart')
            return request['requestId']
    _mark(_progress, 'cancel-pause')
    cancelled_id = await _paused_cancel(stop_worker=stop_worker, restart_worker=restart_worker,
        operation=cancel_unclaimed, refresh=refresh)

    async with client(5194, credentials['operator']) as admin:
        async def read(function, arguments):
            return (await call(admin, 'read_v2_program', {**scope, 'program': program(function, arguments)}))['result']
        _mark(_progress, 'replacement-source')
        context = await read('metadata.layout.populated.source.read', {})
        plan, args = _plan(context, added_axis=added_axis)
        _mark(_progress, 'replacement-preview')
        preview = await read('metadata.layout.populated.preview', args)
        request_args = {'preview': preview, 'plan': plan, 'dependencyDecisions': [], 'idempotencyKey': 'signed-layout-replace'}
        _mark(_progress, 'replacement-recovery')
        requested, replacement_recovery = await _discarded_response_recovery(read,
            'metadata.layout.populated.replace.request', request_args, ('requestId', 'targetGenerationId'))
        _mark(_progress, 'replacement-replay')
        replay = await read('metadata.layout.populated.replace.request', request_args)
        _require(replay.get('duplicate') is True and replay.get('requestId') == requested['requestId'], 'REPLACEMENT_REPLAY')
        _mark(_progress, 'replacement-wait')
        validated, replacement_states = await _poll(read, function='metadata.layout.populated.replace.read',
            identity={'requestId': requested['requestId']}, terminal='Validated', pending=('Accepted', 'Staging', 'Staged'),
            validate=lambda row: _validated(row, requested, plan, preview))
        _mark(_progress, 'replacement-private-source')
        _require(await read('metadata.layout.populated.source.read', {}) == context, 'PRIVATE_BUILD_CHANGED_SOURCE')
    _mark(_progress, 'replacement-restart')
    refresh(restart())
    _mark(_progress, 'validated-read')
    async with client(5194, credentials['operator']) as admin:
        async def read(function, arguments):
            return (await call(admin, 'read_v2_program', {**scope, 'program': program(function, arguments)}))['result']
        durable = await read('metadata.layout.populated.replace.read', {'requestId': requested['requestId']})
        _validated(durable, requested, plan, preview)
        _require(durable == validated, 'VALIDATED_RESTART_CHANGED')
        _require(await read('metadata.layout.populated.source.read', {}) == context, 'RESTART_CHANGED_SOURCE')
        certificate = durable['certificate']
        activation_args = {'requestId': requested['requestId'], 'targetGenerationId': requested['targetGenerationId'],
            'validationDigest': certificate['validationDigest'], 'expectedPins': context['pins'],
            'dependencyDecisions': [], 'idempotencyKey': 'signed-layout-activate'}
        _mark(_progress, 'activation-recovery')
        activation, activation_recovery = await _discarded_response_recovery(read,
            'metadata.layout.populated.activate.request', activation_args, ('activationId',))
        _mark(_progress, 'activation-wait')
        activated, activation_states = await _poll(read, function='metadata.layout.populated.activate.read',
            identity={'activationId': activation['activationId']}, terminal='Activated', pending=('Requested', 'Activating'),
            validate=lambda row: _activated(row, activation, requested, certificate))
    _mark(_progress, 'activation-restart')
    refresh(restart())
    _mark(_progress, 'receipt-read')
    async with client(5194, credentials['operator']) as fresh:
        async def read(function, arguments, target_scope=scope):
            return (await call(fresh, 'read_v2_program', {**target_scope, 'program': program(function, arguments)}))['result']
        retained = await read('metadata.layout.populated.activate.read', {'activationId': activation['activationId']})
        _activated(retained, activation, requested, certificate)
        _require(retained == activated, 'RECEIPT_RESTART_CHANGED')
        _mark(_progress, 'activation-replay')
        replay = await read('metadata.layout.populated.activate.request', activation_args)
        _require(replay.get('duplicate') is True and replay.get('status') == 'Activated'
            and replay.get('activationId') == activation['activationId'], 'ACTIVATION_REPLAY')
        _require((await read('metadata.layout.populated.replace.read', {'requestId': cancelled_id}))['status'] == 'Cancelled', 'CANCELLED_CHANGED')
        _mark(_progress, 'cube-readback')
        cube = await read('facts.cube.scan', {'members': {}, 'includeMissing': True, 'limit': 100})
        _require(cube.get('hasMore') is False and cube.get('nextCursor') is None and len(cube['rows']) == 3, 'READBACK_COMPLETE')
        by_member = {row['members']['Account']: row for row in cube['rows']}
        _require(set(by_member) == set(_MEMBERS['Account']), 'READBACK_ROWS')
        for original in _seed_rows():
            account = original['members']['Account']
            expected_members = dict(original['members'])
            if added_axis:
                expected_members['Department'] = 'Department-' + account
            _require(by_member[account]['members'] == expected_members, 'READBACK_GRAIN')
        _require(by_member['Zero']['kind'] == 'numeric' and by_member['Zero']['amount'] == '0.00000000'
            and by_member['Empty']['kind'] == 'text' and by_member['Empty']['text'] == ''
            and by_member['Detail']['amount'] == '1.00000000', 'READBACK_TYPED_VALUES')
        _mark(_progress, 'typed-readback')
        typed_readback = await _typed_readback(read,
            revision=retained['receipt']['committedRevision'], added_axis=added_axis)
        if added_axis:
            _require(retained['receipt'].get('addedDimensionId') == 'Department', 'ADDED_AXIS_RECEIPT')
        _mark(_progress, 'cross-application-read')
        for function, identity in (('replace.read', {'requestId': requested['requestId']}),
                                   ('activate.read', {'activationId': activation['activationId']})):
            denied = await fresh.call_tool('read_v2_program', {**other_scope,
                'program': program('metadata.layout.populated.' + function, identity)})
            _require(denied.is_error and 'NOT_FOUND' in str(denied.content), 'CROSS_APPLICATION')
    _mark(_progress, 'reader-refusal')
    async with client(5194, credentials['reader']) as reader:
        discovery = await call(reader, 'list_v2_functions', scope)
        _require(public.isdisjoint(discovery['functions']), 'READER_DISCOVERY')
        denied = await reader.call_tool('read_v2_program', {**scope,
            'program': program('metadata.layout.populated.activate.read', {'activationId': activation['activationId']})})
        _require(denied.is_error and 'APPLICATION_GRANT_REQUIRED' in str(denied.content), 'READER_REFUSAL')
    _mark(_progress, 'outsider-refusal')
    async with client(5194, credentials['outsider']) as outsider:
        denied = await outsider.call_tool('read_v2_program', {**scope,
            'program': program('metadata.layout.populated.activate.read', {'activationId': activation['activationId']})})
        _require(denied.is_error and 'APPLICATION_GRANT_REQUIRED' in str(denied.content), 'OUTSIDER_REFUSAL')
    return {'applicationId': app, 'otherApplicationId': other, 'requestId': requested['requestId'],
        'activationId': activation['activationId'], 'signedJwtIssuer': issuer, 'jwtSubject': subjects['operator'],
        'identityMode': 'real Keycloak Authorization Code + S256 PKCE',
        'publicStepsOnlyViaMcp': True, 'privateWorkersUndiscoverable': True, 'adminDiscoveryVerified': True,
        'readerFilteredAndDenied': True, 'outsiderDenied': True, 'currentGrantRecheckedAfterPreview': True,
        'currentGrantRestoredThroughPublicControl': True, 'crossApplicationHidden': True,
        'replacementReplayVerified': True, 'knownSuccessExactReplayVerified': True,
        'lostAcknowledgementReplayVerified': True,
        'lostAcknowledgementFaults': [replacement_recovery, activation_recovery],
        'validatedGenerationRestartVerified': True, 'postActivationServiceRestartVerified': True,
        'cancelledRequestNeverActivated': True, 'noPartialActivationBeforeValidatedGeneration': True,
        'freshClientPostActivationRead': True, 'typedZeroEmptyTextAndDetailTotalVerified': True,
        'supportingDetailItemsVerified': True, 'typedReadback': typed_readback,
        'addedAxisMode': added_axis, 'addedDimensionId': 'Department' if added_axis else None,
        'addedAxisValuesVerified': added_axis, 'sourceInventoryReadPublic': True, 'sourceInventoryCoordinateCount': 3,
        'sourceAxisCount': 8, 'targetAxisCount': 9 if added_axis else 8,
        'automaticWorkerProgressionObserved': True, 'replacementObservedStates': replacement_states,
        'activationObservedStates': activation_states, 'explicitActivationAfterValidatedRestart': True,
        'partialClaimRecoveryClaim': False, 'workerMaterializationStatus': validated['materialization']['status'],
        'validationDigest': certificate['validationDigest'], 'committedRevision': retained['receipt']['committedRevision']}


_FAILURE_CODES = frozenset(('SIGNED_LAYOUT_ACTIVATION_IDENTITY', 'SIGNED_LAYOUT_ACTIVATION_REPLAY', 'SIGNED_LAYOUT_ADDED_AXIS_RECEIPT', 'SIGNED_LAYOUT_ADMISSION', 'SIGNED_LAYOUT_BLUEPRINT', 'SIGNED_LAYOUT_CANCELLATION', 'SIGNED_LAYOUT_CANCELLATION_SOURCE_CHANGED', 'SIGNED_LAYOUT_CANCELLED_CHANGED', 'SIGNED_LAYOUT_CANCELLED_UNPUBLISHED', 'SIGNED_LAYOUT_CANCEL_AND_RESTART_FAILED', 'SIGNED_LAYOUT_CERTIFICATE', 'SIGNED_LAYOUT_CROSS_APPLICATION', 'SIGNED_LAYOUT_CURRENT_GRANT_REFUSAL', 'SIGNED_LAYOUT_DISCOVERY', 'SIGNED_LAYOUT_GOVERNED_REAL_IDENTITY_REQUIRED', 'SIGNED_LAYOUT_IDENTITY_BINDING', 'SIGNED_LAYOUT_OUTSIDER_REFUSAL', 'SIGNED_LAYOUT_OWNED_LIFECYCLE_REQUIRED', 'SIGNED_LAYOUT_PAUSED_CANCELLATION_STATE', 'SIGNED_LAYOUT_PREMATURE_RECEIPT', 'SIGNED_LAYOUT_PRIVATE_BUILD_CHANGED_SOURCE', 'SIGNED_LAYOUT_READBACK_COMPLETE', 'SIGNED_LAYOUT_READBACK_GRAIN', 'SIGNED_LAYOUT_READBACK_ROWS', 'SIGNED_LAYOUT_READBACK_TYPED_VALUES', 'SIGNED_LAYOUT_READER_DISCOVERY', 'SIGNED_LAYOUT_READER_REFUSAL', 'SIGNED_LAYOUT_RECEIPT', 'SIGNED_LAYOUT_RECEIPT_RESTART_CHANGED', 'SIGNED_LAYOUT_REFRESHED_IDENTITY_REQUIRED', 'SIGNED_LAYOUT_REPLACEMENT_IDENTITY', 'SIGNED_LAYOUT_REPLACEMENT_REPLAY', 'SIGNED_LAYOUT_RESTART_CHANGED_SOURCE', 'SIGNED_LAYOUT_SOURCE_AXES', 'SIGNED_LAYOUT_SOURCE_COORDINATES', 'SIGNED_LAYOUT_VALIDATED_RESTART_CHANGED', 'SIGNED_LAYOUT_WORKER_TERMINAL_REFUSAL', 'SIGNED_LAYOUT_WORKER_TIMEOUT', 'SIGNED_LAYOUT_WORKSPACE'))

_FAILURE_CODES |= frozenset('SIGNED_LAYOUT_' + code for code in (
    'DISCARDED_RESPONSE_RECONCILIATION', 'TYPED_EXPORT_PAGE', 'TYPED_EXPORT_PINS',
    'TYPED_EXPORT_CURSOR', 'TYPED_EXPORT_INCOMPLETE', 'TYPED_EXPORT_ROW', 'TYPED_EXPORT_VALUES'))


# Closed diagnostic vocabulary. No exception text, arguments, URLs, subjects,
# request/operation IDs or response bodies are copied into this record.
_DIAGNOSTIC_STAGES = frozenset(('initialize', 'identity-binding', 'workspace-create', 'application-create', 'member-setup', 'source-begin', 'source-append', 'source-seal', 'source-preview', 'source-publish', 'application-grants', 'admin-discovery', 'source-inventory', 'planner-preview', 'grant-revoke', 'revoked-request', 'grant-restore', 'restored-read', 'cancel-source', 'cancel-preview', 'cancel-request', 'cancel-read', 'cancel-control', 'cancel-verify', 'cancel-restart', 'cancel-pause', 'replacement-source', 'replacement-preview', 'replacement-recovery', 'replacement-replay', 'replacement-wait', 'replacement-private-source', 'replacement-restart', 'activation-recovery', 'activation-wait', 'activation-restart', 'activation-replay', 'cube-readback', 'typed-readback', 'cross-application-read', 'reader-refusal', 'outsider-refusal', 'validated-read', 'receipt-read'))
_DIAGNOSTIC_CLASSES = frozenset(('AssertionError', 'ValueError', 'TypeError',
    'KeyError', 'AttributeError', 'RuntimeError', 'ConnectionError', 'TimeoutError',
    'OSError', 'PermissionError', 'ExceptionGroup', 'BaseExceptionGroup',
    'McpError', 'HTTPError', 'HTTPStatusError', 'ConnectError', 'ReadError',
    'WriteError', 'ConnectTimeout', 'ReadTimeout', 'WriteTimeout', 'PoolTimeout',
    'RemoteProtocolError', 'LocalProtocolError', 'EndOfStream', 'BrokenResourceError',
    'ClosedResourceError', 'CancelledError', 'OTHER'))


def _mark(progress, stage):
    if progress is not None:
        progress['stage'] = stage


def _closed_assertion(error):
    if type(error) is AssertionError and len(error.args) == 1:
        value = error.args[0]
        if type(value) is str and len(value) <= 100 and value in _FAILURE_CODES:
            return value
    return 'UNCLASSIFIED'


def _exception_class(error):
    name = type(error).__name__
    return name if name in _DIAGNOSTIC_CLASSES else 'OTHER'


def _diagnostic(error, stage):
    # Bound both traversed group nodes and retained leaves. Group messages,
    # causes, contexts, notes and arbitrary attributes are deliberately unread.
    leaves = []; pending = [error]; visited = 0; truncated = False
    while pending and visited < 64 and len(leaves) < 16:
        current = pending.pop(); visited += 1
        if isinstance(current, BaseExceptionGroup):
            # Read at most the remaining node budget, even for a huge group.
            children = current.exceptions
            room = max(0, 64 - visited - len(pending))
            if len(children) > room:
                truncated = True
            pending.extend(reversed(children[:room]))
        else:
            leaves.append({'exceptionClass': _exception_class(current),
                'assertionCode': _closed_assertion(current)})
    return {'stage': stage if type(stage) is str and stage in _DIAGNOSTIC_STAGES else 'unknown',
        'exceptionClass': _exception_class(error), 'assertionCode': _closed_assertion(error),
        'leaves': leaves, 'truncated': bool(pending) or truncated}


def failure_diagnostic(error):
    """Return only a validated closed record from this fixture's safe error."""
    if type(error) is not AssertionError:
        return None
    value = getattr(error, 'layout_diagnostic', None)
    if type(value) is not dict or set(value) != {'stage', 'exceptionClass', 'assertionCode', 'leaves', 'truncated'}:
        return None
    if (type(value['stage']) is not str or value['stage'] not in (_DIAGNOSTIC_STAGES | {'unknown'})
            or type(value['truncated']) is not bool or type(value['leaves']) is not list
            or len(value['leaves']) > 16
            or (not value['leaves'] and value['truncated'] is not True)):
        return None
    for row in (value, *value['leaves']):
        if (type(row) is not dict or type(row.get('exceptionClass')) is not str
                or row['exceptionClass'] not in _DIAGNOSTIC_CLASSES
                or type(row.get('assertionCode')) is not str
                or row['assertionCode'] not in (_FAILURE_CODES | {'UNCLASSIFIED'})):
            return None
        if row is not value and set(row) != {'exceptionClass', 'assertionCode'}:
            return None
    return {**value, 'leaves': [dict(row) for row in value['leaves']]}


async def qualify(issuer, private, workspace, *, client, call, token, program,
                  compose, tokens=None, subjects=None, workspace_created=False,
                  added_axis=False, restart=None, stop_worker=None, restart_worker=None):
    if not isinstance(added_axis, bool):
        raise TypeError('added_axis must be boolean')
    progress = {'stage': 'initialize'}
    try:
        return await _qualify_current(issuer, private, workspace, client=client, call=call,
            token=token, program=program, compose=compose, tokens=tokens, subjects=subjects,
            workspace_created=workspace_created, added_axis=added_axis, restart=restart,
            stop_worker=stop_worker, restart_worker=restart_worker, _progress=progress)
    except Exception as error:
        # Transport errors may contain authenticated arguments or private body
        # excerpts. Preserve only this fixture's closed assertion vocabulary.
        code = _closed_assertion(error)
        safe = AssertionError(code if code in _FAILURE_CODES else 'SIGNED_LAYOUT_PUBLIC_JOURNEY_FAILED')
        safe.layout_diagnostic = _diagnostic(error, progress['stage'])
        if code in _FAILURE_CODES:
            primary = getattr(error, 'primary_failure_code', None)
            if code == 'SIGNED_LAYOUT_CANCEL_AND_RESTART_FAILED' and (
                    primary in _FAILURE_CODES or primary == 'SIGNED_LAYOUT_PUBLIC_JOURNEY_FAILED'):
                safe.add_note('primaryFailureCode=' + primary)
                safe.add_note('restorationFailureCode=SIGNED_LAYOUT_WORKER_RESTART_FAILED')
            raise safe from None
        raise safe from None
