"""Progressive discovery preserves exact contracts and current scope/grants."""
from copy import deepcopy
import json
import time
import unittest

from epm_core.application_catalog_projection import (
    CatalogDiscoveryError, MAX_FUNCTION_PAGE_BYTES, application_catalog,
    discover_catalog)
from epm_core.mcp_diagnostics import DiagnosticToolError
from epm_core.mcp_function_routing import with_mcp_tools
from epm_core.persistence_contract import ApplicationScope
from epm_core.postgres_application_capabilities import parse_program, STATE_READ, _state_result
from epm_core.postgres_capability_contract import function_registry_digest
from epm_core.postgres_language_v2 import PostgresLanguageV2
from epm_core.processing_operation_registry import processing_registry_digest
from tests.test_mcp_execution import fixture_worker, request
import platform_postgres_mcp_server as bound_mcp
import platform_postgres_router_mcp_server as routed_mcp
import platform_postgres_web_http as web


class ApplicationCatalogDiscoveryTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.source = PostgresLanguageV2.catalog()
        cls.reader = application_catalog(cls.source, security_functions={},
            enabled=(), allowed={'read'}, scope=ApplicationScope('w', 'a'),
            state={'capability_revision': 0, 'security_revision': 1})
        cls.editor = application_catalog(cls.source, security_functions={},
            enabled=(), allowed={'read', 'write'}, scope=ApplicationScope('w', 'a'),
            state={'capability_revision': 0, 'security_revision': 1})

    def test_summary_is_small_and_first_read_is_parser_valid(self):
        result = discover_catalog(self.reader, {'view': 'summary'})
        self.assertEqual(result['functions'], {})
        self.assertEqual(result['operationContracts'], {})
        summary = result['discovery']
        self.assertFalse(summary['contractsComplete'])
        self.assertEqual(sum(f['count'] for f in summary['families']),
                         len(self.reader['functions']))
        first = summary['firstRead']
        self.assertEqual((first['workspaceId'], first['applicationId']), ('w', 'a'))
        self.assertEqual(parse_program(first['program'], STATE_READ), {})
        self.assertLess(len(json.dumps(result)), len(json.dumps(self.reader)) // 5)

    def test_first_read_structural_contract_matches_parser_and_result(self):
        from jsonschema import Draft202012Validator
        spec = self.reader['functions'][STATE_READ]
        self.assertEqual(spec['exampleUse'], 'authorized-read')
        validate = Draft202012Validator(spec['programSchema']).validate
        example = spec['programContract']['examples'][0]['program']
        self.assertEqual(example, discover_catalog(self.reader, {'view': 'summary'})
                         ['discovery']['firstRead']['program'])
        validate(example)
        self.assertEqual(parse_program(example, STATE_READ), {})
        for program in ({**example, 'languageVersion': True},
                        {k: v for k, v in example.items() if k != 'arguments'},
                        {**example, 'arguments': {'sql': 'forbidden'}},
                        {**example, 'function': 'unknown'}):
            self.assertFalse(Draft202012Validator(spec['programSchema']).is_valid(program))
            with self.assertRaises(ValueError):
                parse_program(program, STATE_READ)
        result = _state_result({'application_status': 'Active',
            **{key: 1 for key in ('metadata_revision', 'data_revision',
                'schema_epoch', 'capability_revision', 'security_revision',
                'policy_revision', 'commit_revision')}})
        Draft202012Validator(spec['resultSchema']).validate(
            {'languageVersion': 2, 'function': STATE_READ, 'result': result})

    def test_all_pages_reconstruct_the_exact_authorized_catalogue(self):
        query = {'view': 'functions', 'limit': 7}
        functions, contracts = {}, {}
        while True:
            result = discover_catalog(self.editor, query)
            self.assertLessEqual(len(result['functions']), 7)
            self.assertFalse(set(result['functions']) & set(functions))
            functions.update(result['functions'])
            contracts.update(result['operationContracts'])
            self.assertEqual(result['registryDigest'],
                             function_registry_digest(result['functions']))
            self.assertEqual(result['processingRegistryDigest'],
                             processing_registry_digest(result['operationContracts']))
            if not result['discovery']['hasMore']:
                self.assertIsNone(result['discovery']['next'])
                break
            query['after'] = result['discovery']['next']
        self.assertEqual(functions, self.editor['functions'])
        self.assertEqual(contracts, self.editor['operationContracts'])
        self.assertEqual(discover_catalog(self.editor)['functions'], functions)
        self.assertTrue(discover_catalog(self.editor)['discovery']['contractsComplete'])

    def test_large_requested_pages_obey_wire_budget_and_reconstruct_catalogue(self):
        query = {'view': 'functions', 'limit': 100}
        seen = {}
        while True:
            page = discover_catalog(self.editor, query)
            self.assertLessEqual(len(json.dumps(page).encode()),
                                 MAX_FUNCTION_PAGE_BYTES)
            self.assertTrue(page['functions'])
            self.assertFalse(set(page['functions']) & set(seen))
            seen.update(page['functions'])
            self.assertEqual(page['discovery']['returnedFunctionCount'],
                             len(page['functions']))
            if not page['discovery']['hasMore']:
                break
            query['after'] = page['discovery']['next']
        self.assertEqual(seen, self.editor['functions'])

    def test_one_oversized_function_fails_instead_of_emitting_an_unbounded_page(self):
        catalog = deepcopy(self.reader)
        catalog['functions'][STATE_READ]['result'] = 'x' * MAX_FUNCTION_PAGE_BYTES
        with self.assertRaisesRegex(ValueError,
                'CATALOG_FUNCTION_CONTRACT_EXCEEDS_PAGE_BUDGET'):
            discover_catalog(catalog, {'view': 'functions', 'function': STATE_READ})

    def test_family_and_exact_function_do_not_reveal_denied_names(self):
        hidden = next(iter(set(self.editor['functions']) - set(self.reader['functions'])))
        for name in (hidden, 'unknown.function'):
            result = discover_catalog(self.reader, {'view': 'functions', 'function': name})
            self.assertEqual(result['functions'], {})
            self.assertEqual(result['discovery']['matchingFunctionCount'], 0)
        family = self.reader['operationContracts'][STATE_READ]['family']
        result = discover_catalog(self.reader,
            {'view': 'functions', 'family': family, 'function': STATE_READ})
        self.assertEqual(set(result['functions']), {STATE_READ})
        self.assertTrue(result['discovery']['contractsComplete'])

    def test_exact_retired_sequence_discovery_is_empty_and_current_guide_is_visible(self):
        for name in ('rules.numeric_sequence.list',
                     'rules.numeric_sequence.read', 'rules.numeric_sequence.run'):
            with self.subTest(name=name):
                self.assertIn(name, self.source['functions'])  # Private history decoder.
                result = discover_catalog(self.reader,
                    {'view': 'functions', 'function': name})
                self.assertEqual(result['functions'], {})
                self.assertEqual(result['discovery']['matchingFunctionCount'], 0)
        current = discover_catalog(self.reader,
            {'view': 'functions', 'function': 'application.rule.list'})
        guide = current['functions']['application.rule.list']['orderedNumericGuide']
        self.assertEqual(guide['ownerKind'], 'ApplicationRule')
        self.assertFalse(guide['automaticMigration'])
        self.assertLess(len(json.dumps(current).encode()), 32 * 1024)

    def test_continuations_reject_changed_authority_scope_contract_or_query(self):
        query = {'view': 'functions', 'limit': 1}
        after = discover_catalog(self.editor, query)['discovery']['next']
        changed = [self.reader]
        for path, value in [(('securityRevision',), 2), (('capabilityRevision',), 2),
                            (('semanticRegistryDigest',), 'f' * 64),
                            (('listener', 'applicationId'), 'other')]:
            catalog = deepcopy(self.editor)
            target = catalog
            for key in path[:-1]:
                target = target[key]
            target[path[-1]] = value
            changed.append(catalog)
        for catalog in changed:
            with self.assertRaisesRegex(ValueError, 'CATALOG_CONTINUATION_STALE'):
                discover_catalog(catalog, {**query, 'after': after})
        with self.assertRaisesRegex(ValueError, 'CATALOG_CONTINUATION_STALE'):
            discover_catalog(self.editor, {**query, 'after': after, 'family': 'other'})
        with self.assertRaisesRegex(ValueError, 'CATALOG_CONTINUATION_INVALID'):
            discover_catalog(self.editor, {**query, 'after': {**after, 'last': 'hidden'}})

    def test_invalid_options_never_fall_back_to_unbounded_discovery(self):
        for query in ({'view': 'all'}, {'view': []}, {'view': 'functions', 'limit': True},
                      {'view': 'functions', 'limit': 0}, {'view': 'functions', 'limit': 101},
                      {'view': 'summary', 'after': {}}, {'family': 'x'}, [],
                      {'view': 'functions', 'function': {}}, {'unexpected': True}):
            with self.subTest(query=query), self.assertRaisesRegex(
                    ValueError, 'CATALOG_DISCOVERY_ARGUMENTS_INVALID'):
                discover_catalog(self.reader, query)

    def test_continuation_revision_fields_require_actual_integers(self):
        query = {'view': 'functions', 'limit': 1}
        after = discover_catalog(self.reader, query)['discovery']['next']
        for field, malformed in (('securityRevision', True), ('securityRevision', 1.0),
                                 ('capabilityRevision', False), ('capabilityRevision', 0.0)):
            with self.subTest(field=field, malformed=malformed), self.assertRaisesRegex(
                    ValueError, '^CATALOG_CONTINUATION_INVALID$'):
                discover_catalog(self.reader, {**query, 'after': {**after, field: malformed}})

    def test_discovery_repairs_are_safe_and_shared_by_browser_and_mcp(self):
        query = {'view': 'functions', 'limit': 1}
        after = discover_catalog(self.editor, query)['discovery']['next']
        marker = 'sent-by-private-caller'
        cases = (
            (self.reader, {'view': marker}, 400, '$.discovery.view'),
            (self.reader, {**query, 'limit': marker}, 400, '$.discovery.limit'),
            (self.reader, {**query, 'family': [marker]}, 400, '$.discovery.family'),
            (self.reader, {**query, 'function': {marker: marker}}, 400, '$.discovery.function'),
            (self.reader, {**query, marker: marker}, 400, '$.discovery'),
            (self.editor, {**query, 'after': {**after, 'last': marker}}, 400, '$.discovery.after'),
            (self.reader, {**query, 'after': after}, 409, '$.discovery.after'),
        )
        for catalog, malformed, expected_status, path in cases:
            with self.subTest(query=malformed):
                with self.assertRaises(CatalogDiscoveryError) as caught:
                    discover_catalog(catalog, malformed)
                details = caught.exception.diagnostics
                status, code = web._value_error_response(caught.exception)
                self.assertEqual((status, details['path']), (expected_status, path))
                browser = web._error_payload({}, status, code, details=details)
                for module in (bound_mcp, routed_mcp):
                    with self.assertRaises(DiagnosticToolError) as failure:
                        module._call(lambda: discover_catalog(catalog, malformed))
                    mcp = failure.exception.result()
                    self.assertEqual(mcp.structured_content, {key: browser[key]
                        for key in ('code', 'message', 'details')})
                    self.assertEqual(json.loads(mcp.content[0].text), mcp.structured_content)
                self.assertFalse(browser['retryable'])
                self.assertNotIn(marker, json.dumps(browser))
                with self.assertRaises(ValueError):
                    DiagnosticToolError({**details, 'recovery': marker})

    def test_discovery_diagnostic_crosses_the_isolated_worker(self):
        worker = fixture_worker('technical_fixture')
        self.addCleanup(worker.stop)
        for code, path in (
                ('CATALOG_CONTINUATION_STALE_RESTART_DISCOVERY', '$.discovery.after'),
                ('CATALOG_AUTHORIZATION_STALE', '$.discovery')):
            with self.subTest(code=code):
                error = CatalogDiscoveryError(code, path)
                details = error.diagnostics
                status, browser_code = web._value_error_response(error)
                self.assertEqual((status, browser_code), (409, code))
                browser = web._error_payload({}, status, code, details=details)
                with self.assertRaises(DiagnosticToolError) as caught:
                    worker.call(request(mode='diagnostic_error', errorCode=code,
                        diagnostics=details), time.monotonic() + 2)
                self.assertEqual(caught.exception.details, details)
                result = caught.exception.result()
                self.assertEqual(result.structured_content,
                    {key: browser[key] for key in ('code', 'message', 'details')})
        self.assertEqual(worker.call(request(value='current'), time.monotonic() + 2)['value'], 'current')

    def test_channel_decorations_preserve_semantics_but_have_exact_own_digest(self):
        browser = application_catalog(self.source, security_functions={},
            enabled=(), allowed={'read'}, scope=ApplicationScope('w', 'a'),
            state={'capability_revision': 0, 'security_revision': 1},
            channel='browser')
        self.assertIn('webOperation', browser['processingPolicy'])
        self.assertNotIn('mcpTool', browser['processingPolicy'])
        self.assertEqual({key: value for key, value in browser.items()
                          if key != 'processingPolicy'},
                         {key: value for key, value in self.reader.items()
                          if key != 'processingPolicy'})
        self.assertEqual(discover_catalog(browser, {'view': 'summary'})['discovery'],
                         discover_catalog(self.reader, {'view': 'summary'})['discovery'])
        mcp = {**self.reader, 'functions': with_mcp_tools(
            self.reader['functions'], scope='application')}
        mcp['registryDigest'] = function_registry_digest(mcp['functions'])
        query = {'view': 'functions', 'function': STATE_READ}
        browser_result, mcp_result = (discover_catalog(catalog, query)
                                      for catalog in (browser, mcp))
        self.assertEqual(browser_result['semanticRegistryDigest'],
                         mcp_result['semanticRegistryDigest'])
        self.assertEqual(browser_result['operationContracts'], mcp_result['operationContracts'])
        self.assertNotEqual(browser_result['registryDigest'], mcp_result['registryDigest'])
        self.assertEqual(mcp_result['functions'][STATE_READ]['mcpTools'], ['read_v2_program'])
        self.assertEqual({k: v for k, v in mcp_result['functions'][STATE_READ].items()
                          if k != 'mcpTools'}, browser_result['functions'][STATE_READ])


if __name__ == '__main__':
    unittest.main()
