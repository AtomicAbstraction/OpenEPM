import datetime
import unittest
from contextlib import nullcontext
from unittest import mock
from jsonschema import Draft202012Validator

from epm_core.persistence_contract import ApplicationScope
from epm_core.postgres_access import AccessDecision, AccessDenied, VerifiedIdentity
from epm_core.postgres_operation_receipts import PostgresOperationReceipts, READ, RECEIPT_AUTHORIZATION_STALE
from epm_core.postgres_language_v2 import PostgresLanguageV2


class _Database:
    def __init__(self, result=None):
        self.result = result

    def transaction(self):
        return nullcontext()

    def execute(self, statement, parameters=None):
        if "SELECT operation_id" in statement:
            return self
        return self

    def fetchone(self):
        return {
            "operation_id": "receipt-1",
            "command_digest": "a" * 64,
            "actor_id": "actor-1",
            "committed_revision": 7,
            "committed_at": datetime.datetime(
                2026, 11, 6, 12, tzinfo=datetime.UTC),
            "result": self.result if self.result is not None else {
                "function": "facts.source.publish",
                "status": "Published",
                "setCount": 501,
                "rows": [{"secret": "not exposed"}],
                "lineage": {"secret": "not exposed"},
            },
        }


class OperationReceiptReadTests(unittest.TestCase):
    def setUp(self):
        self.scope = ApplicationScope("workspace", "application")
        self.identity = VerifiedIdentity("issuer", "subject")
        self.program = {
            "languageVersion": 2,
            "function": READ,
            "arguments": {"operationId": "receipt-1"},
        }

    @mock.patch("epm_core.postgres_operation_receipts.assert_nonowner_role")
    @mock.patch("epm_core.postgres_operation_receipts.connect_postgres")
    @mock.patch("epm_core.postgres_operation_receipts.configure_statement_timeout")
    @mock.patch("epm_core.postgres_operation_receipts.PostgresNumericFactStore._set_scope")
    @mock.patch("epm_core.postgres_operation_receipts.PostgresAccessChecker.check_in_transaction")
    def test_returns_safe_projection_after_current_authorization(
        self, check, _set_scope, _timeout, connect, _assert_role
    ):
        database = _Database()
        connect.return_value = nullcontext(database)
        receipts = PostgresOperationReceipts("dsn", identity=self.identity)
        result = receipts.read(self.scope, self.program)
        authorization = mock.call(database, self.identity, self.scope, "read", function=READ)
        self.assertEqual(check.call_args_list, [authorization, authorization])
        self.assertEqual(result["outcome"], {
            "function": "facts.source.publish",
            "status": "Published",
            "setCount": 501,
        })
        self.assertNotIn("rows", result["outcome"])
        self.assertNotIn("lineage", result["outcome"])
        check.side_effect = [AccessDecision("Editor", False, ("forecast",)),
                             AccessDecision("Reader", False)]
        with self.assertRaisesRegex(ValueError, f"^{RECEIPT_AUTHORIZATION_STALE}$"):
            receipts.read(self.scope, self.program)

    @mock.patch("epm_core.postgres_operation_receipts.assert_nonowner_role")
    @mock.patch("epm_core.postgres_operation_receipts.connect_postgres")
    @mock.patch("epm_core.postgres_operation_receipts.configure_statement_timeout")
    @mock.patch("epm_core.postgres_operation_receipts.PostgresNumericFactStore._set_scope")
    @mock.patch("epm_core.postgres_operation_receipts.PostgresAccessChecker.check_in_transaction")
    def test_projects_the_exact_target_only_for_a_workflow_return(
        self, _check, _set_scope, _timeout, connect, _assert_role
    ):
        function = "application.workflow.activity.return"
        target = "prepare/" + "x" * 292
        common = {"function": function, "status": "Active", "activityId": "review@division"}
        stored = {**common, "returnedToActivityId": target, "reason": "Private review notes"}
        contract = PostgresLanguageV2.catalog()["functions"][READ]["resultSchema"]
        for row, expected in (
            (stored, {**common, "returnedToActivityId": target}),
            ({**stored, "returnedToActivityId": "bad id"}, common),
            ({**stored, "function": "facts.source.publish"}, {**common, "function": "facts.source.publish"}),
        ):
            with self.subTest(function=row["function"], target=row["returnedToActivityId"]):
                connect.return_value = nullcontext(_Database(row))
                result = PostgresOperationReceipts("dsn", identity=self.identity).read(self.scope, self.program)
                self.assertEqual(result["outcome"], expected)
                Draft202012Validator(contract).validate({"languageVersion": 2, "function": READ, "result": result})

    @mock.patch("epm_core.postgres_operation_receipts.assert_nonowner_role")
    @mock.patch("epm_core.postgres_operation_receipts.connect_postgres")
    @mock.patch("epm_core.postgres_operation_receipts.configure_statement_timeout")
    @mock.patch("epm_core.postgres_operation_receipts.PostgresNumericFactStore._set_scope")
    @mock.patch("epm_core.postgres_operation_receipts.PostgresAccessChecker.check_in_transaction")
    def test_denial_stops_before_receipt_disclosure(
        self, check, _set_scope, _timeout, connect, _assert_role
    ):
        connect.return_value = nullcontext(_Database())
        check.side_effect = AccessDenied("APPLICATION_ACCESS_DENIED")
        with self.assertRaisesRegex(AccessDenied, "APPLICATION_ACCESS_DENIED"):
            PostgresOperationReceipts(
                "dsn", identity=self.identity).read(self.scope, self.program)

    def test_malformed_programs_and_ids_fail_before_database_access(self):
        service = object.__new__(PostgresOperationReceipts)
        service.dsn = "unused"
        service.identity = self.identity
        invalid = (
            {**self.program, "sql": "select * from epm.operation_receipt"},
            {**self.program, "arguments": {}},
            {**self.program, "arguments": {"operationId": ""}},
            {**self.program, "arguments": {"operationId": "x" * 201}},
            {**self.program, "arguments": {"operationId": "bad\x00id"}},
        )
        for program in invalid:
            with self.subTest(program=program), self.assertRaises(ValueError):
                service.read(self.scope, program)

    def test_catalog_and_language_dispatch_are_registered(self):
        contract = PostgresLanguageV2.catalog()["functions"][READ]
        self.assertEqual(contract["permission"], "read")
        self.assertEqual(contract["mode"], "read_only")
        language = object.__new__(PostgresLanguageV2)
        language.dsn = "unused"
        language.identity = self.identity
        expected = {"operationId": "receipt-1"}
        with mock.patch(
            "epm_core.postgres_language_v2.PostgresOperationReceipts"
        ) as receipts:
            receipts.return_value.read.return_value = expected
            result = language.execute_read(self.scope, self.program)
        self.assertEqual(result, {
            "languageVersion": 2, "function": READ, "result": expected})
        receipts.return_value.read.assert_called_once_with(
            self.scope, self.program)


if __name__ == "__main__":
    unittest.main()
