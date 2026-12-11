import unittest

from epm_core.postgres_expression import (
    EXPLICIT_MISSING_DEFAULT_COMPILER,compile_expression_program,compiler_for,
    decode_expression_program)


def program(domain=None,default='1.25'):
    return {'languageVersion':2,'function':'facts.expression.calculate',
        'arguments':{'sourceDomain':domain or [
            {'dimensionId':'Scenario','memberIds':['Actual','Plan']},
            {'dimensionId':'Region','memberIds':['North','South']}],
        'missingDefault':{'type':'AmountLiteral','decimal':default},
        'expression':{'op':'Multiply','left':{'op':'SourceAmount'},
            'right':{'op':'RatioLiteral','decimal':'2'}},
        'resultKey':'missing.default'}}


class ExplicitMissingDefaultTests(unittest.TestCase):
    def test_canonical_round_trip_and_v17_identity(self):
        plan=compile_expression_program(program(),expected_target_state_token=None)
        self.assertEqual(EXPLICIT_MISSING_DEFAULT_COMPILER,compiler_for(plan)[0])
        self.assertEqual(plan,decode_expression_program(plan.normalized_program))
        self.assertEqual('1.25',plan.missing_default)
        reordered=program(domain=[
            {'dimensionId':'Region','memberIds':['South','North']},
            {'dimensionId':'Scenario','memberIds':['Plan','Actual']}])
        canonical=compile_expression_program(reordered,
            expected_target_state_token=None)
        self.assertEqual(plan.normalized_program,canonical.normalized_program)
        self.assertEqual(compiler_for(plan),compiler_for(canonical))

    def test_rejects_float_implicit_duplicate_and_unbounded_domains(self):
        invalid=(
            program(default=1.25),
            program(domain=[{'dimensionId':'Scenario','memberIds':['Actual']},
                {'dimensionId':'Scenario','memberIds':['Plan']}]),
            program(domain=[{'dimensionId':'Scenario','memberIds':['Actual','Actual']}]),
            program(domain=[{'dimensionId':'Scenario',
                'memberIds':[f'S{i}' for i in range(100)]},
                {'dimensionId':'Region','memberIds':[f'R{i}' for i in range(6)]}]))
        for value in invalid:
            with self.assertRaisesRegex(ValueError,
                    'SOURCE_DOMAIN_INVALID|MISSING_DEFAULT_INVALID'):
                compile_expression_program(value,expected_target_state_token=None)

    def test_rejects_ratio_text_shape_and_cross_grain_lookup(self):
        ratio=program();ratio['arguments']['missingDefault']={
            'type':'RatioLiteral','decimal':'1'}
        with self.assertRaisesRegex(ValueError,'SOURCE_DOMAIN_INVALID'):
            compile_expression_program(ratio,expected_target_state_token=None)
        lookup=program();lookup['arguments']['expression']={
            'op':'PublishedAmount','resultKey':'prior.result'}
        with self.assertRaisesRegex(ValueError,'DEFAULT_DOMAIN_LOOKUP_UNSUPPORTED'):
            compile_expression_program(lookup,expected_target_state_token=None,
                published_inputs=({'resultKey':'prior.result','generationId':'a'*32,
                    'publishedRevision':1,'programDigest':'b'*64},))


if __name__=='__main__':unittest.main()
