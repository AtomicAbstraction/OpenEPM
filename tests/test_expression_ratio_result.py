from pathlib import Path
import unittest

from epm_core.postgres_expression import (
    RATIO_RESULT_COMPILER, compile_expression_program, compiler_for,
    decode_expression_program, expression_references)


def program(expression=None, **arguments):
    return {'languageVersion':2,'function':'facts.expression.calculate',
        'arguments':{'sourceMembers':{'Entity':'E1','Measure':'Profit'},
            'targetMembers':{'Measure':'Margin'},
            'expression':expression or {'op':'Divide',
                'left':{'op':'SourceAmount'},
                'right':{'op':'SourceValue','memberOverrides':{
                    'Measure':'Revenue'},'measureDimensionId':'Measure',
                    'valueType':'amount'}},
            'resultKey':'ratio.margin.result',
            'resultUnit':{'type':'Ratio','scale':12},**arguments}}


class RatioResultTests(unittest.TestCase):
    def test_ratio_requires_explicit_unit_and_compiler_v24(self):
        plan=compile_expression_program(program(),
            expected_target_state_token=None)
        self.assertEqual(('Ratio',12),plan.result_unit)
        self.assertEqual('half-even-final-12',
                         plan.normalized_program['rounding'])
        self.assertEqual(RATIO_RESULT_COMPILER,compiler_for(plan)[0])
        self.assertEqual(plan,decode_expression_program(
            plan.normalized_program))
        without=program();del without['arguments']['resultUnit']
        with self.assertRaisesRegex(ValueError,
                                    'EXPRESSION_RATIO_RESULT_UNIT_REQUIRED'):
            compile_expression_program(without,
                expected_target_state_token=None)

    def test_amount_cannot_claim_ratio_unit(self):
        with self.assertRaisesRegex(ValueError,
                                    'EXPRESSION_RESULT_MUST_BE_AMOUNT'):
            compile_expression_program(program({'op':'SourceAmount'}),
                expected_target_state_token=None)

    def test_published_ratio_is_typed_and_pinned(self):
        value=program({'op':'Multiply','left':{
            'op':'PublishedRatio','resultKey':'ratio.prior.result',
            'memberOverrides':{'Entity':'E1'}},
            'right':{'op':'RatioLiteral','decimal':'0.5'}})
        pins=({'resultKey':'ratio.prior.result',
               'resultStateToken':'a'*64},)
        plan=compile_expression_program(value,
            expected_target_state_token=None,published_inputs=pins)
        self.assertEqual(('ratio.prior.result',),
                         expression_references(plan.expression))
        self.assertEqual(list(pins),plan.normalized_program['publishedInputs'])

    def test_ratio_literal_storage_boundaries_are_exact(self):
        for decimal in ('99999999.999999999999','-99999999.999999999999',
                        '0.000000000001','0'):
            plan=compile_expression_program(program({
                'op':'RatioLiteral','decimal':decimal}),
                expected_target_state_token=None)
            self.assertEqual(decimal,plan.expression['decimal'])
        for decimal in ('100000000','-100000000','0.0000000000001'):
            with self.subTest(decimal=decimal), self.assertRaisesRegex(
                    ValueError,'EXPRESSION_DECIMAL_OUT_OF_RANGE'):
                compile_expression_program(program({
                    'op':'RatioLiteral','decimal':decimal}),
                    expected_target_state_token=None)

    def test_ratio_forbids_currency_and_reduction_shapes(self):
        value=program()
        value['arguments']['amountUnit']={'dimensionId':'Currency',
            'memberId':'USD','binding':'EntityDefaultCurrency'}
        value['arguments']['reduceMemberSet']={'dimensionId':'Entity',
            'sourceMemberIds':['E1'],'targetMemberId':'Total',
            'measures':['SumAmount','CountPresent']}
        del value['arguments']['sourceMembers']['Entity']
        with self.assertRaises(ValueError):
            compile_expression_program(value,expected_target_state_token=None)

    def test_ratio_rejects_set_transforms_before_target_typing(self):
        for key,value in (
                ('targetMemberSet',{'dimensionId':'Entity',
                    'memberIds':['E2']}),
                ('targetMemberSets',[{'dimensionId':'Entity',
                    'memberIds':['E2']},{'dimensionId':'Measure',
                    'memberIds':['Margin2']}])):
            candidate=program()
            candidate['arguments'].pop('targetMembers')
            candidate['arguments'][key]=value
            with self.subTest(key=key), self.assertRaisesRegex(
                    ValueError,'EXPRESSION_RATIO_RESULT_SHAPE_INVALID'):
                compile_expression_program(candidate,
                    expected_target_state_token=None)

    def test_publisher_uses_exact_ratio_table_and_final_scale(self):
        source=(Path(__file__).parents[1]/'epm_core/postgres_expression.py').read_text()
        self.assertIn('epm.calculation_ratio_result',source)
        self.assertIn('epm.round_half_even({expression_sql},12)',source)
        self.assertIn('EXPRESSION_RESULT_MEASURE_MUST_BE_RATIO',source)
        self.assertIn('EXPRESSION_RATIO_RESULT_OUT_OF_RANGE',source)
        self.assertIn('>= 100000000::numeric',source)


if __name__=='__main__': unittest.main()
