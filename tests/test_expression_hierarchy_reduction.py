import copy
import inspect
import unittest

from epm_core.expression_hierarchy_member_set import (
    COMPILER, MAX_MEMBERS, MAX_OUTPUT_GROUPS, MAX_PRESENT_SOURCES,
    cardinality, _digest, normalize_request,
    validate_admission)
from epm_core.persistence_contract import ApplicationScope
from epm_core.postgres_expression import (
    HIERARCHY_REDUCTION_COMPILER, compile_expression_program,
    compiler_for, decode_expression_program)
from epm_core.postgres_jobs import PostgresFixedJobRunner
from epm_core.postgres_language_v2 import PostgresLanguageV2


def authored(kind='Descendants'):
    return {'languageVersion': 2, 'function': 'facts.expression.calculate',
        'arguments': {'sourceMembers': {'Scenario': 'Actual'},
            'expression': {'op': 'SourceAmount'},
            'reduceSelection': {'dimensionId': 'Entity', 'kind': kind,
                'rootMemberId': 'Parent',
                'membershipSemantics': 'UniqueMember',
                'targetMemberId': 'Total',
                'measures': ['SumAmount', 'CountPresent']},
            'resultKey': 'hierarchy.reduction'}}


def context(members=('A', 'B')):
    members = list(members)
    return {'format': 'hierarchy-reduction-v1', 'dimensionId': 'Entity',
        'kind': 'Descendants', 'rootMemberId': 'Parent',
        'hierarchyId':'default','hierarchyStateToken':'4'*64,
        'membershipSemantics': 'UniqueMember',
        'resolvedMemberIds': members, 'membershipDigest': _digest(members),
        'layoutDigest': 'a' * 64, 'metadataRevision': 7}


def sealed(members=('A', 'B'), measures=None):
    return compile_expression_program({'languageVersion': 2,
        'function': 'facts.expression.calculate', 'arguments': {
            'sourceMembers': {'Scenario': 'Actual'},
            'expression': {'op': 'SourceAmount'},
            'reduceMemberSet': {'dimensionId': 'Entity',
                'sourceMemberIds': list(members), 'targetMemberId': 'Total',
                'measures': measures or ['SumAmount', 'CountPresent']},
            'resultKey': 'hierarchy.reduction'}},
        expected_target_state_token=None, published_inputs=(),
        reduction_context=context(members))


class HierarchyExpressionReductionTests(unittest.TestCase):
    def test_authored_contract_is_explicit_unique_member_only(self):
        normalized = normalize_request(authored('Children'))
        self.assertEqual('Children', normalized['reduceSelection']['kind'])
        for mutation in (
            lambda p: p['arguments']['reduceSelection'].__setitem__(
                'membershipSemantics', 'Placement'),
            lambda p: p['arguments']['reduceSelection'].__setitem__(
                'hierarchyStateToken', '4'*64),
            lambda p: p['arguments']['sourceMembers'].__setitem__(
                'Entity', 'A')):
            raw = authored(); mutation(raw)
            with self.subTest(raw=raw), self.assertRaises(ValueError):
                normalize_request(raw)

    def test_v26_seal_is_canonical_and_old_program_is_unchanged(self):
        plan = sealed()
        self.assertEqual(HIERARCHY_REDUCTION_COMPILER, compiler_for(plan)[0])
        self.assertEqual(plan, decode_expression_program(
            plan.normalized_program))
        self.assertEqual(plan, validate_admission(plan.normalized_program,
            _digest(plan.normalized_program)))
        legacy = compile_expression_program({'languageVersion': 2,
            'function': 'facts.expression.calculate', 'arguments': {
                'sourceMembers': {'Entity': 'A'},
                'expression': {'op': 'SourceAmount'},
                'resultKey': 'legacy.expression'}},
            expected_target_state_token=None, published_inputs=())
        self.assertNotEqual(COMPILER, compiler_for(legacy)[0])
        self.assertNotIn('hierarchyReductionContext',
                         legacy.normalized_program)

    def test_context_rejects_tamper_duplicate_unsorted_and_bounds(self):
        plan = sealed().normalized_program
        for mutate in (
            lambda p: p['hierarchyReductionContext'].__setitem__(
                'membershipDigest', '0' * 64),
            lambda p: p['hierarchyReductionContext'].__setitem__(
                'resolvedMemberIds', ['B', 'A']),
            lambda p: p['reduceMemberSet'].__setitem__(
                'sourceMemberIds', ['A']),
        ):
            changed = copy.deepcopy(plan); mutate(changed)
            with self.subTest(changed=changed), self.assertRaises(ValueError):
                decode_expression_program(changed)
        self.assertEqual(100, MAX_MEMBERS)

    def test_cardinality_counts_sources_and_groups_separately_including_empty(self):
        class Result:
            def __init__(self, value): self.value = value
            def fetchone(self): return self.value
        class Db:
            def __init__(self, value): self.value = value; self.query = None
            def execute(self, query, params):
                self.query, self.params = query, params
                return Result(self.value)
        scope = ApplicationScope('workspace', 'application')
        db = Db({'present_source_count': 2, 'grouped_output_count': 1})
        self.assertEqual({'presentSourceCount': 2, 'groupedOutputCount': 1},
                         cardinality(db, scope, sealed()))
        self.assertIn('count(DISTINCT', db.query)
        empty = Db({'present_source_count': 0, 'grouped_output_count': 0})
        self.assertEqual(0, cardinality(empty, scope, sealed())[
            'groupedOutputCount'])
        with self.assertRaisesRegex(ValueError, 'CARDINALITY_LIMIT'):
            cardinality(Db({'present_source_count': 101,
                            'grouped_output_count': 1}), scope, sealed())
        self.assertEqual(100, MAX_PRESENT_SOURCES)
        self.assertEqual(1, MAX_OUTPUT_GROUPS)
        with self.assertRaisesRegex(ValueError, 'CARDINALITY_LIMIT'):
            cardinality(Db({'present_source_count': 2,
                            'grouped_output_count': 2}), scope, sealed())

    def test_average_keeps_count_present_lineage_and_v26_identity(self):
        plan = sealed(measures=['AverageAmount', 'CountPresent'])
        self.assertEqual(('AverageAmount', 'CountPresent'),
                         plan.reduce_member_set[3])
        self.assertEqual(COMPILER, compiler_for(plan)[0])
        publisher = inspect.getsource(
            __import__('epm_core.postgres_expression', fromlist=['x'])
            .PostgresExpressionPublisher.publish)
        reader = inspect.getsource(
            __import__('epm_core.postgres_scale', fromlist=['x'])
            .PostgresScaleReader.read_published)
        scan_module=__import__('epm_core.postgres_calculation_scan',fromlist=['x'])
        scanner = (inspect.getsource(scan_module.PostgresCalculationScan.scan_published)
                   +inspect.getsource(
                       scan_module._decorate_expression_reduction_counts))
        self.assertIn('sum(n.amount)/count(*)', publisher)
        self.assertIn("row['countPresent']", reader)
        self.assertIn("row['countPresent']", scanner)

    def test_public_boundary_seals_program_and_worker_rechecks_context(self):
        preview = inspect.getsource(
            PostgresLanguageV2._preview_hierarchy_reduction)
        submit = inspect.getsource(
            PostgresLanguageV2._submit_hierarchy_reduction)
        worker = inspect.getsource(PostgresFixedJobRunner.run_once)
        expression = inspect.getsource(
            __import__('epm_core.postgres_expression', fromlist=['x'])
            .PostgresExpressionPublisher.publish)
        self.assertIn("'sealedProgram':plan.normalized_program", preview)
        self.assertIn("'presentSourceCount':counts['presentSourceCount']",
                      preview)
        self.assertIn("'groupedOutputCount':counts['groupedOutputCount']",
                      preview)
        self.assertIn('validate_hierarchy_reduction_admission', submit)
        self.assertIn('facts.expression.calculate', worker)
        self.assertIn('validate_publication(db, scope, plan)', expression)
        self.assertIn('EXPRESSION_HIERARCHY_REDUCTION_CARDINALITY_MISMATCH',
                      expression)
        contract = PostgresLanguageV2.catalog()['functions'][
            'facts.expression.calculate']
        self.assertIn('reduceSelection', contract['optionalArguments'])
        self.assertIn('sealedEvidence', contract)
        self.assertIn('grouped-output count', contract['sealedEvidence'])
        self.assertIn('zero or one output intersection', contract['result'])


if __name__ == '__main__':
    unittest.main()
