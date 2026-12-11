import inspect
import unittest

from epm_core.postgres_capability_contract import CORE_FUNCTIONS, assert_public_program_admitted
from epm_core.postgres_language_v2 import PostgresLanguageV2
from epm_core.postgres_metadata_hierarchy_patch import (
    APPLY, PREVIEW, PostgresHierarchyRelationshipPatch, _closure, _compile,
    catalog)
from epm_core.public_program_contracts import HIERARCHY_EFFECTS, public_program_contract
from epm_core.public_program_diagnostics import ProgramValidationError, _Validator


def program(function, changes, **pins):
    arguments = {
        'dimensionId': 'Entity',
        'changes': changes,
        'expectedMetadataRevision': pins.get('metadata', 7),
        'expectedHierarchyStateToken': pins.get('hierarchy', 'a' * 64),
    }
    if function == APPLY:
        arguments['previewToken'] = pins.get('token', 'signed.preview')
    return {'languageVersion': 2, 'function': function, 'arguments': arguments}


class HierarchyRelationshipPatchTests(unittest.TestCase):
    def test_contract_is_public_generic_and_admin_only(self):
        contracts = catalog()
        self.assertEqual(set(contracts), {PREVIEW, APPLY})
        self.assertEqual(contracts[PREVIEW]['permission'], 'admin')
        self.assertEqual(contracts[APPLY]['permission'], 'admin')
        self.assertTrue(contracts[APPLY]['previewRequired'])
        self.assertTrue({PREVIEW, APPLY}.issubset(CORE_FUNCTIONS))

    def test_compile_canonicalizes_bounded_changes_without_bool_pins(self):
        changes = [
            {'action': 'Deactivate', 'relationshipId': 'r-2'},
            {'action': 'Create', 'relationshipId': 'r-1',
             'parentMemberId': 'parent', 'childMemberId': 'child'},
        ]
        compiled = _compile(program(PREVIEW, changes), PREVIEW, token=False)
        self.assertEqual([c['relationshipId'] for c in compiled['changes']],
                         ['r-1', 'r-2'])
        for invalid in (
            program(PREVIEW, changes, metadata=True),
            program(PREVIEW, changes * 51),
            program(PREVIEW, [changes[0], changes[0]]),
        ):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                _compile(invalid, PREVIEW, token=False)

    def test_existing_named_identifiers_survive_preview_and_apply_admission(self):
        from epm_core.postgres_hierarchies import compile_mutation
        change = {'action': 'Create', 'relationshipId': 'new-edge',
                  'parentMemberId': 'parent', 'childMemberId': 'child'}
        for hierarchy in ('Operating: regional reporting', 'A/B', 'Bilan — été',
                          '財務連結', 'é', 'e\u0301', 'x' * 200):
            with self.subTest(hierarchy=hierarchy):
                creation = {'dimensionId': 'Entity', 'hierarchyId': hierarchy,
                            'name': 'Reporting', 'membershipMode': 'all_active',
                            'isDefault': True, 'expectedMetadataRevision': 7}
                create_program = {'languageVersion': 2,
                                  'function': 'metadata.hierarchy.create', 'arguments': creation}
                self.assertEqual(create_program, assert_public_program_admitted(create_program))
                self.assertEqual(hierarchy, compile_mutation(create_program['function'], creation)[1]['hierarchyId'])
                for function in (PREVIEW, APPLY):
                    raw = program(function, [change])
                    raw['arguments']['hierarchyId'] = hierarchy
                    self.assertEqual(raw, assert_public_program_admitted(raw))
                    self.assertEqual(hierarchy, _compile(raw, function, token=function == APPLY)['hierarchyId'])
                    result_schema = public_program_contract(function)['resultSchema']
                    self.assertTrue(_Validator(result_schema['properties']['result']['properties']['hierarchyId']).is_valid(hierarchy))

    def test_named_identifier_native_limits_remain_exact_and_no_alias_is_created(self):
        from epm_core.postgres_hierarchies import identifier
        change = {'action': 'Deactivate', 'relationshipId': 'old-edge'}
        for hierarchy in (None, 3, '', 'x' * 201, ' leading', 'trailing ',
                          'embedded\ncontrol', 'nul\x00inside', '\u2003wrapped', 'wrapped\u2003'):
            with self.subTest(hierarchy=hierarchy):
                with self.assertRaises(ValueError):
                    identifier(hierarchy)
                for function in (PREVIEW, APPLY):
                    raw = program(function, [change])
                    raw['arguments']['hierarchyId'] = hierarchy
                    with self.assertRaisesRegex(ValueError, 'HIERARCHY_PATCH_ARGUMENTS_INVALID'):
                        _compile(raw, function, token=function == APPLY)
        for function in (PREVIEW, APPLY):
            raw = program(function, [change])
            self.assertNotIn('hierarchyId', _compile(raw, function, token=function == APPLY))

    def test_closure_is_exact_for_shared_paths_and_rejects_cycles(self):
        closure = _closure({'a', 'b', 'c', 'd'}, [
            ('ab', 'a', 'b'), ('ac', 'a', 'c'),
            ('bd', 'b', 'd'), ('cd', 'c', 'd'),
        ])
        self.assertEqual(closure[('a', 'd')], (2, 2))
        self.assertEqual(closure[('d', 'd')], (0, 1))
        with self.assertRaisesRegex(ValueError, 'CYCLE'):
            _closure({'a', 'b'}, [('ab', 'a', 'b'), ('ba', 'b', 'a')])

    def test_hierarchy_effect_examples_match_public_preflight_and_preview_shape(self):
        entries = PostgresLanguageV2.catalog()['functions']
        for function in sorted(HIERARCHY_EFFECTS):
            with self.subTest(function=function):
                contract = public_program_contract(function)
                self.assertEqual(contract['schemaCoverage'], 'program-and-result')
                self.assertEqual(entries[function]['resultSchema'], contract['resultSchema'])
                _Validator.check_schema(contract['resultSchema'])
                for example in contract['programContract']['examples']:
                    raw = example['program']
                    self.assertEqual(assert_public_program_admitted(raw), raw)
                    if function == APPLY:
                        args = dict(raw['arguments'])
                        del args['previewToken']
                        with self.assertRaises(ProgramValidationError) as raised:
                            assert_public_program_admitted({**raw, 'arguments': args})
                        self.assertEqual(raised.exception.diagnostics['path'], '$.arguments.previewToken')
                        before = {'languageVersion': 2, 'function': PREVIEW, 'arguments': args}
                        self.assertEqual(assert_public_program_admitted(before), before)

    def test_apply_keeps_one_transaction_receipt_and_publication_boundary(self):
        source = inspect.getsource(PostgresHierarchyRelationshipPatch.apply)
        for contract in (
            'lock_workspace', 'FOR UPDATE OF s', 'check_in_transaction',
            'operation_receipt', 'hierarchy_state', 'hierarchy_closure',
            'state_token=%s', 'metadata_revision=%s,commit_revision=%s',
            "'kind':'hierarchy.build'", "'operation':'relationship.patch'",
            'record_calculation_impact', "'sourceKind':'hierarchy'",
            "'reason':'hierarchy_changed'", "'impactDigest'",
        ):
            with self.subTest(contract=contract):
                self.assertIn(contract, source)
        self.assertNotIn('commit()', source)

    def test_resolution_reuses_ownership_semantic_and_stale_guards(self):
        source = inspect.getsource(PostgresHierarchyRelationshipPatch._resolve)
        for guard in ('ownership_value_current', 'MemberReference',
                      'SEMANTIC_REFERENCE_MEMBER_UNAVAILABLE',
                      'STALE_METADATA_REVISION',
                      'HIERARCHY_PATCH_STATE_STALE',
                      "model_role']=='Currency'"):
            with self.subTest(guard=guard):
                self.assertIn(guard, source)


if __name__ == '__main__':
    unittest.main()
