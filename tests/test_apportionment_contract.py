"""Independent exactness and compatibility checks for bounded apportionment."""
from copy import deepcopy
from fractions import Fraction
from hashlib import sha256
import json
import unittest

from epm_core.expression_apportionment import (
    apportion_units, normalize_request, topological_components,
)


def request():
    members = {axis: 'base-' + axis for axis in (
        'Account', 'DataType', 'Entity', 'Period', 'Scenario', 'Value', 'View', 'Year')}
    return {'sourceMembers': members, 'resultKey': 'contract.apportionment',
        'apportionment': {'version': 1, 'quantum': '0.01',
            'tieDimensions': ['Entity', 'Period'], 'control': {'op': 'SourceAmount'},
            'components': [{'componentId': 'revenue', 'expression': {'op': 'SourceAmount'},
                'sourceRounding': 'exact', 'targets': [
                    {'memberOverrides': {'Entity': 'entity-a', 'Period': 'period-a'}, 'weight': '1'},
                    {'memberOverrides': {'Entity': 'entity-a', 'Period': 'period-b'}, 'weight': '1'},
                    {'memberOverrides': {'Entity': 'entity-b', 'Period': 'period-a'}, 'weight': '1'}]}]}}


def distribute(amount, *, quantum='0.01', rounding='exact', weights=None, ties=None):
    weights = weights or {'a': Fraction(1), 'b': Fraction(1), 'c': Fraction(1)}
    ties = ties or {key: (key,) for key in weights}
    return apportion_units(Fraction(amount), weights, quantum=Fraction(quantum),
                           rounding=rounding, tie_keys=ties)


class ApportionmentExactnessTests(unittest.TestCase):
    def test_equal_remainders_sign_and_present_zero(self):
        for amount, units, expected in (
            ('0.05', 5, {'a': 2, 'b': 2, 'c': 1}),
            ('-0.05', -5, {'a': -2, 'b': -2, 'c': -1}),
            ('0', 0, {'a': 0, 'b': 0, 'c': 0}),
            ('0.01', 1, {'a': 1, 'b': 0, 'c': 0}),
        ):
            with self.subTest(amount=amount):
                actual_units, shares, proof = distribute(amount)
                self.assertEqual((actual_units, shares), (units, expected))
                self.assertEqual(sum(shares.values()), actual_units)
                self.assertIsInstance(proof, dict)

    def test_source_half_even_both_signs_and_exact_mode(self):
        for amount, expected in (('0.015', 2), ('0.025', 2), ('-0.015', -2),
                                 ('-0.025', -2), ('0.005', 0), ('-0.005', 0)):
            with self.subTest(amount=amount):
                units, shares, _ = distribute(amount, rounding='half_even')
                self.assertEqual(units, expected)
                self.assertEqual(sum(shares.values()), expected)
                with self.assertRaises(ValueError):
                    distribute(amount, rounding='exact')

    def test_rational_before_quantum_boundary_does_not_round_at_eight_places(self):
        # These straddle a cent tie by less than 1e-8. Rounding to eight places
        # first would collapse both to .005 and give the wrong positive result.
        below = Fraction(1, 200) - Fraction(1, 10**12)
        above = Fraction(1, 200) + Fraction(1, 10**12)
        for amount, expected in ((below, 0), (above, 1), (-below, 0), (-above, -1)):
            self.assertEqual(distribute(amount, rounding='half_even')[0], expected)

    def test_exact_weights_do_not_round_independent_shares(self):
        units, shares, _ = distribute('0.07', weights={
            'a': Fraction('0.1'), 'b': Fraction('0.2'), 'c': Fraction('0.7')})
        self.assertEqual((units, shares), (7, {'a': 1, 'b': 1, 'c': 5}))

    def test_tie_tuple_controls_order_not_mapping_or_hash_order(self):
        weights = {'c': Fraction(1), 'a': Fraction(1), 'b': Fraction(1)}
        ties = {'a': ('z', 'a'), 'b': ('a', 'z'), 'c': ('a', 'a')}
        first = distribute('0.02', weights=weights, ties=ties)
        second = distribute('0.02', weights=dict(reversed(list(weights.items()))), ties=ties)
        self.assertEqual(first, second)
        self.assertEqual(first[1], {'a': 0, 'b': 1, 'c': 1})

    def test_all_supported_quanta_conserve_exact_integer_units(self):
        for scale in range(9):
            quantum = Fraction(1, 10**scale)
            for sign in (-1, 1):
                units, shares, _ = distribute(sign * 7 * quantum, quantum=quantum)
                self.assertEqual(units, sign * 7)
                self.assertEqual(shares, {'a': sign * 3, 'b': sign * 2, 'c': sign * 2})

    def test_signed_component_quantization_precedes_dependent_residual(self):
        quantum = Fraction(1, 100)
        revenue = distribute('0.05')[1]
        employee_units, employee, _ = distribute(Fraction('-0.05') * Fraction('0.30'),
            weights={'b': Fraction(1)}, rounding='half_even')
        self.assertEqual(employee_units, -2)
        residual_amount = Fraction('-0.05') - employee_units * quantum
        _, residual, _ = distribute(residual_amount, weights={'b': Fraction(1), 'c': Fraction(1)})
        combined = {key: revenue[key] + employee.get(key, 0) + residual.get(key, 0)
                    for key in revenue}
        self.assertEqual(combined, {'a': 2, 'b': -2, 'c': 0})
        self.assertEqual(sum(combined.values()), 0)
        # The unquantized dependency is not interchangeable with the authored
        # previous rounded component: exact residual admission must reject it.
        with self.assertRaises(ValueError):
            distribute(Fraction('-0.05') - Fraction('-0.015'),
                       weights={'b': Fraction(1), 'c': Fraction(1)})


class ApportionmentNormalizationTests(unittest.TestCase):
    def test_permutations_normalize_and_explicit_tie_axis_order_is_identity(self):
        first = request()
        component = deepcopy(first['apportionment']['components'][0])
        component['componentId'] = 'cost'
        first['apportionment']['components'].append(component)
        permuted = deepcopy(first)
        permuted['apportionment']['components'].reverse()
        for item in permuted['apportionment']['components']:
            item['targets'].reverse()
        self.assertEqual(normalize_request(first), normalize_request(permuted))
        permuted['apportionment']['tieDimensions'].reverse()
        self.assertNotEqual(normalize_request(first), normalize_request(permuted))

    def test_duplicate_sparse_target_and_ambiguous_tie_are_rejected(self):
        duplicate = request()
        duplicate['apportionment']['components'][0]['targets'].append(
            deepcopy(duplicate['apportionment']['components'][0]['targets'][0]))
        with self.assertRaises(ValueError):
            normalize_request(duplicate)
        ambiguous = request()
        ambiguous['apportionment']['tieDimensions'] = ['Entity']
        with self.assertRaises(ValueError):
            normalize_request(ambiguous)

    def test_invalid_quantum_weight_axes_and_rounding_rejected(self):
        for value in ('0', '-0.01', '0.03', '0.000000001', 'NaN', 'Infinity'):
            candidate = request(); candidate['apportionment']['quantum'] = value
            with self.subTest(quantum=value), self.assertRaises(ValueError):
                normalize_request(candidate)
        for value in ('0', '-1', 'NaN', 'Infinity', '100000000', '0.0000000000001'):
            candidate = request(); candidate['apportionment']['components'][0]['targets'][0]['weight'] = value
            with self.subTest(weight=value), self.assertRaises(ValueError):
                normalize_request(candidate)
        candidate = request(); candidate['apportionment']['components'][0]['sourceRounding'] = 'half_up'
        with self.assertRaises(ValueError):
            normalize_request(candidate)
        candidate = request(); candidate['apportionment']['components'][0]['targets'][0]['memberOverrides']['ForeignAxis'] = 'x'
        with self.assertRaises(ValueError):
            normalize_request(candidate)

    def test_local_component_dag_is_stable_and_control_cannot_reference_it(self):
        candidate = request()
        base = candidate['apportionment']['components'][0]
        base['componentId'] = 'employee'
        dependent = deepcopy(base); dependent['componentId'] = 'other'
        dependent['expression'] = {'op': 'Subtract', 'left': {'op': 'SourceAmount'},
            'right': {'op': 'ComponentAmount', 'componentId': 'employee'}}
        independent = deepcopy(base); independent['componentId'] = 'revenue'
        candidate['apportionment']['components'] = [dependent, independent, base]
        canonical = normalize_request(candidate)
        order = topological_components(canonical)
        self.assertLess(order.index('employee'), order.index('other'))
        candidate['apportionment']['components'].reverse()
        self.assertEqual(topological_components(normalize_request(candidate)), order)
        candidate['apportionment']['control'] = {'op': 'ComponentAmount', 'componentId': 'employee'}
        with self.assertRaises(ValueError):
            normalize_request(candidate)

    def test_missing_self_cycle_and_duplicate_component_rejected(self):
        for reference in ('missing', 'revenue'):
            candidate = request()
            candidate['apportionment']['components'][0]['expression'] = {
                'op': 'ComponentAmount', 'componentId': reference}
            with self.subTest(reference=reference), self.assertRaises(ValueError):
                normalize_request(candidate)
        candidate = request(); first = candidate['apportionment']['components'][0]
        second = deepcopy(first); second['componentId'] = 'cost'
        first['expression'] = {'op': 'ComponentAmount', 'componentId': 'cost'}
        second['expression'] = {'op': 'ComponentAmount', 'componentId': 'revenue'}
        candidate['apportionment']['components'].append(second)
        with self.assertRaises(ValueError):
            normalize_request(candidate)
        candidate = request(); candidate['apportionment']['components'] *= 2
        with self.assertRaises(ValueError):
            normalize_request(candidate)

    def test_target_component_and_contribution_limits(self):
        def targets(count):
            return [{'memberOverrides': {'Entity': f'e{index:03d}', 'Period': 'p'},
                     'weight': '1'} for index in range(count)]
        candidate = request(); component = candidate['apportionment']['components'][0]
        component['targets'] = targets(500)
        normalize_request(candidate)
        component['targets'] = targets(501)
        with self.assertRaises(ValueError):
            normalize_request(candidate)
        component['targets'] = targets(500)
        candidate['apportionment']['components'] = [dict(deepcopy(component), componentId=f'c{i}') for i in range(4)]
        normalize_request(candidate)
        candidate['apportionment']['components'].append(dict(deepcopy(component), componentId='c4'))
        with self.assertRaises(ValueError):
            normalize_request(candidate)
        candidate = request(); component = candidate['apportionment']['components'][0]
        candidate['apportionment']['components'] = [dict(deepcopy(component), componentId=f'c{i}') for i in range(9)]
        with self.assertRaises(ValueError):
            normalize_request(candidate)

    def test_lookup_limit_remains_eight_and_total_input_limit_is_64(self):
        def expression(identities):
            leaves = [{'op': 'SourceValue', 'memberOverrides': {'Account': identity},
                       'measureDimensionId': 'Account', 'valueType': 'amount'} for identity in identities]
            result = leaves[0]
            for leaf in leaves[1:]:
                result = {'op': 'Add', 'left': result, 'right': leaf}
            return result
        candidate = request()
        candidate['apportionment']['components'][0]['expression'] = expression([f'input{i}' for i in range(8)])
        normalize_request(candidate)
        candidate['apportionment']['components'][0]['expression'] = expression([f'input{i}' for i in range(9)])
        with self.assertRaises(ValueError):
            normalize_request(candidate)
        candidate = request(); template = candidate['apportionment']['components'][0]
        candidate['apportionment']['components'] = [dict(deepcopy(template), componentId=f'c{i}',
            expression=expression([f'input{i * 8 + j}' for j in range(8)])) for i in range(8)]
        # 64 distinct lookups plus the live control anchor is 65 inputs.
        with self.assertRaises(ValueError):
            normalize_request(candidate)
        candidate['apportionment']['components'][-1]['expression'] = expression(
            [f'input{56 + j}' for j in range(7)] + ['input0'])
        normalize_request(candidate)

    def test_component_reference_in_unselected_branch_still_requires_valid_dag(self):
        candidate = request()
        candidate['apportionment']['components'][0]['expression'] = {
            'op': 'If', 'test': {'op': 'Compare', 'operator': 'eq',
                'left': {'op': 'AmountLiteral', 'decimal': '0'},
                'right': {'op': 'AmountLiteral', 'decimal': '0'}},
            'then': {'op': 'SourceAmount'},
            'else': {'op': 'ComponentAmount', 'componentId': 'missing'}}
        with self.assertRaises(ValueError):
            normalize_request(candidate)

    def test_nonamount_unsupported_and_foreign_lookup_shapes_rejected(self):
        expressions = [
            {'op': 'RatioLiteral', 'decimal': '1'},
            {'op': 'PublishedAmount', 'resultKey': 'unadmitted.result'},
            {'op': 'SourceValue', 'memberOverrides': {'ForeignAxis': 'member'},
             'measureDimensionId': 'ForeignAxis', 'valueType': 'amount'},
            {'op': 'SourceValue', 'memberOverrides': {'Account': 'untyped'}},
        ]
        for expression in expressions:
            candidate = request(); candidate['apportionment']['components'][0]['expression'] = expression
            with self.subTest(expression=expression), self.assertRaises(ValueError):
                normalize_request(candidate)
        candidate = request(); candidate['expression'] = {'op': 'SourceAmount'}
        with self.assertRaises(ValueError):
            normalize_request(candidate)

    def test_all_retained_technical_compiler_profiles_are_pinned(self):
        from epm_core.expression_compiler_registry import PROFILES
        payload = [{'version': p.version, 'name': p.name, 'compiler': p.compiler,
            'plan_digest': p.plan_digest, 'admission_family': p.admission_family}
            for p in PROFILES]
        self.assertEqual(len(payload), 40)
        digest = sha256(json.dumps(payload, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
        self.assertEqual(digest, '057b4e341db20f045fd8d464bbc2990ed3a1a56028b8aad630e8cda3273333e8')
