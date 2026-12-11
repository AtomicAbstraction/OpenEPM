import unittest

from epm_core.member_list_contract import FORMAT
from epm_core.member_list_evaluator import (
    evaluate_member_list, evaluate_member_list_placements)


def definition(expression, parameters=None):
    return {"format": FORMAT, "listId": "active-leaves",
            "dimensionId": "Product", "name": "Active leaves",
            "parameters": parameters or [], "expression": expression}


class MemberListEvaluatorTests(unittest.TestCase):
    def setUp(self):
        self.members = {"All": "All products", "A": "Alpha", "B": "Beta",
                        "A1": "Alpha one", "A2": "Alpha two"}
        self.relationships = [("All", "A"), ("All", "B"),
                              ("A", "A1"), ("A", "A2")]
        self.attributes = {
            "A1": {"Custom01": True, "Custom02": "2.0"},
            "A2": {"Custom01": False, "Custom02": "1.0"},
            "B": {"Custom01": True, "Custom02": "3.0"},
        }
        self.types = {"Custom01": "Boolean", "Custom02": "Decimal"}

    def evaluate(self, expression, *, parameters=None, declarations=None):
        return evaluate_member_list(
            definition(expression, declarations), members=self.members,
            relationships=self.relationships, attributes=self.attributes,
            attribute_types=self.types, parameters=parameters)

    def test_hierarchy_attribute_exclusion_and_typed_order(self):
        expression={"kind":"order","source":{"kind":"intersection","items":[
            {"kind":"leaves","hierarchyId":"primary","memberId":"All",
             "includeSelf":False},
            {"kind":"attribute","attributeId":"Custom01","operator":"eq",
             "value":True}]},"by":"attribute","direction":"descending",
             "attributeId":"Custom02"}
        self.assertEqual(self.evaluate(expression), ["B", "A1"])

    def test_unique_set_algebra_preserves_declared_source_order(self):
        expression={"kind":"difference","source":{"kind":"union","items":[
            {"kind":"explicit","memberIds":["A2","A1"]},
            {"kind":"descendants","hierarchyId":"primary","memberId":"All",
             "includeSelf":False}]},"subtract":{
            "kind":"explicit","memberIds":["A","B"]}}
        self.assertEqual(self.evaluate(expression), ["A2", "A1"])

    def test_member_parameter_is_checked_and_nonmember_expression_fails_closed(self):
        expression={"kind":"union","items":[
            {"kind":"parameter","name":"Root"},
            {"kind":"explicit","memberIds":["B"]}]}
        declarations=[{"name":"Root","type":"Member","required":True}]
        self.assertEqual(self.evaluate(expression, parameters={"Root":"A"},
                                       declarations=declarations), ["A", "B"])
        with self.assertRaisesRegex(ValueError,"PARAMETER_REQUIRED"):
            self.evaluate(expression, declarations=declarations)
        wrong=[{"name":"Root","type":"String","required":True}]
        with self.assertRaisesRegex(ValueError,"PARAMETER_NOT_MEMBER"):
            self.evaluate(expression, parameters={"Root":"A"}, declarations=wrong)

    def test_unknown_hierarchy_member_attribute_and_float_fail_closed(self):
        cases=(
            ({"kind":"children","hierarchyId":"other","memberId":"All",
              "includeSelf":False}, "HIERARCHY_UNAVAILABLE"),
            ({"kind":"explicit","memberIds":["missing"]}, "MEMBER_UNAVAILABLE"),
            ({"kind":"attribute","attributeId":"Unknown","operator":"eq",
              "value":"x"}, "ATTRIBUTE_UNAVAILABLE"),
        )
        for expression, error in cases:
            with self.subTest(error=error), self.assertRaisesRegex(ValueError,error):
                self.evaluate(expression)

    def test_placement_set_algebra_retains_shared_paths_through_attribute_filter(self):
        members={**self.members,"Shared":"Shared"}
        relationships=[
            {"relationshipId":"all-a","parentMemberId":"All",
             "childMemberId":"A"},
            {"relationshipId":"all-b","parentMemberId":"All",
             "childMemberId":"B"},
            {"relationshipId":"a-shared","parentMemberId":"A",
             "childMemberId":"Shared"},
            {"relationshipId":"b-shared","parentMemberId":"B",
             "childMemberId":"Shared"}]
        expression={"kind":"intersection","items":[
            {"kind":"leaves","hierarchyId":"primary","memberId":"All",
             "includeSelf":False},
            {"kind":"attribute","attributeId":"Custom01","operator":"eq",
             "value":True}]}
        placements=evaluate_member_list_placements(definition(expression),
            members=members,relationships=relationships,
            attributes={**self.attributes,"Shared":{"Custom01":True}},
            attribute_types=self.types)
        self.assertEqual(placements,[
            {"memberId":"Shared","pathRelationshipIds":["all-a","a-shared"]},
            {"memberId":"Shared","pathRelationshipIds":["all-b","b-shared"]}])

    def test_typed_attributes_preserve_missing_empty_exact_false_and_reference(self):
        members={"Missing":"Missing","Empty":"Empty","Exact":"Exact",
                 "Near":"Near","False":"False","Reference":"Reference"}
        attributes={
            "Empty":{"Text":""},
            "Exact":{"Decimal":"0.1000000000000000000"},
            "Near":{"Decimal":"0.1000000000000000001"},
            "False":{"Boolean":False},
            "Reference":{"MemberReference":"Exact"},
        }
        types={"Text":"Text","Decimal":"Decimal","Boolean":"Boolean",
               "MemberReference":"MemberReference"}
        def selected(attribute,operator,value):
            return evaluate_member_list(definition({"kind":"attribute",
                "attributeId":attribute,"operator":operator,"value":value}),
                members=members,relationships=[],attributes=attributes,
                attribute_types=types)

        self.assertEqual(selected("Text","eq",""),["Empty"])
        self.assertEqual(selected("Text","exists",True),["Empty"])
        self.assertEqual(selected("Text","exists",False),
                         ["Exact","False","Missing","Near","Reference"])
        self.assertEqual(selected("Decimal","eq","0.1000000000000000000"),
                         ["Exact"])
        self.assertEqual(selected("Boolean","eq",False),["False"])
        self.assertEqual(selected("MemberReference","eq","Exact"),
                         ["Reference"])


if __name__ == "__main__":
    unittest.main()
