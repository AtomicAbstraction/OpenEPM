"""Live PostgreSQL assertions for authorized receipt inspection."""
import uuid

from epm_core.persistence_contract import ApplicationScope
from epm_core.postgres_access import AccessDenied, VerifiedIdentity
from epm_core.postgres_language_v2 import PostgresLanguageV2
from epm_core.postgres_operation_receipts import READ
from epm_core.postgres_security_language import PostgresSecurityLanguage


def qualify(t) -> None:
    operation_id = "receipt-" + uuid.uuid4().hex
    reader = VerifiedIdentity(t.test_identity.issuer, "reader", issued_at=1)
    owner = VerifiedIdentity(t.test_identity.issuer, "fixture-owner", issued_at=1)
    other_scope = ApplicationScope(
        t.scope.workspace_id, "other-" + uuid.uuid4().hex)
    from epm_core.postgres_workspace_lifecycle import PostgresWorkspaceLifecycle
    PostgresWorkspaceLifecycle(
        t.lifecycle_dsn, identity=owner,
    ).create(other_scope.workspace_id, {
        "languageVersion": 2,
        "function": "workspace.application.create",
        "arguments": {"applicationId": other_scope.application_id,
                      "name": "Other disposable application",
                      "kind": "multidimensional", "enabledCapabilities": []},
    }, idempotency_key="fixture-other-" + uuid.uuid4().hex)
    creator = PostgresLanguageV2(
        t.runtime_dsn, identity=t.test_identity, preview_secret=b"c" * 32)
    other_creator = PostgresLanguageV2(
        t.runtime_dsn, identity=owner,
        preview_secret=b"o" * 32)
    for language, scope, dimension_id, initial_revision in (
            (creator, t.scope, "receipt-visible-axis", 0),
            (other_creator, other_scope, "receipt-other-axis", 1)):
        language.execute_metadata(scope, {
            "languageVersion": 2,
            "function": "metadata.dimension.create",
            "arguments": {
                "dimensionId": dimension_id,
                "name": dimension_id,
                "modelRole": "Custom",
                "expectedMetadataRevision": initial_revision,
            },
        }, idempotency_key=operation_id)
    security = PostgresSecurityLanguage(t.security_dsn, identity=owner)

    def grant(role):
        security.execute(t.scope, {
            "languageVersion": 2,
            "function": "security.application.access.set",
            "arguments": {
                "subjectId": reader.subject_id,
                "action": "grant" if role else "revoke",
                "role": role,
            },
        }, idempotency_key="receipt-grant-" + uuid.uuid4().hex)

    grant("Reader")
    language = PostgresLanguageV2(
        t.runtime_dsn, identity=reader, preview_secret=b"r" * 32)
    program = lambda value: {
        "languageVersion": 2, "function": READ,
        "arguments": {"operationId": value}}
    result = language.execute_read(
        t.scope, program(operation_id))["result"]
    t.assertEqual(result["operationId"], operation_id)
    t.assertEqual(result["outcome"], {"changedCount": 1})
    t.assertNotIn("rows", result["outcome"])
    t.assertNotIn("lineage", result["outcome"])
    with t.assertRaises(AccessDenied):
        language.execute_read(other_scope, program(operation_id))
    decision_operation = "receipt-decision-" + uuid.uuid4().hex
    decision = creator.execute_application_decision(t.scope, {
        "languageVersion": 2,
        "function": "application.decision.create",
        "arguments": {
            "decisionId": "receipt-visibility",
            "title": "Source adoption decision",
            "text": "This decision is visible to application administrators.",
            "provenance": "UserDecision",
        },
    }, idempotency_key=decision_operation)
    t.assertEqual(decision["operationId"], decision_operation)

    def assert_no_outcome(reference):
        with t.assertRaisesRegex(ValueError, "^OPERATION_RECEIPT_NOT_FOUND$") as unavailable:
            language.execute_read(t.scope, program(reference))
        t.assertIs(type(unavailable.exception), ValueError)

    assert_no_outcome("missing-" + uuid.uuid4().hex)
    assert_no_outcome(decision_operation)
    grant("Editor")
    assert_no_outcome(decision_operation)

    grant("Administrator")
    protected = language.execute_read(t.scope, program(decision_operation))["result"]
    t.assertEqual(protected["operationId"], decision_operation)
    t.assertEqual(protected["outcome"], {
        "function": "application.decision.create", "status": "Active",
    })
    grant("Reader")
    assert_no_outcome(decision_operation)
    t.assertEqual(language.execute_read(t.scope, program(operation_id))["result"], result)

    grant(None)
    for reference in (operation_id, decision_operation):
        with t.assertRaisesRegex(AccessDenied, "^APPLICATION_GRANT_REQUIRED$"):
            language.execute_read(t.scope, program(reference))
