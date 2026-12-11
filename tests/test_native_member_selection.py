"""Native metadata navigation shares selection meaning and fences authority."""
from types import SimpleNamespace
import time
import json
import unittest
from unittest.mock import MagicMock, patch

from epm_core import postgres_member_selection as module
from epm_core import metadata_page_budget as page_budget
from epm_core.persistence_contract import ApplicationScope
from epm_core.postgres_access import AccessDenied, VerifiedIdentity
from epm_core.postgres_member_attributes import MemberAttributeSnapshot


SCOPE = ApplicationScope("workspace", "application")
IDENTITY = VerifiedIdentity("https://issuer.example", "reader", issued_at=1)
STATE = {"metadata_revision": 4, "policy_revision": 2, "security_revision": 8, "schema_epoch": 1}
AUTHORITY = SimpleNamespace(policy=None, scope_digest="scope-digest")


def explicit(*ids):
    return {"kind": "explicit", "memberIds": list(ids)}


def hierarchy(kind, member="Parent"):
    return {"kind": kind, "hierarchyId": "Reporting", "memberId": member, "includeSelf": False}


def member(key, **attributes):
    return {"dimension_id": "Entity", "member_id": key, "name": key,
        "status": "Active", "short_description": "", "detailed_description": "",
        "custom_values": attributes, "read_security_tags": [], "write_security_tags": []}


class NativeMemberSelectionTests(unittest.TestCase):
    def service(self):
        with patch.object(module, "assert_nonowner_role"):
            return module.PostgresMemberSelection("isolated", identity=IDENTITY, cursor_secret=b"x" * 32)

    def program(self, arguments):
        return {"languageVersion": 2, "function": module.SELECT, "arguments": arguments}

    def query(self, expression=None, **extra):
        return {"dimensionId": "Entity", "expression": expression or explicit("A", "B"), **extra}

    def read(self, arguments, *, rows=None, states=None, authorities=None, on_project=None):
        db = MagicMock()
        connection = MagicMock()
        connection.__enter__.return_value = db
        selected = rows if rows is not None else [{"memberId": "A"}, {"memberId": "B"}]
        def project(*args, offset, limit, **kwargs):
            if on_project is not None:
                on_project()
            return selected[offset:offset + limit]
        with patch.object(module, "connect_postgres", return_value=connection), \
                patch.object(module, "configure_lock_wait"), \
                patch.object(module, "configure_statement_timeout"), \
                patch.object(module.PostgresNumericFactStore, "_set_scope"), \
                patch.object(module, "_state", side_effect=states or [STATE, STATE]), \
                patch.object(module, "resolve_effective_dimensional_scope", side_effect=authorities or [AUTHORITY, AUTHORITY]), \
                patch.object(module, "_resolve_selection", return_value=(selected, {"attributes": None})) as resolve, \
                patch.object(module, "_project_selection_page", side_effect=project):
            result = self.service().read(SCOPE, self.program(arguments))
            self.assertIn("READ ONLY", db.execute.call_args_list[0].args[0])
            self.assertEqual(1, resolve.call_count)
            return result

    def test_read_only_navigation_pages_same_query_and_order(self):
        first = self.read(self.query(limit=1))
        self.assertEqual([{"memberId": "A"}], first["rows"])
        second = self.read({"cursor": first["nextCursor"]})
        self.assertEqual([{"memberId": "B"}], second["rows"])
        self.assertFalse(second["hasMore"])

    def test_cursor_rejects_other_actor_application_tampering_and_expiry(self):
        first = self.read(self.query(limit=1)); token = first["nextCursor"]
        service = self.service()
        for scope in [ApplicationScope("workspace", "other"), ApplicationScope("other", "application")]:
            with self.assertRaisesRegex(ValueError, "CURSOR_INVALID"):
                service._unpack(token, scope)
        service.identity = VerifiedIdentity("https://issuer.example", "other", issued_at=1)
        with self.assertRaisesRegex(ValueError, "CURSOR_INVALID"):
            service._unpack(token, SCOPE)
        service = self.service()
        with self.assertRaisesRegex(ValueError, "CURSOR_INVALID"):
            service._unpack(token[:-4] + "AAAA", SCOPE)
        value = service._unpack(token, SCOPE); value["expires"] = int(time.time()) - 1
        with self.assertRaisesRegex(ValueError, "CURSOR_INVALID"):
            service._unpack(service._pack(value), SCOPE)

    def test_changed_current_state_or_authority_rejects_continuation(self):
        token = self.read(self.query(limit=1))["nextCursor"]
        with self.assertRaisesRegex(ValueError, "CURSOR_STALE"):
            self.read({"cursor": token}, states=[{**STATE, "metadata_revision": 5}])
        with self.assertRaisesRegex(ValueError, "CURSOR_STALE"):
            self.read({"cursor": token}, authorities=[SimpleNamespace(scope_digest="changed")])

    def test_revocation_or_metadata_change_during_read_discards_result(self):
        with self.assertRaisesRegex(AccessDenied, "REVOKED"):
            self.read(self.query(), authorities=[AUTHORITY, AccessDenied("REVOKED")])
        with self.assertRaisesRegex(ValueError, "CHANGED_DURING_READ"):
            self.read(self.query(), states=[STATE, {**STATE, "security_revision": 9}])

    def test_authority_is_rechecked_after_projection_in_both_views(self):
        for view in ("full", "basic"):
            projected = []
            calls = []
            def authority(*args, **kwargs):
                calls.append(True)
                if len(calls) == 2:
                    self.assertEqual([True], projected)
                    raise AccessDenied("REVOKED_AFTER_PROJECTION")
                return AUTHORITY
            with self.subTest(view=view), self.assertRaisesRegex(AccessDenied, "REVOKED_AFTER_PROJECTION"):
                self.read(self.query(view=view), authorities=authority,
                          on_project=lambda: projected.append(True))

    def test_closed_arguments_no_helper_definition_or_cursor_query_override(self):
        invalid = [self.query(source="def helper(): pass"), self.query(limit=True),
            self.query(cursor="forged"), {"definition": {}}, self.query(limit=501),
            self.query(view=True), self.query(view="summary"), self.query(view=[])]
        for args in invalid:
            with self.subTest(args=args), self.assertRaises(ValueError), patch.object(module, "connect_postgres") as connect:
                self.service().read(SCOPE, self.program(args))
            connect.assert_not_called()

    def test_basic_view_is_explicit_and_bound_to_cursor_only_continuation(self):
        first = self.read(self.query(limit=1, view="basic"))
        self.assertEqual("basic", first["view"])
        self.assertEqual("basic", self.service()._unpack(first["nextCursor"], SCOPE)["query"]["view"])
        second = self.read({"cursor": first["nextCursor"]})
        self.assertEqual("basic", second["view"])
        self.assertEqual([{"memberId": "B"}], second["rows"])
        full = self.read(self.query(limit=1, view="full"))
        self.assertNotIn("view", full)
        self.assertNotIn("view", self.service()._unpack(full["nextCursor"], SCOPE)["query"])

    def resolve(self, expression, *, rows, graph=None, denied=False):
        db = MagicMock()
        dimension = {"dimension_id": "Entity", "read_security_tags": [], "write_security_tags": []}
        db.execute.return_value.fetchone.return_value = dimension
        db.execute.return_value.fetchall.return_value = rows
        values = {row["member_id"]: row["custom_values"] for row in rows}
        snapshot = MemberAttributeSnapshot({"Entity": values}, {"Entity": {"group": "Text"}},
            {"Entity": {"group": {"attributeId": "group", "valueType": "Text"}}})
        def authorize(authority, dimension, values):
            if denied and any(row.get("member_id") == "Hidden" for row in values):
                raise AccessDenied("METADATA_SELECTION_SCOPE_UNAVAILABLE")
        with patch.object(module, "_authorize_rows", side_effect=authorize), \
                patch.object(module, "load_member_attribute_snapshot", return_value=snapshot), \
                patch.object(module, "_load_graph", return_value=(graph, [])):
            definition = module._canonical("Entity", expression)
            roots = {item for node in module._nodes(expression) for item in (node.get("memberIds") or ([node["memberId"]] if "memberId" in node else []))}
            def execute(sql, params):
                if not isinstance(sql, str):
                    sql = sql.as_string()
                response = MagicMock(); response.fetchone.return_value = dimension
                response.fetchall.return_value = [row for row in rows if row["member_id"] in roots] if "AND member_id=ANY" in sql else rows
                return response
            db.execute.side_effect = execute
            selected, context = module._resolve_selection(db, SCOPE, AUTHORITY, definition)
            cursor = db.cursor.return_value.__enter__.return_value
            pending = []
            def open_page(query, params):
                pending[:] = [dict(next(row for row in rows if row["member_id"] == key),
                                   selection_position=index)
                              for index, key in enumerate(params[0], 1)]
            def fetch(count):
                batch = pending[:count]
                del pending[:count]
                return batch
            cursor.execute.side_effect = open_page
            cursor.fetchmany.side_effect = fetch
            result = module._project_selection_page(db, SCOPE, AUTHORITY, definition,
                selected, context["attributes"], offset=0, limit=500, view="full", framing_bytes=0)
        return result, db

    def test_attribute_intersection_keeps_finite_scope_and_presence(self):
        expression = {"kind": "intersection", "items": [explicit("A"),
            {"kind": "attribute", "attributeId": "group", "operator": "eq", "value": ""}]}
        result, db = self.resolve(expression, rows=[member("A", group="")])
        self.assertEqual(["A"], [row["memberId"] for row in result])
        self.assertEqual({"valueType": "Text", "present": True, "value": ""}, result[0]["attributes"]["group"])
        query = next(call for call in db.execute.call_args_list if "custom_values" in str(call.args[0]))
        self.assertIn("dimension_id=%s", query.args[0].as_string())
        self.assertEqual((False, ["A"], 5001), query.args[1][-3:])

    def test_base_does_not_classify_hidden_child_as_absent(self):
        graph = {"hierarchyId": "Reporting", "members": ["Parent", "Hidden"],
            "relationships": [{"relationshipId": "edge", "parentMemberId": "Parent", "childMemberId": "Hidden"}]}
        with self.assertRaisesRegex(AccessDenied, "SCOPE_UNAVAILABLE"):
            self.resolve(hierarchy("base"), rows=[member("Parent"), member("Hidden")], graph=graph, denied=True)

    def test_base_and_parents_use_core_graph_semantics(self):
        graph = {"hierarchyId": "Reporting", "members": ["Parent", "Child"],
            "relationships": [{"relationshipId": "edge", "parentMemberId": "Parent", "childMemberId": "Child"}]}
        result, _ = self.resolve(hierarchy("base"), rows=[member("Parent"), member("Child")], graph=graph)
        self.assertEqual([], result)
        result, _ = self.resolve(hierarchy("parents", "Child"), rows=[member("Parent"), member("Child")], graph=graph)
        self.assertEqual(["Parent"], [row["memberId"] for row in result])

    def test_denied_edges_fail_before_budget_can_disclose_graph_size(self):
        db = MagicMock()
        db.execute.return_value.fetchone.return_value = {"member_id": "Parent"}
        edge = {"relationship_id": "edge", "parent_member_id": "Parent",
            "child_member_id": "Hidden", "read_security_tags": ["restricted"], "write_security_tags": []}
        db.execute.return_value.fetchall.return_value = [edge] * (module.MAX_EDGES + 1)
        with patch.object(module, "resolve_hierarchy", return_value={"hierarchy_id": "Reporting", "membership_mode": "all_active"}), \
                patch.object(module, "_authorize_rows", side_effect=AccessDenied("METADATA_SELECTION_SCOPE_UNAVAILABLE")):
            with self.assertRaisesRegex(AccessDenied, "SCOPE_UNAVAILABLE"):
                module._load_graph(db, SCOPE, "Entity", hierarchy("base"), AUTHORITY)

    def test_server_stable_ids_win_over_other_objects_display_names(self):
        from epm_core.postgres_metadata import PostgresMetadataStore
        db = MagicMock()
        db.execute.return_value.fetchall.return_value = [
            {"dimension_id": "Entity", "name": "Organization"},
            {"dimension_id": "Other", "name": "Entity"}]
        self.assertEqual("Entity", PostgresMetadataStore._resolve_dimension(db, SCOPE, "Entity")["dimension_id"])
        db.execute.return_value.fetchall.return_value = [
            {"member_id": "Stable", "name": "Display"},
            {"member_id": "Other", "name": "Stable"}]
        with patch.object(PostgresMetadataStore, "_resolve_dimension", return_value={"dimension_id": "Entity"}):
            self.assertEqual("Stable", PostgresMetadataStore._resolve_member(db, SCOPE, "Entity", "Stable")["member_id"])
        db.execute.return_value.fetchall.return_value = [
            {"dimension_id": "One", "name": "Shared"}, {"dimension_id": "Two", "name": "Shared"}]
        with self.assertRaisesRegex(ValueError, "AMBIGUOUS_DIMENSION"):
            PostgresMetadataStore._resolve_dimension(db, SCOPE, "Shared")

    def test_unknown_root_is_not_reported_as_base(self):
        with self.assertRaisesRegex(ValueError, "SCOPE_UNAVAILABLE"):
            self.resolve(hierarchy("base", "Unknown"), rows=[])


class NativeSelectionProjectionTests(unittest.TestCase):
    def project(self, rows, *, limit=3, offset=0, view="full", framing=0, maximum=10000):
        db = MagicMock()
        cursor = db.cursor.return_value.__enter__.return_value
        pending = list(rows)
        def fetch(count):
            result = pending[:count]
            del pending[:count]
            return result
        cursor.fetchmany.side_effect = fetch
        schema = MemberAttributeSnapshot({}, {}, {"Entity": {
            "Group": {"attributeId": "Group", "valueType": "Text"}}})
        selected = [{"memberId": key, "pathRelationshipIds": ["path-" + str(index)]}
                    for index, key in enumerate(("A", "B", "A"))]
        with patch.object(page_budget, "MAX_METADATA_ROW_BYTES", maximum), \
                patch.object(module, "configure_statement_timeout"):
            result = module._project_selection_page(db, SCOPE, AUTHORITY,
                {"dimensionId": "Entity"}, selected, schema,
                offset=offset, limit=limit, view=view, framing_bytes=framing)
        return result, db, cursor

    def raw(self, key, ordinal, **values):
        return {**member(key, **values), "selection_position": ordinal}

    def test_complete_placement_rows_retain_duplicates_and_missing_versus_blank(self):
        rows, db, cursor = self.project([
            self.raw("A", 1, Group=""), self.raw("B", 2), self.raw("A", 3, Group="")])
        self.assertEqual(["A", "B", "A"], [row["memberId"] for row in rows])
        self.assertEqual([["path-0"], ["path-1"], ["path-2"]],
                         [row["pathRelationshipIds"] for row in rows])
        self.assertEqual({"valueType": "Text", "present": True, "value": ""}, rows[0]["attributes"]["Group"])
        self.assertEqual({"valueType": "Text", "present": False, "value": None}, rows[1]["attributes"]["Group"])
        self.assertEqual(["A", "B", "A"], cursor.execute.call_args.args[1][0])
        db.cursor.return_value.__exit__.assert_called_once()

    def test_basic_does_not_select_values_and_nonzero_offset_is_local_to_page(self):
        rows, _, cursor = self.project([self.raw("B", 1)], offset=1, limit=1, view="basic")
        self.assertNotIn("attributes", rows[0])
        self.assertEqual(["path-1"], rows[0]["pathRelationshipIds"])
        self.assertNotIn("custom_values", cursor.execute.call_args.args[0].as_string())

    def test_utf8_framing_shortens_at_complete_row_and_closes_cursor(self):
        raw = self.raw("A", 1, Group='界"\\' * 20)
        first, _, _ = self.project([raw], limit=1)
        size = len(json.dumps(first[0], ensure_ascii=False, separators=(",", ":")).encode())
        rows, db, _ = self.project([raw, self.raw("B", 2)], maximum=size + 37, framing=37)
        self.assertEqual(first, rows)
        db.cursor.return_value.__exit__.assert_called_once()
        with self.assertRaisesRegex(ValueError, "ROW_RESPONSE_LIMIT"):
            self.project([raw], maximum=size + 36, framing=37)
        with self.assertRaisesRegex(ValueError, "RESPONSE_FRAME_LIMIT"):
            self.project([], framing=10001)

    def test_missing_reordered_or_wrong_member_is_refused(self):
        for rows in ([], [self.raw("B", 1)], [self.raw("A", 2)]):
            with self.subTest(rows=rows), self.assertRaisesRegex(ValueError, "CHANGED_DURING_READ"):
                self.project(rows, limit=1)


class NativeMemberSelectionBudgetTests(unittest.TestCase):
    def setUp(self):
        self.db = MagicMock()
        self.db.execute.side_effect = self.execute
        self.denied = set()
        self.edges = {
            "P": [("P-A", "A"), ("P-B", "B")],
            "Q": [("Q-C", "C"), ("Q-D", "D")],
        }
        self.graph_load = self.enterContext(patch.object(
            module, "_load_graph", side_effect=self.load_graph))
        self.enterContext(patch.object(module, "_authorize_rows", side_effect=self.authorize))
        self.enterContext(patch.object(module, "load_member_attribute_snapshot",
                                      side_effect=self.attributes))

    def execute(self, sql, parameters):
        if not isinstance(sql, str):
            sql = sql.as_string()
        dimension = parameters[2]
        result = MagicMock()
        if "FROM epm.dimension" in sql:
            result.fetchone.return_value = {"dimension_id": dimension,
                "read_security_tags": [], "write_security_tags": []}
            return result
        self.assertIn("FROM epm.member", sql)
        if "short_description" in sql:
            self.assertFalse(parameters[-3])
            selected = parameters[-2]
        else:
            selected = parameters[-1]
        result.fetchall.return_value = [dict(member(key), dimension_id=dimension)
                                        for key in selected]
        return result

    def authorize(self, authority, dimension, rows):
        if any((dimension, row.get("member_id")) in self.denied for row in rows):
            raise AccessDenied("METADATA_SELECTION_SCOPE_UNAVAILABLE")

    def attributes(self, db, scope, dimensions, rows):
        return MemberAttributeSnapshot(
            {dimension: {} for dimension in dimensions},
            {dimension: {} for dimension in dimensions},
            {dimension: {} for dimension in dimensions})

    def load_graph(self, db, scope, dimension, node, authority, *, max_edges):
        root = node["memberId"]
        edges = [{"relationshipId": identity, "parentMemberId": root,
                  "childMemberId": child} for identity, child in self.edges[root]]
        if len(edges) > max_edges:
            raise ValueError("METADATA_SELECTION_EDGE_BUDGET")
        return {"hierarchyId": node["hierarchyId"],
                "members": [root, *(edge["childMemberId"] for edge in edges)],
                "relationships": edges}, []

    def load(self, expression, budget, *, dimension="Entity", label=None):
        definition = module._canonical(dimension, expression)
        if label:
            definition = {**definition, "listId": label, "name": label}
        return module.load_selection_context(self.db, SCOPE, AUTHORITY, definition,
                                             budget=budget)

    def test_edge_budget_is_cumulative_across_expression_nodes(self):
        budget = module.SelectionReadBudget(max_members=20, max_edges=2)
        expression = {"kind": "union", "items": [
            hierarchy("children", "P"), hierarchy("children", "Q")]}
        with self.assertRaisesRegex(ValueError, "METADATA_SELECTION_EDGE_BUDGET"):
            self.load(expression, budget)

    def test_edge_budget_is_shared_across_separately_loaded_contexts(self):
        budget = module.SelectionReadBudget(max_members=20, max_edges=2)
        self.load(hierarchy("children", "P"), budget)
        with self.assertRaisesRegex(ValueError, "METADATA_SELECTION_EDGE_BUDGET"):
            self.load(hierarchy("children", "Q"), budget)

    def test_same_edge_id_in_other_dimension_or_hierarchy_is_a_distinct_edge(self):
        self.edges["P"] = [("shared-edge-id", "A")]
        for dimension, hierarchy_id in (("Other", "Reporting"), ("Entity", "Alternate")):
            with self.subTest(dimension=dimension, hierarchy_id=hierarchy_id):
                budget = module.SelectionReadBudget(max_members=20, max_edges=1)
                self.load(hierarchy("children", "P"), budget)
                other = {**hierarchy("children", "P"), "hierarchyId": hierarchy_id}
                with self.assertRaisesRegex(ValueError, "METADATA_SELECTION_EDGE_BUDGET"):
                    self.load(other, budget, dimension=dimension)

    def test_member_budget_counts_union_of_contexts_and_dimension_scoped_ids(self):
        for dimension, key in (("Entity", "B"), ("Other", "A")):
            with self.subTest(dimension=dimension, key=key):
                budget = module.SelectionReadBudget(max_members=1, max_edges=2)
                self.load(explicit("A"), budget)
                with self.assertRaisesRegex(ValueError, "METADATA_SELECTION_MEMBER_BUDGET"):
                    self.load(explicit(key), budget, dimension=dimension)

    def test_identical_expression_context_is_reused_across_list_labels(self):
        budget = module.SelectionReadBudget(max_members=1, max_edges=2)
        first = self.load(explicit("A"), budget, label="first-list")
        prior_queries = self.db.execute.call_count
        second = self.load(explicit("A"), budget, label="second-list")
        self.assertEqual(first, second)
        self.assertEqual(prior_queries, self.db.execute.call_count)
        self.graph_load.assert_not_called()

    def test_repeated_and_overlapping_graph_selectors_do_not_double_charge(self):
        budget = module.SelectionReadBudget(max_members=3, max_edges=2)
        child = hierarchy("children", "P")
        duplicated = {"kind": "union", "items": [child, child]}
        loaded = self.load(duplicated, budget)
        self.assertEqual(2, len(loaded["hierarchyGraphs"]["Reporting"]["relationships"]))
        self.assertEqual(1, self.graph_load.call_count)
        self.load(child, budget)
        self.assertEqual(1, self.graph_load.call_count)
        # Different selectors can visit the same authorized edges; charge their
        # unique graph identities once while retaining each selector's meaning.
        leaves = self.load(hierarchy("leaves", "P"), budget)
        self.assertEqual(2, len(leaves["hierarchyGraphs"]["Reporting"]["relationships"]))
        self.assertEqual(2, self.graph_load.call_count)

    def test_parameter_values_separate_cached_contexts_and_reuse_exact_bindings(self):
        budget = module.SelectionReadBudget(max_members=2, max_edges=2)
        definition = {"format": "openepm-member-list-v1", "listId": "Parameterized",
            "name": "Parameterized", "dimensionId": "Entity", "parameters": [
                {"name": "chosen", "type": "Member", "required": True}],
            "expression": {"kind": "parameter", "name": "chosen"}}
        def selected(value):
            return module.load_selection_context(self.db, SCOPE, AUTHORITY, definition,
                parameters={"chosen": value}, budget=budget)
        first = selected("A")
        second = selected("B")
        self.assertEqual({"A"}, set(first["members"]))
        self.assertEqual({"B"}, set(second["members"]))
        prior_queries = self.db.execute.call_count
        self.assertEqual(first, selected("A"))
        self.assertEqual(prior_queries, self.db.execute.call_count)

    def test_context_cache_cannot_cross_connection_application_or_authority(self):
        for changed in ("connection", "application", "authority", "trusted", "public"):
            with self.subTest(changed=changed):
                budget = module.SelectionReadBudget(max_members=2, max_edges=2)
                original_authority = None if changed == "public" else AUTHORITY
                definition = module._canonical("Entity", explicit("A"))
                module.load_selection_context(self.db, SCOPE, original_authority,
                                               definition, budget=budget)
                db = MagicMock() if changed == "connection" else self.db
                scope = ApplicationScope("workspace", "other") if changed == "application" else SCOPE
                authority = (SimpleNamespace(policy=None, scope_digest="different")
                             if changed == "authority" else None if changed == "trusted" else AUTHORITY)
                prior_queries = self.db.execute.call_count
                with self.assertRaisesRegex(ValueError, "METADATA_SELECTION_BUDGET_SCOPE_CHANGED"):
                    module.load_selection_context(db, scope, authority, definition, budget=budget)
                self.assertEqual(prior_queries, self.db.execute.call_count)
                if changed == "connection":
                    db.execute.assert_not_called()

    def test_denied_member_fails_before_shared_budget_discloses_scope_size(self):
        budget = module.SelectionReadBudget(max_members=1, max_edges=2)
        self.load(explicit("A"), budget)
        self.denied.add(("Entity", "B"))
        with self.assertRaisesRegex(AccessDenied, "^METADATA_SELECTION_SCOPE_UNAVAILABLE$"):
            self.load(explicit("B"), budget)


if __name__ == "__main__":
    unittest.main()
