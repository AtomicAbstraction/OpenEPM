"""Disposable PostgreSQL qualification for selected stored-fact effects."""
from decimal import Decimal
import unittest
import uuid

from epm_core.persistence_contract import Coordinate, MutationKind, NumericMutation
from epm_core.postgres_jobs import PostgresFixedJobRunner


class PostgresNumericTransformTests(unittest.TestCase):
    # The same composed owner supplies the selected transform and detail cases.
    # Capture its own catalogue while alive; never borrow the public fixture's
    # fingerprint. Exact physical equality is not required after fault triggers
    # or mutable fixture-role/sequence state; the canonical chain must match.
    schema_proof = None

    @classmethod
    def _schema_observation(cls):
        from tests.test_ordered_expression_profile_postgres import OrderedExpressionProfilePostgresTests
        return OrderedExpressionProfilePostgresTests._schema_observation.__func__(cls)

    @classmethod
    def _capture_schema_after(cls):
        from tests.test_ordered_expression_profile_postgres import OrderedExpressionProfilePostgresTests
        OrderedExpressionProfilePostgresTests._capture_schema_after.__func__(cls)

    @classmethod
    def setUpClass(cls):
        from tests import test_postgres_numeric_store as fixtures
        cls.fixture_class = fixtures.PostgresNumericStoreTests
        cls.addClassCleanup(cls.fixture_class.doClassCleanups)
        cls.fixture_class.setUpClass()
        cls.fixture = cls.fixture_class
        cls.schema_proof = {
            'scope': 'separately owned transform/detail kernel fixture; actual catalogue and roles',
            'physicalFingerprintEqualityRequired': False,
            'fingerprintIncludesMutableSequenceAndFixtureRoleState': True,
            'before': None, 'after': None, 'appliedMigrationChainUnchanged': False}
        # LIFO: observe before the original fixture's registered cleanup drops it.
        cls.addClassCleanup(cls._capture_schema_after)
        cls.schema_proof['before'] = cls._schema_observation()

    def setUp(self):
        self.fixture = self.fixture_class()
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)

    def test_reset_schema_includes_private_candidates(self):
        from epm_core.postgres_reset_schema import inspect_reset_schema
        from psycopg.rows import dict_row
        with self.fixture.psycopg.connect(self.fixture.test_dsn, row_factory=dict_row) as db:
            graph = inspect_reset_schema(db)
        self.assertIn("numeric_transform_candidate", graph["workspaceTables"])
        self.assertTrue(graph["matchesExpected"], graph["fingerprint"])

    def request(self, member="member-a", expression=None):
        return {"languageVersion": 2, "function": "facts.numeric.transform", "arguments": {
            "selection": {"grain": {"mode": "full_coordinate", "dimensions": ["custom-axis"]},
                "selectors": {"custom-axis": {"kind": "Members", "memberIds": [member]}}},
            "expression": expression or {"op": "Multiply", "left": {"op": "CurrentAmount"},
                "right": {"op": "RatioLiteral", "decimal": "2"}},
            "expectedMetadataRevision": 0, "rounding": "half_even_8"}}

    def seed(self, amounts):
        t = self.fixture
        mutations = [NumericMutation(Coordinate.from_mapping({"custom-axis": member}),
            MutationKind.SET, Decimal(amount), "") for member, amount in amounts.items()]
        t.store.apply(t.scope, mutations, operation_id="seed-" + uuid.uuid4().hex,
            command_digest="a" * 64, actor_id=t.test_identity.subject_id,
            expected_metadata_revision=0)

    def test_transform_atomic_scope_replay_and_private_stage(self):
        t = self.fixture
        self.seed({"member-a": "12.5", "member-b": "-4"})
        language = t.scale_language()
        raw = self.request()
        preview = language.preview(t.scope, raw)
        self.assertEqual(preview["targetCount"], 1)
        self.assertEqual(t.store.read_current(t.scope, t.coordinate).amount, Decimal("12.5"))
        key = "transform-" + uuid.uuid4().hex
        accepted = language.submit(t.scope, raw, preview_token=preview["previewToken"],
                                   idempotency_key=key)
        result = PostgresFixedJobRunner(worker_dsn=t.worker_dsn,
            runtime_dsn=t.runtime_dsn).run_once("transform-worker", scope=t.scope, resource_class="medium")
        self.assertEqual(result["status"], "published", result)
        self.assertEqual(t.store.read_current(t.scope, t.coordinate).amount, Decimal("25"))
        self.assertEqual(t.store.read_current(t.scope,
            Coordinate.from_mapping({"custom-axis": "member-b"})).amount, Decimal("-4"))
        replay = language.submit(t.scope, raw, preview_token="expired",
                                 idempotency_key=key)
        self.assertEqual(replay["jobId"], accepted["jobId"])
        with t.psycopg.connect(t.test_dsn) as db:
            self.assertEqual(db.execute("""SELECT count(*) FROM epm.numeric_transform_candidate
                WHERE job_id=%s""", (accepted["jobId"],)).fetchone()[0], 0)
            self.assertEqual(db.execute("""SELECT count(*) FROM epm.operation_receipt
                WHERE operation_id=%s""", (accepted["jobId"],)).fetchone()[0], 1)

    def test_shared_kernel_half_even_overflow_and_stale_inputs(self):
        t = self.fixture
        self.seed({"member-a": "0.00000001"})
        language = t.scale_language()
        raw = self.request(expression={"op": "Multiply", "left": {"op": "CurrentAmount"},
            "right": {"op": "RatioLiteral", "decimal": "0.5"}})
        preview = language.preview(t.scope, raw)
        accepted = language.submit(t.scope, raw, preview_token=preview["previewToken"],
            idempotency_key="rounding-" + uuid.uuid4().hex)
        result = PostgresFixedJobRunner(worker_dsn=t.worker_dsn,
            runtime_dsn=t.runtime_dsn).run_once("rounding-worker", scope=t.scope, resource_class="medium")
        self.assertEqual(result["status"], "published", result)
        current = t.store.read_current(t.scope, t.coordinate)
        self.assertTrue(current.present)
        self.assertEqual(current.amount, Decimal("0"))
        overflow = self.request(expression={"op": "Multiply",
            "left": {"op": "AmountLiteral", "decimal": "99999999999999999999.99999999"},
            "right": {"op": "RatioLiteral", "decimal": "2"}})
        with self.assertRaisesRegex(ValueError, "OUT_OF_RANGE"):
            language.preview(t.scope, overflow)
        preview = language.preview(t.scope, raw)
        accepted = language.submit(t.scope, raw, preview_token=preview["previewToken"],
            idempotency_key="stale-" + uuid.uuid4().hex)
        t.store.apply(t.scope, [NumericMutation(t.coordinate, MutationKind.SET,
            Decimal("3"), current.change_id)], operation_id="change-" + uuid.uuid4().hex,
            command_digest="b" * 64, actor_id=t.test_identity.subject_id,
            expected_metadata_revision=0)
        result = PostgresFixedJobRunner(worker_dsn=t.worker_dsn,
            runtime_dsn=t.runtime_dsn).run_once("stale-worker", scope=t.scope, resource_class="medium")
        self.assertNotEqual(result["status"], "published", result)
        self.assertEqual(t.store.read_current(t.scope, t.coordinate).amount, Decimal("3"))
        with t.psycopg.connect(t.test_dsn) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM epm.operation_receipt WHERE operation_id=%s",
                (accepted["jobId"],)).fetchone()[0], 0)

    def test_hierarchy_shared_paths_text_absence_and_unmentioned_axes(self):
        from tests.cube_selection_fixture import fixture
        t = self.fixture
        language, revision, point, text, build, built, metadata = fixture(t)
        raw = self.request()
        raw["arguments"]["expectedMetadataRevision"] = revision
        raw["arguments"]["selection"] = {
            "grain": {"mode": "full_coordinate", "dimensions": ["custom-axis", "scenario"]},
            "selectors": {"custom-axis": {"kind": "Descendants", "rootMemberId": "Root",
                "includeSelf": False},
                "scenario": {"kind": "Members", "memberIds": ["Plan"]}}}
        before_text = text.read_current(t.scope, point("member-b"))
        before_missing = t.store.read_current(t.scope, point("LeafClear"))
        preview = language.preview(t.scope, raw)
        self.assertEqual(preview["targetCount"], 2)  # member-a appears on two paths.
        language.submit(t.scope, raw, preview_token=preview["previewToken"],
                        idempotency_key="hierarchy-" + uuid.uuid4().hex)
        result = PostgresFixedJobRunner(worker_dsn=t.worker_dsn,
            runtime_dsn=t.runtime_dsn).run_once("hierarchy-worker", scope=t.scope, resource_class="medium")
        self.assertEqual(result["status"], "published", result)
        self.assertEqual(t.store.read_current(t.scope, point("Branch1")).amount, Decimal("22"))
        self.assertEqual(t.store.read_current(t.scope, point("Root")).amount, Decimal("100"))
        self.assertEqual(t.store.read_current(t.scope, point("Outside")).amount, Decimal("9"))
        self.assertEqual(t.store.read_current(t.scope, point("member-a", "Actual")).amount, Decimal("7"))
        self.assertEqual(t.store.read_current(t.scope, point("LeafClear")), before_missing)
        self.assertEqual(text.read_current(t.scope, point("member-b")), before_text)

    def test_selected_detail_rejection_and_no_target_no_materialization(self):
        from epm_core.persistence_contract import LineItem
        t = self.fixture
        t.apply_detail("transform-detail", (LineItem("Support", Decimal("8")),))
        language = t.scale_language()
        with self.assertRaisesRegex(ValueError, "COORDINATE_HAS_LINE_DETAIL"):
            language.preview(t.scope, self.request())
        with self.assertRaisesRegex(ValueError, "NO_MATCHING_NUMERIC_FACTS"):
            language.preview(t.scope, self.request("member-b"))
        self.assertFalse(t.store.read_current(t.scope,
            Coordinate.from_mapping({"custom-axis": "member-b"})).present)
        self.assertEqual(t.detail_store().read_current(t.scope, t.coordinate).total, Decimal("8"))

    def test_lost_worker_preserves_only_private_candidate_then_retries_once(self):
        from unittest import mock
        from epm_core import postgres_numeric_sequence as sequence
        from epm_core.postgres_jobs import PostgresJobWorker, PostgresNumericJobPublisher
        t = self.fixture
        self.seed({"member-a": "3"})
        language = t.scale_language()
        raw = self.request()
        preview = language.preview(t.scope, raw)
        accepted = language.submit(t.scope, raw, preview_token=preview["previewToken"],
            idempotency_key="fault-" + uuid.uuid4().hex)
        claim = PostgresJobWorker(t.worker_dsn).claim("fault-worker", scope=t.scope,
            resource_class="medium", function_name="facts.numeric.transform")
        publisher = PostgresNumericJobPublisher(t.runtime_dsn, identity=t.test_identity)
        original = sequence.publish_trace

        def interrupted(*args, **kwargs):
            original(*args, **kwargs)
            raise RuntimeError("simulated crash before commit")

        with mock.patch.object(sequence, "publish_trace", side_effect=interrupted):
            with self.assertRaisesRegex(RuntimeError, "simulated crash"):
                publisher.publish(claim)
        self.assertEqual(t.store.read_current(t.scope, t.coordinate).amount, Decimal("3"))
        with t.psycopg.connect(t.test_dsn) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM epm.numeric_transform_candidate WHERE job_id=%s",
                (accepted["jobId"],)).fetchone()[0], 1)
            self.assertEqual(db.execute("SELECT count(*) FROM epm.operation_receipt WHERE operation_id=%s",
                (accepted["jobId"],)).fetchone()[0], 0)
        publisher.publish(claim)
        publisher.publish(claim)
        self.assertEqual(t.store.read_current(t.scope, t.coordinate).amount, Decimal("6"))

    def test_server_resolves_and_publishes_more_than_500_facts(self):
        import time
        t = self.fixture
        language = t.scale_language()
        language.execute_metadata(t.scope, {"languageVersion": 2,
            "function": "metadata.dimension.create", "arguments": {"dimensionId": "item",
                "name": "Item", "modelRole": "Custom", "expectedMetadataRevision": 0}},
            idempotency_key="large-axis")
        # Fixture population only; the exercised transform is one public effect.
        with t.psycopg.connect(t.test_dsn) as db:
            db.execute("""INSERT INTO epm.member(workspace_id,application_id,dimension_id,member_id,name)
                SELECT %s,%s,'item','i'||n,'Item '||n FROM generate_series(1,600) n""",
                (t.scope.workspace_id, t.scope.application_id))
        for start in (1, 301):
            t.store.apply(t.scope, [NumericMutation(Coordinate.from_mapping({"custom-axis": "member-a",
                "item": "i" + str(index)}), MutationKind.SET, Decimal(index), "")
                for index in range(start, start + 300)],
                operation_id="large-seed-" + str(start), command_digest="d" * 64,
                actor_id=t.test_identity.subject_id, expected_metadata_revision=1)
        raw = self.request()
        raw["arguments"]["expectedMetadataRevision"] = 1
        raw["arguments"]["selection"]["grain"]["dimensions"].append("item")
        began = time.monotonic()
        preview = language.preview(t.scope, raw)
        self.assertEqual(preview["targetCount"], 600)
        accepted = language.submit(t.scope, raw, preview_token=preview["previewToken"],
            idempotency_key="large-transform")
        result = PostgresFixedJobRunner(worker_dsn=t.worker_dsn,
            runtime_dsn=t.runtime_dsn).run_once("large-worker", scope=t.scope, resource_class="medium")
        self.assertEqual(result["status"], "published", result)
        with t.psycopg.connect(t.test_dsn) as db:
            count, revisions, total = db.execute("""SELECT count(*),count(DISTINCT committed_revision),sum(resulting_amount)
                FROM epm.numeric_fact_event WHERE operation_id=%s""", (accepted["jobId"],)).fetchone()
        self.assertEqual((count, revisions, total), (600, 1, Decimal(600 * 601)))
        # The bounded descriptor points to the exact committed event set;
        # its empty summary scope must never invalidate unrelated cells.
        from psycopg.rows import dict_row
        from epm_core.postgres_calculation_impact import _source_reference_matches
        def dependency(key, member):
            return {'dependency_kind':'raw','object_type':'numeric-fact','object_id':'raw',
                'scope_matcher':{'scope':[{'dimensionId':'item','memberIds':[member]}]},
                'binding_digest':key*64,'stage':'calculate','output_partition':'all'}
        with t.psycopg.connect(t.test_dsn,row_factory=dict_row) as db:
            impact=db.execute('SELECT descriptor FROM epm.calculation_impact_event WHERE operation_id=%s',
                (accepted['jobId'],)).fetchone()['descriptor']
            self.assertEqual(len(impact['effects']),1)
            matches=_source_reference_matches(db,t.scope,impact['sourceId'],
                [dependency('a','i1'),dependency('b','i600'),dependency('c','outside')],{'numeric_fact'})
            self.assertEqual(set(matches),{('a'*64,'calculate','all','data_changed'),
                                         ('b'*64,'calculate','all','data_changed')})
        replay=language.submit(t.scope,raw,preview_token='expired',idempotency_key='large-transform')
        self.assertEqual(replay['jobId'],accepted['jobId'])
        print(f"Scoped transform: 600 facts, one commit, preview/admit/publish {time.monotonic()-began:.3f}s")

    def test_dimensional_denial_and_authorized_metadata_context(self):
        from epm_core.postgres_access import AccessDenied
        from epm_core.postgres_security_language import PostgresSecurityLanguage
        t = self.fixture
        self.seed({"member-a": "2", "member-b": "3"})
        language = t.scale_language()
        def wire(function, arguments):
            return {"languageVersion": 2, "function": function, "arguments": arguments}
        language.execute_metadata(t.scope, wire("metadata.security-tag.create", {
            "dimensionId": "custom-axis", "tagId": "Protected", "displayName": "Protected",
            "shortDescription": "", "semanticDescription": "", "expectedMetadataRevision": 0}),
            idempotency_key="protected-catalogue")
        language.execute_metadata(t.scope, wire("metadata.member.security-tags.set", {
            "dimensionId": "custom-axis", "memberId": "member-a", "readTags": ["Protected"],
            "writeTags": ["Protected"], "expectedMetadataRevision": 1}), idempotency_key="protected-member")
        security = PostgresSecurityLanguage(t.security_dsn, identity=t.test_identity)
        active = security.read_dimension_policy(t.scope, wire(
            "security.application.dimension-policy.read", {}))["result"]
        saved = security.execute(t.scope, wire("security.application.dimension-policy.save", {
            "policy": {"acrossDimensions": "every_protected",
                "withinDimension": "any_tag", "untaggedMember": "allow",
                "untaggedDenyPrecedence": "absolute", "memberTagCardinality": "multiple",
                "hierarchyTags": "selected_member_only", "writeReadRelationship": "independent",
                "mixedSelection": "filter_reads_reject_writes",
                "administratorTreatment": "require_assignment",
                "factSideAuthority": "derived_query_aid_only"}}), idempotency_key="transform-policy")["result"]
        security.execute(t.scope, wire("security.application.dimension-policy.activate", {
            "expectedStateToken": saved["stateToken"],
            "expectedSecurityRevision": active["securityRevision"]}),
            idempotency_key="activate-transform-policy")
        raw = self.request()
        raw["arguments"]["expectedMetadataRevision"] = 2
        with self.assertRaises(AccessDenied):
            language.preview(t.scope, raw)
        context = language.execute_read(t.scope, wire("metadata.authoring.context", {}))["result"]
        self.assertEqual(context["authority"], {"issuer": t.test_identity.issuer,
                         "subjectId": t.test_identity.subject_id})
        with t.psycopg.connect(t.test_dsn) as db:
            self.assertEqual(context["securityRevision"], db.execute(
                "SELECT security_revision FROM epm.application_state WHERE workspace_id=%s AND application_id=%s",
                (t.scope.workspace_id, t.scope.application_id)).fetchone()[0])
        metadata = context["references"]["metadata"]
        self.assertEqual("symbolic", metadata["referenceMode"])
        self.assertNotIn("members", metadata["dimensions"][0])
        raw = self.request("member-b")
        raw["arguments"]["expectedMetadataRevision"] = 2
        preview = language.preview(t.scope, raw)
        self.assertEqual(preview["targetCount"], 1)

    def test_private_state_provider_uses_shared_kernel_without_business_effect(self):
        from psycopg.rows import dict_row
        from epm_core.postgres_cube_query import PostgresCubeQuery
        from epm_core.postgres_fact_batch import numeric_inputs
        from epm_core.postgres_numeric_store import PostgresNumericFactStore
        from epm_core.postgres_numeric_transform import compile_program, prepare
        t = self.fixture
        self.seed({"member-a": "3"})

        class ProposedState:
            def select_existing_facts(self, db, scope, *, member_sets, snapshot_revision, limit):
                return PostgresCubeQuery._page(db, scope, {}, "", snapshot_revision,
                    snapshot_revision, False, limit, member_sets=member_sets)

            def numeric_inputs(self, db, scope, rows):
                return [{**row, "amount": Decimal("11")}
                        for row in numeric_inputs(db, scope, rows)]

        with t.psycopg.connect(t.runtime_dsn, row_factory=dict_row) as db:
            PostgresNumericFactStore._set_scope(db, t.scope)
            candidate = prepare(db, t.scope, compile_program(self.request()),
                identity=t.test_identity, workflow_role="Administrator", fact_state=ProposedState())
        self.assertEqual(candidate["trace"][0]["amount"], "22.00000000")
        self.assertEqual(t.store.read_current(t.scope, t.coordinate).amount, Decimal("3"))

    def test_private_compute_allows_other_writers_and_rejects_changed_input(self):
        from concurrent.futures import ThreadPoolExecutor
        from threading import Event
        from unittest import mock
        from epm_core import postgres_numeric_transform as transform
        from epm_core.postgres_jobs import PostgresJobWorker, PostgresNumericJobPublisher
        t = self.fixture
        self.seed({"member-a": "3"})
        language = t.scale_language()
        raw = self.request()
        preview = language.preview(t.scope, raw)
        accepted = language.submit(t.scope, raw, preview_token=preview["previewToken"],
            idempotency_key="overlap-" + uuid.uuid4().hex)
        claim = PostgresJobWorker(t.worker_dsn).claim("overlap-worker", scope=t.scope,
            resource_class="medium", function_name="facts.numeric.transform")
        entered, release = Event(), Event()
        original = transform.evaluate_partitions
        def paused(*args, **kwargs):
            entered.set()
            if not release.wait(10):
                raise RuntimeError("qualification writer did not finish")
            return original(*args, **kwargs)
        publisher = PostgresNumericJobPublisher(t.runtime_dsn, identity=t.test_identity)
        with mock.patch.object(transform, "evaluate_partitions", side_effect=paused):
            with ThreadPoolExecutor(max_workers=1) as pool:
                pending = pool.submit(publisher.publish, claim)
                try:
                    self.assertTrue(entered.wait(10))
                    other = self.fixture_class()
                    other.setUp()
                    self.addCleanup(other.doCleanups)
                    other.apply("other-app-write", MutationKind.SET, Decimal("19"))
                    current = t.store.read_current(t.scope, t.coordinate)
                    t.store.apply(t.scope, [NumericMutation(t.coordinate, MutationKind.SET,
                        Decimal("5"), current.change_id)], operation_id="overlap-input-change",
                        command_digest="e" * 64, actor_id=t.test_identity.subject_id,
                        expected_metadata_revision=0)
                finally:
                    release.set()
                with self.assertRaisesRegex(ValueError, "STALE_JOB_INPUT_REVISION"):
                    pending.result(timeout=10)
        self.assertEqual(t.store.read_current(t.scope, t.coordinate).amount, Decimal("5"))
        with t.psycopg.connect(t.test_dsn) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM epm.operation_receipt WHERE operation_id=%s",
                (accepted["jobId"],)).fetchone()[0], 0)

    # Reuse the unchanged authoritative kernel tests without inheriting the
    # large NumericStore suite or creating another database/teardown owner.
    def test_line_detail_total_and_numeric_cell_commit_together(self):
        self.addCleanup(self.fixture.tearDown)
        self.fixture.test_line_detail_total_and_numeric_cell_commit_together()

    def test_v2_line_detail_job_publishes_total_atomically_and_replays(self):
        self.addCleanup(self.fixture.tearDown)
        self.fixture.test_v2_line_detail_job_publishes_total_atomically_and_replays()

    def test_v2_line_detail_job_rechecks_current_grant_after_admission(self):
        self.addCleanup(self.fixture.tearDown)
        self.fixture.test_v2_line_detail_job_rechecks_current_grant_after_admission()

    def test_line_detail_overflow_and_text_conflict_leave_no_effect(self):
        self.addCleanup(self.fixture.tearDown)
        self.fixture.test_line_detail_overflow_and_text_conflict_leave_no_effect()

    def test_same_application_disjoint_detail_povs_prepare_concurrently(self):
        self.addCleanup(self.fixture.tearDown)
        self.fixture.test_same_application_disjoint_detail_povs_prepare_concurrently()

    def test_line_detail_event_failure_rolls_back_numeric_and_receipt(self):
        self.addCleanup(self.fixture.tearDown)
        self.fixture.test_line_detail_event_failure_rolls_back_numeric_and_receipt()

