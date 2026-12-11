"""Real signed-MCP authorization journey for the public v29 rule surface.

This fixture is consumed by the existing packaged signed-Compose runner.  It
uses real signed assertions and router tools; it never patches an identity.
"""
from __future__ import annotations

import asyncio
import importlib.util
from pathlib import Path
import secrets


EXAMPLE = (Path(__file__).parents[1] / "examples" /
           "user_authored_consolidation_expression.py")
SPEC = importlib.util.spec_from_file_location(
    "user_authored_consolidation_expression_mcp", EXAMPLE)
example = importlib.util.module_from_spec(SPEC)
assert SPEC.loader is not None
SPEC.loader.exec_module(example)
MODEL_DIMENSIONS = (("Currency", "Currency"), ("Value", "Value"),
    ("Entity", "Entity"), ("Account", "Account"), ("View", "View"),
    ("ICP", "ICP"), ("Scenario", "Scenario"), ("Year", "Year"),
    ("Period", "Period"), ("RateFrom", "Custom"),
    ("RateTo", "Custom"), ("Point", "Custom"))
FACT_BASE_AXES = frozenset(dimension for dimension, role in MODEL_DIMENSIONS
                           if role != "Currency")


async def qualify(issuer, private, workspace, *, compose, client, call, token,
                  program, published, identity_tokens=None,
                  identity_subjects=None):
    if identity_tokens is None:
        operator_assertion = token(private, issuer, "epm-disposable-mcp",
                                   "operator")
        author_assertion = token(private, issuer, "epm-disposable-mcp",
                                 "v29-author")
        outsider_assertion = token(private, issuer, "epm-disposable-mcp",
                                   "v29-outsider")
        author_subject = "v29-author"
    else:
        assert identity_subjects is not None
        operator_assertion = identity_tokens["operator"]
        author_assertion = identity_tokens["planner"]
        outsider_assertion = identity_tokens["outsider"]
        author_subject = identity_subjects["planner"]
    app = "signed-v29-expression-" + secrets.token_hex(4)
    async with client(5192, operator_assertion) as lifecycle:
        await call(lifecycle, "execute_v2_workspace_program", {
            "program": program("workspace.application.create", {
                "applicationId": app, "name": "Signed v29 " + app,
                "kind": "blank",
                "enabledCapabilities": ["financial_consolidation"]}),
            "idempotency_key": "v29-create-" + app})
    scope = {"workspace_id": workspace, "application_id": app}

    members = tuple((dimension, member, member) for dimension, member in (
        ("Currency", "EUR"), ("Value", "EntityCurrency"),
        ("Entity", "E1"), ("View", "YTD"), ("ICP", "NoICP"),
        ("Scenario", "Plan"), ("Year", "FY26"), ("Period", "P12"),
        ("RateFrom", "FromEUR"), ("RateTo", "ToEUR"), ("Point", "Only"),
        ("Account", "Rate"), ("Account", "Revenue"),
        ("Account", "Cost"), ("Account", "Prior"),
        ("Account", "Margin"), ("Account", "Opening"),
        ("Account", "Creation"), ("Account", "Release"),
        ("Account", "Closing"))) + (
        ("RateFrom", "FromApplicationCurrency", "EUR"),
        ("RateTo", "ToApplicationCurrency", "EUR"))
    revision = 0
    async with client(5194, operator_assertion) as admin:
        for dimension, role in MODEL_DIMENSIONS:
            await call(admin, "execute_v2_metadata_program", {**scope,
                "program": program("metadata.dimension.create", {
                    "dimensionId": dimension, "name": dimension,
                    "modelRole": role, "expectedMetadataRevision": revision}),
                "idempotency_key": "v29-dimension-" + dimension})
            revision += 1
        for dimension, member, name in members:
            try:
                await call(admin, "execute_v2_metadata_program", {**scope,
                    "program": program("metadata.member.create", {
                        "dimensionId": dimension, "memberId": member,
                        "name": name, "expectedMetadataRevision": revision}),
                    "idempotency_key": "v29-member-" + dimension + "-" + member})
            except RuntimeError as error:
                raise RuntimeError(
                    f"v29 member creation failed for {dimension}/{member}: {error}") from error
            revision += 1
        for account, account_type in (("Rate", "CURRENCYRATE"),
                ("Revenue", "REVENUE"), ("Cost", "REVENUE"),
                ("Prior", "ASSET"), ("Margin", "ASSET"),
                ("Opening", "ASSET"), ("Creation", "ASSET"),
                ("Release", "ASSET"), ("Closing", "ASSET")):
            await call(admin, "execute_v2_metadata_program", {**scope,
                "program": program("financial.account.type.set", {
                    "accountMemberId": account, "accountType": account_type,
                    "expectedMetadataRevision": revision}),
                "idempotency_key": "v29-account-type-" + account})
            revision += 1
        for account in ("Rate", "Revenue", "Cost", "Prior", "Margin",
                        "Opening", "Creation", "Release", "Closing"):
            await call(admin, "execute_v2_metadata_program", {**scope,
                "program": program("metadata.member.numeric-kind.set", {
                    "dimensionId": "Account", "memberId": account,
                    "numericValueKind": "amount",
                    "expectedMetadataRevision": revision}),
                "idempotency_key": "v29-account-kind-" + account})
            revision += 1
        await call(admin, "execute_v2_metadata_program", {**scope,
            "program": program("financial.entity.currency.set", {
                "entityMemberId": "E1", "currencyMemberId": "EUR",
                "expectedMetadataRevision": revision}),
            "idempotency_key": "v29-entity-currency"})
        revision += 1
        state = (await call(admin, "read_v2_program", {**scope,
            "program": program("application.capabilities.read", {})}))["result"]
        await call(admin, "execute_v2_metadata_program", {**scope,
            "program": program("currency.settings.save", {
                "applicationCurrencyMemberId": "EUR",
                "balanceRateAccountMemberId": "Rate",
                "flowRateAccountMemberId": "Rate",
                "fromCurrencyDimensionId": "RateFrom",
                "toCurrencyDimensionId": "RateTo",
                "entityNoneMemberId": "E1",
                "entityCurrencyValueMemberId": "EntityCurrency",
                "ytdViewMemberId": "YTD", "icpNoneMemberId": "NoICP",
                "balanceMethod": "VAL", "flowMethod": "PVA",
                "expectedMetadataRevision": revision,
                "expectedPolicyRevision": state["policyRevision"]}),
            "idempotency_key": "v29-currency-settings"})
        await call(admin, "set_v2_application_access", {**scope,
            "program": program("security.application.access.set", {
                "subjectId": author_subject, "action": "grant",
                "role": "Editor"}),
            "idempotency_key": "v29-author-editor"})
        await call(admin, "set_v2_rule_access", {**scope,
            "program": program("security.rule.access.set", {
                "subjectId": author_subject, "action": "set",
                "permissions": {"design": True, "publish": False,
                                "run": False}}),
            "idempotency_key": "v29-author-design"})

        base = {"Value": "EntityCurrency", "Entity": "E1",
            "Account": "Revenue", "View": "YTD",
            "ICP": "NoICP", "Scenario": "Plan", "Year": "FY26",
            "Period": "P12", "RateFrom": "FromEUR", "RateTo": "ToEUR",
            "Point": "Only"}
        assert set(base) == FACT_BASE_AXES
        raw = program("facts.numeric.batch", {"mutations": [{
            "coordinate": {**base, "Account": account}, "op": "set",
            "value": {"type": "AmountLiteral", "decimal": amount},
            "expectedChangeId": ""} for account, amount in (
                ("Revenue", "100"), ("Cost", "60"), ("Prior", "10"))]})
        preview = await call(admin, "preview_v2_program", {**scope,
            "program": raw})
        seeded = await call(admin, "submit_v2_program", {**scope,
            "program": raw, "preview_token": preview["previewToken"],
            "idempotency_key": "v29-signed-seed"})
        await published(admin, scope, seeded["jobId"])
        state = (await call(admin, "read_v2_program", {**scope,
            "program": program("application.capabilities.read", {})}))["result"]

    mapping = {"revenue": "Revenue", "cost": "Cost", "prior": "Prior",
        "margin": "Margin", "opening": "Opening", "creation": "Creation",
        "release": "Release", "closing": "Closing"}
    saves = example.rule_version_programs(
        metadata_revision=state["metadataRevision"],
        policy_revision=state["policyRevision"], members=mapping,
        output_unit={"dimensionId": "Currency", "memberId": "EUR"})
    publications = example.rule_publication_programs(
        metadata_revision=state["metadataRevision"],
        policy_revision=state["policyRevision"])
    run = program("rules.expression.sequence.run", {
        "ruleIds": list(example.RULE_IDS), "bindings": {
            example.RULE_IDS[2]: {"ClosingInventoryRatio": "0.25"},
            example.RULE_IDS[3]: {"RealizedOpeningRatio": "0.4"}}})

    async with client(5194, outsider_assertion) as outsider:
        assert (await outsider.call_tool("preview_v2_program", {
            **scope, "program": run})).is_error
        assert (await outsider.call_tool("execute_v2_expression_rule_program", {
            **scope, "program": saves[0],
            "idempotency_key": "v29-outsider-save"})).is_error

    async with client(5194, author_assertion) as author:
        for index, save in enumerate(saves):
            await call(author, "execute_v2_expression_rule_program", {**scope,
                "program": save, "idempotency_key": "v29-save-" + str(index)})
        assert (await author.call_tool("execute_v2_expression_rule_program", {
            **scope, "program": publications[0],
            "idempotency_key": "v29-publish-denied"})).is_error
        assert (await author.call_tool("preview_v2_program", {
            **scope, "program": run})).is_error

    async with client(5194, operator_assertion) as admin:
        await call(admin, "set_v2_rule_access", {**scope,
            "program": program("security.rule.access.set", {
                "subjectId": author_subject, "action": "set",
                "permissions": {"design": True, "publish": True,
                                "run": False}}),
            "idempotency_key": "v29-author-publish"})
    async with client(5194, author_assertion) as author:
        for index, publication in enumerate(publications):
            await call(author, "execute_v2_expression_rule_program", {**scope,
                "program": publication,
                "idempotency_key": "v29-publish-" + str(index)})
        assert (await author.call_tool("preview_v2_program", {
            **scope, "program": run})).is_error

    async with client(5194, operator_assertion) as admin:
        admin_preview = await call(admin, "preview_v2_program", {**scope,
            "program": run})
    async with client(5194, author_assertion) as author:
        assert (await author.call_tool("submit_v2_program", {**scope,
            "program": run, "preview_token": admin_preview["previewToken"],
            "idempotency_key": "v29-submit-without-run"})).is_error
    async with client(5194, operator_assertion) as admin:
        await call(admin, "set_v2_rule_access", {**scope,
            "program": program("security.rule.access.set", {
                "subjectId": author_subject, "action": "set",
                "permissions": {"design": True, "publish": True,
                                "run": True}}),
            "idempotency_key": "v29-author-run"})
    compose("pause", "worker")
    try:
        async with client(5194, author_assertion) as author:
            preview = await call(author, "preview_v2_program", {**scope,
                "program": run})
            fenced = await call(author, "submit_v2_program", {**scope,
                "program": run, "preview_token": preview["previewToken"],
                "idempotency_key": "v29-fenced-sequence"})
        async with client(5194, operator_assertion) as admin:
            await call(admin, "set_v2_rule_access", {**scope,
                "program": program("security.rule.access.set", {
                    "subjectId": author_subject, "action": "set",
                    "permissions": {"design": True, "publish": True,
                                    "run": False}}),
                "idempotency_key": "v29-author-run-revoked"})
    finally:
        compose("unpause", "worker")
    async with client(5194, author_assertion) as author:
        for _ in range(100):
            fenced_state = (await call(author, "read_v2_program", {**scope,
                "program": program("rules.expression.sequence.read", {
                    "sequenceId": fenced["sequenceId"]})}))["result"]
            if fenced_state["status"] in ("failed", "published"):
                break
            await asyncio.sleep(.2)
        assert fenced_state["status"] == "failed", fenced_state

    async with client(5194, operator_assertion) as admin:
        await call(admin, "set_v2_rule_access", {**scope,
            "program": program("security.rule.access.set", {
                "subjectId": author_subject, "action": "set",
                "permissions": {"design": True, "publish": True,
                                "run": True}}),
            "idempotency_key": "v29-author-run-restored"})
    async with client(5194, author_assertion) as author:
        successful_preview = await call(author, "preview_v2_program", {**scope,
            "program": run})
        accepted = await call(author, "submit_v2_program", {**scope,
            "program": run,
            "preview_token": successful_preview["previewToken"],
            "idempotency_key": "v29-signed-sequence"})
        for _ in range(150):
            sequence = (await call(author, "read_v2_program", {**scope,
                "program": program("rules.expression.sequence.read", {
                    "sequenceId": accepted["sequenceId"]})}))["result"]
            if sequence["status"] in ("published", "failed"):
                break
            await asyncio.sleep(.2)
        assert sequence["status"] == "published", sequence
        closing = await call(author, "read_v2_program", {**scope,
            "program": program("facts.calculation.read", {
                "resultKey": example.RESULT_KEYS[-1]})})
        assert closing["result"]["rows"][0]["amount"] == "16.00000000"

    async with client(5194, operator_assertion) as admin:
        await call(admin, "set_v2_application_access", {**scope,
            "program": program("security.application.access.set", {
                "subjectId": author_subject, "action": "revoke",
                "role": None}), "idempotency_key": "v29-author-revoke"})
    async with client(5194, author_assertion) as author:
        assert (await author.call_tool("read_v2_program", {**scope,
            "program": program("facts.calculation.read", {
                "resultKey": example.RESULT_KEYS[-1]})})).is_error
        assert (await author.call_tool("preview_v2_program", {**scope,
            "program": run})).is_error
        assert (await author.call_tool("submit_v2_program", {**scope,
            "program": run,
            "preview_token": successful_preview["previewToken"],
            "idempotency_key": "v29-submit-after-app-revoke"})).is_error
        assert (await author.call_tool("execute_v2_expression_rule_program", {
            **scope, "program": publications[-1],
            "idempotency_key": "v29-publish-after-app-revoke"})).is_error

    return {"applicationId": app, "sequenceId": accepted["sequenceId"],
        "realSignedAssertions": True, "outsiderDenied": True,
        "externalProviderAssertions": identity_tokens is not None,
        "designPublishRunSeparated": True,
        "submitWithoutRunDenied": True,
        "revokedBeforeAdvancementFailed": True,
        "applicationRevocationDeniedReadPreviewSubmitPublish": True,
        "exactClosing": "16.00000000"}
