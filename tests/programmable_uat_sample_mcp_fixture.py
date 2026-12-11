"""Signed public-MCP qualification for the exact two final UAT samples."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
import json
from pathlib import Path

from scripts.programmable_uat_sample_contract import (
    build_substantial_application_rule, validate_sample_manifest)
from scripts.provision_programmable_uat_sample_contents import apply_sample
from scripts.programmable_source_authoring import application_rule_source, author_and_activate


ROOT = Path(__file__).resolve().parents[1]
MANIFEST = ROOT / "deploy/macos-pilot/programmable-sample-contents.json"


async def _qualify_schedule_and_workflow(router, invoke, workspace, application,
                                         recorded, issuer, program, *, subject="operator"):
    """Link the final sample rule to generic schedule and task primitives."""
    app_id = application["applicationId"]
    scope = {"workspace_id": workspace, "application_id": app_id}
    state = (await invoke("read_v2_program", {**scope,
        "program": program("application.state.read", {})}))["result"]
    full_definition, schedule_bindings = build_substantial_application_rule(
        application)
    scheduled_rule_id = app_id + ".scheduled-calculation"
    scheduled_definition = {"format": full_definition["format"],
        "name": application["name"] + " scheduled calculation",
        "parameters": full_definition["parameters"],
        "units": [full_definition["units"][-1]]}
    await author_and_activate(invoke, scope,
        program_id="source-rule-" + scheduled_rule_id,
        source=application_rule_source(scheduled_rule_id, scheduled_definition),
        declared_output={"kind":"ApplicationRule","definitionId":scheduled_rule_id},
        key_prefix="programmable-uat-v1-" + app_id + "-scheduled-rule")
    current = (await invoke("read_v2_program", {**scope,
        "program": program("application.rule.read", {
            "ruleId": scheduled_rule_id})}))["result"]
    state = (await invoke("read_v2_program", {**scope,
        "program": program("application.state.read", {})}))["result"]
    now = datetime.now(timezone.utc)
    schedule_id = app_id + ".daily"
    delegation_id = app_id + ".schedule-authority"
    delegation = (await invoke("execute_v2_execution_delegation", {**scope,
        "program": program("execution.delegation.create", {
            "delegationId": delegation_id,
            "issuer": issuer, "subjectId": subject,
            "operationScope": ["application.rule.run"],
            "validFrom": (now - timedelta(minutes=1)).isoformat(),
            "validUntil": (now + timedelta(days=2)).isoformat(),
            "scheduleId": schedule_id,
            "expectedMetadataRevision": state["metadataRevision"],
            "expectedPolicyRevision": state["policyRevision"],
            "expectedSchemaEpoch": state["schemaEpoch"]}),
        "idempotency_key": "programmable-uat-v1-" + app_id + "-delegation"}))["result"]
    first_due = (now + timedelta(days=1)).replace(
        second=0, microsecond=0).isoformat().replace("+00:00", "Z")
    schedule = {"format": "openepm-application-schedule-v1",
        "scheduleId": schedule_id,
        "target": {"kind": "ApplicationRule", "ruleId": scheduled_rule_id,
            "stateToken": current["stateToken"],
            "programDigest": current["programDigest"]},
        "bindings": schedule_bindings, "pov": [],
        "recurrence": {"kind": "FixedInterval", "intervalSeconds": 86400,
            "firstDueAt": first_due, "catchUpPolicy": "latest", "maxCatchUp": 1},
        "retryPolicy": {"maxAttempts": 3, "backoffSeconds": 60,
            "needsInspectionAfter": True},
        "cancellationPolicy": "PreserveCommittedStopFuture",
        "delegation": {"delegationId": delegation_id,
            "stateToken": delegation["stateToken"]}}
    saved = (await invoke("execute_v2_application_schedule", {**scope,
        "program": program("schedule.save", {"definition": schedule,
            "expectedMetadataRevision": state["metadataRevision"],
            "expectedPolicyRevision": delegation["policyRevision"],
            "expectedSchemaEpoch": state["schemaEpoch"]}),
        "idempotency_key": "programmable-uat-v1-" + app_id + "-schedule-save"}))["result"]
    published = (await invoke("execute_v2_application_schedule", {**scope,
        "program": program("schedule.activate", {
            "scheduleId": schedule_id,
            "expectedStateToken": saved["stateToken"],
            "expectedMetadataRevision": state["metadataRevision"],
            "expectedPolicyRevision": saved["policyRevision"],
            "expectedSchemaEpoch": state["schemaEpoch"]}),
        "idempotency_key": "programmable-uat-v1-" + app_id + "-schedule-publish"}))["result"]

    source = application["facts"]["numeric"][0]["coordinate"]
    assignment_id = app_id + ".owners"
    assignment = {"format": "openepm-application-assignment-set-v1",
        "workspaceId": workspace, "applicationId": app_id,
        "assignmentSetId": assignment_id,
        "name": application["name"] + " owners",
        "effectiveFrom": (now - timedelta(minutes=1)).isoformat(),
        "effectiveTo": None,
        "assignments": [{"assignmentId": "owner", "name": "Owner",
            "subjects": [subject], "groups": [],
            "memberSelectors": {key: [value] for key, value in source.items()},
            "reviewerChain": [{"kind": "Subject", "id": subject}],
            "dueAt": (now + timedelta(days=1)).isoformat(),
            "controls": {"reassignable": False, "maxReassignments": 0,
                "delegationAllowed": False, "maxDelegationDepth": 0,
                "delegationExpiresAt": None}}]}
    assignment_saved = (await invoke("execute_v2_application_assignment", {**scope,
        "program": program("application.assignment.save", {
            "definition": assignment,
            "expectedMetadataRevision": state["metadataRevision"],
            "expectedPolicyRevision": published["policyRevision"],
            "expectedSchemaEpoch": state["schemaEpoch"]}),
        "idempotency_key": "programmable-uat-v1-" + app_id + "-assignment-save"}))["result"]
    assignment_published = (await invoke("execute_v2_application_assignment", {**scope,
        "program": program("application.assignment.activate", {
            "assignmentSetId": assignment_id,
            "expectedStateToken": assignment_saved["stateToken"],
            "expectedMetadataRevision": state["metadataRevision"],
            "expectedPolicyRevision": assignment_saved["policyRevision"],
            "expectedSchemaEpoch": state["schemaEpoch"]}),
        "idempotency_key": "programmable-uat-v1-" + app_id + "-assignment-publish"}))["result"]
    flow_id = app_id + ".rule-review"
    selection = {"format": "openepm-cube-selection-v1",
        "metadataRevision": state["metadataRevision"],
        "dimensions": [{"dimensionId": key,
            "include": {"kind": "member", "memberId": value}, "exclude": None}
            for key, value in sorted(source.items())]}
    flow = {"format": "openepm-application-task-flow-v2",
        "workspaceId": workspace, "applicationId": app_id,
        "flowId": flow_id,
        "name": application["name"] + " rule review", "selection": selection,
        "activities": [{"activityId": "confirm-rule", "name": "Confirm rule",
            "kind": "Action", "dependsOn": [], "returnTo": None,
            "assignmentRef": {"assignmentSetId": assignment_id,
                "stateToken": assignment_published["stateToken"],
                "digest": assignment_saved["definitionDigest"],
                "assignmentId": "owner"},
            "destination": {"kind": "Function", "function": "application.rule.run",
                "argumentsDigest": recorded["ruleArgumentsDigest"]},
            "evidenceContract": {"kind": "OperationReceipt",
                "allowedFunctions": ["application.rule.run"],
                "requireCurrent": False}}]}
    flow_saved = (await invoke("execute_v2_application_workflow", {**scope,
        "program": program("application.workflow.save", {"definition": flow,
            "expectedMetadataRevision": state["metadataRevision"],
            "expectedPolicyRevision": assignment_published["policyRevision"],
            "expectedSchemaEpoch": state["schemaEpoch"]}),
        "idempotency_key": "programmable-uat-v1-" + app_id + "-workflow-save"}))["result"]
    flow_published = (await invoke("execute_v2_application_workflow", {**scope,
        "program": program("application.workflow.activate", {"flowId": flow_id,
            "expectedStateToken": flow_saved["stateToken"],
            "expectedMetadataRevision": state["metadataRevision"],
            "expectedPolicyRevision": flow_saved["policyRevision"],
            "expectedSchemaEpoch": state["schemaEpoch"]}),
        "idempotency_key": "programmable-uat-v1-" + app_id + "-workflow-publish"}))["result"]
    occurrence = (await invoke("execute_v2_application_workflow_occurrence", {**scope,
        "program": program("application.workflow.occurrence.start", {
            "flowId": flow_id,
            "expectedStateToken": flow_published["stateToken"],
            "expectedMetadataRevision": state["metadataRevision"],
            "expectedPolicyRevision": flow_published["policyRevision"],
            "expectedSchemaEpoch": state["schemaEpoch"]}),
        "idempotency_key": "programmable-uat-v1-" + app_id + "-workflow-start"}))["result"]
    occurrence_current = (await invoke("execute_v2_application_workflow_occurrence", {**scope,
        "program": program("application.workflow.occurrence.read", {
            "occurrenceId": occurrence["occurrenceId"]})}))["result"]
    confirm_rule = next(item for item in occurrence_current["activities"]
                        if item["activityId"] == "confirm-rule")
    completed = (await invoke("execute_v2_application_workflow_occurrence", {**scope,
        "program": program("application.workflow.activity.complete", {
            "occurrenceId": occurrence["occurrenceId"],
            "activityId": "confirm-rule",
            "expectedActivityStateToken": confirm_rule["activityStateToken"],
            "evidence": {"kind": "OperationReceipt",
                "operationId": recorded["workflowId"]}}),
        "idempotency_key": "programmable-uat-v1-" + app_id + "-workflow-complete"}))["result"]
    tasks = await invoke("list_v2_tasks", {**scope, "after_sequence": 0, "limit": 100})
    task = next(item for item in tasks["tasks"]
                if item.get("sourceId") == occurrence["occurrenceId"])
    if completed["status"] != "Completed" or task["status"] != "Succeeded":
        raise RuntimeError("PROGRAMMABLE_SAMPLE_WORKFLOW_TASK_INVALID")
    return {"applicationId": app_id, "scheduleId": schedule_id,
        "flowId": flow_id, "occurrenceId": occurrence["occurrenceId"],
        "taskId": task["taskId"], "policyRevision": flow_published["policyRevision"]}


async def qualify_with_operator(issuer, workspace, operator, *, client, call,
                                program, ports=None, refresh_operator=None,
                                operator_subject="operator"):
    ports = ports or {"workspace": 5292, "router": 5294}
    if not isinstance(operator_subject,str) or not operator_subject:
        raise RuntimeError("PROGRAMMABLE_SAMPLE_OPERATOR_SUBJECT_INVALID")
    manifest = validate_sample_manifest(json.loads(MANIFEST.read_text()))
    async with client(ports["workspace"], operator) as lifecycle:
        for application in manifest["applications"]:
            created = await call(lifecycle, "execute_v2_workspace_program", {
                "program": program("workspace.application.create", {
                    "applicationId": application["applicationId"],
                    "name": application["name"], "kind": "multidimensional"}),
                "idempotency_key": "programmable-uat-v1-create-" +
                    application["applicationId"]})
            if (created.get("applicationId") != application["applicationId"]
                    or created.get("enabledCapabilities") != []):
                raise RuntimeError("PROGRAMMABLE_SAMPLE_CREATE_INVALID")
    def admitted_invoke(router):
        admissions = {}
        async def invoke(tool, arguments):
            submitted = arguments
            caller_key = arguments.get("idempotency_key")
            if (tool != "issue_v2_operation_admission"
                    and isinstance(caller_key, str)
                    and isinstance(arguments.get("workspace_id"), str)
                    and isinstance(arguments.get("application_id"), str)
                    and isinstance(arguments.get("program"), dict)):
                intent = json.dumps({key: value for key, value in arguments.items()
                    if key != "idempotency_key"}, sort_keys=True,
                    separators=(",", ":"))
                existing = admissions.get(caller_key)
                if existing is None:
                    admission = await call(router,
                        "issue_v2_operation_admission", {
                            "workspace_id": arguments["workspace_id"],
                            "application_id": arguments["application_id"],
                            "program": arguments["program"]})
                    existing = admissions[caller_key] = (
                        intent, admission["operationId"])
                if existing[0] != intent:
                    raise RuntimeError(
                        "PROGRAMMABLE_SAMPLE_IDEMPOTENCY_INTENT_CHANGED")
                submitted = {**arguments, "idempotency_key": existing[1]}
            return await call(router, tool, submitted)
        return invoke
    async with client(ports["router"], operator, timeout=180) as router:
        invoke=admitted_invoke(router)
        applications = [await apply_sample(application, workspace, invoke)
                        for application in manifest["applications"]]
    if refresh_operator is not None:
        operator=refresh_operator()
        if not isinstance(operator,str) or not operator:
            raise RuntimeError("PROGRAMMABLE_SAMPLE_REFRESH_TOKEN_INVALID")
    async with client(ports["router"], operator, timeout=180) as router:
        invoke=admitted_invoke(router)
        governance = await _qualify_schedule_and_workflow(
            router, invoke, workspace, manifest["applications"][0],
            applications[0], issuer, program, subject=operator_subject)
    return {"workspaceId": workspace, "applications": applications,
        "applicationCount": 2, "publicMcpOnly": True,
        "databaseAccess": False, "domainCapabilities": [],
        "governance": governance}


async def qualify(issuer, private, workspace, *, client, call, token, program,
                  ports=None):
    operator = token(private, issuer, "epm-disposable-mcp", "operator")
    return await qualify_with_operator(issuer, workspace, operator,
        client=client, call=call, program=program, ports=ports)


async def readback(issuer, private, workspace, result, *, client, call, token,
                   program, ports=None):
    ports = ports or {"router": 5294}
    operator = token(private, issuer, "epm-disposable-mcp", "operator")
    manifest = validate_sample_manifest(json.loads(MANIFEST.read_text()))
    expected = {item["applicationId"]: item for item in manifest["applications"]}
    async with client(ports["router"], operator, timeout=180) as router:
        for recorded in result["applications"]:
            application_id = recorded["applicationId"]
            application = expected[application_id]
            scope = {"workspace_id": workspace,
                     "application_id": application_id}
            expected_policy = (result["governance"]["policyRevision"]
                               if application_id == result["governance"]["applicationId"]
                               else recorded["policyRevision"])
            state = await call(router, "read_v2_program", {**scope,
                "program": program("application.state.read", {})})
            if ((state["result"]["metadataRevision"],
                 state["result"]["policyRevision"],
                 state["result"]["status"]) != (recorded["metadataRevision"], expected_policy, "Active")):
                raise RuntimeError("PROGRAMMABLE_SAMPLE_STATE_NOT_RECOVERED")
            workflow = await call(router, "read_v2_program", {**scope,
                "program": program("application.rule.run.read", {
                    "workflowId": recorded["workflowId"]})})
            if workflow["result"]["status"] != "published":
                raise RuntimeError("PROGRAMMABLE_SAMPLE_RULE_NOT_RECOVERED")
            grid = application["grid"]
            saved = await call(router, "read_v2_program", {**scope,
                "program": program("grid.definition.read", {
                    "gridId": grid["gridId"]})})
            if saved["result"]["gridId"] != grid["gridId"]:
                raise RuntimeError("PROGRAMMABLE_SAMPLE_GRID_NOT_RECOVERED")
            dynamic = next(item for item in application["calculatedMembers"]
                           if item["evaluation"] == "dynamic")
            current = (await call(router, "read_v2_program", {**scope,
                "program": program("calculated.member.read", {
                    "definitionId": dynamic["definitionId"]})}))["result"]
            evaluated = await call(router, "read_v2_program", {**scope,
                "program": program("calculated.member.evaluate", {
                    "definitionId": dynamic["definitionId"],
                    "expectedStateToken": current["stateToken"],
                    "expectedProgramDigest": current["programDigest"]})})
            if not evaluated["result"]["dynamic"]:
                raise RuntimeError("PROGRAMMABLE_SAMPLE_DYNAMIC_NOT_RECOVERED")
            materialized = next(item for item in application["calculatedMembers"]
                                if item["evaluation"] == "materialized")
            scan = await call(router, "read_v2_program", {**scope,
                "program": program("facts.calculation.scan", {
                    "resultKey": materialized["resultKey"]})})
            if not scan["result"]["rows"]:
                raise RuntimeError("PROGRAMMABLE_SAMPLE_MATERIALIZED_NOT_RECOVERED")
        governance = result["governance"]
        scope = {"workspace_id": workspace,
                 "application_id": governance["applicationId"]}
        schedule = await call(router, "execute_v2_application_schedule", {**scope,
            "program": program("schedule.read", {
                "scheduleId": governance["scheduleId"]})})
        occurrence = await call(router,
            "execute_v2_application_workflow_occurrence", {**scope,
            "program": program("application.workflow.occurrence.read", {
                "occurrenceId": governance["occurrenceId"]})})
        task = await call(router, "read_v2_task", {**scope,
            "task_id": governance["taskId"], "after_event": 0,
            "event_limit": 100})
        if (schedule["result"]["schedule"]["status"] != "Active"
                or occurrence["result"]["status"] != "Completed"
                or task["status"] != "Succeeded"):
            raise RuntimeError("PROGRAMMABLE_SAMPLE_GOVERNANCE_NOT_RECOVERED")
    return {"applicationCount": 2, "stateRecovered": True,
        "rulesRecovered": True, "gridsRecovered": True,
        "calculatedMembersRecovered": True,
        "scheduleWorkflowTaskRecovered": True}
