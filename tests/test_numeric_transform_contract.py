"""Scoped effect authoring, exact type parity and fixed work limits."""
from copy import deepcopy
from datetime import date
from decimal import Decimal
from hashlib import sha256
import json
from types import SimpleNamespace
import unittest
from unittest import mock

from openepm import Application, BuildContext, Ratio
from epm_core import postgres_numeric_transform as transform
from epm_core.persistence_contract import ApplicationScope, Coordinate
from epm_core.postgres_numeric_transform import compile_program, decode_program
from epm_core.public_program_diagnostics import _Validator


def context(application="app"):
    dimensions = [{"dimensionId": axis, "name": name, "hierarchyStateToken": "7"*64,
        "members": [{"memberId": member, "name": label}]}
        for axis, name, member, label in (
            ("scenario", "Scenario", "budget", "Budget"),
            ("account", "Account", "cash", "Cash Flow"),
            ("entity", "Entity", "europe", "Europe"),
            ("year", "Year", "2026", "2026"))]
    return BuildContext(Application("workspace", application), 9, 2, 1,
        {"metadata": {"workspaceId": "workspace", "applicationId": application,
                      "metadataRevision": 9, "dimensions": dimensions}})


def request():
    app = context().app
    selection = app.cube.select(app.dimension("Scenario").member("Budget"),
        app.dimension("Account").descendants("Cash Flow"),
        app.dimension("Entity").descendants("Europe"))
    return selection.set(selection.value * Ratio("2")).to_wire()["units"][0]["operations"][0]


class NumericTransformContractTests(unittest.TestCase):
    def test_owner_example_is_one_server_resolved_full_grain_effect(self):
        raw = request()
        self.assertEqual(
            "4fcf4a888f1a3532fffb0d45a52c5af3aa42a5ac9870e3e9ff225b013c9489c5",
            sha256(json.dumps(raw, sort_keys=True, separators=(",", ":"),
                              ensure_ascii=True).encode("ascii")).hexdigest(),
        )
        self.assertEqual(raw["function"], "facts.numeric.transform")
        normalized = compile_program(raw)
        self.assertEqual(decode_program(normalized), normalized)
        selection = normalized["arguments"]["selection"]
        self.assertEqual(selection["grain"]["dimensions"], ["account", "entity", "scenario", "year"])
        self.assertNotIn("year", selection["selectors"])
        self.assertNotIn("hierarchyStateToken", selection["selectors"]["account"])
        self.assertEqual(normalized["arguments"]["expression"]["left"], {"op": "CurrentAmount"})

    def test_unavailable_ambiguous_stale_and_cross_application_names_fail(self):
        app = context().app
        with self.assertRaisesRegex(ValueError, "UNAVAILABLE"):
            app.dimension("Not present")
        with self.assertRaisesRegex(ValueError, "CROSS_APPLICATION"):
            app.cube.select(context("other").app.dimension("Scenario").member("Budget"))
        from openepm.model import _thaw
        raw = _thaw(context().references["metadata"])
        raw["dimensions"][0]["members"].append({"memberId": "another", "name": "Budget"})
        changed = BuildContext(Application("workspace", "app"), 9, 2, 1, {"metadata": raw})
        with self.assertRaisesRegex(ValueError, "AMBIGUOUS"):
            changed.app.dimension("Scenario").member("Budget")
        raw["metadataRevision"] = 8
        changed = BuildContext(Application("workspace", "app"), 9, 2, 1, {"metadata": raw})
        with self.assertRaisesRegex(ValueError, "UNAVAILABLE"):
            changed.app.dimension("Scenario")

    def test_shared_expression_rules_and_explicit_hierarchy_pins(self):
        raw = request()
        for invalid in ({"op": "RatioLiteral", "decimal": "2"},
                        {"op": "StatementAmount", "statementIndex": 0},
                        {"op": "SourceAmount"}):
            damaged = deepcopy(raw)
            damaged["arguments"]["expression"] = invalid
            with self.assertRaises(ValueError):
                compile_program(damaged)
        damaged = deepcopy(raw)
        damaged["arguments"]["selection"]["selectors"]["account"]["hierarchyStateToken"] = "7"*64
        with self.assertRaisesRegex(ValueError, "HIERARCHY_INVALID"):
            compile_program(damaged)

    def test_public_catalog_classifies_effect_and_limits(self):
        from epm_core.postgres_language_v2 import PostgresLanguageV2
        specification = PostgresLanguageV2.catalog()["functions"]["facts.numeric.transform"]
        self.assertEqual(specification["requiredCapabilities"], [])
        self.assertEqual(specification["semantics"]["bounds"]["selectedExistingFacts"], 10_000)

    def assert_parity(self, raw, accepted):
        self.assertEqual(_Validator(transform.program_schema()).is_valid(raw), accepted)
        if accepted:
            normalized = compile_program(raw)
            self.assertEqual(decode_program(normalized), normalized)
        else:
            with self.assertRaises(ValueError):
                compile_program(raw)

    def test_examples_are_complete_prerequisite_bound_programs(self):
        from jsonschema import Draft202012Validator
        from epm_core.postgres_jobs import job_submission_schema
        contract = transform.program_contract()
        Draft202012Validator.check_schema(contract["programSchema"])
        self.assertEqual(contract["resultSchema"], job_submission_schema())
        self.assertEqual(contract["resultSchemaScope"], "envelope")
        self.assertEqual(set(contract["outputSchemas"]), {"preview", "submission", "publishedResult"})
        for stage in contract["outputSchemas"].values():
            self.assertEqual(set(stage), {"schema", "surface", "scope"})
            Draft202012Validator.check_schema(stage["schema"])
        for example in contract["examples"]:
            with self.subTest(example=example["id"]):
                self.assert_parity(example["program"], True)
                self.assertIn("metadata revision 7", example["prerequisites"])
                self.assertIn("numeric", example["prerequisites"])
        contract["programSchema"]["$defs"]["expression"]["oneOf"].clear()
        self.assertTrue(transform.program_contract()["programSchema"]["$defs"]["expression"]["oneOf"])

    def test_native_valid_selection_and_expression_boundaries(self):
        raw = request()
        examples = [raw]
        for kind in ("Descendants", "Children", "Leaves"):
            item = deepcopy(raw)
            item["arguments"]["selection"]["selectors"] = {"account": {
                "kind": kind, "rootMemberId": "cash", "includeSelf": True,
                "hierarchyId": "current"}}
            examples.append(item)
        item = deepcopy(raw)
        item["arguments"]["selection"] = {
            "grain": {"mode": "full_coordinate", "dimensions": [f"D{i}" for i in range(128)]},
            "selectors": {"D0": {"kind": "Members", "memberIds": [f"M{i}" for i in range(500)]}}}
        examples.append(item)
        item = deepcopy(raw)
        item["arguments"]["selection"] = {
            "grain": {"mode": "full_coordinate", "dimensions": [f"D{i}" for i in range(16)]},
            "selectors": {f"D{i}": {"kind": "Members", "memberIds": ["A"]} for i in range(16)}}
        examples.append(item)
        item = deepcopy(raw)
        item["arguments"]["selection"] = {
            "grain": {"mode": "full_coordinate", "dimensions": ["界" * 200]},
            "selectors": {"界" * 200: {"kind": "Members", "memberIds": ["值" * 200]}}}
        examples.append(item)
        for expression in (
                {"op": "CurrentAmount"},
                {"op": "AmountLiteral", "decimal": "  +1e-8  "},
                {"op": "AmountLiteral", "decimal": "99999999999999999999.99999999"},
                {"op": "If", "test": {"op": "CurrentPresent"},
                 "then": {"op": "CurrentAmount"}, "else": {
                     "op": "Divide", "left": {"op": "AmountLiteral", "decimal": "1"},
                     "right": {"op": "Subtract", "left": {"op": "RatioLiteral", "decimal": "1"},
                               "right": {"op": "RatioLiteral", "decimal": "1"}}}}):
            item = deepcopy(raw)
            item["arguments"]["expression"] = expression
            examples.append(item)
        for item in examples:
            with self.subTest(selection=item["arguments"]["selection"]):
                self.assert_parity(item, True)

    def test_required_and_extra_fields_reject_at_every_fixed_shape(self):
        raw = request()
        paths = [(), ("arguments",), ("arguments", "selection"),
                 ("arguments", "selection", "grain"),
                 ("arguments", "selection", "selectors", "scenario"),
                 ("arguments", "expression"), ("arguments", "expression", "left")]
        for path in paths:
            def at(value):
                for key in path:
                    value = value[key]
                return value
            for key in tuple(at(raw)):
                item = deepcopy(raw)
                del at(item)[key]
                with self.subTest(path=path, missing=key):
                    self.assert_parity(item, False)
            item = deepcopy(raw)
            at(item)["callerExtra"] = None
            with self.subTest(path=path, extra=True):
                self.assert_parity(item, False)

    def test_strict_types_alternatives_and_local_bounds_agree(self):
        raw = request()
        cases = []
        for key, values in (("languageVersion", (True, 2.0, None, 1)),):
            for value in values:
                item = deepcopy(raw); item[key] = value; cases.append(item)
        for key, values in (("expectedMetadataRevision", (False, 9.0, -1, None)),
                            ("rounding", (None, "half_up_8")),
                            ("expression", (None, [], {"op": "StatementAmount", "statementIndex": 0},
                             {"op": "SourceTextPredicate", "memberOverrides": {}, "operator": "eq", "text": "x", "missingPolicy": "error"}))):
            for value in values:
                item = deepcopy(raw); item["arguments"][key] = value; cases.append(item)
        for dimensions in ([], ["scenario", "scenario"], [f"D{i}" for i in range(129)], [None]):
            item = deepcopy(raw); item["arguments"]["selection"]["grain"]["dimensions"] = dimensions; cases.append(item)
        for selectors in ({}, None, [], {f"D{i}": {"kind": "Members", "memberIds": ["A"]} for i in range(17)}):
            item = deepcopy(raw)
            item["arguments"]["selection"]["grain"]["dimensions"] = [f"D{i}" for i in range(17)]
            item["arguments"]["selection"]["selectors"] = selectors
            cases.append(item)
        for selector in ({"kind": "Members", "memberIds": []},
                         {"kind": "Members", "memberIds": ["A", "A"]},
                         {"kind": "Members", "memberIds": [f"M{i}" for i in range(501)]},
                         {"kind": "Members", "memberIds": [None]},
                         {"kind": "Leaves", "rootMemberId": "Total", "includeSelf": 1},
                         {"kind": "Leaves", "rootMemberId": "Total", "includeSelf": None},
                         {"kind": "Unknown"}):
            item = deepcopy(raw); item["arguments"]["selection"]["selectors"] = {"account": selector}; cases.append(item)
        for item in cases:
            with self.subTest(case=item):
                self.assert_parity(item, False)

    def test_native_semantic_residuals_are_not_claimed_as_schema_validation(self):
        raw = request()
        cases = []
        for expression in ({"op": "RatioLiteral", "decimal": "2"},
                           {"op": "AmountLiteral", "decimal": "NaN"},
                           {"op": "AmountLiteral", "decimal": "1e-9"},
                           {"op": "Multiply", "left": {"op": "CurrentAmount"},
                            "right": {"op": "CurrentAmount"}}):
            item = deepcopy(raw); item["arguments"]["expression"] = expression; cases.append(item)
        for member in (" untrimmed ", "nul\x00value"):
            item = deepcopy(raw); item["arguments"]["selection"]["selectors"] = {"account": {
                "kind": "Members", "memberIds": [member]}}; cases.append(item)
        item = deepcopy(raw)
        item["arguments"]["selection"]["selectors"] = {"not-in-grain": {"kind": "Members", "memberIds": ["A"]}}
        cases.append(item)
        item = deepcopy(raw)
        item["arguments"]["selection"]["selectors"] = {
            "account": {"kind": "Members", "memberIds": [f"A{i}" for i in range(250)]},
            "entity": {"kind": "Members", "memberIds": [f"B{i}" for i in range(251)]}}
        cases.append(item)
        for item in cases:
            with self.subTest(case=item):
                self.assertTrue(_Validator(transform.program_schema()).is_valid(item))
                with self.assertRaises(ValueError):
                    compile_program(item)

    def test_expression_depth_and_node_limits_remain_native(self):
        amount = {"op": "AmountLiteral", "decimal": "1"}
        def balanced(depth):
            return deepcopy(amount) if depth == 0 else {
                "op": "Add", "left": balanced(depth - 1), "right": balanced(depth - 1)}
        raw = request()
        raw["arguments"]["expression"] = {"op": "If", "test": {"op": "CurrentPresent"},
            "then": balanced(4), "else": balanced(4)}  # Exactly64 nodes.
        self.assert_parity(raw, True)
        raw["arguments"]["expression"] = {"op": "Add", "left": balanced(5), "right": amount}
        self.assertTrue(_Validator(transform.program_schema()).is_valid(raw))
        with self.assertRaisesRegex(ValueError, "EXPRESSION_COMPLEXITY_OR_SHAPE_INVALID"):
            compile_program(raw)
        expression = deepcopy(amount)
        for _ in range(12):
            expression = {"op": "Add", "left": expression, "right": deepcopy(amount)}
        raw["arguments"]["expression"] = expression
        self.assert_parity(raw, True)
        raw["arguments"]["expression"] = {"op": "Add", "left": expression, "right": amount}
        self.assertTrue(_Validator(transform.program_schema()).is_valid(raw))
        with self.assertRaisesRegex(ValueError, "EXPRESSION_COMPLEXITY_OR_SHAPE_INVALID"):
            compile_program(raw)

    def test_actual_preview_return_shape_matches_its_stage_schema(self):
        revisions = {"metadata_revision": 9, "data_revision": 2, "policy_revision": 1}
        candidate = {"trace": [{"amount": "2.00000000"}], "revisions": revisions,
            "hierarchyStateTokens": {"account": "7" * 64}, "selectedMemberCounts": {"account": 1}}
        language = SimpleNamespace(dsn="unused", identity=object(),
            _sign_preview=mock.Mock(return_value=("opaque-preview", "a" * 64)))
        db = mock.MagicMock()
        db.execute.return_value.fetchone.return_value = revisions
        connection = mock.MagicMock()
        connection.__enter__.return_value = db
        with mock.patch.object(transform, "connect_postgres", return_value=connection), \
                mock.patch.object(transform.PostgresNumericFactStore, "_set_scope"), \
                mock.patch.object(transform.PostgresAccessChecker, "check_in_transaction", return_value=SimpleNamespace(role="Editor")), \
                mock.patch.object(transform, "prepare", return_value=candidate):
            result = transform.preview(language, ApplicationScope("workspace", "app"), request())
        stages = transform.program_contract()["outputSchemas"]
        self.assertTrue(_Validator(stages["preview"]["schema"]).is_valid(result))
        self.assertFalse(_Validator(stages["submission"]["schema"]).is_valid(result))
        for key, value in (("targetCount", 0), ("targetCount", True),
                           ("candidateDigest", "a" * 64 + "\n"),
                           ("compilerVersion", "invented")):
            damaged = {**result, key: value}
            self.assertFalse(_Validator(stages["preview"]["schema"]).is_valid(damaged))
        self.assertEqual(language._sign_preview.call_args.args[1], transform.FUNCTION)

    def test_owner_published_result_shape_with_mocked_sql(self):
        """Exercise real result assembly, not native publication qualification."""
        from epm_core import postgres_numeric_sequence as sequence
        from epm_core.planning_write_guard import PlanningWrite, guard_planning_writes
        from epm_core.postgres_planning_write_guard import _evidence
        scope = ApplicationScope("workspace", "app")
        members = {"Metric": "A"}
        row = {"ordinal": 1, "series_key": "c" * 64, "members": members,
               "op": "set", "literal": None, "reference": None, "expected_change_id": "4:1"}
        normalized = {"function": transform.FUNCTION, "statements": [row]}
        initial = {row["series_key"]: {"present": True, "amount": "1.00000000"}}
        candidate = {"normalized": normalized, "initial": initial,
                     "trace": [{"ordinal": 1, "amount": "2.00000000", "before_amount": "1.00000000"}]}
        candidate_digest = transform._canonical_digest(candidate)
        db = mock.MagicMock()
        db.execute.return_value.fetchone.return_value = {
            "program_digest": "a" * 64, "candidate_digest": candidate_digest, "candidate": candidate}
        job = {"job_id": "d" * 32, "program_digest": "a" * 64, "subject_id": "actor"}
        with mock.patch.object(transform, "_require_pins"), \
                mock.patch.object(sequence, "enforce_sequence_dimensional_security"), \
                mock.patch.object(sequence, "initial_state", return_value=initial):
            native_normalized, _, trace, provenance, fields = transform.prepared_job(db, scope, job, object())
        self.assertIsNone(provenance)
        self.assertEqual(trace[0]["amount"], Decimal("2.00000000"))
        policy = _evidence(guard_planning_writes(scope=scope, policy=None,
            writes=(PlanningWrite(Coordinate.from_mapping(members), "Set"),),
            workflow_role="Editor", on_date=date(2026, 1, 1), ordered_actions=True))
        db.reset_mock()
        db.execute.return_value.fetchone.return_value = {
            "status": "Active", "processing_mode": "Active", "commit_revision": 4}
        with mock.patch.object(sequence, "configure_statement_timeout"), \
                mock.patch.object(sequence, "current_deadline", return_value=None), \
                mock.patch.object(sequence, "enforce_sequence_dimensional_security"), \
                mock.patch.object(sequence, "enforce_sequence_target_policy", return_value=policy), \
                mock.patch("epm_core.postgres_fact_batch.ensure_coordinates"), \
                mock.patch("epm_core.postgres_fact_batch.numeric_inputs", return_value=[{
                    "series_key": row["series_key"], "present": True}]), \
                mock.patch("epm_core.postgres_calculation_impact.record_calculation_impact"), \
                mock.patch.object(sequence, "check_publication_fence"):
            result = sequence.publish_trace(db, scope, job, job["job_id"], native_normalized,
                trace, identity=object(), result_fields=fields, workflow_role="Editor")
        receipt = [call.args[1][-1].obj for call in db.execute.call_args_list
                   if "INSERT INTO epm.operation_receipt" in call.args[0]]
        self.assertEqual(receipt, [result])
        self.assertEqual((result["changedCount"], result["statementCount"], result["committedRevision"]), (1, 1, 5))
        self.assertEqual(result["candidateDigest"], candidate_digest)
        stages = transform.program_contract()["outputSchemas"]
        schema = stages["publishedResult"]["schema"]
        self.assertTrue(_Validator(schema).is_valid(result))
        self.assertFalse(_Validator(stages["submission"]["schema"]).is_valid(result))
        for key in result:
            damaged = dict(result); del damaged[key]
            self.assertFalse(_Validator(schema).is_valid(damaged), key)
        self.assertFalse(_Validator(schema).is_valid({**result, "savedProgram": {}}))
        self.assertFalse(_Validator(schema).is_valid({**result, "changedCount": False}))
