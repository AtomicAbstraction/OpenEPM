import unittest

from jsonschema import Draft202012Validator

from epm_core.postgres_expression import (
    FUNCTION,TEXT_PREDICATE_COMPILER,_published_joins,_source_lineage_sql,
    _sql,compile_expression_program,compiler_for,decode_expression_program,
    source_lookups,source_text_lookups)
from epm_core.postgres_language_v2 import PostgresLanguageV2
from epm_core.postgres_expression_rules import bind_rule_calculation


def program(*,operator='eq',text='',missing_policy='error'):
    return {'languageVersion':2,'function':FUNCTION,'arguments':{
        'sourceMembers':{'Entity':'E1','Measure':'Amount','Scenario':'Plan'},
        'expression':{'op':'If','test':{'op':'SourceTextPredicate',
            'memberOverrides':{'Measure':'Status'},'operator':operator,
            'text':text,'missingPolicy':missing_policy},
            'then':{'op':'SourceAmount'},
            'else':{'op':'AmountLiteral','decimal':'0'}},
        'resultKey':'text.predicate.result'}}


class TextPredicateTests(unittest.TestCase):
    def test_present_empty_predicate_is_canonical_v28_and_round_trips(self):
        plan=compile_expression_program(program(),expected_target_state_token=None)
        self.assertEqual(TEXT_PREDICATE_COMPILER,compiler_for(plan)[0])
        self.assertEqual((('Measure','Status'),),source_text_lookups(
            plan.expression)[0])
        self.assertEqual((),source_lookups(plan.expression))
        self.assertEqual(plan,decode_expression_program(plan.normalized_program))
        sql,params=_sql(plan.expression,{('raw_text',(
            ('Measure','Status'),)):'rawtv0'})
        self.assertIn('rawtv0.text_value = %s::text',sql)
        self.assertIn('',params)

    def test_existing_numeric_conditional_compiler_is_not_reinterpreted(self):
        item=program();item['arguments']['expression']={'op':'If','test':{
            'op':'Compare','operator':'eq','left':{'op':'SourceAmount'},
            'right':{'op':'AmountLiteral','decimal':'0'}},
            'then':{'op':'AmountLiteral','decimal':'1'},
            'else':{'op':'AmountLiteral','decimal':'2'}}
        plan=compile_expression_program(item,expected_target_state_token=None)
        self.assertNotEqual(TEXT_PREDICATE_COMPILER,compiler_for(plan)[0])
        self.assertEqual(plan,decode_expression_program(plan.normalized_program))

    def test_ne_unicode_and_text_length_boundary(self):
        plan=compile_expression_program(program(operator='ne',text='é'),
            expected_target_state_token=None)
        sql,params=_sql(plan.expression,{('raw_text',(
            ('Measure','Status'),)):'rawtv0'})
        self.assertIn('<> %s::text',sql);self.assertIn('é',params)
        compile_expression_program(program(text='x'*32768),
            expected_target_state_token=None)
        with self.assertRaisesRegex(ValueError,'SOURCE_TEXT_PREDICATE_INVALID'):
            compile_expression_program(program(text='x'*32769),
                expected_target_state_token=None)

    def test_invalid_shape_operator_policy_and_result_type_reject(self):
        for item in (program(operator='lt'),program(missing_policy='false')):
            with self.assertRaisesRegex(ValueError,
                    'SOURCE_TEXT_PREDICATE_INVALID'):
                compile_expression_program(item,expected_target_state_token=None)
        item=program();item['arguments']['expression']=item['arguments'][
            'expression']['test']
        with self.assertRaisesRegex(ValueError,'RESULT_MUST_BE_AMOUNT'):
            compile_expression_program(item,expected_target_state_token=None)

    def test_combined_numeric_and_text_lookup_bound_is_eight(self):
        tests=[]
        for index in range(5):
            tests.append({'op':'SourceTextPredicate','memberOverrides':{
                'Measure':f'T{index}'},'operator':'eq','text':'Y',
                'missingPolicy':'error'})
        # Put five distinct text leaves in nested If tests, plus four numeric
        # SourceValue branches: the canonical combined lookup budget must fail.
        expression={'op':'AmountLiteral','decimal':'0'}
        for index,node in enumerate(tests):
            branch=({'op':'SourceValue','memberOverrides':{
                'Measure':f'N{index}'},'valueType':'amount',
                'measureDimensionId':'Measure'} if index<4 else
                {'op':'SourceAmount'})
            expression={'op':'If','test':node,'then':branch,'else':expression}
        item=program();item['arguments']['expression']=expression
        with self.assertRaisesRegex(ValueError,'SOURCE_LOOKUP_LIMIT'):
            compile_expression_program(item,expected_target_state_token=None)

    def test_reductions_and_default_domains_reject_text_predicates(self):
        item=program();args=item['arguments'];args['reduceMemberSet']={
            'dimensionId':'Period','sourceMemberIds':['P1'],
            'targetMemberId':'Total','measures':['SumAmount','CountPresent']}
        with self.assertRaisesRegex(ValueError,'SOURCE_TEXT_SHAPE_UNSUPPORTED'):
            compile_expression_program(item,expected_target_state_token=None)

    def test_join_is_scoped_present_and_lineage_is_exact(self):
        plan=compile_expression_program(program(text='Open'),
            expected_target_state_token=None)
        joins,params,aliases,_,missing=_published_joins(plan)
        self.assertIn('LEFT JOIN epm.text_cell_current rawtv0',joins)
        self.assertIn('rawtv0.present',joins)
        self.assertIn('rawtv0.coordinate_id IS NULL',missing)
        self.assertIn(('raw_text',(('Measure','Status'),)),aliases)
        lineage,lineage_params=_source_lineage_sql(plan)
        self.assertIn("'inputKind','RawText'",lineage)
        self.assertIn('rawtv0.text_value',lineage)
        self.assertIn('rawtv0.change_id',lineage)
        self.assertEqual(1,len(lineage_params))
        self.assertNotIn('Open',joins)  # text literal is a bound SQL parameter.

    def test_catalog_is_backward_compatible_optional_discovery(self):
        contract=PostgresLanguageV2.catalog()['functions'][FUNCTION]
        self.assertIn('SourceTextPredicate',contract['optionalArguments'])
        self.assertEqual({'resultKey'}, set(contract['arguments']))
        self.assertTrue({'sourceMembers','expression'}.issubset(
            contract['optionalArguments']))
        # The union makes scalar fields conditional; the retained text-predicate
        # form must still validate and keep its original compiler identity.
        item=program(text='Open')
        Draft202012Validator(contract['programSchema']).validate(item)
        plan=compile_expression_program(item,expected_target_state_token=None)
        self.assertEqual(TEXT_PREDICATE_COMPILER,compiler_for(plan)[0])

    def test_saved_rule_member_parameter_binds_text_coordinate_only(self):
        item=program(text='Open');args=item['arguments']
        args['parameters']={'status':{'type':'member',
            'dimensionId':'Measure','sampleMemberId':'Status'}}
        args['expression']['test']['memberOverrides']['Measure']={
            'type':'MemberParameter','name':'status'}
        authored,_=bind_rule_calculation(item,authoring=True)
        self.assertEqual('Status',authored['arguments']['expression']['test'][
            'memberOverrides']['Measure'])
        bound,evidence=bind_rule_calculation(item,{'status':'ApprovalStatus'})
        self.assertEqual('ApprovalStatus',bound['arguments']['expression'][
            'test']['memberOverrides']['Measure'])
        self.assertEqual({'status':'ApprovalStatus'},evidence)


if __name__=='__main__':
    unittest.main()
