"""Current source-authoring setup for retained isolated execution regressions.

The fixture uses the same public source registry and build endpoints as a
client. Source executes through the real broker/builder fixture; no compiled
registry row is inserted here and no OS-sandbox qualification is claimed.
"""
import asyncio
import os

from epm_core.postgres_language_v2 import PostgresLanguageV2
from epm_core.postgres_python_environment_startup import load_python_environment_profiles
from scripts.programmable_source_authoring import author_and_activate
from tests.public_documentation_source_runtime import source_runtime


def author_definition(test, language, source, *, kind, definition_id, version=1, definition_parameters=None):
    scope=test.scope
    program_id=f'fixture-source-{kind.lower()}-{definition_id}-v{version}'
    with source_runtime(test,subject=language.identity.subject_id,
                        secret=language.preview_secret) as drive:
        public=PostgresLanguageV2(test.runtime_dsn,identity=language.identity,
            preview_secret=language.preview_secret,
            approved_python_profiles=load_python_environment_profiles(os.environ))
        async def call(tool,args):
            if (args.get('workspace_id'),args.get('application_id'))!=(scope.workspace_id,scope.application_id):
                raise AssertionError('Source fixture scope mismatch')
            if tool=='read_v2_program':return public.execute_read(scope,args['program'])
            if tool=='execute_v2_python_program_registry':
                return public.execute_python_program(scope,args['program'],idempotency_key=args['idempotency_key'])
            if tool=='execute_v2_python_program_build':
                return public.execute_python_build(scope,args['program'],idempotency_key=args['idempotency_key'])
            if tool=='read_v2_python_program_build_artifact':
                return public.read_python_build_artifact(scope,build_id=args['build_id'],section=args['section'],cursor=args.get('cursor'))
            if tool=='read_v2_python_program_build':
                current=public.read_python_build(scope,args['build_id'])
                if current['status']=='accepted':drive(scope,args['build_id'])
                return public.read_python_build(scope,args['build_id'])
            raise AssertionError('Unsupported source fixture action: '+tool)
        result=asyncio.run(author_and_activate(call,{
            'workspace_id':scope.workspace_id,'application_id':scope.application_id},
            program_id=program_id,source=source,key_prefix=program_id,
            declared_output={'kind':kind,'definitionId':definition_id},
            definition_parameters=definition_parameters))
        function,key={'ApplicationRule':('application.rule.read','ruleId'),
            'CalculatedMember':('calculated.member.read','definitionId'),
            'MemberList':('metadata.member_list.read','listId')}[kind]
        compiled=public.execute_read(scope,{'languageVersion':2,'function':function,
            'arguments':{key:definition_id}})['result']
        # Preserve the public proof, not the private derived operation-ID hash.
        test.assertEqual(compiled['source']['programId'],program_id)
        test.assertEqual(compiled['source']['sourceDigest'],result['sourceDigest'])
        return {'authoring':result,'compiled':compiled}


def publication(result):
    """Extract the current public activation proof for exact execution tests."""
    row=result['compiled']
    return {'stateToken':row['stateToken'],
            'programDigest':row['programDigest']}


def validate_calculated_member_result(function, result):
    from jsonschema import Draft202012Validator

    contract = PostgresLanguageV2.catalog()['functions'][function]
    Draft202012Validator(contract['resultSchema']).validate({
        'languageVersion': 2, 'function': function, 'result': result})


def qualify_dynamic_member_reads(t, language, publication, original_result):
    from decimal import Decimal
    from unittest.mock import patch

    from epm_core.persistence_contract import Coordinate, MutationKind, NumericMutation
    from epm_core.postgres_access import VerifiedIdentity
    from epm_core.postgres_calculated_members import (
        EVALUATE, EVALUATION_AUTHORIZATION_STALE, EVALUATION_SNAPSHOT_STALE, LIST, READ)
    from epm_core.postgres_expression import evaluate_dynamic_expression
    from epm_core.postgres_mcp_application import PostgresMCPApplication
    from epm_core.postgres_mcp_router import PostgresMCPRouter
    from platform_postgres_web_http import PostgresWebApp, _value_error_response

    scope = t.scope
    actor = VerifiedIdentity(t.test_identity.issuer, t.test_identity.subject_id,
                             ('dynamic-member-fixture',), issued_at=1)
    router = PostgresMCPRouter(t.access_dsn, t.runtime_dsn, preview_secret=language.preview_secret)
    browser = PostgresWebApp(router, public_origin='http://127.0.0.1:5195')
    mcp = PostgresMCPApplication(t.runtime_dsn, scope, preview_secret=language.preview_secret)
    identity = patch.object(mcp, '_identity', return_value=actor)
    identity.start()
    t.addCleanup(identity.stop)
    group = actor.groups[0]

    def wire(function, **arguments):
        return {'languageVersion': 2, 'function': function, 'arguments': arguments}

    def web(path, **inputs):
        return browser._dispatch(path, b'', {'workspaceId': scope.workspace_id,
            'applicationId': scope.application_id, **inputs}, actor)

    def compare(raw):
        left = web('/api/read', program=raw)
        t.assertEqual(left, mcp.read('fixture', raw))
        validate_calculated_member_result(raw['function'], left['result'])
        return left['result']

    for function in (LIST, READ, EVALUATE):
        discovery = {'view': 'functions', 'function': function}
        left = web('/api/catalog', discovery=discovery)['functions'][function]
        right = mcp.catalog('fixture', discovery=discovery)['functions'][function]
        t.assertEqual(left, {key: value for key, value in right.items() if key != 'mcpTools'})
    page = compare(wire(LIST, limit=1))
    t.assertEqual([row['definitionId'] for row in page['rows']], ['calc.dynamic'])
    after = compare(wire(LIST, limit=1, afterDefinitionId='calc.dynamic',
        expectedMetadataRevision=page['metadataRevision'], expectedPolicyRevision=page['policyRevision']))
    t.assertEqual(after['rows'], [])
    t.assertFalse(compare(wire(READ, definitionId='missing-definition'))['defined'])
    definition = compare(wire(READ, definitionId='calc.dynamic'))
    t.assertEqual((definition['stateToken'], definition['programDigest']),
                  (publication['stateToken'], publication['programDigest']))
    raw = wire(EVALUATE, definitionId='calc.dynamic', expectedStateToken=publication['stateToken'],
               expectedProgramDigest=publication['programDigest'])
    result = compare(raw)
    t.assertEqual(result['rows'], original_result['rows'])

    def membership(active):
        # Only the externally maintained directory projection changes here.
        with t.psycopg.connect(t.test_dsn) as db:
            revision = db.execute('''UPDATE epm.identity_directory_state SET revision=revision+1
                WHERE singleton RETURNING revision''').fetchone()[0]
            db.execute('''INSERT INTO epm.identity_group_directory_state
                (issuer,group_id,status,directory_revision) VALUES (%s,%s,'Active',%s)
                ON CONFLICT (issuer,group_id) DO NOTHING''', (actor.issuer, group, revision))
            db.execute('''INSERT INTO epm.identity_group_membership_state
                (issuer,subject_id,group_id,active,directory_revision) VALUES (%s,%s,%s,%s,%s)
                ON CONFLICT (issuer,subject_id,group_id) DO UPDATE SET
                active=EXCLUDED.active,directory_revision=EXCLUDED.directory_revision''',
                (actor.issuer, actor.subject_id, group, active, revision))

    observed = []

    def evaluate_before_change(*args, **kwargs):
        db = args[0]
        t.assertEqual(db.execute('SHOW transaction_read_only').fetchone()['transaction_read_only'], 'on')
        t.assertEqual(kwargs['expected_access'].groups, (group,))
        rows = evaluate_dynamic_expression(*args, **kwargs)
        observed.append(len(rows))
        membership(False)
        return rows

    for read in (lambda: web('/api/read', program=raw), lambda: mcp.read('fixture', raw)):
        membership(True)
        with patch('epm_core.postgres_expression.evaluate_dynamic_expression', side_effect=evaluate_before_change):
            with t.assertRaisesRegex(ValueError, f'^{EVALUATION_AUTHORIZATION_STALE}$') as refused:
                read()
        t.assertEqual(_value_error_response(refused.exception), (409, EVALUATION_AUTHORIZATION_STALE))
    t.assertEqual(observed, [1, 1])
    t.assertEqual(compare(raw), result)

    def evaluate_before_publication(*args, **kwargs):
        rows = evaluate_dynamic_expression(*args, **kwargs)
        point = Coordinate.from_mapping({'custom-axis': 'member-a'})
        previous = t.store.read_current(scope, point)
        t.store.apply(scope, [NumericMutation(point, MutationKind.SET, Decimal('6'), previous.change_id)],
            operation_id='dynamic-member-concurrent-source', command_digest='b' * 64,
            actor_id=t.test_identity.subject_id, expected_metadata_revision=result['metadataRevision'],
            expected_data_revision=result['dataRevision'])
        return rows

    with patch('epm_core.postgres_expression.evaluate_dynamic_expression', side_effect=evaluate_before_publication):
        with t.assertRaisesRegex(ValueError, f'^{EVALUATION_SNAPSHOT_STALE}$') as refused:
            mcp.read('fixture', raw)
    t.assertEqual(_value_error_response(refused.exception), (409, EVALUATION_SNAPSHOT_STALE))
    latest = compare(raw)
    t.assertEqual(latest['rows'][0]['value'], {'type': 'AmountLiteral', 'decimal': '12.00000000'})
    t.assertGreater(latest['dataRevision'], result['dataRevision'])


def author_named_selection(test,language,definition):
    """Use the same native metadata lifecycle as a client, with no Python source."""
    from scripts.programmable_source_authoring import save_named_selection
    scope=test.scope
    async def call(tool,args):
        if (args.get('workspace_id'),args.get('application_id'))!=(scope.workspace_id,scope.application_id):
            raise AssertionError('Named selection fixture scope mismatch')
        if tool=='read_v2_program':return language.execute_read(scope,args['program'])
        if tool=='execute_v2_metadata_program':
            return language.execute_metadata(scope,args['program'],idempotency_key=args['idempotency_key'])
        raise AssertionError('Unsupported named selection fixture action: '+tool)
    result=asyncio.run(save_named_selection(call,{
        'workspace_id':scope.workspace_id,'application_id':scope.application_id},
        definition=definition,key_prefix='fixture-list-'+definition['listId']))
    compiled=language.execute_read(scope,{'languageVersion':2,
        'function':'metadata.member_list.read','arguments':{'listId':definition['listId']}})['result']
    test.assertIsNone(compiled['source'])
    test.assertTrue(compiled['executable'])
    return {'authoring':result,'compiled':compiled}


def run_owned_rule(test, language, compiled, *, key):
    """Advance one normal owned workflow with the maintained worker service."""
    from epm_core.postgres_worker_service import PostgresWorkerService
    scope=test.scope
    request={'languageVersion':2,'function':'application.rule.run','arguments':{
        'ruleId':compiled['ruleId'],'expectedStateToken':compiled['stateToken'],
        'expectedProgramDigest':compiled['programDigest']}}
    running=language.execute_expression_rule(scope,request,idempotency_key=key)['result']
    worker=PostgresWorkerService(worker_dsn=test.worker_dsn,runtime_dsn=test.runtime_dsn,
        preview_secret=language.preview_secret,scope=scope)
    for _ in range(240):
        worker.tick()
        current=language.execute_read(scope,{'languageVersion':2,'function':'application.rule.run.read',
            'arguments':{'workflowId':running['workflowId']}})['result']
        if current['status'] in ('published','failed','partially_published','needs_inspection','cancelled'):
            break
    test.assertEqual('published',current['status'],current)
    replay=language.execute_expression_rule(scope,request,idempotency_key=key)['result']
    test.assertEqual(current['workflowId'],replay['workflowId'])
    return current
