import unittest

from epm_core.applicability_domain_contract import (
    FORMAT, applicability_domain_digest, canonical_applicability_domain,
    normalize_applicability_domain)


DIMENSIONS = ("Account", "Entity", "Period")
COLUMNS = (
    {"columnId": "SourceAccount", "type": "Member", "dimensionId": "Account"},
    {"columnId": "Entity", "type": "Member", "dimensionId": "Entity"},
    {"columnId": "Period", "type": "Member", "dimensionId": "Period"},
    {"columnId": "TargetAccount", "type": "Member", "dimensionId": "Account"},
    {"columnId": "OperandAccount", "type": "Member", "dimensionId": "Account"},
    {"columnId": "Weight", "type": "Ratio", "dimensionId": None},
)


def profile():
    return {"format": FORMAT, "relationId": "policy.mapping",
        "relationStateToken": "a" * 64, "relationDigest": "b" * 64,
        "anchorMemberColumns": [
            {"dimensionId": "Period", "columnId": "Period"},
            {"dimensionId": "Entity", "columnId": "Entity"},
            {"dimensionId": "Account", "columnId": "SourceAccount"}],
        "targetMemberColumns": [
            {"dimensionId": "Account", "columnId": "TargetAccount"}],
        "operands": [{"operandId": "comparison", "memberColumns": [
            {"dimensionId": "Account", "columnId": "OperandAccount"}],
            "numericKind": "Amount", "missing": "error"}],
        "values": [{"valueId": "weight", "columnId": "Weight",
                    "type": "Ratio"}],
        "missingPolicy": "exclude_unmatched", "maxRows": 50000}


class ApplicabilityDomainContractTests(unittest.TestCase):
    def test_canonical_profile_pins_complete_anchor_and_rule_local_roles(self):
        value = canonical_applicability_domain(
            profile(), active_dimensions=DIMENSIONS, relation_columns=COLUMNS)
        self.assertEqual(["Account", "Entity", "Period"],
            [item["dimensionId"] for item in value["anchorMemberColumns"]])
        self.assertEqual("comparison", value["operands"][0]["operandId"])
        self.assertEqual("weight", value["values"][0]["valueId"])
        self.assertEqual(64, len(applicability_domain_digest(
            value, active_dimensions=DIMENSIONS, relation_columns=COLUMNS)))

    def test_anchor_must_cover_every_active_dimension_exactly_once(self):
        value = profile()
        value["anchorMemberColumns"] = value["anchorMemberColumns"][:-1]
        with self.assertRaisesRegex(ValueError, "ANCHOR_INCOMPLETE"):
            canonical_applicability_domain(
                value, active_dimensions=DIMENSIONS, relation_columns=COLUMNS)
        value = profile()
        value["anchorMemberColumns"].append(
            {"dimensionId": "Account", "columnId": "TargetAccount"})
        with self.assertRaisesRegex(ValueError, "ANCHOR_INVALID"):
            canonical_applicability_domain(
                value, active_dimensions=DIMENSIONS, relation_columns=COLUMNS)

    def test_member_bindings_must_match_column_dimension_and_type(self):
        value = profile()
        value["targetMemberColumns"][0] = {
            "dimensionId": "Entity", "columnId": "TargetAccount"}
        with self.assertRaisesRegex(ValueError, "TARGET_INVALID"):
            canonical_applicability_domain(
                value, active_dimensions=DIMENSIONS, relation_columns=COLUMNS)
        value = profile()
        value["operands"][0]["memberColumns"][0]["columnId"] = "Weight"
        with self.assertRaisesRegex(ValueError, "OPERAND_INVALID"):
            canonical_applicability_domain(
                value, active_dimensions=DIMENSIONS, relation_columns=COLUMNS)

    def test_value_binding_must_match_typed_nonmember_column(self):
        value = profile()
        value["values"][0]["type"] = "Amount"
        with self.assertRaisesRegex(ValueError, "VALUE_INVALID"):
            canonical_applicability_domain(
                value, active_dimensions=DIMENSIONS, relation_columns=COLUMNS)

    def test_no_execution_partition_or_product_version_fields_exist(self):
        encoded = repr(canonical_applicability_domain(
            profile(), active_dimensions=DIMENSIONS, relation_columns=COLUMNS)).lower()
        for forbidden in ("version", "batch", "partition", "chunk", "lease",
                          "worker", "task"):
            self.assertNotIn(forbidden, encoded)

    def test_authored_shape_normalizes_before_current_relation_resolution(self):
        self.assertEqual(
            canonical_applicability_domain(profile(),
                active_dimensions=DIMENSIONS,relation_columns=COLUMNS),
            normalize_applicability_domain(profile()))
        invalid=profile()
        invalid["values"][0]["columnId"]="SourceAccount"
        with self.assertRaisesRegex(ValueError,"COLUMN_ROLE_CONFLICT"):
            normalize_applicability_domain(invalid)


if __name__ == "__main__":
    unittest.main()
