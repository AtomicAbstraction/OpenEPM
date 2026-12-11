import unittest

from epm_core.persistence_contract import ApplicationScope
from epm_core.postgres_member_attributes import load_member_attribute_snapshot


class _Rows:
    def __init__(self, rows):
        self.rows = rows

    def fetchall(self):
        return self.rows


class _Database:
    def __init__(self, columns, definitions):
        self.columns = columns
        self.definitions = definitions
        self.queries = []

    def execute(self, sql, parameters):
        self.queries.append((sql, parameters))
        if "epm.semantic_column" in sql:
            return _Rows(self.columns)
        if "epm.attribute_definition" in sql:
            return _Rows(self.definitions)
        raise AssertionError(sql)


class PostgresMemberAttributeSnapshotTests(unittest.TestCase):
    def setUp(self):
        self.scope = ApplicationScope("workspace", "application")

    def test_schema_can_interpret_new_rows_without_reloading_or_losing_alias_missingness(self):
        columns = [
            {'dimension_id': 'Account', 'slot': 1, 'display_name': 'Custom01',
             'properties': {'valueType': 'Text'}},
            {'dimension_id': 'Account', 'slot': 2, 'display_name': 'Legacy flag',
             'properties': {'valueType': 'Boolean'}},
        ]
        definitions = [
            {'dimension_id': 'Account', 'attribute_id': 'Custom01', 'value_type': 'Text',
             'state_token': 'a' * 64},
            {'dimension_id': 'Account', 'attribute_id': 'Qty', 'value_type': 'Decimal',
             'state_token': 'b' * 64},
        ]
        rows = [
            {'dimension_id': 'Account', 'member_id': 'A',
             'custom_values': {'Custom01': '', 'Custom02': False, 'Qty': '1.2300'}},
            {'dimension_id': 'Account', 'member_id': 'B', 'custom_values': None},
        ]
        db = _Database(columns, definitions)
        schema = load_member_attribute_snapshot(db, self.scope, ('Account',), ())
        interpreted = schema.with_member_rows(rows)
        complete = load_member_attribute_snapshot(_Database(columns, definitions),
                                                  self.scope, ('Account',), rows)
        self.assertEqual(interpreted, complete)
        self.assertEqual(len(db.queries), 2)
        self.assertEqual(schema.values, {'Account': {}})
        self.assertEqual(interpreted.values['Account']['B'],
                         {'Custom01': None, 'Legacy flag': None})
        self.assertEqual(interpreted.values['Account']['A']['Legacy flag'], False)
        self.assertEqual(rows[0]['custom_values'],
                         {'Custom01': '', 'Custom02': False, 'Qty': '1.2300'})

    def test_combines_legacy_aliases_and_native_typed_attributes(self):
        db = _Database(
            [{"dimension_id": "Account", "slot": 1,
              "display_name": "Legacy group",
              "properties": {"valueType": "Text"}}],
            [{"dimension_id": "Account", "attribute_id": "CalculationGroup",
              "value_type": "Text", "state_token": "a" * 64},
             {"dimension_id": "Entity", "attribute_id": "Region",
              "value_type": "Text", "state_token": "b" * 64}],
        )
        rows = [
            {"dimension_id": "Account", "member_id": "Revenue",
             "custom_values": {"Custom01": "P&L",
                               "CalculationGroup": "Revenue"}},
            {"dimension_id": "Entity", "member_id": "DE",
             "custom_values": {"Region": "Europe"}},
        ]

        snapshot = load_member_attribute_snapshot(
            db, self.scope, ("Account", "Entity"), rows)

        self.assertEqual(snapshot.values["Account"]["Revenue"], {
            "Custom01": "P&L", "Legacy group": "P&L",
            "CalculationGroup": "Revenue"})
        self.assertEqual(snapshot.values["Entity"]["DE"], {"Region": "Europe"})
        self.assertEqual(snapshot.types, {
            "Account": {"Custom01": "Text", "Legacy group": "Text",
                        "CalculationGroup": "Text"},
            "Entity": {"Region": "Text"},
        })
        self.assertEqual(
            snapshot.definitions["Account"]["CalculationGroup"], {
                "attributeId": "CalculationGroup", "valueType": "Text",
                "stateToken": "a" * 64, "origin": "AttributeDefinition"})
        self.assertEqual([parameters for _, parameters in db.queries],
                         [("workspace", "application", ["Account", "Entity"])] * 2)

    def test_rejects_native_identifier_colliding_with_legacy_alias(self):
        db = _Database(
            [{"dimension_id": "Account", "slot": 1,
              "display_name": "CalculationGroup",
              "properties": {"valueType": "Text"}}],
            [{"dimension_id": "Account", "attribute_id": "CalculationGroup",
              "value_type": "Text", "state_token": "a" * 64}],
        )
        with self.assertRaisesRegex(
                ValueError, "MEMBER_LIST_ATTRIBUTE_AMBIGUOUS"):
            load_member_attribute_snapshot(db, self.scope, ("Account",), [])

    def test_coalesces_backfilled_native_definition_with_same_legacy_slot(self):
        db = _Database(
            [{"dimension_id": "Account", "slot": 1,
              "display_name": "Account group",
              "properties": {"valueType": "Text"}}],
            [{"dimension_id": "Account", "attribute_id": "Custom01",
              "value_type": "Text", "state_token": "a" * 64}],
        )
        snapshot = load_member_attribute_snapshot(
            db, self.scope, ("Account",), [{
                "dimension_id": "Account", "member_id": "Revenue",
                "custom_values": {"Custom01": "P&L"}}])
        self.assertEqual(snapshot.values["Account"]["Revenue"], {
            "Custom01": "P&L", "Account group": "P&L"})
        self.assertEqual(snapshot.definitions["Account"]["Custom01"], {
            "attributeId": "Custom01", "valueType": "Text",
            "stateToken": "a" * 64, "origin": "AttributeDefinition"})

    def test_rejects_two_legacy_columns_with_the_same_display_alias(self):
        db = _Database(
            [{"dimension_id": "Account", "slot": 1,
              "display_name": "Group",
              "properties": {"valueType": "Text"}},
             {"dimension_id": "Account", "slot": 2,
              "display_name": "Group",
              "properties": {"valueType": "Boolean"}}],
            [],
        )
        with self.assertRaisesRegex(
                ValueError, "MEMBER_LIST_ATTRIBUTE_AMBIGUOUS"):
            load_member_attribute_snapshot(db, self.scope, ("Account",), [])

    def test_native_definitions_are_active_scoped_and_dimension_bounded(self):
        db = _Database(
            [{"dimension_id": "Other", "slot": 1,
              "display_name": "Ignored legacy",
              "properties": {"valueType": "Text"}}],
            [{"dimension_id": "Account", "attribute_id": "Behavior",
              "value_type": "Text", "state_token": "a" * 64},
             {"dimension_id": "Other", "attribute_id": "Ignored",
              "value_type": "Boolean", "state_token": "b" * 64}],
        )
        scope = ApplicationScope("workspace-two", "application-two")

        snapshot = load_member_attribute_snapshot(db, scope, ("Account",), [{
            "dimension_id": "Account", "member_id": "Revenue",
            "custom_values": {"Behavior": "Input"}}])

        self.assertEqual(snapshot.types, {"Account": {"Behavior": "Text"}})
        self.assertEqual(snapshot.values, {
            "Account": {"Revenue": {"Behavior": "Input"}}})
        self.assertEqual([parameters for _, parameters in db.queries],
                         [("workspace-two", "application-two", ["Account"])] * 2)
        self.assertTrue(all("dimension_id=ANY(%s::text[])" in sql for sql, _ in db.queries))
        native_query = next(sql for sql, _ in db.queries
                            if "epm.attribute_definition" in sql)
        self.assertIn("scope='Member' AND status='Active'", native_query)


if __name__ == "__main__":
    unittest.main()
