import unittest
from unittest import mock

from epm_core.persistence_contract import ApplicationScope
from epm_core.postgres_access import VerifiedIdentity
from epm_core.postgres_language_v2 import PostgresLanguageV2
from epm_core.postgres_member_lists import (
    PostgresMemberLists,SAVE,READ,LIST,ACTIVATE,DEACTIVATE,DELETE,EVALUATE,
    _consumer_page_arguments,_references,read_program_contract)


class PostgresMemberListTests(unittest.TestCase):
    def setUp(self):
        self.scope=ApplicationScope("workspace","application")
        self.identity=VerifiedIdentity("issuer","subject")
        self.language=PostgresLanguageV2("runtime",identity=self.identity,
                                        preview_secret=bytes(32))

    def test_catalog_exposes_all_registry_lifecycle_functions(self):
        functions=PostgresLanguageV2.catalog()["functions"]
        self.assertEqual(functions[SAVE]["permission"],"rule_design")
        self.assertEqual(functions[ACTIVATE]["permission"],"rule_publish")
        self.assertEqual(functions[DEACTIVATE]["permission"],"rule_publish")
        self.assertEqual(functions[DELETE]["permission"],"rule_publish")
        for function in (READ,LIST,EVALUATE):
            self.assertEqual(functions[function]["permission"],"read")

    def test_retirement_cursor_uses_the_consumer_owner_identifier(self):
        from jsonschema import Draft202012Validator

        contract = read_program_contract(READ)['programSchema']
        schema = Draft202012Validator(contract)
        token = 'a' * 64
        workflow = 'plan/@' + 'x' * 294
        for kind, identity, valid in (
                ('list', 'wrapper:leaves', True), ('rule', '_compiled', True),
                ('saved-view', 'margin-view', True), ('workflow', workflow, True),
                ('saved-view', workflow, False), ('list', '_compiled', False),
                ('workflow', workflow + 'x', False), ('workflow', 'plan\n', False),
                ('rule', 'rule/x', False)):
            with self.subTest(kind=kind, valid=valid):
                after = {'kind': kind, 'id': identity}
                page = {'after': after, 'expectedCollectionToken': token}
                raw = {'languageVersion': 2, 'function': READ,
                       'arguments': {'listId': 'wrapper', 'retirementConsumers': page}}
                self.assertEqual(schema.is_valid(raw), valid)
                if valid:
                    self.assertEqual(_consumer_page_arguments(page), (100, after, token))
                else:
                    with self.assertRaisesRegex(ValueError, '^MEMBER_LIST_RETIREMENT_CONSUMERS_CURSOR_INVALID$'):
                        _consumer_page_arguments(page)

    def test_language_routes_inert_named_selection_lifecycle_and_reads(self):
        evaluate={"languageVersion":2,"function":EVALUATE,"arguments":{}}
        with mock.patch("epm_core.postgres_language_v2.PostgresMemberLists") as service:
            for function in (SAVE,ACTIVATE,DEACTIVATE,DELETE):
                command={"languageVersion":2,"function":function,"arguments":{}}
                service.return_value.execute.return_value={"function":function}
                result=self.language.execute_metadata(self.scope,command,
                    idempotency_key="native-named-selection-command")
                self.assertEqual(result["result"]["function"],function)
                service.return_value.execute.assert_called_with(self.scope,command,
                    idempotency_key="native-named-selection-command")
            service.return_value.read.return_value={"memberIds":["A"]}
            result=self.language.execute_read(self.scope,evaluate)
            self.assertEqual(result["result"]["memberIds"],["A"])
        self.assertEqual(4,service.return_value.execute.call_count)
        service.return_value.read.assert_called_once_with(self.scope,evaluate)

    def test_reference_inventory_is_domain_neutral_and_complete(self):
        expression={"kind":"order","source":{"kind":"difference",
            "source":{"kind":"union","items":[
                {"kind":"explicit","memberIds":["A","B"]},
                {"kind":"descendants","hierarchyId":"primary",
                 "memberId":"Root","includeSelf":True}]},
            "subtract":{"kind":"attribute","attributeId":"Active",
                        "operator":"eq","value":False}},
            "by":"attribute","direction":"ascending",
            "attributeId":"Sort"}
        members,hierarchies,attributes=_references(expression)
        self.assertEqual(members,{"A","B","Root"})
        self.assertEqual(hierarchies,{"primary"})
        self.assertEqual(attributes,{"Active","Sort"})

    def test_prepare_uses_fixed_positive_budgets_and_verified_scope(self):
        db=object()
        with mock.patch("epm_core.postgres_member_lists.configure_lock_wait") as lock, \
             mock.patch("epm_core.postgres_member_lists.configure_statement_timeout") as timeout, \
             mock.patch("epm_core.postgres_member_lists.PostgresNumericFactStore._set_scope") as set_scope:
            PostgresMemberLists._scope(db,self.scope)
        lock.assert_called_once_with(db)
        timeout.assert_called_once_with(db,5000)
        set_scope.assert_called_once_with(db,self.scope)

    def test_validation_accepts_current_attribute_catalog_and_rejects_ambiguity(self):
        definition={"dimensionId":"Entity","expression":{
            "kind":"attribute","attributeId":"Behavior",
            "operator":"eq","value":"Input"}}
        db=mock.Mock()
        dimension=mock.Mock(); dimension.fetchone.return_value={"available":1}
        legacy=mock.Mock(); legacy.fetchone.return_value=None
        current=mock.Mock(); current.fetchone.return_value={"available":1}
        db.execute.side_effect=[dimension,legacy,current]
        PostgresMemberLists._validate_definition(db,self.scope,definition)

        db=mock.Mock()
        dimension=mock.Mock(); dimension.fetchone.return_value={"available":1}
        legacy=mock.Mock(); legacy.fetchone.return_value={"available":1}
        current=mock.Mock(); current.fetchone.return_value={"available":1}
        db.execute.side_effect=[dimension,legacy,current]
        with self.assertRaisesRegex(ValueError,"ATTRIBUTE_AMBIGUOUS"):
            PostgresMemberLists._validate_definition(db,self.scope,definition)


if __name__=="__main__":unittest.main()
