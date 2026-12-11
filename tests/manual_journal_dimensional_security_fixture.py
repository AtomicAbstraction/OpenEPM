"""Owned-disposable manual-journal dimensional-security qualification."""
from __future__ import annotations

import uuid
from unittest.mock import patch

from jsonschema import Draft202012Validator
from epm_core.postgres_access import AccessDenied
from epm_core.postgres_adjusted_scan import FUNCTION as SCAN, PUBLIC_READS
from epm_core.postgres_jobs import PostgresFixedJobRunner
from epm_core.postgres_manual_journal import ADJUSTED_READ_FUNCTION as POINT
from epm_core.postgres_mcp_application import PostgresMCPApplication
from epm_core.postgres_mcp_router import PostgresMCPRouter
from epm_core.postgres_security_language import PostgresSecurityLanguage
from platform_postgres_web_http import PostgresWebApp


def _program(function, arguments):
    return {'languageVersion': 2, 'function': function,
            'arguments': arguments}


def qualify(test_case):
    language = test_case.scale_language()
    revision = 0
    scope = test_case.scope
    ids = {'workspaceId': scope.workspace_id, 'applicationId': scope.application_id}
    web = PostgresWebApp(PostgresMCPRouter(test_case.access_dsn, test_case.runtime_dsn,
        preview_secret=language.preview_secret), public_origin='http://127.0.0.1:5195')
    mcp = PostgresMCPApplication(test_case.runtime_dsn, scope, preview_secret=language.preview_secret)
    identity = patch.object(mcp, '_identity', return_value=test_case.test_identity)
    identity.start()
    test_case.addCleanup(identity.stop)

    def browser(path, **fields):
        return web._dispatch(path, b'', {**ids, **fields}, test_case.test_identity)

    contracts = {}
    for function in sorted(PUBLIC_READS):
        discovery = {'view': 'functions', 'function': function}
        local = browser('/api/catalog', discovery=discovery)['functions'][function]
        remote = mcp.catalog('fixture', discovery=discovery)['functions'][function]
        test_case.assertEqual(local, {key: value for key, value in remote.items() if key != 'mcpTools'})
        contracts[function] = local

    def read_both(program):
        contract = contracts[program['function']]
        Draft202012Validator(contract['programSchema']).validate(program)
        local = browser('/api/read', program=program)
        remote = mcp.read('fixture', program)
        for envelope in (local, remote):
            Draft202012Validator(contract['resultSchema']).validate(envelope)
        test_case.assertEqual({**local['result'], 'nextCursor': None},
                              {**remote['result'], 'nextCursor': None})
        return local['result']

    def run_fact(program):
        preview = mcp.preview('fixture', program)
        key = mcp.issue_operation_admission('fixture', program)['operationId']
        job = mcp.submit('fixture', program, preview_token=preview['previewToken'], idempotency_key=key)
        runner = PostgresFixedJobRunner(worker_dsn=test_case.worker_dsn, runtime_dsn=test_case.runtime_dsn)
        outcome = runner.run_once('adjusted-read-fixture', scope=scope)
        test_case.assertEqual((outcome['jobId'], outcome['status']), (job['jobId'], 'published'))

    def metadata(function, arguments):
        nonlocal revision
        language.execute_metadata(test_case.scope, _program(function, {
            **arguments, 'expectedMetadataRevision': revision}),
            idempotency_key='journal-dimsec-metadata-' + uuid.uuid4().hex)
        revision += 1

    for role in ('Scenario', 'Year', 'Period', 'Entity', 'Account'):
        metadata('metadata.dimension.create', {
            'dimensionId': role.lower(), 'name': role, 'modelRole': role})
    for dimension, member in (
            ('scenario', 'Actual'), ('year', 'Y26'), ('period', 'P1'),
            ('entity', 'Parent'), ('account', 'Debit'),
            ('account', 'Credit'), ('account', 'Zero'), ('account', 'Missing')):
        metadata('metadata.member.create', {
            'dimensionId': dimension, 'memberId': member, 'name': member})
    for tag in ('JournalAllowed', 'CreditOnly'):
        metadata('metadata.security-tag.create', {
            'dimensionId': 'account', 'tagId': tag, 'displayName': tag,
            'shortDescription': '', 'semanticDescription': 'Journal read qualification'})
    for account in ('Debit', 'Credit', 'Zero', 'Missing'):
        metadata('metadata.member.security-tags.set', {
            'dimensionId': 'account', 'memberId': account,
            'readTags': ['CreditOnly' if account == 'Credit' else 'JournalAllowed'],
            'writeTags': ['JournalAllowed']})

    security = PostgresSecurityLanguage(
        test_case.security_dsn, identity=test_case.test_identity)
    active = security.read_dimension_policy(test_case.scope, _program(
        'security.application.dimension-policy.read', {}))['result']
    test_case.assertEqual(active['status'], 'Absent')

    def assignment(read, write, expected, suffix, *, include_credit=True):
        tags = ['JournalAllowed', 'CreditOnly'] if include_credit else ['JournalAllowed']
        return security.execute(test_case.scope, _program(
            'security.application.dimension-access.set', {
                'subjectId': test_case.test_identity.subject_id,
                'readTags': ({'account': tags} if read else {}),
                'writeTags': ({'account': ['JournalAllowed']} if write else {}),
                'expectedSecurityRevision': expected}),
            idempotency_key='journal-dimsec-assignment-' + suffix)['result']

    assigned = assignment(True, True, active['securityRevision'], 'initial')
    saved = security.execute(test_case.scope, _program(
        'security.application.dimension-policy.save', {
            'policy': {
                'acrossDimensions': 'every_protected',
                'withinDimension': 'any_tag',
                'untaggedMember': 'allow',
                'untaggedDenyPrecedence': 'absolute',
                'memberTagCardinality': 'multiple',
                'hierarchyTags': 'selected_member_only',
                'writeReadRelationship': 'independent',
                'mixedSelection': 'filter_reads_reject_writes',
                'administratorTreatment': 'require_assignment',
                'factSideAuthority': 'derived_query_aid_only'}}),
        idempotency_key='journal-dimsec-policy-current')['result']
    activated = security.execute(test_case.scope, _program(
        'security.application.dimension-policy.activate', {
            'expectedStateToken': saved['stateToken'],
            'expectedSecurityRevision': assigned['securityRevision']}),
        idempotency_key='journal-dimsec-activate')['result']

    def point(account):
        return {'custom-axis': 'member-a', 'scenario': 'Actual',
                'year': 'Y26', 'period': 'P1', 'entity': 'Parent',
                'account': account}

    post = _program('consolidation.journal.post', {
        'reason': 'Dimensional security qualification',
        'expectedMetadataRevision': revision,
        'expectedPolicyRevision': 0,
        'expectedDataRevision': 0,
        'lines': [
            {'members': point('Debit'),
             'amount': {'type': 'AmountLiteral', 'decimal': '5'},
             'sourceRef': 'journal-dimensional-security'},
            {'members': point('Credit'),
             'amount': {'type': 'AmountLiteral', 'decimal': '-5'},
             'sourceRef': 'journal-dimensional-security'}]})

    def effects(operation):
        with test_case.psycopg.connect(test_case.test_dsn) as db:
            return db.execute('''SELECT
              (SELECT count(*) FROM epm.manual_journal
               WHERE workspace_id=%s AND application_id=%s
                 AND journal_id=%s),
              (SELECT count(*) FROM epm.operation_receipt
               WHERE workspace_id=%s AND application_id=%s
                 AND operation_id=%s)''',
              (test_case.scope.workspace_id,test_case.scope.application_id,
               operation,test_case.scope.workspace_id,
               test_case.scope.application_id,operation)).fetchone()

    denied_post = 'journal-dimsec-post-denied'
    no_write = assignment(True, False, activated['securityRevision'],
                          'revoke-write-post')
    with test_case.assertRaisesRegex(AccessDenied, 'DIMENSIONAL_.*DENIED'):
        language.execute_journal(test_case.scope, post,
                                 idempotency_key=denied_post)
    denied_post_effects = effects(denied_post)
    test_case.assertEqual(denied_post_effects, (0, 0))

    restored = assignment(True, True, no_write['securityRevision'],
                          'restore-write-post')
    journal_id = 'journal-dimsec-posted'
    posted = language.execute_journal(
        test_case.scope, post, idempotency_key=journal_id)['result']
    detail = _program('consolidation.journal.read', {'journalId': journal_id})
    balance = _program('consolidation.journal.balance.read', {
        'members': point('Debit')})
    scan = _program(SCAN, {'limit': 1})
    first_page = read_both(scan)
    test_case.assertTrue(first_page['hasMore'])
    test_case.assertEqual(len(first_page['rows']), 1)
    second_page = read_both(_program(SCAN, {'cursor': first_page['nextCursor'], 'limit': 3}))
    test_case.assertEqual({row['adjustedAmount'] for row in first_page['rows'] + second_page['rows']},
                          {'5.00000000', '-5.00000000'})
    test_case.assertFalse(second_page['hasMore'])
    test_case.assertIsNone(second_page['nextCursor'])

    no_read = assignment(False, True, restored['securityRevision'],
                         'revoke-read')
    with test_case.assertRaisesRegex(AccessDenied, 'DIMENSIONAL_.*DENIED'):
        language.execute_read(test_case.scope, detail)
    with test_case.assertRaisesRegex(AccessDenied, 'DIMENSIONAL_.*DENIED'):
        language.execute_read(test_case.scope, balance)
    filtered = read_both(scan)
    test_case.assertEqual((filtered['rows'], filtered['hasMore'], filtered['nextCursor']), ([], False, None))
    with test_case.assertRaisesRegex(ValueError, 'STALE_SECURITY_REVISION'):
        language.execute_read(test_case.scope, _program(
            'facts.numeric.adjusted.scan', {
                'cursor': first_page['nextCursor'], 'limit': 1}))

    readable = assignment(True, True, no_read['securityRevision'],
                          'restore-read')
    test_case.assertEqual(language.execute_read(
        test_case.scope, detail)['result']['journalId'], journal_id)
    test_case.assertEqual(language.execute_read(scope, balance)['result']['adjustmentAmount'],
                          '5.00000000')

    run_fact(_program('facts.numeric.batch', {'mutations': [{
        'coordinate': point('Zero'), 'op': 'set', 'expectedChangeId': '',
        'value': {'type': 'AmountLiteral', 'decimal': '0'}}]}))
    run_fact(_program('facts.text.batch', {'mutations': [{
        'coordinate': point('Credit'), 'op': 'set', 'expectedChangeId': '',
        'value': {'type': 'TextLiteral', 'text': 'fixture text'}}]}))
    limited = assignment(True, True, readable['securityRevision'], 'hide-credit', include_credit=False)
    visible = read_both(scan)
    final_page = read_both(_program(SCAN, {'cursor': visible['nextCursor']}))
    test_case.assertFalse(final_page['hasMore'])
    test_case.assertEqual({row['adjustedAmount'] for row in visible['rows'] + final_page['rows']},
                          {'5.00000000', '0.00000000'})
    latest = read_both(_program(POINT, {'members': point('Zero')}))
    previous = read_both(_program(POINT, {'members': point('Zero'),
                                         'snapshotRevision': first_page['snapshotRevision']}))
    missing = read_both(_program(POINT, {'members': point('Missing')}))
    test_case.assertEqual((latest['sourcePresent'], latest['sourceAmount'],
                           latest['adjustedPresent'], latest['adjustedAmount']),
                          (True, '0.00000000', True, '0.00000000'))
    for result in (previous, missing):
        test_case.assertEqual((result['sourcePresent'], result['adjustedPresent'], result['adjustedAmount']),
                              (False, False, None))
    readable = assignment(True, True, limited['securityRevision'], 'restore-credit')
    with test_case.assertRaisesRegex(ValueError, 'ADJUSTED_BALANCE_TEXT_COORDINATE'):
        read_both(_program(SCAN, {'members': {'account': 'Credit'}}))
    state = language.execute_read(scope, _program('application.state.read', {}))['result']

    reversal = _program('consolidation.journal.reverse', {
        'journalId': journal_id,
        'reason': 'Reverse dimensional-security qualification',
        'expectedMetadataRevision': revision,
        'expectedPolicyRevision': 0,
        'expectedDataRevision': state['dataRevision']})
    reversal_id = 'journal-dimsec-reversal'
    no_reversal_write = assignment(
        True, False, readable['securityRevision'], 'revoke-write-reversal')
    with test_case.assertRaisesRegex(AccessDenied, 'DIMENSIONAL_.*DENIED'):
        language.execute_journal(test_case.scope, reversal,
                                 idempotency_key=reversal_id)
    denied_reversal_effects = effects(reversal_id)
    test_case.assertEqual(denied_reversal_effects, (0, 0))
    final_assignment = assignment(
        True, True, no_reversal_write['securityRevision'],
        'restore-write-reversal')
    reversed_result = language.execute_journal(
        test_case.scope, reversal, idempotency_key=reversal_id)['result']
    replay = language.execute_journal(
        test_case.scope, reversal, idempotency_key=reversal_id)['result']
    test_case.assertEqual(replay, reversed_result)

    return {
        'metadataRevision': revision,
        'finalSecurityRevision': final_assignment['securityRevision'],
        'deniedPostEffects': list(denied_post_effects),
        'deniedReversalEffects': list(denied_reversal_effects),
        'postedJournalId': posted['journalId'],
        'reversalJournalId': reversed_result['journalId'],
        'readRevocationFilteredAdjustedScan': filtered['rows'] == [],
        'staleAdjustedCursorDenied': True,
        'reversalReplayStable': replay == reversed_result,
    }
