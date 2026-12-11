import unittest
from dataclasses import replace

from epm_core import expression_currency_member_set as currency_member_set
from epm_core import expression_apportionment as apportionment
from epm_core import postgres_expression as expression
from epm_core.expression_compiler_registry import (
    PROFILES, profile_for, validate_compiler_profiles)


class ExpressionCompilerRegistryTests(unittest.TestCase):
    def test_all_versions_are_contiguous_unique_and_exact(self):
        profiles = validate_compiler_profiles()
        self.assertEqual(tuple(range(1, 41)),
                         tuple(item.version for item in profiles))
        self.assertEqual('facts.expression.currency.member_set.request',
                         profile_for(currency_member_set.COMPILER)
                         .admission_family)
        self.assertEqual('two-axis member-set reduction',
                         profile_for(
                             expression.TWO_AXIS_MEMBER_SET_REDUCTION_COMPILER)
                         .name)
        self.assertEqual('explicit source member-set expression',
                         profile_for(
                             expression.SOURCE_MEMBER_SETS_COMPILER).name)
        self.assertEqual('published calculated-member expression',
                         profile_for(
                             expression.CALCULATED_MEMBER_COMPILER).name)
        self.assertEqual('server-resolved selected-domain expression',
                         profile_for(
                             expression.SELECTED_DOMAIN_COMPILER).name)
        self.assertEqual('exact signed apportionment', profile_for(apportionment.COMPILER).name)
        self.assertEqual('facts.expression.calculate', profile_for(apportionment.COMPILER).admission_family)

    def test_registry_covers_every_declared_expression_pair(self):
        declared = set()
        for module in (expression, currency_member_set, apportionment):
            for name, compiler in vars(module).items():
                if name == 'COMPILER' or name.endswith('_COMPILER'):
                    digest_name = ('PLAN_DIGEST' if name == 'COMPILER' else
                                   name.removesuffix('_COMPILER') +
                                   '_PLAN_DIGEST')
                    if hasattr(module, digest_name):
                        declared.add((compiler, getattr(module, digest_name)))
        self.assertEqual(declared,
            {(item.compiler, item.plan_digest) for item in PROFILES})

    def test_validator_rejects_gap_identity_digest_and_version_mismatch(self):
        import epm_core.expression_compiler_registry as registry

        cases = (
            (PROFILES[1:], 'EXPRESSION_COMPILER_VERSION_GAP'),
            ((replace(PROFILES[0], compiler=PROFILES[1].compiler),) +
             PROFILES[1:], 'EXPRESSION_COMPILER_IDENTITY_COLLISION'),
            ((replace(PROFILES[0], plan_digest=PROFILES[1].plan_digest),) +
             PROFILES[1:], 'EXPRESSION_COMPILER_PLAN_COLLISION'),
            ((replace(PROFILES[0], compiler='typed-numeric-expression-v99'),) +
             PROFILES[1:], 'EXPRESSION_COMPILER_VERSION_MISMATCH'),
            ((replace(PROFILES[0], plan_digest='not-a-digest'),) +
             PROFILES[1:], 'EXPRESSION_COMPILER_PLAN_DIGEST_INVALID'),
        )
        original = registry.PROFILES
        try:
            for profiles, error in cases:
                with self.subTest(error=error):
                    registry.PROFILES = profiles
                    with self.assertRaisesRegex(ValueError, error):
                        validate_compiler_profiles()
        finally:
            registry.PROFILES = original

    def test_unknown_identity_fails_closed(self):
        with self.assertRaisesRegex(ValueError,
                                    'EXPRESSION_COMPILER_UNSUPPORTED'):
            profile_for('typed-numeric-expression-v999')


if __name__ == '__main__':
    unittest.main()
