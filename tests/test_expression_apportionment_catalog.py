"""Discovery alternatives must agree with actual public expression profiles."""
from copy import deepcopy
import unittest
from jsonschema import Draft202012Validator, ValidationError
from epm_core.expression_apportionment import normalize_program
from epm_core.postgres_expression import compile_expression_program
from epm_core.postgres_language_v2 import PostgresLanguageV2
from tests.test_apportionment_contract import request


class ApportionmentCatalogTests(unittest.TestCase):
    def catalog(self):
        return PostgresLanguageV2.catalog()['functions']['facts.expression.calculate']

    def test_both_normal_public_forms_match_discovery(self):
        spec = self.catalog(); self.assertEqual(set(spec['arguments']), {'resultKey'})
        self.assertIn('expression', spec['optionalArguments']); self.assertIn('apportionment', spec['optionalArguments'])
        validate = Draft202012Validator(spec['programSchema']).validate
        scalar = {'languageVersion': 2, 'function': 'facts.expression.calculate', 'arguments': {
            'sourceMembers': {'Account': 'Revenue'}, 'expression': {'op': 'SourceAmount'}, 'resultKey': 'scalar.result'}}
        vector = {'languageVersion': 2, 'function': 'facts.expression.calculate', 'arguments': request()}
        validate(scalar); validate(vector)
        compile_expression_program(scalar, expected_target_state_token=None); normalize_program(vector)
        equivalent = deepcopy(vector); equivalent['arguments']['apportionment']['quantum'] = '0.010'
        validate(equivalent); self.assertEqual(normalize_program(equivalent), normalize_program(vector))

    def test_mutual_exclusivity_and_v36_unknown_fields_match_fixed_contract(self):
        validate = Draft202012Validator(self.catalog()['programSchema']).validate
        vector = {'languageVersion': 2, 'function': 'facts.expression.calculate', 'arguments': request()}
        both = deepcopy(vector); both['arguments']['expression'] = {'op': 'SourceAmount'}
        extra = deepcopy(vector); extra['arguments']['targetMembers'] = {'Entity': 'Other'}
        neither = deepcopy(vector); del neither['arguments']['apportionment']
        for value in (both, extra, neither):
            with self.subTest(value=value), self.assertRaises(ValidationError): validate(value)
            with self.assertRaises(ValueError): normalize_program(value)

    def test_existing_currency_member_set_and_scalar_grains_remain_discoverable(self):
        from tests.test_expression_currency_member_set import request as currency_request
        from epm_core.expression_currency_member_set import normalize_request
        validate = Draft202012Validator(self.catalog()['programSchema']).validate
        currency = {'languageVersion': 2, 'function': 'facts.expression.calculate', 'arguments': currency_request()}
        validate(currency); normalize_request(currency['arguments'])
        scalar = {'languageVersion': 2, 'function': 'facts.expression.calculate', 'arguments': {
            'sourceMembers': {}, 'sourceMemberSets': [{'dimensionId': 'Account', 'memberIds': ['Revenue']}],
            'expression': {'op': 'SourceAmount'}, 'resultKey': 'scalar.members'}}
        validate(scalar); compile_expression_program(scalar, expected_target_state_token=None)

        defaulted = deepcopy(scalar)
        defaulted['arguments'].pop('sourceMembers')
        defaulted['arguments']['sourceDomain'] = defaulted['arguments'].pop('sourceMemberSets')
        defaulted['arguments']['missingDefault'] = {'type': 'AmountLiteral', 'decimal': '0'}
        validate(defaulted); compile_expression_program(defaulted, expected_target_state_token=None)

    def test_sparse_relation_profile_is_explicitly_discoverable(self):
        from tests.test_applicability_domain_contract import profile
        spec=self.catalog()
        self.assertIn('applicabilityDomain',spec['optionalArguments'])
        relation={'languageVersion':2,
            'function':'facts.expression.calculate','arguments':{
                'applicabilityDomain':profile(),
                'expression':{'op':'RelationValue','valueId':'weight',
                              'valueType':'ratio'},
                'resultKey':'relation.catalog.result',
                'resultUnit':{'type':'Ratio','scale':12}}}
        # v39 currently excludes a Ratio publication declaration, so discovery
        # accepts only the exact current amount profile described by the core.
        relation['arguments'].pop('resultUnit')
        relation['arguments']['expression']={'op':'Multiply',
            'left':{'op':'SourceAmount'},'right':{
                'op':'RelationValue','valueId':'weight','valueType':'ratio'}}
        Draft202012Validator(spec['programSchema']).validate(relation)
        compile_expression_program(relation,
            expected_target_state_token=None,published_inputs=())
        rules=' '.join(spec['semanticRules']).lower()
        for forbidden in ('batches','partitions','chunks','leases','workers'):
            self.assertIn(forbidden,rules)
