from decimal import Decimal
from pathlib import Path
import unittest

from epm_core.postgres_expression import (
    CURRENCY_CONVERSION_COMPILER,CURRENCY_CONVERSION_PLAN_DIGEST,
    COMPILER,PLAN_DIGEST,_sql,compile_expression_program,compiler_for,
    decode_expression_program)


def program():
    return {'languageVersion':2,'function':'facts.expression.calculate',
        'arguments':{'sourceMembers':{'Entity':'DE','Account':'Revenue'},
        'expression':{'op':'CurrencyConvert','source':{'op':'SourceAmount'},
            'fromCurrencyMemberId':'EUR','toCurrencyMemberId':'GBP',
            'outputUnitCurrencyMemberId':'GBP','rateKind':'flow',
            'expectedRate':{'strategy':'entity-direct','exactFactor':{
                'numerator':'5','denominator':'4'},
                'sourceChangeIds':['rate:1']},'expectedDataRevision':9,
            'rounding':'half-even-final-8'},
        'resultKey':'expression.currency.gbp'}}


class ExpressionCurrencyConversionTests(unittest.TestCase):
    def test_v21_canonical_plan_preserves_explicit_units_and_rate_pins(self):
        plan=compile_expression_program(program(),
            expected_target_state_token=None,published_inputs=())
        self.assertEqual((CURRENCY_CONVERSION_COMPILER,
            CURRENCY_CONVERSION_PLAN_DIGEST),compiler_for(plan))
        self.assertEqual(plan,decode_expression_program(plan.normalized_program))
        node=plan.expression
        self.assertEqual('GBP',node['outputUnitCurrencyMemberId'])
        self.assertEqual(['rate:1'],node['expectedRate']['sourceChangeIds'])

    def test_sql_is_exact_rational_and_final_rounding_remains_publisher_owned(self):
        plan=compile_expression_program(program(),
            expected_target_state_token=None,published_inputs=())
        sql,params=_sql(plan.expression)
        self.assertEqual('(n.amount * %s::numeric / %s::numeric)',sql)
        self.assertEqual([Decimal('5'),Decimal('4')],params)
        self.assertEqual('half-even-final-8',plan.normalized_program['rounding'])

    def test_rejects_unit_mismatch_backend_and_statutory_fields(self):
        mismatch=program();mismatch['arguments']['expression'][
            'outputUnitCurrencyMemberId']='JPY'
        with self.assertRaisesRegex(ValueError,'CURRENCY_CONVERSION_INVALID'):
            compile_expression_program(mismatch,expected_target_state_token=None)
        for forbidden in ('backend','translationMethod','ctaMemberId','valueStage'):
            value=program();value['arguments']['expression'][forbidden]='caller'
            with self.assertRaisesRegex(ValueError,'CURRENCY_CONVERSION_INVALID'):
                compile_expression_program(value,expected_target_state_token=None)

    def test_conversion_cannot_be_nested_or_change_coordinate_grain(self):
        value=program();conversion=value['arguments']['expression']
        value['arguments']['expression']={'op':'Add','left':conversion,
            'right':{'op':'AmountLiteral','decimal':'1'}}
        with self.assertRaisesRegex(ValueError,'MUST_BE_TOP_LEVEL'):
            compile_expression_program(value,expected_target_state_token=None)
        normalized=compile_expression_program(program(),
            expected_target_state_token=None,published_inputs=()).normalized_program
        self.assertEqual('same_full_coordinate',normalized['outputGrain'])
        self.assertNotIn('targetMembers',normalized)

    def test_existing_v1_compiler_identity_is_unchanged(self):
        legacy={'languageVersion':2,'function':'facts.expression.calculate',
            'arguments':{'sourceMembers':{'Account':'Revenue'},
                'expression':{'op':'SourceAmount'},
                'resultKey':'expression.legacy'}}
        plan=compile_expression_program(legacy,
            expected_target_state_token=None,published_inputs=())
        self.assertEqual((COMPILER,PLAN_DIGEST),compiler_for(plan))

    def test_fixed_publisher_uses_schema_0143_and_revalidates_resolver(self):
        source=(Path(__file__).resolve().parents[1]/'epm_core'/
            'postgres_expression.py').read_text()
        self.assertIn('validate_currency_conversion',source)
        self.assertIn('evaluate_in_transaction',source)
        self.assertIn('calculation_unit_result',source)
        self.assertIn("currency_result['lineage']['rate']['sources']",source)
        self.assertNotIn('pg_duckdb',source)

    def test_fixed_publisher_rechecks_the_exact_claim_at_final_publication(self):
        source=(Path(__file__).resolve().parents[1]/'epm_core'/
            'postgres_expression.py').read_text()
        publisher=source[source.index('class PostgresExpressionPublisher:'):]
        final_update=publisher.rindex("UPDATE epm.job SET status='published'")
        final_guard=publisher.index("lease_until>clock_timestamp()",final_update)
        final_error=publisher.index("raise ValueError('STALE_WORKER_FENCE')",
            final_guard)
        self.assertLess(final_update,final_guard)
        self.assertLess(final_guard,final_error)
        self.assertIn('claim_generation=%s',publisher[final_update:final_guard])
        self.assertIn('claimant=%s',publisher[final_update:final_guard])


if __name__=='__main__':unittest.main()
