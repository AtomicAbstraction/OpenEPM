import unittest
from unittest import mock
import asyncio

from epm_core.operation_admission_contract import (
    authenticate_operation_admission,
    is_signed_operation_id,
    issue_operation_admission,
    validate_operation_admission,
)
from epm_core.persistence_contract import ApplicationScope
from epm_core.postgres_access import VerifiedIdentity
from epm_core.postgres_language_v2 import PostgresLanguageV2


class OperationAdmissionContractTests(unittest.TestCase):
    def test_rule_input_refusal_issues_no_admission_and_does_not_run(self):
        language = PostgresLanguageV2('unused', identity=VerifiedIdentity('issuer', 'subject'),
                                     preview_secret=b's' * 32)
        scope = ApplicationScope('workspace', 'application')
        program = {'languageVersion': 2, 'function': 'application.rule.run',
                   'arguments': {'ruleId': 'ratio', 'bindings': {'divisor': '0'},
                                 'expectedStateToken': 'a' * 64, 'expectedProgramDigest': 'b' * 64}}
        with mock.patch('epm_core.postgres_application_rule_workflow.PostgresApplicationRuleRun') as service, \
                mock.patch('epm_core.postgres_language_v2.issue_signed_operation_admission') as issue:
            service.return_value.prepare.side_effect = ValueError('EXPRESSION_DIVISOR_UNSUPPORTED_OR_ZERO')
            with self.assertRaisesRegex(ValueError, '^EXPRESSION_DIVISOR_UNSUPPORTED_OR_ZERO$'):
                language.issue_operation_admission(scope, program)
            service.return_value.prepare.assert_called_once_with(scope, 'ratio', bindings={'divisor': '0'},
                expected_state_token='a' * 64, expected_program_digest='b' * 64)
            service.return_value.run.assert_not_called()
            issue.assert_not_called()

    def test_valid_rule_preparation_issues_the_exact_intent_without_execution(self):
        language = PostgresLanguageV2('unused', identity=self.identity, preview_secret=self.secret)
        program = {'languageVersion': 2, 'function': 'application.rule.run',
                   'arguments': {'ruleId': 'ratio', 'bindings': {'divisor': '2'}}}
        with mock.patch('epm_core.postgres_application_rule_workflow.PostgresApplicationRuleRun') as service:
            admission = language.issue_operation_admission(self.scope, program, now=1000)
            service.return_value.prepare.assert_called_once_with(self.scope, 'ratio', bindings={'divisor': '2'},
                expected_state_token=None, expected_program_digest=None)
            service.return_value.run.assert_not_called()
        language._validate_signed_operation_id(self.scope, program, admission.operation_id, now=1001)
        changed = {**program, 'arguments': {'ruleId': 'ratio', 'bindings': {'divisor': '3'}}}
        with self.assertRaisesRegex(ValueError, '^OPERATION_ADMISSION_MISMATCH$'):
            language._validate_signed_operation_id(self.scope, changed, admission.operation_id, now=1001)

    def setUp(self):
        self.secret = b"s" * 32
        self.scope = ApplicationScope("workspace", "application")
        self.identity = VerifiedIdentity("issuer", "subject", ())
        self.arguments = dict(function="facts.numeric.batch",
                              intent_digest="a" * 64)

    def issue(self):
        return issue_operation_admission(self.secret, self.scope,
            self.identity, ttl_seconds=300, now=1_000,
            nonce="1" * 32, **self.arguments)

    def test_exact_admission_is_compact_and_valid_until_its_bound_expiry(self):
        admission = self.issue()
        self.assertLessEqual(len(admission.operation_id), 128)
        self.assertTrue(is_signed_operation_id(admission.operation_id))
        validated = validate_operation_admission(self.secret, self.scope,
            self.identity, operation_id=admission.operation_id,
            now=1_300, **self.arguments)
        self.assertEqual(admission, validated)

    def test_expired_identity_cannot_become_a_fresh_operation(self):
        admission = self.issue()
        with self.assertRaisesRegex(ValueError, "OPERATION_ADMISSION_EXPIRED"):
            validate_operation_admission(self.secret, self.scope,
                self.identity, operation_id=admission.operation_id,
                now=1_301, **self.arguments)

    def test_authenticated_lookup_does_not_extend_expired_admission(self):
        admission = self.issue()
        self.assertEqual(authenticate_operation_admission(self.secret, self.scope,
            self.identity, operation_id=admission.operation_id, **self.arguments), admission)
        with self.assertRaisesRegex(ValueError, 'OPERATION_ADMISSION_EXPIRED'):
            validate_operation_admission(self.secret, self.scope, self.identity,
                operation_id=admission.operation_id, now=1_301, **self.arguments)
        with self.assertRaisesRegex(ValueError, 'OPERATION_ADMISSION_MISMATCH'):
            authenticate_operation_admission(self.secret, self.scope, self.identity,
                operation_id=admission.operation_id,
                function=self.arguments['function'], intent_digest='f' * 64)

    def test_expired_core_submit_only_looks_up_original_and_never_previews(self):
        language = PostgresLanguageV2('unused', identity=self.identity, preview_secret=self.secret)
        program = {'languageVersion': 2, 'function': 'facts.numeric.batch',
                   'arguments': {'mutations': []}}
        admission = language.issue_operation_admission(self.scope, program, now=1000, ttl_seconds=1)
        with mock.patch.object(language, 'preview') as preview, \
                mock.patch.object(language, 'replay_batch', return_value={'jobId': 'original'}) as replay:
            self.assertEqual(language.submit(self.scope, program,
                idempotency_key=admission.operation_id, preview_token='original'), {'jobId': 'original'})
            preview.assert_not_called()
            replay.return_value = None
            with self.assertRaisesRegex(ValueError, 'OPERATION_ADMISSION_EXPIRED'):
                language.submit(self.scope, program,
                    idempotency_key=admission.operation_id, preview_token='original')
            preview.assert_not_called()

    def test_scope_actor_function_and_intent_are_all_authenticated(self):
        admission = self.issue()
        variants = [
            (ApplicationScope("workspace", "other"), self.identity,
             self.arguments),
            (self.scope, VerifiedIdentity("issuer", "other", ()),
             self.arguments),
            (self.scope, self.identity,
             {**self.arguments, "function": "facts.text.batch"}),
            (self.scope, self.identity,
             {**self.arguments, "intent_digest": "b" * 64}),
        ]
        for scope, identity, arguments in variants:
            with self.subTest(arguments=arguments), self.assertRaisesRegex(
                    ValueError, "OPERATION_ADMISSION_MISMATCH"):
                validate_operation_admission(self.secret, scope, identity,
                    operation_id=admission.operation_id, now=1_100,
                    **arguments)

    def test_arbitrary_legacy_key_is_not_a_signed_admission(self):
        self.assertFalse(is_signed_operation_id("legacy-operation"))
        with self.assertRaisesRegex(ValueError, "OPERATION_ADMISSION_INVALID"):
            validate_operation_admission(self.secret, self.scope,
                self.identity, operation_id="legacy-operation", now=1_100,
                **self.arguments)

    def test_language_issues_and_authenticates_exact_typed_intent(self):
        language = PostgresLanguageV2(
            "unused", identity=self.identity, preview_secret=self.secret)
        program = {"languageVersion": 2,
                   "function": "facts.numeric.batch",
                   "arguments": {"mutations": []}}
        with mock.patch(
                "epm_core.operation_admission_contract.secrets.token_hex",
                return_value="2" * 32):
            admission = language.issue_operation_admission(
                self.scope, program, ttl_seconds=300, now=1_000)
        language._validate_signed_operation_id(
            self.scope, program, admission.operation_id, now=1_100)
        changed = {**program, "arguments": {"mutations": [{"changed": True}]}}
        with self.assertRaisesRegex(ValueError,
                                    "OPERATION_ADMISSION_MISMATCH"):
            language._validate_signed_operation_id(
                self.scope, changed, admission.operation_id, now=1_100)

    def test_language_rejects_expired_signed_id_but_identifies_legacy_boundary(self):
        language = PostgresLanguageV2(
            "unused", identity=self.identity, preview_secret=self.secret)
        program = {"languageVersion": 2,
                   "function": "facts.numeric.batch",
                   "arguments": {"mutations": []}}
        admission = language.issue_operation_admission(
            self.scope, program, ttl_seconds=1, now=1_000)
        with self.assertRaisesRegex(ValueError,
                                    "OPERATION_ADMISSION_EXPIRED"):
            language._validate_signed_operation_id(
                self.scope, program, admission.operation_id, now=1_002)
        language._validate_signed_operation_id(
            self.scope, program, "legacy-compatible-id", now=9_999)

    def test_read_only_program_cannot_receive_an_effect_identity(self):
        language = PostgresLanguageV2(
            "unused", identity=self.identity, preview_secret=self.secret)
        program = {"languageVersion": 2,
                   "function": "application.state.read",
                   "arguments": {}}
        with self.assertRaisesRegex(
                ValueError, "OPERATION_ADMISSION_PROGRAM_INVALID"):
            language.issue_operation_admission(self.scope, program)

    def test_application_facade_authorizes_before_issuing(self):
        from epm_core.postgres_mcp_application import PostgresMCPApplication
        application = PostgresMCPApplication(
            "unused", self.scope, preview_secret=self.secret)
        program = {"languageVersion": 2,
                   "function": "facts.numeric.batch",
                   "arguments": {"mutations": []}}
        language = mock.Mock()
        language.issue_operation_admission.return_value = self.issue()
        application._authorized_language = mock.Mock(return_value=language)
        result = application.issue_operation_admission(
            "verified-assertion", program, ttl_seconds=300)
        application._authorized_language.assert_called_once_with(
            "verified-assertion", program)
        language.issue_operation_admission.assert_called_once_with(
            self.scope, program, ttl_seconds=300)
        self.assertEqual(result["operationId"], self.issue().operation_id)

    def test_application_facade_requires_admission_for_public_effects(self):
        from epm_core.postgres_mcp_application import PostgresMCPApplication
        application = PostgresMCPApplication(
            "unused", self.scope, preview_secret=self.secret)
        program = {"languageVersion": 2,
                   "function": "facts.numeric.batch",
                   "arguments": {"mutations": []}}
        language = mock.Mock()
        application._authorized_language = mock.Mock(return_value=language)
        with self.assertRaisesRegex(ValueError,
                                    "OPERATION_ADMISSION_REQUIRED"):
            application._authorized_effect_language(
                "verified-assertion", program, "legacy-client-key")
        language._validate_signed_operation_id.assert_not_called()

    def test_application_facade_does_not_require_admission_for_reads(self):
        from epm_core.postgres_mcp_application import PostgresMCPApplication
        application = PostgresMCPApplication(
            "unused", self.scope, preview_secret=self.secret)
        program = {"languageVersion": 2,
                   "function": "application.state.read",
                   "arguments": {}}
        language = mock.Mock()
        application._authorized_language = mock.Mock(return_value=language)
        self.assertIs(language, application._authorized_effect_language(
            "verified-assertion", program, None))
        language._validate_signed_operation_id.assert_not_called()

    def test_public_cube_write_scope_transition_requires_exact_admission(self):
        from epm_core.postgres_mcp_application import PostgresMCPApplication
        application = PostgresMCPApplication(
            "unused", self.scope, preview_secret=self.secret)
        program = {"languageVersion": 2,
                   "function": "cube.write.scope.lock",
                   "arguments": {"scopeMembers": {}, "scopeAll": True,
                                 "reason": "Close input"}}
        admission = PostgresLanguageV2(
            "unused", identity=self.identity,
            preview_secret=self.secret).issue_operation_admission(
                self.scope, program)
        language = mock.Mock()
        language.replay_planning_lock.return_value = None
        language.apply_planning_lock.return_value = {"status": "Locked"}
        application._authorized_effect_language = mock.Mock(
            return_value=language)
        result = application.apply_planning_lock(
            "verified-assertion", program, preview_token="sealed-preview",
            idempotency_key=admission.operation_id)
        application._authorized_effect_language.assert_called_once_with(
            "verified-assertion", program, admission.operation_id)
        language.replay_planning_lock.assert_called_once_with(
            self.scope, program, idempotency_key=admission.operation_id)
        language.apply_planning_lock.assert_called_once_with(
            self.scope, program, preview_token="sealed-preview",
            idempotency_key=admission.operation_id)
        self.assertEqual(result, {"status": "Locked"})

    def test_bound_and_routed_mcp_tools_expose_only_typed_admission_inputs(self):
        import platform_postgres_mcp_server as bound
        import platform_postgres_router_mcp_server as routed

        async def schemas(server):
            return {tool.name: tool.input_schema
                    for tool in await server.list_tools()}

        bound_schema = asyncio.run(schemas(bound.server))[
            "issue_v2_operation_admission"]
        routed_schema = asyncio.run(schemas(routed.server))[
            "issue_v2_operation_admission"]
        self.assertEqual(set(bound_schema["properties"]),
                         {"program", "ttl_seconds"})
        self.assertEqual(set(routed_schema["properties"]),
                         {"workspace_id", "application_id", "program",
                          "ttl_seconds"})
        self.assertEqual(set(routed_schema["required"]),
                         {"workspace_id", "application_id", "program"})

        bound_apply = asyncio.run(schemas(bound.server))[
            "apply_v2_cube_write_scope_transition"]
        routed_apply = asyncio.run(schemas(routed.server))[
            "apply_v2_cube_write_scope_transition"]
        self.assertEqual(set(bound_apply["required"]),
                         {"program", "preview_token", "idempotency_key"})
        self.assertEqual(set(routed_apply["required"]), {
            "workspace_id", "application_id", "program", "preview_token",
            "idempotency_key"})

        context = mock.Mock()
        application = mock.Mock()
        application.issue_operation_admission.return_value = {
            "operationId": "signed"}
        with mock.patch.object(bound, "application", return_value=application), \
                mock.patch.object(bound, "_assertion", return_value="verified"):
            self.assertEqual(bound.issue_v2_operation_admission(
                {"languageVersion": 2, "function": "facts.numeric.batch",
                 "arguments": {}}, context, ttl_seconds=60),
                {"operationId": "signed"})
        application.issue_operation_admission.assert_called_once()

        router = mock.Mock()
        router.issue_operation_admission.return_value = {
            "operationId": "routed-signed"}
        with mock.patch.object(routed, "router", return_value=router), \
                mock.patch.object(routed, "_assertion", return_value="verified"):
            self.assertEqual(routed.issue_v2_operation_admission(
                "w", "a", {"languageVersion": 2,
                             "function": "facts.numeric.batch",
                             "arguments": {}}, context, ttl_seconds=60),
                {"operationId": "routed-signed"})
        router.issue_operation_admission.assert_called_once_with(
            "verified", "w", "a",
            {"languageVersion": 2, "function": "facts.numeric.batch",
             "arguments": {}}, ttl_seconds=60)


if __name__ == "__main__":
    unittest.main()
