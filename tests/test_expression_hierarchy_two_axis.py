import unittest
from pathlib import Path

from epm_core.expression_hierarchy_two_axis import (
    _digest,cardinality,normalize_request,validate_admission,
    validate_publication)
from epm_core.postgres_expression import (FUNCTION,
    HIERARCHY_REDUCTION_COMPILER,TWO_AXIS_HIERARCHY_REDUCTION_COMPILER,
    compile_expression_program,compiler_for,decode_expression_program)


_CASE = unittest.TestCase()


def authored():
    return {'languageVersion':2,'function':FUNCTION,'arguments':{
        'sourceMembers':{'Scenario':'Plan','Measure':'Amount'},
        'expression':{'op':'SourceAmount'},'resultKey':'two.axis.result',
        'measures':['AverageAmount','CountPresent'],
        'reduceSelections':[
            {'dimensionId':'Period','kind':'Leaves','rootMemberId':'FY27',
             'membershipSemantics':'UniqueMember',
             'targetMemberId':'FY27_Total'},
            {'dimensionId':'Entity','kind':'Children','rootMemberId':'World',
             'membershipSemantics':'UniqueMember',
             'targetMemberId':'World_Total'}]}}


def sealed():
    selections=[
        {'dimensionId':'Entity','kind':'Children','rootMemberId':'World',
         'hierarchyId':'default','hierarchyStateToken':'7'*64,
         'membershipSemantics':'UniqueMember',
         'targetMemberId':'World_Total',
         'resolvedMemberIds':['DE','US'],'membershipDigest':_digest(['DE','US'])},
        {'dimensionId':'Period','kind':'Leaves','rootMemberId':'FY27',
         'hierarchyId':'default','hierarchyStateToken':'4'*64,
         'membershipSemantics':'UniqueMember',
         'targetMemberId':'FY27_Total',
         'resolvedMemberIds':['P01','P02'],'membershipDigest':_digest(['P01','P02'])}]
    context={'format':'hierarchy-two-axis-reduction-v1','selections':selections,
        'layoutDigest':_digest({'factAxes':['Entity','Measure','Period','Scenario']}),
        'metadataRevision':12}
    program={'languageVersion':2,'function':FUNCTION,'arguments':{
        'sourceMembers':{'Measure':'Amount','Scenario':'Plan'},
        'expression':{'op':'SourceAmount'},'resultKey':'two.axis.result',
        'reduceMemberSets':{'selections':[
            {'dimensionId':'Entity','sourceMemberIds':['DE','US'],
             'targetMemberId':'World_Total'},
            {'dimensionId':'Period','sourceMemberIds':['P01','P02'],
             'targetMemberId':'FY27_Total'}],
            'measures':['AverageAmount','CountPresent']}}}
    return compile_expression_program(program,expected_target_state_token=None,
        published_inputs=(),two_axis_reduction_context=context)


def test_authored_request_canonicalizes_axes_and_requires_complete_contract():
    request=normalize_request(authored())
    assert [item['dimensionId'] for item in request['reduceSelections']]==[
        'Entity','Period']
    bad=authored(); bad['arguments']['reduceSelections'][0]['dimensionId']='Entity'
    with _CASE.assertRaisesRegex(ValueError,'GRAIN_INVALID'):
        normalize_request(bad)


def test_v27_sealed_round_trip_and_v26_is_not_reinterpreted():
    plan=sealed()
    assert compiler_for(plan)[0]==TWO_AXIS_HIERARCHY_REDUCTION_COMPILER
    assert decode_expression_program(plan.normalized_program)==plan
    one={'languageVersion':2,'function':FUNCTION,'arguments':{
        'sourceMembers':{'Scenario':'Plan'},'expression':{'op':'SourceAmount'},
        'resultKey':'one.axis.result','reduceMemberSet':{'dimensionId':'Entity',
        'sourceMemberIds':['DE'],'targetMemberId':'Total',
        'measures':['SumAmount','CountPresent']}}}
    context={'format':'hierarchy-reduction-v1','dimensionId':'Entity',
        'kind':'Children','rootMemberId':'Root','hierarchyId':'default',
        'hierarchyStateToken':'1'*64,
        'membershipSemantics':'UniqueMember','resolvedMemberIds':['DE'],
        'membershipDigest':_digest(['DE']),'layoutDigest':'2'*64,
        'metadataRevision':1}
    old=compile_expression_program(one,expected_target_state_token=None,
        reduction_context=context)
    assert compiler_for(old)[0]==HIERARCHY_REDUCTION_COMPILER


def test_product_bound_context_digest_and_exact_sealed_admission():
    plan=sealed(); admitted=validate_admission(plan.normalized_program,
        _digest(plan.normalized_program))
    assert admitted==plan
    tampered=dict(plan.normalized_program); tampered['resultKey']='changed.result'
    with _CASE.assertRaisesRegex(ValueError,'DIGEST_MISMATCH'):
        validate_admission(tampered,_digest(plan.normalized_program))
    args={'sourceMembers':{},'expression':{'op':'SourceAmount'},
        'resultKey':'too.many.sources','reduceMemberSets':{'selections':[
          {'dimensionId':'A','sourceMemberIds':[f'a{i:03}' for i in range(100)],
           'targetMemberId':'AT'},
          {'dimensionId':'B','sourceMemberIds':[f'b{i:03}' for i in range(6)],
           'targetMemberId':'BT'}],'measures':['SumAmount','CountPresent']}}
    with _CASE.assertRaisesRegex(ValueError,'REDUCE_MEMBER_SETS_INVALID'):
        compile_expression_program({'languageVersion':2,'function':FUNCTION,
            'arguments':args},expected_target_state_token=None)


class Result:
    def __init__(self,row): self.row=row
    def fetchone(self): return self.row
class DB:
    def __init__(self,row): self.row=row; self.sql=''
    def execute(self,sql,params): self.sql=sql; return Result(self.row)

class Rows:
    def __init__(self,rows): self.rows=rows
    def fetchone(self): return self.rows[0] if self.rows else None
    def fetchall(self): return self.rows
class PublicationDB:
    def __init__(self, *, overlap=False):
        self.results=[
            [{'state_token':'7'*64,'hierarchy_id':'default',
              'metadata_revision':12,'membership_semantics':'unique_member'}],
            ([{'member_id':'DE'},{'member_id':'US'},
              {'member_id':'World_Total'}] if overlap else
             [{'member_id':'DE'},{'member_id':'US'}]),
            [{'state_token':'4'*64,'hierarchy_id':'default',
              'metadata_revision':12,'membership_semantics':'unique_member'}],
            [{'member_id':'P01'},{'member_id':'P02'}],
            [{'dimension_id':'Entity'},{'dimension_id':'Measure'},
             {'dimension_id':'Period'},{'dimension_id':'Scenario'}]]
    def execute(self,sql,params): return Rows(self.results.pop(0))

def test_cardinality_counts_distinct_present_sources_and_one_output():
    db=DB({'present_source_count':4,'grouped_output_count':1})
    assert cardinality(db,type('S',(),{'workspace_id':'w','application_id':'a'})(),
        sealed())=={'presentSourceCount':4,'groupedOutputCount':1}
    assert "(c.members-%s::text)-%s::text" in db.sql
    db=DB({'present_source_count':501,'grouped_output_count':1})
    with _CASE.assertRaisesRegex(ValueError,'CARDINALITY_LIMIT'):
        cardinality(db,type('S',(),{'workspace_id':'w','application_id':'a'})(),
            sealed())


def test_publication_context_seals_target_and_rechecks_overlap_path():
    plan=sealed()
    assert [item['targetMemberId'] for item in
        plan.two_axis_reduction_context['selections']]==[
            'World_Total','FY27_Total']
    validate_publication(PublicationDB(),
        type('S',(),{'workspace_id':'w','application_id':'a'})(),plan)


def test_publication_context_rejects_target_that_enters_resolved_sources():
    with _CASE.assertRaisesRegex(
            ValueError,'EXPRESSION_HIERARCHY_TWO_AXIS_TARGET_OVERLAP'):
        validate_publication(PublicationDB(overlap=True),
            type('S',(),{'workspace_id':'w','application_id':'a'})(),sealed())


def test_public_contract_and_relational_publisher_are_fixed_core():
    from epm_core.postgres_language_v2 import PostgresLanguageV2
    catalog=PostgresLanguageV2.catalog()['functions']
    optional=catalog[FUNCTION]['optionalArguments']
    assert 'reduceSelections' in optional and 'two distinct' in optional['reduceSelections']
    source=Path('epm_core/postgres_expression.py').read_text(encoding='utf-8')
    assert 'elif plan.reduce_member_sets:' in source
    assert "typed-numeric-expression-v27" in source
    assert "jsonb_agg(jsonb_build_object('sourceMembers'" in source


class HierarchyTwoAxisDiscoveryTests(unittest.TestCase):
    """Make every v27 contract part of authoritative unittest discovery."""

    def test_authored_request(self):
        test_authored_request_canonicalizes_axes_and_requires_complete_contract()

    def test_sealed_round_trip_and_v26_compatibility(self):
        test_v27_sealed_round_trip_and_v26_is_not_reinterpreted()

    def test_digest_admission_and_product_bounds(self):
        test_product_bound_context_digest_and_exact_sealed_admission()

    def test_cardinality(self):
        test_cardinality_counts_distinct_present_sources_and_one_output()

    def test_publication_context(self):
        test_publication_context_seals_target_and_rechecks_overlap_path()

    def test_publication_overlap_rejection(self):
        test_publication_context_rejects_target_that_enters_resolved_sources()

    def test_public_contract_and_publisher(self):
        test_public_contract_and_relational_publisher_are_fixed_core()


if __name__ == '__main__':
    unittest.main()
