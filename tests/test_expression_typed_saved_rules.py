import copy
import inspect
import unittest

from epm_core.postgres_expression import (
    CURRENCY_CONVERSION_COMPILER, UNIT_ALIGNED_COMPILER,
    compile_expression_program, compiler_for)
from epm_core.postgres_access import VerifiedIdentity
from epm_core.postgres_expression_rules import (
    PostgresExpressionRules, _rule_plan_shape, bind_rule_calculation)
from epm_core.postgres_jobs import _canonical_digest
from epm_core.persistence_contract import ApplicationScope


def selector(name):
    return {'type': 'MemberParameter', 'name': name}


def conversion(numerator='5'):
    return {'fromCurrencyMemberId': 'EUR',
        'toCurrencyMemberId': 'GBP',
        'outputUnitCurrencyMemberId': 'GBP', 'rateKind': 'flow',
        'expectedRate': {'strategy': 'entity-direct',
            'exactFactor': {'numerator': numerator, 'denominator': '4'},
            'sourceChangeIds': ['rate:1']},
        'expectedDataRevision': 9}


class TypedSavedExpressionRuleTests(unittest.TestCase):
    def test_missing_function_cannot_match_an_unsupported_retirement_operation(self):
        rules = PostgresExpressionRules(
            "unused", identity=VerifiedIdentity("issuer", "subject"))
        with self.assertRaisesRegex(
                ValueError, "V2_EXPRESSION_RULE_FUNCTION_INVALID"):
            rules.execute(ApplicationScope("workspace", "application"), {},
                          idempotency_key="missing-function")

    def test_rule_reads_do_not_request_database_row_locks(self):
        self.assertNotIn('FOR SHARE',
                         inspect.getsource(PostgresExpressionRules.read))
        self.assertNotIn('FOR SHARE',
                         inspect.getsource(PostgresExpressionRules.list_published))
        self.assertIn('FOR SHARE',
                      inspect.getsource(PostgresExpressionRules.resolve_published))

    def test_published_unit_members_are_typed_and_bound(self):
        program = {'languageVersion': 2,
            'function': 'facts.expression.calculate',
            'arguments': {'sourceMembers': {'Entity': 'DE'},
                'parameters': {
                    'Scenario': {'type': 'member',
                        'dimensionId': 'Scenario',
                        'sampleMemberId': 'Actual'},
                    'Currency': {'type': 'member',
                        'dimensionId': 'Currency',
                        'sampleMemberId': 'EUR'}},
                'expression': {'op': 'PublishedUnitAmount',
                    'resultKey': 'typed.input',
                    'memberOverrides': {'Scenario': selector('Scenario')},
                    'outputUnitCurrencyMemberId': selector('Currency')},
                'resultKey': 'typed.saved.output'}}
        sample, _ = bind_rule_calculation(program, authoring=True)
        self.assertEqual('Actual', sample['arguments']['expression'][
            'memberOverrides']['Scenario'])
        self.assertEqual('EUR', sample['arguments']['expression'][
            'outputUnitCurrencyMemberId'])
        bound, values = bind_rule_calculation(program,
            {'Scenario': 'Forecast', 'Currency': 'GBP'})
        self.assertEqual({'Currency': 'GBP', 'Scenario': 'Forecast'}, values)
        plan = compile_expression_program(bound,
            expected_target_state_token=None, published_inputs=({
                'resultKey': 'typed.input',
                'resultStateToken': '0' * 64},), saved_rule={
                    'ruleId': 'typed.rule', 'stateToken': '1' * 64,
                    'programDigest': 'a' * 64,
                    'bindings': values,
                    'memberParameters': ['Currency', 'Scenario']})
        self.assertEqual('GBP', plan.expression[
            'outputUnitCurrencyMemberId'])
        self.assertEqual(UNIT_ALIGNED_COMPILER, compiler_for(plan)[0])

    def test_currency_conversion_bundle_pins_members_rate_and_revision(self):
        program = {'languageVersion': 2,
            'function': 'facts.expression.calculate',
            'arguments': {'sourceMembers': {'Entity': 'DE'},
                'parameters': {'Fx': {'type': 'currencyConversion',
                    'sample': conversion()}},
                'expression': {'op': 'CurrencyConvert',
                    'source': {'op': 'SourceAmount'},
                    'conversionParameter': {
                        'type': 'CurrencyConversionParameter', 'name': 'Fx'},
                    'rounding': 'half-even-final-8'},
                'resultKey': 'currency.saved.output'}}
        bound, values = bind_rule_calculation(program,
            {'Fx': conversion('6')})
        self.assertEqual('6', values['Fx']['expectedRate'][
            'exactFactor']['numerator'])
        plan = compile_expression_program(bound,
            expected_target_state_token=None, published_inputs=(), saved_rule={
                'ruleId': 'currency.rule', 'stateToken': '2' * 64,
                'programDigest': 'b' * 64,
                'bindings': values})
        self.assertEqual('EUR', plan.expression['fromCurrencyMemberId'])
        self.assertEqual('GBP', plan.expression['outputUnitCurrencyMemberId'])
        self.assertEqual(['rate:1'], plan.expression['expectedRate'][
            'sourceChangeIds'])
        self.assertEqual(CURRENCY_CONVERSION_COMPILER, compiler_for(plan)[0])
        stale = copy.deepcopy(conversion())
        stale['expectedRate']['sourceChangeIds'] = []
        with self.assertRaisesRegex(ValueError,
                                    'CURRENCY_BINDING_INVALID'):
            bind_rule_calculation(program, {'Fx': stale})

    def test_complete_canonical_shape_covers_new_grain_and_unit_fields(self):
        base = {'languageVersion': 2,
            'function': 'facts.expression.calculate',
            'arguments': {'sourceMembers': {'Entity': 'DE', 'Scenario': 'Actual'},
                'targetMemberSets': [
                    {'dimensionId': 'Entity', 'memberIds': ['GB']},
                    {'dimensionId': 'Scenario', 'memberIds': ['Forecast']}],
                'expression': {'op': 'SourceAmount'},
                'resultKey': 'saved.member.set'}}
        first = compile_expression_program(base,
            expected_target_state_token=None, published_inputs=())
        changed = copy.deepcopy(base)
        changed['arguments']['targetMemberSets'][1]['memberIds'] = ['Budget']
        second = compile_expression_program(changed,
            expected_target_state_token=None, published_inputs=())
        self.assertNotEqual(_rule_plan_shape(first), _rule_plan_shape(second))
        same = compile_expression_program(base,
            expected_target_state_token=None, published_inputs=())
        self.assertEqual(_rule_plan_shape(first), _rule_plan_shape(same))

    def test_legacy_saved_rule_binding_and_digest_are_unchanged(self):
        legacy = {'languageVersion': 2,
            'function': 'facts.expression.calculate',
            'arguments': {'sourceMembers': {'Entity': 'DE'},
                'parameters': {'Delta': 'amount'},
                'expression': {'op': 'Add',
                    'left': {'op': 'SourceAmount'},
                    'right': {'op': 'Parameter', 'name': 'Delta'}},
                'resultKey': 'legacy.saved'}}
        before = _canonical_digest(legacy)
        bound, values = bind_rule_calculation(legacy, {'Delta': '2.50'})
        self.assertEqual(before, _canonical_digest(legacy))
        self.assertEqual({'Delta': '2.50'}, values)
        self.assertEqual({'op': 'AmountLiteral', 'decimal': '2.50'},
            bound['arguments']['expression']['right'])

    def test_multi_axis_reduction_member_parameters_are_fully_bound(self):
        program = {'languageVersion': 2,
            'function': 'facts.expression.calculate',
            'arguments': {'sourceMembers': {}, 'parameters': {
                'EntitySource': {'type': 'member', 'dimensionId': 'Entity',
                                 'sampleMemberId': 'DE'},
                'EntityTarget': {'type': 'member', 'dimensionId': 'Entity',
                                 'sampleMemberId': 'Group'},
                'PeriodSource': {'type': 'member', 'dimensionId': 'Period',
                                 'sampleMemberId': 'P1'},
                'PeriodTarget': {'type': 'member', 'dimensionId': 'Period',
                                 'sampleMemberId': 'Year'}},
                'expression': {'op': 'SourceAmount'},
                'reduceMemberSets': {'selections': [
                    {'dimensionId': 'Entity',
                     'sourceMemberIds': [selector('EntitySource')],
                     'targetMemberId': selector('EntityTarget')},
                    {'dimensionId': 'Period',
                     'sourceMemberIds': [selector('PeriodSource')],
                     'targetMemberId': selector('PeriodTarget')}],
                    'measures': ['SumAmount', 'CountPresent']},
                'resultKey': 'saved.multi.axis'}}
        bound, values = bind_rule_calculation(program, {
            'EntitySource': 'FR', 'EntityTarget': 'World',
            'PeriodSource': 'P2', 'PeriodTarget': 'FY26'})
        selections = bound['arguments']['reduceMemberSets']['selections']
        self.assertEqual(['FR'], selections[0]['sourceMemberIds'])
        self.assertEqual('World', selections[0]['targetMemberId'])
        self.assertEqual(['P2'], selections[1]['sourceMemberIds'])
        self.assertEqual('FY26', selections[1]['targetMemberId'])
        self.assertEqual({'EntitySource': 'FR', 'EntityTarget': 'World',
                          'PeriodSource': 'P2', 'PeriodTarget': 'FY26'}, values)
        plan = compile_expression_program(
            bound, expected_target_state_token=None, published_inputs=())
        self.assertEqual(2, len(plan.reduce_member_sets[0]))

    def test_weight_expression_member_parameter_is_bound(self):
        program = {'languageVersion': 2,
            'function': 'facts.expression.calculate',
            'arguments': {'sourceMembers': {'Scenario': 'Actual'},
                'parameters': {'Weight': {'type': 'member',
                    'dimensionId': 'Measure', 'sampleMemberId': 'Weight'}},
                'expression': {'op': 'SourceAmount'},
                'reduceMemberSet': {'dimensionId': 'Entity',
                    'sourceMemberIds': ['DE', 'FR'],
                    'targetMemberId': 'Group',
                    'measures': ['WeightedAverageAmount', 'SumWeight',
                                 'CountPresent'],
                    'weightExpression': {'op': 'SourceValue',
                        'memberOverrides': {'Measure': selector('Weight')},
                        'measureDimensionId': 'Measure', 'valueType': 'ratio'},
                    'zeroWeightPolicy': 'error'},
                'resultKey': 'saved.weighted'}}
        bound, values = bind_rule_calculation(program, {'Weight': 'Headcount'})
        weight = bound['arguments']['reduceMemberSet']['weightExpression']
        self.assertEqual('Headcount', weight['memberOverrides']['Measure'])
        self.assertEqual({'Weight': 'Headcount'}, values)
        plan = compile_expression_program(
            bound, expected_target_state_token=None, published_inputs=())
        self.assertEqual('Headcount',
            plan.weight_expression['memberOverrides']['Measure'])

    def test_weight_expression_members_are_part_of_active_validation(self):
        import inspect
        from epm_core.postgres_expression_rules import _active_members

        source = inspect.getsource(_active_members)
        self.assertIn('source_lookups(plan.weight_expression)', source)


if __name__ == '__main__':
    unittest.main()
