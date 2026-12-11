from decimal import Decimal
import unittest

from epm_core.temporal_expression_contract import (
    compile_temporal_expression,
    evaluate_temporal_expression,
)


def definition(operator, **overrides):
    value = {
        "format": "openepm-temporal-expression-v1",
        "operator": operator,
        "periodDimensionId": "Period",
        "calendarId": "application-calendar",
        "calendarVersion": 4,
        "orderPolicy": "calendar",
        "resetPolicy": "calendar_group",
        "boundaryPolicy": "not_applicable" if operator != "predecessor_delta" else "use_opening_value",
        "missingPolicy": {
            "prefix_sum": "exclude_absent",
            "predecessor_delta": "error",
            "period_end": "preserve_absent",
        }[operator],
        "sourceUnit": "amount:USD",
        "resultUnit": "amount:USD",
    }
    value.update(overrides)
    return value


class TemporalExpressionContractTests(unittest.TestCase):
    periods = ("P1", "P2", "P3", "P4")
    groups = {"P1": "FY1", "P2": "FY1", "P3": "FY1", "P4": "FY2"}

    def test_periodic_to_ytd_prefix_resets_and_preserves_absence(self):
        plan = compile_temporal_expression(definition("prefix_sum"))
        self.assertEqual(
            evaluate_temporal_expression(
                plan,
                ordered_periods=self.periods,
                reset_groups=self.groups,
                values={"P1": Decimal("100"), "P2": Decimal("120"), "P3": Decimal("90")},
            ),
            {
                "P1": Decimal("100"),
                "P2": Decimal("220"),
                "P3": Decimal("310"),
                "P4": None,
            },
        )

    def test_ytd_to_periodic_uses_predecessor_and_explicit_opening(self):
        plan = compile_temporal_expression(definition("predecessor_delta"))
        self.assertEqual(
            evaluate_temporal_expression(
                plan,
                ordered_periods=("P1", "P2", "P3"),
                reset_groups={"P1": "FY", "P2": "FY", "P3": "FY"},
                values={"P1": Decimal("100"), "P2": Decimal("220"), "P3": Decimal("310")},
                opening_values={"FY": Decimal("0")},
            ),
            {"P1": Decimal("100"), "P2": Decimal("120"), "P3": Decimal("90")},
        )
        with self.assertRaisesRegex(ValueError, "TEMPORAL_EXPRESSION_PREDECESSOR_MISSING"):
            evaluate_temporal_expression(
                plan,
                ordered_periods=("P1", "P2"),
                reset_groups={"P1": "FY", "P2": "FY"},
                values={"P1": Decimal("100")},
                opening_values={"FY": Decimal("0")},
            )

    def test_stock_period_end_is_not_summed(self):
        plan = compile_temporal_expression(definition("period_end"))
        self.assertEqual(
            evaluate_temporal_expression(
                plan,
                ordered_periods=("P1", "P2", "P3"),
                reset_groups={"P1": "FY", "P2": "FY", "P3": "FY"},
                values={"P1": Decimal("100"), "P2": Decimal("120"), "P3": Decimal("90")},
            )["P3"],
            Decimal("90"),
        )

    def test_units_and_policies_fail_closed(self):
        with self.assertRaisesRegex(ValueError, "TEMPORAL_EXPRESSION_UNIT_MISMATCH"):
            compile_temporal_expression(definition("prefix_sum", resultUnit="ratio"))
        with self.assertRaisesRegex(ValueError, "TEMPORAL_EXPRESSION_MISSING_UNSUPPORTED"):
            compile_temporal_expression(definition("prefix_sum", missingPolicy="zero"))
        with self.assertRaisesRegex(ValueError, "TEMPORAL_EXPRESSION_BOUNDARY_UNSUPPORTED"):
            compile_temporal_expression(
                definition("predecessor_delta", boundaryPolicy="not_applicable")
            )
        with self.assertRaisesRegex(ValueError, "TEMPORAL_EXPRESSION_CALENDAR_UNSUPPORTED"):
            compile_temporal_expression(
                definition("prefix_sum", calendarId="inferred-from-member-name")
            )


if __name__ == "__main__":
    unittest.main()
