"""Pure public-SDK contracts; no server availability claim."""

import json
from pathlib import Path
import unittest

from openepm import (Amount, Application, BuildContext, CubeExpression, EpmClient,
                     MemberListExpression, MemberSet, Program, Ratio)


class FakeTransport:
    def __init__(self): self.calls = []
    def call(self, tool, arguments):
        self.calls.append((tool, arguments))
        return {"jobId": "job-1"} if tool == "submit_v2_program" else {"ok": True}


class OpenEpmSdkTests(unittest.TestCase):
    def test_discovery_retains_explicit_scope_and_detaches_bounded_query(self):
        transport = FakeTransport()
        client = EpmClient(transport)
        application = Application('workspace', 'model')
        query = {'view': 'functions', 'limit': 10, 'function': 'application.state.read'}
        client.discover(application, discovery=query)
        query['limit'] = 100
        tool, arguments = transport.calls[-1]
        self.assertEqual(tool, 'list_v2_functions')
        self.assertEqual(arguments, {'workspace_id': 'workspace', 'application_id': 'model',
            'discovery': {'view': 'functions', 'limit': 10, 'function': 'application.state.read'}})
        client.discover(application)
        self.assertNotIn('discovery', transport.calls[-1][1])

    def test_native_top_and_member_reads_share_the_scoped_transport(self):
        transport = FakeTransport()
        client = EpmClient(transport)
        application = Application("workspace", "model")
        client.selection_top(application, dimension_id="Account")
        client.select_members(application, dimension_id="Account", placements=True,
            expression=MemberListExpression.navigation("children", hierarchy_id="Reporting",
                member_id="BalanceSheet", path_relationship_ids=("account-balance",)))
        top, children = [args["program"] for _, args in transport.calls]
        self.assertEqual(top["function"], "metadata.member.select")
        self.assertEqual(top["arguments"]["expression"]["operation"], "top")
        self.assertEqual(top["arguments"]["expression"]["scope"], "dimension")
        self.assertEqual(children["function"], top["function"])
        self.assertEqual(children["arguments"]["resultMode"], "placements")
        self.assertEqual(children["arguments"]["expression"]["anchor"]["pathRelationshipIds"],
                         ["account-balance"])

    def test_exact_types_accept_strings_only_and_preserve_zero(self):
        self.assertEqual(Amount("0.00000000").to_wire(), "0.00000000")
        self.assertEqual(Amount("12.5").to_wire(), "12.5")
        self.assertEqual(Ratio("0.125000000000").to_wire(), "0.125000000000")
        for invalid in (1, 1.0, True, None, "NaN", "Infinity", " 1", "1.000000000"):
            with self.subTest(value=invalid):
                with self.assertRaises(ValueError): Amount(invalid)
        with self.assertRaises(ValueError): Ratio("1.0000000000001")

    def test_member_sets_are_stable_and_hierarchy_is_explicit(self):
        members = MemberSet.members("Product", "B", "A")
        self.assertEqual(members.to_wire()["memberIds"], ["A", "B"])
        descendants = MemberSet.descendants("Product", "AllProducts",
            include_self=True)
        self.assertNotIn("hierarchyStateToken", descendants.to_wire())
        with self.assertRaises(ValueError): MemberSet.members("Product", "A", "A")

    def test_symbolic_expression_cannot_drive_python_branching(self):
        source = CubeExpression.source_amount()
        expression = (source * Ratio("0.25")) + Amount("2")
        self.assertEqual(expression.to_wire(), {"op": "Add", "left": {
            "op": "Multiply", "left": {"op": "SourceAmount"}, "right": {
                "op": "RatioLiteral", "decimal": "0.25"}}, "right": {
                    "op": "AmountLiteral", "decimal": "2"}})
        conditional = source.compare("gte", Amount("0")).if_else(
            expression, Amount("0"))
        self.assertEqual(conditional.to_wire()["test"]["operator"], "ge")
        with self.assertRaises(TypeError): bool(expression)
        with self.assertRaises(TypeError): source + 0.25

    def test_temporal_window_is_explicit_calendar_bound_source_composition(self):
        expression = CubeExpression.source_amount().temporal_window(
            operator="predecessor_delta", period_dimension_id="Period",
            reset_group_dimension_id="Year", calendar_version=17,
            boundary_policy="use_opening_value", missing_policy="error",
            opening_amount="0")
        self.assertEqual(expression.to_wire(), {
            "op": "TemporalWindow", "source": {"op": "SourceAmount"},
            "resetGroupDimensionId": "Year", "openingAmount": "0",
            "definition": {
                "format": "openepm-temporal-expression-v1",
                "operator": "predecessor_delta",
                "periodDimensionId": "Period",
                "calendarId": "application-calendar",
                "calendarVersion": 17, "orderPolicy": "calendar",
                "resetPolicy": "calendar_group",
                "boundaryPolicy": "use_opening_value",
                "missingPolicy": "error", "sourceUnit": "amount",
                "resultUnit": "amount"}})
        with self.assertRaisesRegex(ValueError, "requires source_amount"):
            (CubeExpression.source_amount() * Ratio("2")).temporal_window(
                operator="prefix_sum", period_dimension_id="Period",
                reset_group_dimension_id="Year", calendar_version=17,
                boundary_policy="not_applicable",
                missing_policy="exclude_absent")

    def test_expression_program_helper_emits_public_v2_operation(self):
        expression = CubeExpression.source_amount() * Ratio("0.25")
        program = Program.expression_calculation(
            {"Account": "Revenue", "Entity": "DE"}, expression,
            "sdk.expression.result", name="calculate")
        operation = program.to_wire()["units"][0]["operations"][0]
        self.assertEqual(operation["function"], "facts.expression.calculate")
        self.assertEqual(operation["arguments"]["expression"], expression.to_wire())
        self.assertEqual(operation["arguments"]["sourceMembers"], {
            "Account": "Revenue", "Entity": "DE"})
        with self.assertRaises(TypeError): Program.expression_calculation(
            {}, Amount("1"), "sdk.expression.result")
        with self.assertRaises(ValueError): Program.expression_calculation(
            {}, expression, "short")

    def test_program_is_canonical_immutable_v2_and_declares_units(self):
        a = Program.one("facts.numeric.batch", {"b": 2, "a": "1"}, name="load")
        b = Program.one("facts.numeric.batch", {"a": "1", "b": 2}, name="load")
        self.assertEqual(a.digest, b.digest)
        program = a.then("facts.expression.calculate", {"resultKey": "r"}, name="calc")
        self.assertEqual(len(program.units), 2)
        self.assertEqual(program.to_wire()["units"][0]["operations"][0]["languageVersion"], 2)
        wire = program.to_wire(); wire["units"][0]["operations"][0]["arguments"]["a"] = "changed"
        self.assertEqual(program.to_wire()["units"][0]["operations"][0]["arguments"]["a"], "1")
        with self.assertRaises(ValueError): Program.one("facts.numeric.batch", {"amount": 1.1})
        json.loads(program.canonical_bytes())

    def test_atomic_append_and_build_context(self):
        program = Program.one("facts.numeric.batch", {}, name="combined").then(
            "facts.expression.calculate", {}, atomic=True)
        self.assertEqual(len(program.units), 1)
        self.assertEqual(len(program.units[0].operations), 2)
        context = BuildContext(Application("workspace-1", "application-1"), 1, 2, 3,
                               {"members": ["A"]})
        self.assertEqual(context.references["members"], ("A",))
        with self.assertRaises(TypeError): context.references["other"] = "B"
        with self.assertRaises(ValueError): BuildContext(context.application, -1, 2, 3)

    def test_client_uses_transport_and_never_executes_plan(self):
        transport = FakeTransport(); client = EpmClient(transport)
        app = Application("workspace-1", "application-1")
        plan = Program.one("facts.numeric.batch", {})
        preview = client.preview(app, plan)
        self.assertTrue(preview["ok"])
        handle = client.submit(app, plan, request_key="request-1", preview_token="signed")
        self.assertEqual(handle.job_id, "job-1")
        client.status(handle); client.cancel(handle)
        self.assertEqual([call[0] for call in transport.calls], [
            "preview_v2_program", "submit_v2_program", "read_v2_job", "cancel_v2_job"])
        self.assertEqual(transport.calls[1][1]["program"],
                         plan.to_wire()["units"][0]["operations"][0])
        self.assertEqual(transport.calls[1][1]["workspace_id"], "workspace-1")
        composite = plan.then("facts.numeric.batch", {})
        with self.assertRaisesRegex(ValueError, "python.program.build"):
            client.preview(app, composite)

    def test_read_original_job_without_an_acknowledgement(self):
        transport = FakeTransport()
        client = EpmClient(transport)
        app = Application('workspace', 'model')
        self.assertEqual(client.status_by_operation(app, operation_id='request-1'), {'ok': True})
        self.assertEqual(transport.calls, [('read_v2_job', {
            'workspace_id': 'workspace', 'application_id': 'model', 'operation_id': 'request-1'})])
        for invalid in ('x', 'not:a:key', 'request-1\n', 'x' * 129, None):
            with self.subTest(key=invalid), self.assertRaisesRegex(ValueError, 'operation_id'):
                client.status_by_operation(app, operation_id=invalid)
        self.assertEqual(len(transport.calls), 1)

    def test_forecast_adapters_are_absent_from_the_public_sdk(self):
        for retired in ("execute_forecast_definition",
                        "execute_forecast_schedule",
                        "execute_forecast_occurrence"):
            self.assertFalse(hasattr(EpmClient,retired),retired)
        source=(Path(__file__).resolve().parents[1]/"openepm"/"client.py").read_text()
        for retired in ("execute_v2_forecast_definition",
                        "execute_v2_forecast_schedule",
                        "execute_v2_forecast_occurrence_control"):
            self.assertNotIn(retired,source)

    def test_retired_inventory_schedule_has_no_public_sdk_adapter(self):
        self.assertFalse(hasattr(EpmClient,
            "execute_inventory_unrealized_schedule"))
        source=(Path(__file__).resolve().parents[1]/"openepm"/"client.py").read_text()
        self.assertNotIn("execute_v2_inventory_unrealized_schedule",source)

    def test_generic_application_schedule_sdk_parity_and_key_rules(self):
        transport=FakeTransport();client=EpmClient(transport)
        app=Application("workspace-1","application-1")
        for suffix in ("save","activate","deactivate"):
            function=f"schedule.{suffix}"
            client.execute_application_schedule(app,Program.one(function,{}),
                request_key="generic-schedule-001")
            tool,payload=transport.calls[-1]
            self.assertEqual("execute_v2_application_schedule",tool)
            self.assertEqual(function,payload["program"]["function"])
            self.assertEqual("generic-schedule-001",payload["idempotency_key"])
        for suffix in ("read","list"):
            function=f"schedule.{suffix}"
            client.execute_application_schedule(app,Program.one(function,{}))
            tool,payload=transport.calls[-1]
            self.assertEqual("execute_v2_application_schedule",tool)
            self.assertNotIn("idempotency_key",payload)
        with self.assertRaisesRegex(ValueError,"REQUEST_KEY_REQUIRED"):
            client.execute_application_schedule(app,Program.one(
                "schedule.save",{}))
        with self.assertRaisesRegex(ValueError,"READ_REQUEST_KEY_FORBIDDEN"):
            client.execute_application_schedule(app,Program.one(
                "schedule.read",{}),request_key="generic-schedule-002")
        with self.assertRaisesRegex(ValueError,"MANAGEMENT_FUNCTION_INVALID"):
            client.execute_application_schedule(app,Program.one(
                "python.schedule.run",{}),request_key="generic-schedule-003")

    def test_generic_application_assignment_sdk_parity_and_key_rules(self):
        transport=FakeTransport();client=EpmClient(transport)
        app=Application("workspace-1","application-1")
        for suffix in ("save","activate","deactivate"):
            function=f"application.assignment.{suffix}"
            client.execute_application_assignment(app,Program.one(function,{}),
                request_key="generic-assignment-001")
            tool,payload=transport.calls[-1]
            self.assertEqual("execute_v2_application_assignment",tool)
            self.assertEqual(function,payload["program"]["function"])
            self.assertEqual("generic-assignment-001",
                             payload["idempotency_key"])
        for suffix in ("read","list"):
            function=f"application.assignment.{suffix}"
            client.execute_application_assignment(
                app,Program.one(function,{}))
            tool,payload=transport.calls[-1]
            self.assertEqual("execute_v2_application_assignment",tool)
            self.assertNotIn("idempotency_key",payload)
        with self.assertRaisesRegex(ValueError,"REQUEST_KEY_REQUIRED"):
            client.execute_application_assignment(app,Program.one(
                "application.assignment.save",{}))
        with self.assertRaisesRegex(ValueError,"READ_REQUEST_KEY_FORBIDDEN"):
            client.execute_application_assignment(app,Program.one(
                "application.assignment.read",{}),
                request_key="generic-assignment-002")
        with self.assertRaisesRegex(ValueError,"FUNCTION_INVALID"):
            client.execute_application_assignment(app,Program.one(
                "planning.assignment.save",{}),
                request_key="generic-assignment-003")

    def test_generic_application_workflow_sdk_parity_and_key_rules(self):
        transport=FakeTransport();client=EpmClient(transport)
        app=Application("workspace-1","application-1")
        for suffix in ("save","activate","deactivate"):
            function=f"application.workflow.{suffix}"
            client.execute_application_workflow(app,Program.one(function,{}),
                request_key="generic-workflow-001")
            tool,payload=transport.calls[-1]
            self.assertEqual("execute_v2_application_workflow",tool)
            self.assertEqual(function,payload["program"]["function"])
            self.assertEqual("generic-workflow-001",payload["idempotency_key"])
        for suffix in ("read","list"):
            function=f"application.workflow.{suffix}"
            client.execute_application_workflow(app,Program.one(function,{}))
            tool,payload=transport.calls[-1]
            self.assertEqual("execute_v2_application_workflow",tool)
            self.assertNotIn("idempotency_key",payload)
        with self.assertRaisesRegex(ValueError,"REQUEST_KEY_REQUIRED"):
            client.execute_application_workflow(app,Program.one(
                "application.workflow.save",{}))
        with self.assertRaisesRegex(ValueError,"READ_REQUEST_KEY_FORBIDDEN"):
            client.execute_application_workflow(app,Program.one(
                "application.workflow.read",{}),
                request_key="generic-workflow-002")
        with self.assertRaisesRegex(ValueError,"FUNCTION_INVALID"):
            client.execute_application_workflow(app,Program.one(
                "planning.workflow.save",{}),request_key="generic-workflow-003")
        with self.assertRaisesRegex(ValueError,"FUNCTION_INVALID"):
            client.execute_application_workflow(app,Program.one(
                "application.workflow.publish",{}),
                request_key="generic-workflow-004")

    def test_generic_workflow_occurrence_sdk_parity_and_key_rules(self):
        transport=FakeTransport();client=EpmClient(transport)
        app=Application("workspace-1","application-1")
        writes=("application.workflow.occurrence.start",
            "application.workflow.activity.complete",
            "application.workflow.activity.return",
            "application.workflow.occurrence.cancel")
        reads=("application.workflow.occurrence.read",
               "application.workflow.worklist")
        for function in writes:
            client.execute_application_workflow_occurrence(
                app,Program.one(function,{}),request_key="occurrence-001")
            tool,payload=transport.calls[-1]
            self.assertEqual("execute_v2_application_workflow_occurrence",tool)
            self.assertEqual("occurrence-001",payload["idempotency_key"])
        for function in reads:
            client.execute_application_workflow_occurrence(
                app,Program.one(function,{}))
            tool,payload=transport.calls[-1]
            self.assertEqual("execute_v2_application_workflow_occurrence",tool)
            self.assertNotIn("idempotency_key",payload)
        with self.assertRaisesRegex(ValueError,"REQUEST_KEY_REQUIRED"):
            client.execute_application_workflow_occurrence(
                app,Program.one(writes[0],{}))
        with self.assertRaisesRegex(ValueError,"READ_REQUEST_KEY_FORBIDDEN"):
            client.execute_application_workflow_occurrence(
                app,Program.one(reads[0],{}),request_key="occurrence-002")
    def test_private_rule_test_uses_build_transport_without_run_delegation(self):
        transport = FakeTransport()
        client = EpmClient(transport)
        context = BuildContext(Application('workspace-1', 'application-1'), 11, 12, 13)
        client.test_python_program(context, program_id='cash-flow', program_source_token='a' * 64,
                                   parameters={'factor': '2'}, request_key='impact-test-1')
        tool, payload = transport.calls[-1]
        self.assertEqual('execute_v2_python_program_build', tool)
        self.assertEqual('python.program.test', payload['program']['function'])
        self.assertEqual({'programId': 'cash-flow', 'programSourceToken': 'a' * 64,
            'parameters': {'factor': '2'}, 'expectedMetadataRevision': 11,
            'expectedPolicyRevision': 12, 'expectedSchemaEpoch': 13},
            payload['program']['arguments'])
        self.assertNotIn('sourceText', payload['program']['arguments'])

    def test_client_exposes_python_registry_without_executing_source(self):
        transport = FakeTransport(); client = EpmClient(transport)
        app = Application("workspace-1", "application-1")
        context = BuildContext(app, 11, 12, 13)
        result = client.save_python_program(context, program_id="forecast-builder",
            source_text="def build(context, parameters):\n    return None\n",
            parameter_schema={"type": "object"}, environment_id="python-3.13",
            environment_state_token="a" * 64, request_key="save-0001")
        self.assertTrue(result["ok"])
        tool, payload = transport.calls[-1]
        self.assertEqual(tool, "execute_v2_python_program_registry")
        self.assertEqual(payload["program"]["function"], "python.program.save")
        self.assertEqual(payload["program"]["arguments"]["expectedSchemaEpoch"], 13)
        self.assertIn("def build", payload["program"]["arguments"]["definition"]["sourceText"])
        client.activate_python_program(context, program_id="forecast-builder",
                                      expected_state_token="b"*64,
                                      request_key="activate-0001")
        client.deactivate_python_program(context, program_id="forecast-builder",
                                         expected_state_token="c"*64,
                                         request_key="disable-0001")
        client.read_python_program(app, "forecast-builder")
        client.list_python_programs(app, limit=25,
                                    after_program_id="earlier-builder")
        self.assertEqual([call[0] for call in transport.calls[1:]], [
            "execute_v2_python_program_registry",
            "execute_v2_python_program_registry", "read_v2_program",
            "read_v2_program"])
        self.assertEqual(transport.calls[-2][1]["program"]["function"],
                         "python.program.read")
        self.assertEqual(transport.calls[-1][1]["program"]["arguments"],
                         {"limit": 25, "afterProgramId": "earlier-builder"})

    def test_python_build_uses_dedicated_technical_tools(self):
        transport=FakeTransport();client=EpmClient(transport)
        app=Application("workspace-1","application-1")
        context=BuildContext(app,11,12,13)
        client.build_python_program(context,program_id="forecast-builder",
            program_source_token="f"*64,parameters={"period":"P1"},
            delegation_id="python-build-run",delegation_state_token="d"*64,
            request_key="build-0001")
        tool,payload=transport.calls[-1]
        self.assertEqual("execute_v2_python_program_build",tool)
        self.assertEqual("python.program.build",payload["program"]["function"])
        self.assertEqual("python-build-run",payload["program"]["arguments"]["delegationId"])
        self.assertEqual("d"*64,payload["program"]["arguments"]["delegationStateToken"])
        self.assertIsNone(payload["program"]["arguments"]["scheduleId"])
        self.assertNotIn("sourceText",payload["program"]["arguments"])
        client.read_python_build(app,"a"*32)
        self.assertEqual("read_v2_python_program_build",transport.calls[-1][0])
        client.read_python_build_artifact(app, build_id="a"*32,
                                          section="Plan", cursor="next")
        self.assertEqual("read_v2_python_program_build_artifact",
                         transport.calls[-1][0])
        self.assertEqual({"workspace_id":"workspace-1",
                          "application_id":"application-1",
                          "build_id":"a"*32,"section":"Plan",
                          "cursor":"next"},transport.calls[-1][1])
        with self.assertRaises(ValueError):
            client.read_python_build_artifact(app, build_id="a"*32,
                                              section="Secrets")
        client.cancel_python_build(app,"a"*32)
        self.assertEqual("cancel_v2_python_program_build",transport.calls[-1][0])
        client.run_python_program(app,build_id="a"*32,request_key="run-00001")
        self.assertEqual("execute_v2_python_program_run",transport.calls[-1][0])
        self.assertEqual({"buildId":"a"*32},
            transport.calls[-1][1]["program"]["arguments"])
        client.read_python_workflow(app,"b"*32)
        self.assertEqual("read_v2_python_program_workflow",transport.calls[-1][0])
        original={"program":{"languageVersion":2,"function":"python.program.run",
            "arguments":{"buildId":"a"*32}},"idempotencyKey":"retained-opaque-key"}
        client.read_python_workflow(app,original_request=original)
        self.assertEqual({**app.to_wire(),"original_request":original},transport.calls[-1][1])
        client.read_python_build(app,original_request=original)
        self.assertEqual("read_v2_python_program_build",transport.calls[-1][0])
        self.assertNotIn("build_id",transport.calls[-1][1])
        with self.assertRaises(ValueError):
            client.read_python_workflow(app,"b"*32,original_request=original)
        with self.assertRaises(ValueError):
            client.read_python_build(app,"a"*32,original_request=original)
        client.cancel_python_workflow(app,"b"*32)
        self.assertEqual("cancel_v2_python_program_workflow",transport.calls[-1][0])

    def test_python_schedule_sdk_uses_current_state_tokens(self):
        transport=FakeTransport();client=EpmClient(transport)
        app=Application("workspace-1","application-1")
        context=BuildContext(app,11,12,13)
        client.save_python_schedule(context,schedule_id="daily-close",
            program_id="forecast-builder",program_source_token="f"*64,
            parameters={"period":"P1"},interval_seconds=3600,
            first_due_at="2026-11-10T08:00:00+00:00",
            catch_up_policy="latest",max_catch_up=1,
            delegation_id="python-build-run",delegation_state_token="d"*64,
            request_key="schedule-save-0001")
        self.assertEqual("python.schedule.save",
            transport.calls[-1][1]["program"]["function"])
        saved=transport.calls[-1][1]["program"]["arguments"]
        self.assertNotIn("expectedVersion",saved)
        self.assertNotIn("expectedStateRevision",saved)
        client.activate_python_schedule(context,schedule_id="daily-close",
            expected_state_token="a"*64,request_key="schedule-activate-0001")
        activated=transport.calls[-1][1]["program"]
        self.assertEqual("python.schedule.activate",activated["function"])
        self.assertEqual("a"*64,activated["arguments"]["expectedStateToken"])
        client.deactivate_python_schedule(context,schedule_id="daily-close",
            expected_state_token="b"*64,request_key="schedule-deactivate-0001")
        self.assertEqual("python.schedule.deactivate",
            transport.calls[-1][1]["program"]["function"])
        self.assertFalse(hasattr(client,"publish_python_schedule"))

    def test_execution_delegation_uses_public_scoped_tool(self):
        transport=FakeTransport();client=EpmClient(transport)
        app=Application("workspace-1","application-1")
        context=BuildContext(app,11,12,13)
        client.create_execution_delegation(context,
            delegation_id="qualification-delegation",
            issuer="https://id.example.test/realms/openepm",subject_id="operator",
            operation_scope=["python.program.build","python.program.run"],
            valid_from="2026-10-30T00:00:00+00:00",
            valid_until="2026-10-31T00:00:00+00:00",
            request_key="delegation-create-0001")
        tool,payload=transport.calls[-1]
        self.assertEqual("execute_v2_execution_delegation",tool)
        arguments=payload["program"]["arguments"]
        self.assertEqual(12,arguments["expectedPolicyRevision"])
        self.assertEqual(["python.program.build","python.program.run"],
                         arguments["operationScope"])

    def test_python_registry_client_rejects_invalid_boundary_values(self):
        client = EpmClient(FakeTransport())
        app = Application("workspace-1", "application-1")
        context = BuildContext(app, 1, 2, 3)
        with self.assertRaises(ValueError):
            client.activate_python_program(context, program_id="p",
                expected_state_token="short", request_key="activate-1")
        with self.assertRaises(ValueError):
            client.deactivate_python_program(context, program_id="p",
                                             expected_state_token="a"*64,
                                             request_key="short")
        with self.assertRaises(ValueError):
            client.deactivate_python_program(context, program_id="p",
                                             expected_state_token="a"*64,
                                             request_key="invalid:key")
        with self.assertRaises(ValueError):
            client.list_python_programs(app, limit=101)
        with self.assertRaises(ValueError):
            client.save_python_program(context, program_id="p",
                source_text="x", parameter_schema={}, environment_id="env",
                environment_state_token="a" * 64, request_key="save-0001",
                expected_state_token="short")

    def test_public_package_has_no_trusted_or_database_import(self):
        import ast, pathlib
        imported = set()
        for path in pathlib.Path("openepm").glob("*.py"):
            tree = ast.parse(path.read_text())
            for node in ast.walk(tree):
                if isinstance(node, ast.Import):
                    imported.update(alias.name.split(".")[0] for alias in node.names)
                elif isinstance(node, ast.ImportFrom) and node.module:
                    imported.add(node.module.split(".")[0])
        self.assertTrue(imported.isdisjoint({"epm_core", "psycopg", "sql" + "ite3"}))


if __name__ == "__main__": unittest.main()
