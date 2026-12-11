"""Discovery recovery is the same closed native-owner set as fixed dispatch."""
import unittest
from unittest import mock

from epm_core.postgres_metadata import METADATA_MUTATION_FUNCTIONS
from epm_core.expired_operation_replay import replay_owner_profile
from epm_core.persistence_contract import ApplicationScope
from epm_core.postgres_language_v2 import PostgresLanguageV2
from epm_core.processing_operation_registry import operation_contracts
from platform_postgres_web_http import _EXPORT_WRITES, _METADATA_ACTIONS, _SOURCE_ACTIONS, _SOURCE_LOAD_WRITES


class ExpiredOperationReplayDiscoveryTests(unittest.TestCase):
    def test_authorization_recovery_names_its_native_fence_and_public_transports(self):
        from epm_core.postgres_security_language import PostgresSecurityLanguage
        from epm_core.mcp_function_routing import application_tools
        name = 'security.application.authorization.apply'
        functions = PostgresSecurityLanguage.catalog()['functions']
        recovery = operation_contracts(functions, scope='application')[name]['replay']['expiredAdmission']
        self.assertTrue(recovery['supported'])
        self.assertFalse(recovery['renewAdmission'])
        self.assertEqual(recovery['transports'], {
            'browserPath':'/api/security', 'mcpTool':'set_v2_application_access'})
        self.assertEqual(application_tools(name, functions[name]), ('set_v2_application_access',))
        self.assertIn('APPLICATION_AUTHORIZATION_ADMISSION_EXPIRED', recovery['missingOriginal'])
        self.assertIn('APPLICATION_AUTHORIZATION_ADMISSION_EXPIRED', functions[name]['programContract']['recovery'])

    def test_recovery_is_explicit_per_native_owner_and_transport(self):
        functions = PostgresLanguageV2.catalog()['functions']
        contracts = operation_contracts(functions, scope='application')
        covered = {name for name in functions if replay_owner_profile(name) is not None}
        self.assertEqual(len(covered), 59 + len(METADATA_MUTATION_FUNCTIONS) - 2)
        validation = contracts['python.program.validate']['replay']['expiredAdmission']
        self.assertEqual(validation['strategy'], 'lookup_original_accepted_intent_only')
        self.assertEqual(validation['currentNativePermission'], 'rule_validate')
        self.assertEqual(validation['transports'], {
            'browserPath': '/api/python-build', 'mcpTool': 'execute_v2_python_program_build'})
        self.assertFalse(validation['renewAdmission'])
        recalculation = contracts['calculation.recalculate.request']['replay']['expiredAdmission']
        self.assertEqual(recalculation['transports'],
            {'browserPath': None, 'mcpTool': 'execute_v2_expression_rule_program'})
        self.assertIn('named MCP tool', recalculation['transportBoundary'])
        self.assertEqual(replay_owner_profile('application.rule.run'), {
            'owner': 'application-rule-run', 'nativeOwner': 'PostgresApplicationRuleRun.replay',
            'browserPath': '/api/rule-action', 'mcpTool': 'execute_v2_expression_rule_program'})
        self.assertEqual(replay_owner_profile('cube.write.scope.submit'), {
            'owner': 'cube-write-scope', 'nativeOwner': 'PostgresPlanningLocks.replay',
            'browserPath': '/api/planning-action', 'mcpTool': 'apply_v2_cube_write_scope_transition'})
        self.assertEqual(replay_owner_profile('application.decision.replace'), {
            'owner': 'application-decision', 'nativeOwner': 'PostgresApplicationDecisions.replay',
            'browserPath': '/api/application-decision', 'mcpTool': 'execute_v2_application_decision'})
        calendar = 'metadata.calendar.period.set'
        self.assertIn(calendar, _METADATA_ACTIONS)
        self.assertEqual(replay_owner_profile(calendar), {
            'owner': 'calendar-period', 'nativeOwner': 'PostgresCalendarPeriods.replay',
            'browserPath': '/api/metadata-action', 'mcpTool': 'execute_v2_calendar_program'})
        from epm_core.mcp_function_routing import application_tools
        for function, owner in (
                ('metadata.layout.populated.replace.request', 'layout-replacement-request'),
                ('metadata.layout.populated.activate.request', 'layout-activation-request')):
            self.assertIn(function, _METADATA_ACTIONS)
            profile = replay_owner_profile(function)
            self.assertEqual((profile['owner'], profile['browserPath'], profile['mcpTool']),
                             (owner, '/api/metadata-action', 'execute_v2_metadata_program'))
            self.assertEqual(application_tools(function, functions[function]), ('execute_v2_metadata_program',))
        for name in covered:
            profile = replay_owner_profile(name)
            recovery = contracts[name]['replay']['expiredAdmission']
            self.assertTrue(recovery['supported'])
            self.assertFalse(recovery['renewAdmission'])
            self.assertEqual(recovery['currentNativePermission'], functions[name]['permission'])
            self.assertIn('no new work', recovery['missingOriginal'])
            self.assertEqual(recovery['nativeOwner'], profile['nativeOwner'])
            if profile['mcpTool'] is None:
                allowed = {'/api/source-action': _SOURCE_ACTIONS,
                           '/api/source-load': _SOURCE_LOAD_WRITES,
                           '/api/export': _EXPORT_WRITES}[profile['browserPath']]
                self.assertIn(name, allowed)
                self.assertIn('Browser source packet only', recovery['transportBoundary'])
        for name in ('python.program.save', 'metadata.hierarchy.build',
                     'application.rule.run.cancel', 'application.rule.run.reconcile'):
            self.assertFalse(contracts[name]['replay']['expiredAdmission']['supported'])
        self.assertNotIn('expiredAdmission', contracts['application.state.read']['replay'])

    def test_every_advertised_owner_dispatches_lookup_and_missing_original_refuses(self):
        language = object.__new__(PostgresLanguageV2)
        language.dsn = 'unused'; language.identity = mock.Mock(); language.preview_secret = b'x'*32
        scope = ApplicationScope('workspace', 'application')
        owners = {
            'batch': ('replay_batch', {}), 'spread': ('replay_spread', {}),
            'calculated-member': ('replay_calculated_member', {'definitionId':'original'}),
            'cube-write-scope': ('replay_planning_lock', {}),
            'application-decision': ('PostgresApplicationDecisions', {}),
            'calendar-period': ('PostgresCalendarPeriods', {}),
            'metadata-attribute': ('PostgresAttributeCatalog', {}),
            'metadata-mutation': ('execute_metadata', {}),
            'layout-replacement-request': ('PostgresPopulatedLayoutReplacements', {'idempotencyKey': 'inner-layout-key'}),
            'layout-activation-request': ('PostgresPopulatedLayoutActivation', {'idempotencyKey': 'inner-layout-key'}),
            'detail': ('PostgresJobQueue', {}),
            'source-begin': ('PostgresSourceBatch', {'idempotencyKey': 'inner-key', 'mode': 'merge',
                'scopeMembers': {}, 'scopeAll': True, 'expectedMetadataRevision': 1, 'expectedDataRevision': 2}),
            'source-publish': ('PostgresSourceBatch', {'batchId': 'b'*32, 'previewToken': 'original'}),
            'source-csv-append': ('PostgresSourceBatch', {'batchId':'b'*32,'chunkIndex':0,'csvText':'original'}),
            'source-seal': ('PostgresSourceBatch', {'batchId':'b'*32,'expectedRows':1,'expectedContentDigest':'d'*64}),
            'source-manifest': ('PostgresSourceUploadManifest', {
                'batchId': 'b'*32, 'requestKey':'inner-key', 'originKind':'file',
                'originRef':'fixture.csv', 'schemaVersion':'fixture.v1', 'schema':{},
                'contentDigest':'d'*64}),
            'import': ('PostgresImportExecution', {'idempotencyKey': 'inner-key',
                'batchId': 'b'*32, 'previewToken': 'original'}),
            'scenario-copy': ('PostgresScenarioCopy', {'idempotencyKey': 'inner-key'}),
            'export': ('PostgresTransferOrchestration', {'idempotencyKey': 'inner-key'}),
            'schedule': ('PostgresApplicationSchedules', {}),
            'execution-delegation': ('PostgresExecutionDelegations', {}),
            'python-schedule': ('PostgresPythonSchedules', {}),
            'assignment-definition': ('PostgresApplicationAssignments', {}),
            'workflow-definition': ('PostgresApplicationWorkflows', {}),
            'workflow-occurrence': ('PostgresApplicationWorkflowOccurrences', {}),
            'python-build': ('PostgresPythonBuildPublic', {}),
            'python-run': ('PostgresPythonRun', {}),
            'application-rule-run': ('PostgresApplicationRuleRun', {'ruleId': 'retained-rule'}),
            'calculation-recalculate': ('PostgresCalculationInspection', {}),
        }
        direct_lookup = {'batch', 'spread', 'calculated-member', 'cube-write-scope', 'metadata-mutation'}
        functions = PostgresLanguageV2.catalog()['functions']
        for name in functions:
            profile = replay_owner_profile(name)
            if profile is None:
                continue
            owner = profile['owner']; target, arguments = owners[owner]
            request = {'languageVersion': 2, 'function': name, 'arguments': arguments}
            if owner in direct_lookup:
                patch = mock.patch.object(language, target, return_value=None)
            else:
                module = ('epm_core.postgres_import_execution' if owner == 'import'
                          else 'epm_core.postgres_application_rule_workflow' if owner == 'application-rule-run'
                          else 'epm_core.source_staging_status' if owner in (
                              'source-begin','source-csv-append','source-seal','source-manifest')
                          else 'epm_core.postgres_language_v2')
                patch = mock.patch(module + '.' + target)
            with self.subTest(function=name), patch as lookup, mock.patch(
                    'epm_core.postgres_language_v2.authenticate_operation_admission'), mock.patch(
                    'epm_core.postgres_line_detail_job.compile_program', return_value=[]):
                if owner not in direct_lookup:
                    for method in ('replay_batch', 'replay_begin', 'replay_publication',
                                   'replay', 'prepare', 'execute', 'execute_program', 'recalculate',
                                   'append_csv', 'seal', 'create'):
                        getattr(lookup.return_value, method).return_value = None
                for kind, actual in (('browserPath', '/api/submit'),
                                     ('browserPath', '/api/source-load'),
                                     ('browserPath', '/api/source-action'),
                                     ('browserPath', '/api/export'),
                                     ('browserPath', '/api/application-schedule'),
                                     ('browserPath', '/api/execution-delegation'),
                                     ('browserPath', '/api/python-schedule'),
                                     ('browserPath', '/api/application-assignment'),
                                     ('browserPath', '/api/application-workflow'),
                                     ('browserPath', '/api/application-workflow-occurrence'),
                                     ('browserPath', '/api/python-build'),
                                     ('browserPath', '/api/python-run'),
                                     ('browserPath', '/api/rule-action'),
                                     ('browserPath', '/api/planning-action'),
                                     ('browserPath', '/api/application-decision'),
                                     ('browserPath', '/api/metadata-action'),
                                     ('mcpTool', 'submit_v2_program'),
                                     ('mcpTool', 'execute_v2_application_schedule'),
                                     ('mcpTool', 'execute_v2_execution_delegation'),
                                     ('mcpTool', 'execute_v2_python_program_registry'),
                                     ('mcpTool', 'execute_v2_application_assignment'),
                                     ('mcpTool', 'execute_v2_application_workflow'),
                                     ('mcpTool', 'execute_v2_python_program_build'),
                                     ('mcpTool', 'execute_v2_python_program_run'),
                                     ('mcpTool', 'execute_v2_expression_rule_program'),
                                     ('mcpTool', 'apply_v2_cube_write_scope_transition'),
                                     ('mcpTool', 'execute_v2_application_decision'),
                                     ('mcpTool', 'execute_v2_calendar_program'),
                                     ('mcpTool', 'execute_v2_metadata_program'),
                                     ('mcpTool', 'execute_v2_application_workflow_occurrence')):
                    if profile[kind] != actual:
                        with self.assertRaisesRegex(ValueError, 'OPERATION_ADMISSION_EXPIRED'):
                            language.reconcile_expired_operation(scope, request,
                                idempotency_key='original-oa1', transport=(kind, actual))
                        lookup.assert_not_called()
                transport = (('browserPath', profile['browserPath']) if profile['browserPath'] else
                             ('mcpTool', profile['mcpTool']))
                with self.assertRaisesRegex(ValueError, 'OPERATION_ADMISSION_EXPIRED'):
                    language.reconcile_expired_operation(scope, request, idempotency_key='original-oa1',
                        transport=transport)
                self.assertEqual(lookup.call_count, 1)
                if owner == 'metadata-mutation':
                    lookup.assert_called_once_with(scope, request, idempotency_key='original-oa1', replay_only=True)
                if owner == 'calendar-period':
                    lookup.return_value.replay.assert_called_once_with(
                        scope, request, idempotency_key='original-oa1')
                if owner in ('layout-replacement-request', 'layout-activation-request'):
                    lookup.return_value.execute.assert_called_once_with(scope, request, replay_only=True)
                if owner in ('assignment-definition', 'workflow-definition', 'execution-delegation',
                             'python-schedule'):
                    lookup.return_value.execute.assert_called_once_with(
                        scope, request, idempotency_key='original-oa1', replay_only=True)
                if owner == 'source-manifest':
                    manifest = lookup.return_value.create.call_args
                    self.assertEqual(manifest.kwargs['request_key'], 'original-oa1')
                    self.assertTrue(manifest.kwargs['replay_only'])
                if owner in ('scenario-copy', 'export'):
                    call = (lookup.return_value.prepare if owner == 'scenario-copy'
                            else lookup.return_value.execute).call_args
                    self.assertEqual(call.args[1]['arguments']['idempotencyKey'], 'original-oa1')
                    self.assertTrue(call.kwargs['replay_only'])
                if owner == 'calculation-recalculate':
                    lookup.return_value.recalculate.assert_called_once_with(
                        scope, request, idempotency_key='original-oa1',
                        admission_secret=language.preview_secret, replay_only=True)
        with mock.patch('epm_core.postgres_language_v2.authenticate_operation_admission'):
            with self.assertRaisesRegex(ValueError, 'OPERATION_ADMISSION_EXPIRED'):
                language.reconcile_expired_operation(scope, {'languageVersion': 2,
                    'function': 'metadata.hierarchy.build', 'arguments': {}}, idempotency_key='original-oa1')
