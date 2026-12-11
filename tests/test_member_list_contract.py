import unittest

from epm_core.member_list_contract import (
    FORMAT,
    canonical_member_list_definition,
    member_list_digest,
)


def document(expression):
    return {
        "format": FORMAT,
        "listId": "active-revenue",
        "dimensionId": "Account",
        "name": "Active revenue accounts",
        "parameters": [{"name": "root", "type": "Member", "required": True}],
        "expression": expression,
    }


class MemberListContractTests(unittest.TestCase):
    def test_attribute_driven_include_exclude_and_order_are_canonical(self):
        value = document(
            {
                "kind": "order",
                "source": {
                    "kind": "difference",
                    "source": {
                        "kind": "intersection",
                        "items": [
                            {"kind": "descendants", "hierarchyId": "primary", "memberId": "Revenue", "includeSelf": True},
                            {"kind": "attribute", "attributeId": "Active", "operator": "eq", "value": True},
                        ],
                    },
                    "subtract": {"kind": "explicit", "memberIds": ["InternalRevenue"]},
                },
                "by": "attribute",
                "direction": "ascending",
                "attributeId": "SortKey",
            }
        )
        canonical = canonical_member_list_definition(value)
        self.assertEqual(canonical["limits"], {"nodeCount": 6, "memberReferenceCount": 2})
        self.assertEqual(canonical_member_list_definition(canonical),canonical)
        self.assertEqual(member_list_digest(value), member_list_digest(value))
        forged={**canonical,"limits":{**canonical["limits"],"nodeCount":7}}
        with self.assertRaisesRegex(ValueError,"LIMITS_INVALID"):
            canonical_member_list_definition(forged)

    def test_declared_parameter_can_be_composed(self):
        canonical = canonical_member_list_definition(
            document(
                {
                    "kind": "union",
                    "items": [
                        {"kind": "parameter", "name": "root"},
                        {"kind": "explicit", "memberIds": ["Fallback"]},
                    ],
                }
            )
        )
        self.assertEqual(canonical["expression"]["items"][0]["name"], "root")

    def test_float_undeclared_parameter_and_duplicate_member_fail_closed(self):
        with self.assertRaisesRegex(ValueError, "ATTRIBUTE_VALUE_INVALID"):
            canonical_member_list_definition(
                document({"kind": "attribute", "attributeId": "Rate", "operator": "eq", "value": 0.1})
            )
        with self.assertRaisesRegex(ValueError, "PARAMETER_UNDECLARED"):
            canonical_member_list_definition(document({"kind": "parameter", "name": "other"}))
        with self.assertRaisesRegex(ValueError, "EXPLICIT_DUPLICATE"):
            canonical_member_list_definition(
                document({"kind": "explicit", "memberIds": ["Revenue", "Revenue"]})
            )

    def test_digest_changes_with_meaning_not_mapping_key_order(self):
        first = document({"kind": "explicit", "memberIds": ["A", "B"]})
        reordered_keys = {
            "expression": first["expression"],
            "parameters": first["parameters"],
            "name": first["name"],
            "dimensionId": first["dimensionId"],
            "listId": first["listId"],
            "format": first["format"],
        }
        changed = document({"kind": "explicit", "memberIds": ["B", "A"]})
        self.assertEqual(member_list_digest(first), member_list_digest(reordered_keys))
        self.assertNotEqual(member_list_digest(first), member_list_digest(changed))


if __name__ == "__main__":
    unittest.main()
