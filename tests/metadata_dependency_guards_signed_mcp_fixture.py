"""Signed MCP qualification for metadata member/relationship dependency guards."""
import secrets


def _error(result, code):
    assert result.is_error and code in str(result.content), (code, result.content)


async def qualify(issuer, private, workspace, *, client, call, token, program):
    operator = token(private, issuer, 'epm-disposable-mcp', 'operator')
    reader_subject = 'metadata-guard-reader-' + secrets.token_hex(4)
    app = 'signed-metadata-guards-' + secrets.token_hex(4)
    other = 'signed-metadata-other-' + secrets.token_hex(4)
    financial = 'signed-metadata-ownership-' + secrets.token_hex(4)
    scope = {'workspace_id': workspace, 'application_id': app}
    other_scope = {'workspace_id': workspace, 'application_id': other}
    financial_scope = {'workspace_id': workspace, 'application_id': financial}
    async with client(5193, operator) as platform:
        await call(platform, 'execute_v2_platform_program', {
            'program': program('platform.workspace.create', {
                'workspaceId': workspace, 'name': 'Signed metadata guards'}),
            'idempotency_key': 'metadata-guards-workspace'})
    async with client(5192, operator) as lifecycle:
        for application, capabilities in ((app, []), (other, []),
                (financial, ['financial_consolidation'])):
            await call(lifecycle, 'execute_v2_workspace_program', {
                'program': program('workspace.application.create', {
                    'applicationId': application, 'name': application,
                    'kind': 'blank', **({'enabledCapabilities': capabilities}
                    if capabilities else {})}),
                'idempotency_key': 'metadata-guards-create-' + application})

    revision = 0
    async with client(5194, operator) as admin:
        async def metadata(function, arguments, key=None):
            nonlocal revision
            response = await call(admin, 'execute_v2_metadata_program', {
                **scope, 'program': program(function, {**arguments,
                    'expectedMetadataRevision': revision}),
                'idempotency_key': key or 'metadata-guard-' + str(revision)})
            revision += 1
            return response['result']

        await metadata('metadata.dimension.create', {
            'dimensionId': 'Metric', 'name': 'Metric', 'modelRole': 'Custom'})
        for member in ('Fact', 'Lock', 'Parent', 'Child', 'RefTarget',
                       'RefSource', 'Free'):
            await metadata('metadata.member.create', {
                'dimensionId': 'Metric', 'memberId': member, 'name': member})
        await metadata('metadata.dimension.create', {
            'dimensionId': 'YearAxis', 'name': 'Year', 'modelRole': 'Year'})
        await metadata('metadata.member.create', {
            'dimensionId': 'YearAxis', 'memberId': 'Y26', 'name': 'Y26'})
        await metadata('metadata.dimension.create', {
            'dimensionId': 'PeriodAxis', 'name': 'Period', 'modelRole': 'Period'})
        await metadata('metadata.member.create', {
            'dimensionId': 'PeriodAxis', 'memberId': 'P1', 'name': 'P1'})
        await metadata('metadata.member.create', {
            'dimensionId': 'PeriodAxis', 'memberId': 'P2', 'name': 'P2'})
        await metadata('metadata.relationship.create', {
            'dimensionId': 'Metric', 'relationshipId': 'edge-parent-child',
            'parentMemberId': 'Parent', 'childMemberId': 'Child'})
        await metadata('metadata.semantic_column.create', {
            'dimensionId': 'Metric', 'slot': 1, 'displayName': 'Peer',
            'semanticDefinition': 'Active peer member',
            'populationGuidance': '', 'restrictions': '',
            'valueType': 'MemberReference', 'referenceDimensionId': 'Metric'})
        await metadata('metadata.member.attribute.set', {
            'dimensionId': 'Metric', 'memberId': 'RefSource', 'slot': 1,
            'value': 'RefTarget'})
        await metadata('metadata.relationship.semantic_column.create', {
            'dimensionId': 'Metric', 'slot': 1,
            'displayName': 'Relationship peer',
            'semanticDefinition': 'Active relationship peer member',
            'populationGuidance': '', 'restrictions': '',
            'valueType': 'MemberReference', 'referenceDimensionId': 'Metric'})
        await metadata('metadata.relationship.attribute.set', {
            'dimensionId': 'Metric', 'relationshipId': 'edge-parent-child',
            'slot': 1, 'value': 'RefTarget'})
        calendar = (await call(admin, 'execute_v2_calendar_program', {
            **scope, 'program': program('metadata.calendar.period.set', {
                'yearId': 'Y26', 'periodId': 'P2', 'ordinal': 2,
                'startsOn': '2026-02-01', 'endsBefore': '2026-03-01',
                'expectedChangeId': '', 'expectedMetadataRevision': revision}),
            'idempotency_key': 'metadata-guard-calendar'}))['result']
        revision += 1
        assert calendar['metadataRevision'] == revision

        async def source(function, arguments):
            return (await call(admin, 'execute_v2_source_program', {
                **scope, 'program': program(function, arguments)}))['result']
        batch = await source('facts.source.begin', {
            'idempotencyKey': 'metadata-guard-source', 'mode': 'merge',
            'scopeMembers': {}, 'scopeAll': True,
            'expectedMetadataRevision': revision, 'expectedDataRevision': 0})
        row = {'members': {'Metric': 'Fact', 'YearAxis': 'Y26',
            'PeriodAxis': 'P1'}, 'value': {
            'type': 'AmountLiteral', 'decimal': '1'}, 'sourceRef': 'guard-fact'}
        chunk = await source('facts.source.append', {
            'batchId': batch['batchId'], 'chunkIndex': 0, 'rows': [row]})
        await source('facts.source.seal', {'batchId': batch['batchId'],
            'expectedRows': 1, 'expectedContentDigest': chunk['contentDigest']})
        source_preview = await source('facts.source.preview', {
            'batchId': batch['batchId']})
        await source('facts.source.publish', {'batchId': batch['batchId'],
            'previewToken': source_preview['previewToken']})

        lock_program = program('cube.write.scope.lock', {
            'scopeMembers': {'Metric': 'Lock'}, 'scopeAll': False,
            'reason': 'Metadata dependency guard'})
        lock_preview = await call(admin, 'preview_v2_program', {
            **scope, 'program': lock_program})
        lock_admission = await call(admin, 'issue_v2_operation_admission', {
            **scope, 'program': lock_program})
        locked = await call(admin, 'apply_v2_cube_write_scope_transition', {
            **scope, 'program': lock_program,
            'preview_token': lock_preview['previewToken'],
            'idempotency_key': lock_admission['operationId']})

        async def denied_member(member, code):
            result = await admin.call_tool('execute_v2_metadata_program', {
                **scope, 'program': program('metadata.member.status.set', {
                    'dimensionId': ('PeriodAxis' if member.startswith('P') else 'Metric'),
                    'memberId': member, 'status': 'Inactive',
                    'expectedMetadataRevision': revision}),
                'idempotency_key': 'deny-' + member + '-' + secrets.token_hex(4)})
            _error(result, code)

        await denied_member('Fact', 'MEMBER_HAS_COORDINATES')
        await denied_member('Lock', 'MEMBER_HAS_ACTIVE_LOCK')
        reopen_program = program('cube.write.scope.reopen', {
            'lockId': locked['lockId'],
            'expectedStateToken': locked['stateToken'],
            'reason': 'Clear metadata dependency'})
        reopen_preview = await call(admin, 'preview_v2_program', {
            **scope, 'program': reopen_program})
        reopen_admission = await call(admin, 'issue_v2_operation_admission', {
            **scope, 'program': reopen_program})
        await call(admin, 'apply_v2_cube_write_scope_transition', {
            **scope, 'program': reopen_program,
            'preview_token': reopen_preview['previewToken'],
            'idempotency_key': reopen_admission['operationId']})
        await metadata('metadata.member.status.set', {
            'dimensionId': 'Metric', 'memberId': 'Lock', 'status': 'Inactive'})

        await denied_member('Child', 'MEMBER_HAS_ACTIVE_RELATIONSHIPS')
        await metadata('metadata.relationship.status.set', {
            'relationshipId': 'edge-parent-child', 'status': 'Inactive'})
        await metadata('metadata.member.status.set', {
            'dimensionId': 'Metric', 'memberId': 'Child', 'status': 'Inactive'})
        await metadata('metadata.member.status.set', {
            'dimensionId': 'Metric', 'memberId': 'Child', 'status': 'Active'})
        await metadata('metadata.relationship.status.set', {
            'relationshipId': 'edge-parent-child', 'status': 'Active'})
        await denied_member('P2', 'MEMBER_HAS_CALENDAR_PERIOD')
        await denied_member('RefTarget', 'MEMBER_HAS_SEMANTIC_REFERENCES')
        await metadata('metadata.member.attribute.set', {
            'dimensionId': 'Metric', 'memberId': 'RefSource', 'slot': 1,
            'value': None})
        await denied_member('RefTarget', 'MEMBER_HAS_SEMANTIC_REFERENCES')
        await metadata('metadata.relationship.attribute.set', {
            'dimensionId': 'Metric', 'relationshipId': 'edge-parent-child',
            'slot': 1, 'value': None})
        await metadata('metadata.member.status.set', {
            'dimensionId': 'Metric', 'memberId': 'RefTarget', 'status': 'Inactive'})
        await metadata('metadata.member.status.set', {
            'dimensionId': 'Metric', 'memberId': 'RefTarget', 'status': 'Active'})

        # Reactivation must not revive a member whose semantic target is down.
        await metadata('metadata.member.attribute.set', {
            'dimensionId': 'Metric', 'memberId': 'RefSource', 'slot': 1,
            'value': 'RefTarget'})
        await metadata('metadata.member.status.set', {
            'dimensionId': 'Metric', 'memberId': 'RefSource', 'status': 'Inactive'})
        await metadata('metadata.member.status.set', {
            'dimensionId': 'Metric', 'memberId': 'RefTarget', 'status': 'Inactive'})
        failed = await admin.call_tool('execute_v2_metadata_program', {**scope,
            'program': program('metadata.member.status.set', {
                'dimensionId': 'Metric', 'memberId': 'RefSource',
                'status': 'Active', 'expectedMetadataRevision': revision}),
            'idempotency_key': 'metadata-guard-stale-ref'})
        _error(failed, 'SEMANTIC_REFERENCE_MEMBER_UNAVAILABLE')
        await metadata('metadata.member.status.set', {
            'dimensionId': 'Metric', 'memberId': 'RefTarget', 'status': 'Active'})
        await metadata('metadata.member.status.set', {
            'dimensionId': 'Metric', 'memberId': 'RefSource', 'status': 'Active'})
        replay_key = 'metadata-guard-clear-reference'
        replay_args = {'dimensionId': 'Metric', 'memberId': 'RefSource',
                       'slot': 1, 'value': None,
                       'expectedMetadataRevision': revision}
        first = await call(admin, 'execute_v2_metadata_program', {**scope,
            'program': program('metadata.member.attribute.set', replay_args),
            'idempotency_key': replay_key})
        revision += 1
        second = await call(admin, 'execute_v2_metadata_program', {**scope,
            'program': program('metadata.member.attribute.set', replay_args),
            'idempotency_key': replay_key})
        assert first['result']['operationId'] == second['result']['operationId']
        assert first['result']['committedRevision'] == second['result']['committedRevision']

        # A registry role added after population is not a fact axis and can
        # therefore qualify inactive-dimension reactivation independently.
        await metadata('metadata.dimension.create', {
            'dimensionId': 'CurrencyRegistry', 'name': 'Currency Registry',
            'modelRole': 'Currency'})
        await metadata('metadata.member.create', {
            'dimensionId': 'CurrencyRegistry', 'memberId': 'Only', 'name': 'Only'})
        await metadata('metadata.member.status.set', {
            'dimensionId': 'CurrencyRegistry', 'memberId': 'Only', 'status': 'Inactive'})
        await metadata('metadata.dimension.status.set', {
            'dimensionId': 'CurrencyRegistry', 'status': 'Inactive'})
        failed = await admin.call_tool('execute_v2_metadata_program', {**scope,
            'program': program('metadata.member.status.set', {
                'dimensionId': 'CurrencyRegistry', 'memberId': 'Only',
                'status': 'Active', 'expectedMetadataRevision': revision}),
            'idempotency_key': 'metadata-guard-inactive-dimension'})
        _error(failed, 'ACTIVE_DIMENSION_REQUIRED')
        await metadata('metadata.dimension.status.set', {
            'dimensionId': 'CurrencyRegistry', 'status': 'Active'})
        await metadata('metadata.member.status.set', {
            'dimensionId': 'CurrencyRegistry', 'memberId': 'Only', 'status': 'Active'})

        discovery = await call(admin, 'list_v2_functions', scope)
        assert discovery['enabledCapabilities'] == []
        assert 'metadata.member.status.set' in discovery['functions']
        assert 'consolidation.ownership.value.set' not in discovery['functions']
        await call(admin, 'set_v2_application_access', {**scope,
            'program': program('security.application.access.set', {
                'subjectId': reader_subject, 'action': 'grant', 'role': 'Reader'}),
            'idempotency_key': 'metadata-guard-reader'})
        cross = await admin.call_tool('execute_v2_metadata_program', {
            **other_scope, 'program': program('metadata.relationship.status.set', {
                'relationshipId': 'edge-parent-child', 'status': 'Inactive',
                'expectedMetadataRevision': 0}),
            'idempotency_key': 'metadata-guard-cross-app'})
        _error(cross, 'RELATIONSHIP_UNAVAILABLE')

    reader = token(private, issuer, 'epm-disposable-mcp', reader_subject)
    async with client(5194, reader) as view:
        discovery = await call(view, 'list_v2_functions', scope)
        assert 'metadata.member.status.set' not in discovery['functions']
        denied = await view.call_tool('execute_v2_metadata_program', {**scope,
            'program': program('metadata.member.status.set', {
                'dimensionId': 'Metric', 'memberId': 'Free',
                'status': 'Inactive', 'expectedMetadataRevision': revision}),
            'idempotency_key': 'metadata-guard-reader-denied'})
        _error(denied, 'APPLICATION_GRANT_REQUIRED')

    # Ownership is optional and isolated to a financial-enabled application.
    financial_revision = 0
    async with client(5194, operator) as admin:
        async def financial_metadata(function, arguments):
            nonlocal financial_revision
            result = await call(admin, 'execute_v2_metadata_program', {
                **financial_scope, 'program': program(function, {**arguments,
                    'expectedMetadataRevision': financial_revision}),
                'idempotency_key': 'ownership-meta-' + str(financial_revision)})
            financial_revision += 1
            return result
        for dimension, role, members in (
                ('EntityAxis', 'Entity', ('Parent', 'Child')),
                ('ScenarioAxis', 'Scenario', ('Actual',)),
                ('YearAxis', 'Year', ('Y26',)),
                ('PeriodAxis', 'Period', ('P1',))):
            await financial_metadata('metadata.dimension.create', {
                'dimensionId': dimension, 'name': dimension, 'modelRole': role})
            for member in members:
                await financial_metadata('metadata.member.create', {
                    'dimensionId': dimension, 'memberId': member, 'name': member})
        await financial_metadata('metadata.relationship.create', {
            'dimensionId': 'EntityAxis', 'relationshipId': 'ownership-edge',
            'parentMemberId': 'Parent', 'childMemberId': 'Child'})
        ownership_args = {'relationshipId': 'ownership-edge',
            'scenarioId': 'Actual', 'yearId': 'Y26', 'periodId': 'P1',
            'account': 'POWN', 'op': 'Set',
            'value': {'type': 'AmountLiteral', 'decimal': '100'},
            'expectedChangeId': '',
            'expectedMetadataRevision': financial_revision,
            'expectedPolicyRevision': 0}
        owned = (await call(admin, 'execute_v2_ownership_program', {
            **financial_scope,
            'program': program('consolidation.ownership.value.set', ownership_args),
            'idempotency_key': 'metadata-guard-ownership'}))['result']
        blocked = await admin.call_tool('execute_v2_metadata_program', {
            **financial_scope,
            'program': program('metadata.relationship.status.set', {
                'relationshipId': 'ownership-edge', 'status': 'Inactive',
                'expectedMetadataRevision': financial_revision}),
            'idempotency_key': 'metadata-guard-ownership-blocked'})
        _error(blocked, 'RELATIONSHIP_HAS_ACTIVE_OWNERSHIP')
        clear = {**ownership_args, 'op': 'Clear',
                 'expectedChangeId': owned['changeId'],
                 'expectedPolicyRevision': owned['policyRevision']}
        clear.pop('value')
        await call(admin, 'execute_v2_ownership_program', {**financial_scope,
            'program': program('consolidation.ownership.value.set', clear),
            'idempotency_key': 'metadata-guard-ownership-clear'})
        await financial_metadata('metadata.relationship.status.set', {
            'relationshipId': 'ownership-edge', 'status': 'Inactive'})

    return {
        'genericApplicationId': app, 'financialApplicationId': financial,
        'identityMode': 'local HTTPS JWKS signed JWT (not real Keycloak)',
        'genericConsolidationDisabled': True,
        'populatedFactGuard': True, 'planningLockGuardAndClear': True,
        'activeRelationshipGuardAndClear': True, 'calendarGuard': True,
        'memberSemanticReferenceGuardAndClear': True,
        'relationshipSemanticReferenceGuardAndClear': True,
        'inactiveDimensionReactivationGuard': True,
        'staleSemanticReferenceReactivationGuard': True,
        'ownershipGuardAndClear': True, 'metadataReplayHistory': True,
        'readerFilteredAndDenied': True, 'crossApplicationHidden': True}
