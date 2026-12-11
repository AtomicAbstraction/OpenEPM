"""The ordered executor accepts only its declared expression operations.

These are pure owner/boundary tests. Mock database objects only observe whether
validation occurs before SQL; they do not certify arithmetic execution.
"""
from copy import deepcopy
from decimal import Decimal
from fractions import Fraction
from hashlib import sha256
import json
from types import SimpleNamespace
import unittest
from unittest import mock

from epm_core import postgres_numeric_catalog as catalog
from epm_core import postgres_numeric_iteration as iteration
from epm_core import postgres_numeric_sequence as sequence
from epm_core import postgres_numeric_sequence_expression as expression
from epm_core import postgres_numeric_transform as transform
from epm_core.persistence_contract import Coordinate
from epm_core.postgres_python_build_validator import PostgresPythonBuildOperationValidator
from tests.numeric_sequence_expression_fixture import fixture_program as typed_program
from tests.numeric_sequence_fixture import fixture_program as original_program
from tests.test_temporal_expression_contract import definition as temporal_definition


DECLARED_OPERATIONS = frozenset((
    'AmountLiteral', 'RatioLiteral', 'Add', 'Subtract', 'Multiply', 'Divide',
    'Compare', 'If', 'CurrentAmount', 'CurrentPresent',
    'StatementAmount', 'StatementPresent',
))


def digest(value):
    return sha256(json.dumps(value, ensure_ascii=False, sort_keys=True,
        separators=(',', ':'), allow_nan=False).encode()).hexdigest()


def amount(value='1'):
    return {'op': 'AmountLiteral', 'decimal': value}


def conditional(test, yes, no):
    return {'op': 'If', 'test': test, 'then': yes, 'else': no}


def text_witness():
    return conditional({'op': 'SourceTextPredicate',
        'memberOverrides': {'custom-axis': 'member-b'},
        'operator': 'eq', 'text': 'yes', 'missingPolicy': 'error'},
        amount('1'), amount('2'))


def program(node):
    return {'languageVersion': 2, 'function': sequence.FUNCTION,
        'arguments': {'rounding': 'half_even_8', 'statements': [{
            'coordinate': {'custom-axis': 'member-a'}, 'op': 'set',
            'expectedChangeId': '',
            'value': {'type': 'NumericExpression', 'expression': deepcopy(node)}}]}}


def iteration_program(node):
    raw = program(node)
    raw['function'] = iteration.FUNCTION
    raw['arguments']['convergence'] = {
        'mode': 'absolute_delta', 'onNonConvergence': 'fail',
        'tolerance': {'type': 'AmountLiteral', 'decimal': '0'}, 'maxIterations': 2}
    return raw


def transform_program(node):
    return {'languageVersion': 2, 'function': transform.FUNCTION, 'arguments': {
        'selection': {'grain': {'mode': 'full_coordinate', 'dimensions': ['custom-axis']},
            'selectors': {'custom-axis': {'kind': 'Members', 'memberIds': ['member-a']}}},
        'expression': deepcopy(node), 'expectedMetadataRevision': 0,
        'rounding': 'half_even_8'}}


def foreign_amount_expressions():
    """Valid shared-kernel shapes which the ordered executor cannot evaluate."""
    return {
        'relation_operand': {'op': 'RelationOperand', 'operandId': 'x', 'valueType': 'amount'},
        'relation_value': {'op': 'RelationValue', 'valueId': 'x', 'valueType': 'amount'},
        'published_unit': {'op': 'PublishedUnitAmount', 'resultKey': 'result.key',
            'memberOverrides': {}, 'outputUnitCurrencyMemberId': 'USD'},
        'published_ratio': {'op': 'Multiply', 'left': amount(),
            'right': {'op': 'PublishedRatio', 'resultKey': 'result.key'}},
        'source_text_predicate': text_witness(),
        'currency_conversion': {'op': 'CurrencyConvert', 'source': {'op': 'SourceAmount'},
            'fromCurrencyMemberId': 'USD', 'toCurrencyMemberId': 'EUR',
            'outputUnitCurrencyMemberId': 'EUR', 'rateKind': 'flow',
            'expectedRate': {'strategy': 'direct',
                'exactFactor': {'numerator': '1', 'denominator': '1'},
                'sourceChangeIds': ['rate-1']},
            'expectedDataRevision': 0, 'rounding': 'half-even-final-8'},
        'temporal_window': {'op': 'TemporalWindow', 'source': {'op': 'SourceAmount'},
            'resetGroupDimensionId': 'Year',
            'definition': temporal_definition('prefix_sum', sourceUnit='amount', resultUnit='amount')},
    }


class OrderedExpressionCompatibilityTests(unittest.TestCase):
    def test_program_and_instruction_identities_survive_execution_plan_revision(self):
        # Program/tape digests retain the pre-profile-repair goldens. Only the
        # affected execution plan changes for exact scale-eight conversion.
        cases = (
            (original_program(),
             'db688581fe236a9344b3c10c24b7c43f578c329b1fff9c82693a1cbe1b3850b6',
             'e61593a90ed2cc1955287234f72adcbb69b525a07d405759df6c136a8de49a43',
             ('ordered-numeric-statements-v1',
              'c7a062645e30704d4b0b479b8e67b6f19d148e62e1475836a8e4d23b8513a32b')),
            (typed_program(),
             '35d074d744e125fdb31955cc6218fc1fdfc28ee642e5bdc10f1b2395a7a6129a',
             'd0fd1fccab557254dd54c91f67bd08a3f6c95875262eb2f3f63b50d4920ed30b',
             ('ordered-numeric-expressions-v2',
              'a05a8e6ece798dac66db0f0577a38787c37688867909cda38f91d006ad55b4e8')),
        )
        for raw, normalized_digest, tape_digest, compiler in cases:
            with self.subTest(compiler=compiler[0]):
                normalized = sequence.compile_program(raw)
                self.assertEqual(digest(normalized), normalized_digest)
                self.assertEqual(sequence.compiler_for(normalized), compiler)
                self.assertEqual(sequence.decode_program(normalized), normalized)
                self.assertEqual(digest(expression.instructions(normalized['statements'])), tape_digest)

    def test_all_declared_operations_remain_in_the_qualified_golden(self):
        declared = {node['properties']['op']['const'] for node in
            catalog.definitions()['expression']['oneOf']}
        self.assertEqual(declared, DECLARED_OPERATIONS)
        normalized = sequence.compile_program(typed_program())
        tape = expression.instructions(normalized['statements'])
        self.assertEqual({item['op'] for item in tape}, DECLARED_OPERATIONS | {'Publish'})
        db = mock.Mock()
        db.execute.return_value.fetchall.return_value = []
        self.assertEqual(expression.evaluate_partitions(db, tape, []), [])
        db.execute.assert_called_once()
        self.assertEqual(db.execute.call_args.args[1][0].obj, tape)

    def test_iteration_and_transform_accepted_normalizations_are_unchanged(self):
        raw = catalog.examples()[catalog.ITERATE][0]['program']
        normalized = iteration.compile_program(raw)
        self.assertEqual(digest(normalized),
            '8979fc8cda82700672a9984bcd1789f683f0d5d17e30b546d358813717564990')
        self.assertEqual(digest(expression.instructions(normalized['sequence']['statements'])),
            'e815d6451ca9602c36c1197690a73387d34ee6ac5171fb4e5c983cbb68758406')
        self.assertEqual((iteration.COMPILER, iteration.PLAN_DIGEST),
            ('bounded-numeric-iteration-v1',
             '2643b221a264b4e176c03c74a6cfe6c5566afb2bf9c6aaa466b95c58c8687f2e'))
        self.assertEqual(iteration.decode_program(normalized), normalized)
        raw = transform_program({'op': 'Multiply', 'left': {'op': 'CurrentAmount'},
            'right': {'op': 'RatioLiteral', 'decimal': '2'}})
        normalized = transform.compile_program(raw)
        self.assertEqual(digest(normalized),
            '1ab46f49c37c48b0de5b3349a4c887162b21e3804b3e7613dc91627b00ed8ddd')
        self.assertEqual(transform.decode_program(normalized), normalized)

    def test_prepared_apportionment_keeps_lazy_zero_denominator_without_recompilation(self):
        from epm_core import postgres_expression_apportionment as apportionment
        source = {'custom-axis': 'member-a'}
        other = {'custom-axis': 'member-b'}
        inputs = {Coordinate.from_mapping(source).series_key: {'amount': Decimal('1')},
                  Coordinate.from_mapping(other).series_key: {'amount': Decimal('0')}}
        raw = conditional({'op': 'Compare', 'operator': 'eq',
            'left': {'op': 'SourceAmount'}, 'right': amount()}, amount('2'),
            {'op': 'Divide', 'left': amount(), 'right': {'op': 'SourceValue',
                'memberOverrides': other, 'valueType': 'ratio'}})
        prepared = apportionment._literalize(raw, source, inputs, {})
        # Recompiling after substitution would reject an unselected zero divisor.
        with self.assertRaisesRegex(ValueError, 'DIVISOR_UNSUPPORTED_OR_ZERO'):
            expression.compile_expression(prepared, 0)
        result = [{'numerator': Decimal('2'), 'denominator': Decimal('1'), 'error': ''}]
        with mock.patch.object(apportionment, 'evaluate_partitions', return_value=result) as evaluate:
            self.assertEqual(apportionment._rational(object(), raw, source, inputs, {}), Fraction(2))
        tape = evaluate.call_args.args[1]
        self.assertTrue(evaluate.call_args.kwargs['exact_results'])
        self.assertEqual([item['op'] for item in tape],
            ['AmountLiteral', 'AmountLiteral', 'Compare', 'AmountLiteral',
             'AmountLiteral', 'RatioLiteral', 'Divide', 'If', 'Publish'])
        self.assertEqual((tape[5]['n'], tape[5]['d']), ('0', '1'))
        db = mock.Mock()
        db.execute.return_value.fetchall.return_value = []
        self.assertEqual(expression.evaluate_partitions(db, tape, [], exact_results=True), [])
        db.execute.assert_called_once()


class OrderedExpressionProfileRejectionTests(unittest.TestCase):
    def test_foreign_kernel_nodes_are_rejected_at_root_and_in_both_conditional_branches(self):
        for name, foreign in foreign_amount_expressions().items():
            placements = {
                'root': foreign,
                'arithmetic': {'op': 'Add', 'left': amount(), 'right': foreign},
                'then': conditional({'op': 'CurrentPresent'}, foreign, amount()),
                'else': conditional({'op': 'CurrentPresent'}, amount(), foreign),
            }
            for placement, node in placements.items():
                with self.subTest(node=name, placement=placement), self.assertRaisesRegex(
                        ValueError, 'NUMERIC_SEQUENCE_EXPRESSION_SOURCE_UNSUPPORTED'):
                    sequence.compile_program(program(node))

    def test_future_unknown_internal_and_nonstring_operations_fail_as_value_errors(self):
        for operation in ('FutureOwnerOperation', 'Publish', None, True, 1, [], {}):
            with self.subTest(operation=operation), self.assertRaises(ValueError):
                expression.compile_expression({'op': operation}, 0)

    def test_iteration_and_transform_cannot_admit_the_same_foreign_tree(self):
        for compiler, raw in (
                (iteration.compile_program, iteration_program(text_witness())),
                (transform.compile_program, transform_program(text_witness()))):
            with self.subTest(function=raw['function']), self.assertRaisesRegex(
                    ValueError, 'NUMERIC_SEQUENCE_EXPRESSION_SOURCE_UNSUPPORTED'):
                compiler(raw)

    def test_normalized_decode_rechecks_the_profile_for_each_current_owner(self):
        normalized = sequence.compile_program(program(amount()))
        normalized['statements'][0]['expression'] = text_witness()
        iterative = iteration.compile_program(iteration_program(amount()))
        iterative['sequence']['statements'][0]['expression'] = text_witness()
        transformed = transform.compile_program(transform_program(amount()))
        transformed['arguments']['expression'] = text_witness()
        for decoder, value, code in (
                (sequence.decode_program, normalized, 'NUMERIC_SEQUENCE_NORMALIZED_PROGRAM_INVALID'),
                (iteration.decode_program, iterative, 'NUMERIC_ITERATION_NORMALIZED_INVALID'),
                (transform.decode_program, transformed, 'NUMERIC_TRANSFORM_NORMALIZED_PROGRAM_INVALID')):
            with self.subTest(function=value['function']), self.assertRaisesRegex(ValueError, code):
                decoder(value)

    def test_python_definition_validator_rejects_before_metadata_queries(self):
        db = mock.Mock()
        validator = SimpleNamespace(identity=object())
        with mock.patch.object(sequence, 'validate_coordinates') as coordinates, \
                mock.patch.object(sequence, 'enforce_sequence_dimensional_security') as security:
            with self.assertRaisesRegex(ValueError, 'NUMERIC_SEQUENCE_EXPRESSION_SOURCE_UNSUPPORTED'):
                PostgresPythonBuildOperationValidator._validate_numeric_definition(
                    validator, db, object(), program(text_witness()))
            coordinates.assert_not_called()
            security.assert_not_called()
        db.execute.assert_not_called()

    def test_instruction_lowering_rejects_foreign_and_internal_nodes(self):
        for name, node in {**foreign_amount_expressions(), 'publish': {'op': 'Publish'}}.items():
            with self.subTest(node=name), self.assertRaisesRegex(
                    ValueError, 'NUMERIC_SEQUENCE_EXPRESSION_INSTRUCTION_INVALID'):
                expression.instructions([{'ordinal': 1, 'series_key': 'prepared',
                    'op': 'set', 'expression': node}])

    def test_raw_tape_cannot_reach_sql_with_foreign_or_malformed_operations(self):
        for operation in ('RelationOperand', 'RelationValue', 'PublishedUnitAmount',
                'PublishedRatio', 'CurrencyConvert', 'TemporalWindow',
                'SourceTextPredicate', 'FutureOwnerOperation', None, True, 1, [], {}):
            for exact in (False, True):
                with self.subTest(operation=operation, exact=exact):
                    db = mock.Mock()
                    db.execute.return_value.fetchall.return_value = []
                    with self.assertRaisesRegex(ValueError,
                            'NUMERIC_SEQUENCE_EXPRESSION_INSTRUCTION_INVALID'):
                        expression.evaluate_partitions(db, [{'op': operation}], [], exact_results=exact)
                    db.execute.assert_not_called()


if __name__ == '__main__':
    unittest.main()
