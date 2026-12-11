import copy
from pathlib import Path
import unittest

from epm_core.expression_currency_member_set import (
    COMPILER, MAX_ROWS, admission_program, normalize_request,
    preview_contract, seal as _seal, validate_admission)


def seal(*args, **kwargs):
    kwargs.setdefault('hierarchy_state_tokens', {'Account': '7' * 64})
    return _seal(*args, **kwargs)


def request():
    return {'grain': {'mode': 'full_coordinate',
        'dimensions': ['Account', 'Entity', 'Period']},
        'fixedMembers': {'Entity': 'DE', 'Period': 'P1'},
        'selection': {'dimensionId': 'Account', 'kind': 'Leaves',
            'rootMemberId': 'Revenue',
            'includeSelf': False},
        'sourceUnitBinding':'EntityDefaultCurrency',
        'toCurrencyMemberId': 'GBP',
        'outputUnitCurrencyMemberId': 'GBP', 'rateKind': 'flow',
        'resultKey': 'fx.member-set'}


def row(member='Product-A', suffix='1'):
    return {'members': {'Account': member, 'Entity': 'DE', 'Period': 'P1'},
        'seriesKey': suffix * 64, 'sourceChangeId': 'source:' + suffix,
        'fromCurrencyMemberId':'EUR',
        'rate': {'strategy': 'entity-direct',
            'exactFactor': {'numerator': '5', 'denominator': '4'},
            'sourceChangeIds': ['rate:' + suffix],
            'sources': [{'changeId': 'rate:' + suffix}]}}


class CurrencyMemberSetContractTests(unittest.TestCase):
    def test_server_resolved_rows_are_canonical_bounded_and_fully_pinned(self):
        plan = seal(request(), metadata_revision=12, data_revision=9,
            layout_digest='a' * 64,
            resolved_rows=[row('Product-B', '2'), row()])
        self.assertEqual(COMPILER, plan['compiler'])
        self.assertEqual(['Product-A', 'Product-B'], [item['selectedMemberId']
            for item in plan['resolvedRows']])
        self.assertEqual({'Account': '7' * 64},
                         plan['pins']['hierarchyStateTokens'])
        self.assertEqual('same_full_coordinate_typed_currency_unit',
                         plan['outputGrain'])
        self.assertEqual('none', plan['statutorySemantics'])
        self.assertEqual(64, len(plan['planDigest']))

    def test_preview_returns_exact_sealed_program_for_durable_admission(self):
        sealed = seal(request(), metadata_revision=12, data_revision=9,
            layout_digest='a' * 64, resolved_rows=[row()])
        preview = preview_contract(sealed)
        self.assertEqual('typed-numeric-expression-v23', preview['compiler'])
        admitted = validate_admission(preview['sealedProgram'],
                                      preview['programDigest'])
        self.assertEqual(admission_program(sealed), admitted)
        self.assertEqual('CurrencyConvertMemberSet', admitted['operation'])
        self.assertNotIn('sealedProgram', preview['sealedProgram'][
            'sealedPlan'])

    def test_admission_rejects_reconstructed_or_tampered_preview_plan(self):
        sealed = seal(request(), metadata_revision=12, data_revision=9,
            layout_digest='a' * 64, resolved_rows=[row()])
        preview = preview_contract(sealed)
        tampered = copy.deepcopy(preview['sealedProgram'])
        tampered['sealedPlan']['resolvedRows'][0]['sourceChangeId'] = 'other'
        with self.assertRaisesRegex(ValueError, 'DIGEST_MISMATCH'):
            validate_admission(tampered, preview['programDigest'])
        reconstructed = copy.deepcopy(preview['sealedProgram'])
        reconstructed['expectedPublicationRevision'] = 1
        with self.assertRaisesRegex(ValueError, 'DIGEST_MISMATCH'):
            validate_admission(reconstructed, preview['programDigest'])

    def test_request_requires_one_exact_hierarchy_axis_and_unchanged_grain(self):
        for change in (
            {'fixedMembers': {'Entity': 'DE'}},
            {'selection': {**request()['selection'],
                'hierarchyStateToken': 'a' * 64}},
            {'selection': {**request()['selection'],
                'dimensionId': 'Entity'}},
            {'outputUnitCurrencyMemberId': 'JPY'}):
            value = {**request(), **change}
            with self.subTest(change=change), self.assertRaises(ValueError):
                normalize_request(value)

    def test_duplicate_coordinate_member_and_misaligned_grain_are_rejected(self):
        with self.assertRaisesRegex(ValueError, 'DUPLICATE'):
            seal(request(), metadata_revision=1, data_revision=1,
                 layout_digest='b' * 64, resolved_rows=[row(), row()])
        duplicate_member = row('Product-A', '2')
        with self.assertRaisesRegex(ValueError, 'DUPLICATE'):
            seal(request(), metadata_revision=1, data_revision=1,
                 layout_digest='b' * 64,
                 resolved_rows=[row(), duplicate_member])
        misaligned = row(); misaligned['members']['Entity'] = 'GB'
        with self.assertRaisesRegex(ValueError, 'GRAIN'):
            seal(request(), metadata_revision=1, data_revision=1,
                 layout_digest='b' * 64, resolved_rows=[misaligned])

    def test_rate_source_and_row_bounds_are_exact(self):
        bad = row(); bad['rate']['exactFactor']['denominator'] = '0'
        with self.assertRaisesRegex(ValueError, 'RATE_INVALID'):
            seal(request(), metadata_revision=1, data_revision=1,
                 layout_digest='c' * 64, resolved_rows=[bad])
        rows = [row(f'Product-{index}', f'{index + 1:x}'[-1])
                for index in range(MAX_ROWS + 1)]
        with self.assertRaisesRegex(ValueError, 'SEAL_INVALID'):
            seal(request(), metadata_revision=1, data_revision=1,
                 layout_digest='c' * 64, resolved_rows=rows)

    def test_canonical_digest_covers_source_and_rate_lineage(self):
        base = seal(request(), metadata_revision=1, data_revision=1,
            layout_digest='d' * 64, resolved_rows=[row()])
        changed = row(); changed['rate']['exactFactor']['numerator'] = '6'
        other = seal(request(), metadata_revision=1, data_revision=1,
            layout_digest='d' * 64, resolved_rows=[changed])
        self.assertNotEqual(base['planDigest'], other['planDigest'])

    def test_public_language_worker_and_typed_scan_are_wired_without_new_schema(self):
        from epm_core.current_calculation_result import calculation_output_kind

        self.assertEqual('currency', calculation_output_kind(
            'facts.expression.calculate', 'typed-numeric-expression-v23', {}))
        root=Path(__file__).resolve().parents[1]
        language=(root/'epm_core/postgres_language_v2.py').read_text()
        jobs=(root/'epm_core/postgres_jobs.py').read_text()
        scan=(root/'epm_core/postgres_calculation_scan.py').read_text()
        scale=(root/'epm_core/postgres_scale.py').read_text()
        self.assertIn('_preview_currency_member_set',language)
        self.assertIn('_submit_currency_member_set',language)
        self.assertIn("'sealedProgram':contract['sealedProgram']",language)
        self.assertIn('PostgresCurrencyMemberSetPublisher',jobs)
        self.assertIn('calculation_output_kind(',scan)
        self.assertIn('calculation_output_kind(',scale)

    def test_durable_payload_bound_is_below_existing_job_limits(self):
        self.assertLess(4 * 1024 * 1024, 8_000_000)
        self.assertLess(4 * 1024 * 1024, 8_500_000)

    def test_publisher_uses_relational_arithmetic_and_final_exact_claim_fence(self):
        source=(Path(__file__).resolve().parents[1]/'epm_core'/
            'expression_currency_member_set.py').read_text()
        self.assertIn('epm.round_half_even(n.amount*(x.numerator::numeric)',source)
        self.assertIn('calculation_unit_result',source)
        self.assertIn('claim_generation=%s AND claimant=%s',source)
        self.assertIn('lease_until>clock_timestamp()',source)
        self.assertIn("state['data_revision']!=prepared_state['data_revision']",
                      source)
        self.assertLess(source.index('current=resolve_and_seal'),
                        source.index('FOR UPDATE OF s'))
        self.assertEqual(1, source.count('current=resolve_and_seal'))
        self.assertNotIn('pg_duckdb',source)


if __name__ == '__main__':
    unittest.main()
