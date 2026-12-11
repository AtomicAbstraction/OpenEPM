import unittest
from unittest.mock import patch

from epm_core.persistence_contract import ApplicationScope
from epm_core.postgres_calculation_scan import (
    _decorate_expression_reduction_counts,
)
from epm_core.postgres_expression import (
    COMPILER,
    MEMBER_PARAMETER_RULE_COMPILER,
    MEMBER_PARAMETER_RULE_PLAN_DIGEST,
    MULTI_AXIS_MEMBER_SET_REDUCTION_COMPILER,
    MULTI_AXIS_MEMBER_SET_REDUCTION_PLAN_DIGEST,
    PLAN_DIGEST,
    TWO_AXIS_MEMBER_SET_REDUCTION_COMPILER,
    TWO_AXIS_MEMBER_SET_REDUCTION_PLAN_DIGEST,
    _member_predicates,
    _multi_reduction_publish_sql,
    _multi_reduction_sql,
    _sql,
    compile_expression_program,
    compiler_for,
    decode_expression_program,
    enforce_expression_target_policy,
    materialize_targets,
    source_count,
    supported_compiler_for,
)


SCOPE=ApplicationScope('workspace','application')


def program(axes=('AxisA','AxisB','AxisC')):
    return {'languageVersion':2,'function':'facts.expression.calculate',
        'arguments':{'sourceMembers':{'Point':'Source'},
        'reduceMemberSets':{'selections':[
            {'dimensionId':axis,'sourceMemberIds':[f'{axis}1',f'{axis}2'],
             'targetMemberId':f'{axis}T'} for axis in axes],
            'measures':['SumAmount','CountPresent']},
        'expression':{'op':'Multiply','left':{'op':'SourceAmount'},
            'right':{'op':'RatioLiteral','decimal':'1.5'}},
        'resultKey':'multi-axis.reduction'}}


class Result:
    def __init__(self,one=None,all_rows=None):
        self.one=one;self.all_rows=all_rows or []
    def fetchone(self):return self.one
    def fetchall(self):return self.all_rows


class SqlDb:
    def __init__(self):self.calls=[]
    def execute(self,sql,params=()):
        self.calls.append((sql,params))
        if sql.count('%s')!=len(params):
            raise AssertionError((sql.count('%s'),len(params),sql,params))
        if 'unnest(%s::text[]) i(member_id)' in sql:
            return Result(all_rows=[{'member_id':item}
                for item in sorted(params[0])])
        if 'AS input(dimension_id text,member_id text)' in sql:
            return Result(all_rows=[{'active':True}])
        if 'SELECT count(*) AS total FROM (' in sql:
            return Result({'total':8})
        if 'SELECT count(*) total FROM (' in sql:
            return Result({'total':1})
        if 'SELECT count(*) total FROM (' in sql or 'SELECT count(*) total FROM' in sql:
            return Result({'total':1})
        return Result()


class MultiAxisReductionContractTests(unittest.TestCase):
    def test_public_scan_exposes_count_present_for_all_reduction_shapes(self):
        zero_lineage={'sourceMembers':{'Point':'P0'},'sourceAmount':'0.00000000',
                      'sourceChangeId':'zero-change'}
        other_lineage={'sourceMembers':{'Point':'P1'},'sourceAmount':'2.00000000',
                       'sourceChangeId':'other-change'}
        for shape in (
                {'reduceMemberSet':{'dimensionId':'AxisA'}},
                {'reduceMemberSets':{'selections':[{'dimensionId':'AxisA'},
                    {'dimensionId':'AxisB'}]}},
                {'reduceMemberSets':{'selections':[{'dimensionId':'AxisA'},
                    {'dimensionId':'AxisB'},{'dimensionId':'AxisC'}]}}):
            rows=[{'amount':'0.00000000','sourceLookupLineage':[zero_lineage]},
                  {'amount':'2.00000000','sourceLookupLineage':[
                      zero_lineage,other_lineage]}]
            _decorate_expression_reduction_counts(shape,rows)
            self.assertEqual([1,2],[row['countPresent'] for row in rows])
            self.assertEqual(2,len(rows))
        ordinary=[{'amount':'0.00000000'}]
        _decorate_expression_reduction_counts({'targetMembers':{'AxisA':'X'}},
                                               ordinary)
        self.assertEqual([{'amount':'0.00000000'}],ordinary)

    def test_v31_identity_round_trip_and_four_axis_bound(self):
        for axes in (('AxisA','AxisB','AxisC'),
                     ('AxisA','AxisB','AxisC','AxisD')):
            plan=compile_expression_program(program(axes),
                expected_target_state_token=None)
            self.assertEqual((MULTI_AXIS_MEMBER_SET_REDUCTION_COMPILER,
                MULTI_AXIS_MEMBER_SET_REDUCTION_PLAN_DIGEST),compiler_for(plan))
            self.assertEqual('bounded_multi_axis_member_set_reduction',
                plan.normalized_program['outputGrain'])
            self.assertEqual(plan,decode_expression_program(
                plan.normalized_program))

    def test_profile_and_bounds_fail_closed_without_reinterpreting_two_axis(self):
        two=compile_expression_program(program(('AxisA','AxisB')),
            expected_target_state_token=None)
        self.assertEqual((TWO_AXIS_MEMBER_SET_REDUCTION_COMPILER,
                          TWO_AXIS_MEMBER_SET_REDUCTION_PLAN_DIGEST),
                         compiler_for(two))
        self.assertEqual('two_axis_member_set_reduction',
                         two.normalized_program['outputGrain'])
        self.assertTrue(supported_compiler_for(two,COMPILER,PLAN_DIGEST))
        saved=compile_expression_program(program(('AxisA','AxisB')),
            expected_target_state_token=None,saved_rule={
                'ruleId':'saved.two.axis','stateToken':'1'*64,
                'programDigest':'a'*64,
                'bindings':{'AxisA':'A1'},'memberParameters':['AxisA']})
        self.assertEqual(TWO_AXIS_MEMBER_SET_REDUCTION_COMPILER,
                         compiler_for(saved)[0])
        self.assertTrue(supported_compiler_for(saved,
            MEMBER_PARAMETER_RULE_COMPILER,
            MEMBER_PARAMETER_RULE_PLAN_DIGEST))
        self.assertFalse(supported_compiler_for(
            saved, MULTI_AXIS_MEMBER_SET_REDUCTION_COMPILER,
            MULTI_AXIS_MEMBER_SET_REDUCTION_PLAN_DIGEST))
        bad=[]
        text=program();text['arguments']['expression']={
            'op':'If','test':{'op':'SourceTextPredicate',
                'memberOverrides':{'Point':'Status'},'operator':'eq',
                'text':'Open','missingPolicy':'error'},
            'then':{'op':'SourceAmount'},
            'else':{'op':'AmountLiteral','decimal':'0'}}
        bad.append((text,{}))
        published=program();published['arguments']['expression']={
            'op':'PublishedAmount','resultKey':'published.input'}
        bad.append((published,{'published_inputs':({'resultKey':'published.input',
            'generationId':'a'*32,'publishedRevision':1},)}))
        average=program();average['arguments']['reduceMemberSets']['measures']=[
            'AverageAmount','CountPresent'];bad.append((average,{}))
        too_many=program();too_many['arguments']['reduceMemberSets'][
            'selections'][0]['sourceMemberIds']=[f'A{i:03d}' for i in range(100)]
        too_many['arguments']['reduceMemberSets']['selections'][1][
            'sourceMemberIds']=['B1','B2','B3']
        bad.append((too_many,{}))
        five=program(('AxisA','AxisB','AxisC','AxisD','AxisE'))
        bad.append((five,{}))
        unsorted=program(('AxisB','AxisA','AxisC'));bad.append((unsorted,{}))
        typed=program();typed['arguments']['amountUnit']={
            'dimensionId':'Currency','memberId':'USD',
            'binding':'EntityDefaultCurrency'};bad.append((typed,{}))
        for value,kwargs in bad:
            with self.subTest(value=value['arguments']['expression'].get('op')):
                with self.assertRaises(ValueError):
                    compile_expression_program(value,
                        expected_target_state_token=None,**kwargs)
        with self.assertRaisesRegex(ValueError,
                                    'MULTI_AXIS_REDUCTION_PROFILE_UNSUPPORTED'):
            compile_expression_program(program(),expected_target_state_token=None,
                driver_policy={'policyFormat':'unsupported'})
        for context in ({'reduction_context':{}},
                        {'two_axis_reduction_context':{}}):
            with self.assertRaises(ValueError):
                compile_expression_program(program(),
                    expected_target_state_token=None,**context)

    def test_one_canonical_fragment_orders_all_sql_parameters(self):
        plan=compile_expression_program(program(),expected_target_state_token=None)
        lowering=_multi_reduction_sql(plan)
        self.assertEqual(('AxisA','AxisB','AxisC'),lowering.base_params)
        self.assertEqual(('AxisA',['AxisA1','AxisA2'],'AxisB',
            ['AxisB1','AxisB2'],'AxisC',['AxisC1','AxisC2']),
            lowering.filter_params)
        self.assertEqual(4,lowering.target_sql.count('%s'))
        predicate,predicate_params=_member_predicates(plan.source_members)
        expression_sql,expression_params=_sql(plan.expression,{})
        sql=_multi_reduction_publish_sql(plan,expression_sql,'',predicate)
        params=('job',*expression_params,*lowering.target_params,'workspace','application',
                *lowering.filter_params,*predicate_params)
        self.assertEqual(sql.count('%s'),len(params))
        self.assertEqual(('AxisA','AxisB','AxisC'),params[2:5])
        self.assertEqual('workspace',params[6])
        self.assertIn('AND n.present',sql)
        self.assertNotIn('n.amount<>0',sql)
        self.assertIn('jsonb_agg',sql)

    def test_source_count_materialization_and_policy_share_fragment(self):
        plan=compile_expression_program(program(),expected_target_state_token=None)
        db=SqlDb()
        self.assertEqual(1,source_count(db,SCOPE,plan))
        self.assertTrue(any('GROUP BY 1 LIMIT 501' in sql for sql,_ in db.calls))
        materialize=SqlDb()
        materialize_targets(materialize,SCOPE,plan,1)
        self.assertEqual(3,len(materialize.calls))
        self.assertTrue(all('AxisA' in repr(params) and 'AxisC' in repr(params)
            for _,params in materialize.calls))
        policy_db=SqlDb()
        target={'Point':'Source','AxisA':'AxisAT','AxisB':'AxisBT',
                'AxisC':'AxisCT'}
        def execute(sql,params=()):
            policy_db.calls.append((sql,params))
            if sql.count('%s')!=len(params):raise AssertionError(sql)
            return Result(all_rows=[{'members':target}])
        policy_db.execute=execute
        with patch('epm_core.postgres_planning_write_guard.'
                   'enforce_active_planning_policy',return_value={'ok':True}) as guard:
            self.assertEqual({'ok':True},enforce_expression_target_policy(
                policy_db,SCOPE,plan,1,'Planner'))
        self.assertEqual(target,dict(guard.call_args.kwargs['writes'][0][0].members))

    def test_present_source_limit_is_enforced_before_publication(self):
        plan=compile_expression_program(program(),expected_target_state_token=None)
        class Oversized(SqlDb):
            def execute(self,sql,params=()):
                result=super().execute(sql,params)
                if 'SELECT count(*) AS total FROM (' in sql:
                    return Result({'total':501})
                return result
        with self.assertRaisesRegex(ValueError,
                                    'MULTI_AXIS_REDUCTION_SOURCE_LIMIT'):
            source_count(Oversized(),SCOPE,plan)


if __name__=='__main__':unittest.main()
