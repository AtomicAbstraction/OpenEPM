from datetime import datetime,timezone,timedelta
import inspect
import unittest
from unittest import mock

from epm_core.application_workflow import Activity,AssignmentRef
from epm_core.persistence_contract import ApplicationScope
from epm_core.postgres_access import AccessDecision, AccessDenied, VerifiedIdentity
from epm_core import postgres_application_workflow_occurrences as owner
from epm_core.postgres_application_workflow_occurrences import (
    EVIDENCE_ASSESSMENT,EVIDENCE_OPTIONS,PostgresApplicationWorkflowOccurrences,
    _review_return_invalidation)


def assignment_definition():
    now=datetime.now(timezone.utc)
    return {"format":"openepm-application-assignment-set-v1",
        "workspaceId":"workspace","applicationId":"application",
        "assignmentSetId":"owners","name":"Owners",
        "effectiveFrom":(now-timedelta(days=1)).isoformat(),
        "effectiveTo":(now+timedelta(days=2)).isoformat(),
        "assignments":[{"assignmentId":"prepare","name":"Prepare",
            "subjects":["worker"],"groups":["workers"],
            "memberSelectors":{"Entity":["CH"]},
            "reviewerChain":[{"kind":"Group","id":"reviewers"}],
            "dueAt":(now+timedelta(days=1)).isoformat(),
            "controls":{"reassignable":False,"maxReassignments":0,
                "delegationAllowed":False,"maxDelegationDepth":0,
                "delegationExpiresAt":None}}]}


def activity(digest,kind="Action"):
    return Activity("prepare","Prepare",kind,(),None if kind=="Action" else "prior",
        AssignmentRef("owners","b"*64,digest,"prepare"),
        (("kind","CubeView"),("viewId","view"),
         ("digest","b"*64)),
        (("kind","ManualAttestation"),("statement","Done")))


class _Db:
    def __init__(self,row):self.row=row
    def execute(self,*_args,**_kwargs):return self
    def fetchone(self):return self.row


class PostgresApplicationWorkflowOccurrencesTests(unittest.TestCase):
    def setUp(self):
        self.scope=ApplicationScope("workspace","application")

    def service(self,identity):
        value=object.__new__(PostgresApplicationWorkflowOccurrences)
        value.dsn="unused";value.identity=identity
        return value

    def row(self):
        definition=assignment_definition()
        from epm_core.application_assignment import compile_application_assignment_set
        model=compile_application_assignment_set(definition)
        return {"definition":definition,"assignment_set_id":"owners",
            "state_token":"b"*64,"definition_digest":model.digest,
            "status":"Active",
            "updater_issuer":"issuer"}

    def test_action_entitlement_is_issuer_bound_and_selection_scoped(self):
        row=self.row();now=datetime.now(timezone.utc)
        service=self.service(VerifiedIdentity("issuer","worker"))
        result=service._assignment(_Db(row),self.scope,
            activity(row["definition_digest"]),{"Entity":["CH"]},
            require_entitlement=True,now=now)
        self.assertEqual("prepare",result["assignmentId"])
        foreign=self.service(VerifiedIdentity("other","worker"))
        with self.assertRaisesRegex(ValueError,"ACTIVITY_NOT_ASSIGNED"):
            foreign._assignment(_Db(row),self.scope,
                activity(row["definition_digest"]),{"Entity":["CH"]},
                require_entitlement=True,now=now)
        with self.assertRaisesRegex(ValueError,"SELECTION_NOT_ASSIGNED"):
            service._assignment(_Db(row),self.scope,
                activity(row["definition_digest"]),{"Entity":["DE"]},
                require_entitlement=True,now=now)

    def test_review_entitlement_uses_current_reviewer_chain(self):
        row=self.row();now=datetime.now(timezone.utc)
        reviewer=self.service(VerifiedIdentity(
            "issuer","reviewer",("reviewers",)))
        result=reviewer._assignment(_Db(row),self.scope,
            activity(row["definition_digest"],"Review"),{"Entity":["CH"]},
            require_entitlement=True,now=now,groups=("reviewers",))
        self.assertEqual("Review",result["kind"])
        assignee=self.service(VerifiedIdentity("issuer","worker"))
        with self.assertRaisesRegex(ValueError,"ACTIVITY_NOT_ASSIGNED"):
            assignee._assignment(_Db(row),self.scope,
                activity(row["definition_digest"],"Review"),{"Entity":["CH"]},
                require_entitlement=True,now=now)

    def test_start_is_multi_root_and_receipt_precedes_fk_children(self):
        source=inspect.getsource(
            PostgresApplicationWorkflowOccurrences.start)
        self.assertIn("ready=list(model.start_activity_ids)",source)
        self.assertLess(source.index("self._receipt("),
                        source.index("INSERT INTO epm.application_workflow_occurrence"))
        self.assertIn('"Ready" if activity.activity_id in ready',source)

    def test_only_qualified_occurrence_operations_are_exposed(self):
        public={name for name,_ in inspect.getmembers(
            PostgresApplicationWorkflowOccurrences,inspect.isfunction)
            if not name.startswith("_")}
        self.assertEqual({"start","read","worklist","evidence_options","complete",
                          "assess_evidence","return_review","cancel","execute_program"},public)

    def test_worklist_continuation_is_a_returned_assignment_and_requires_a_proven_next_row(self):
        service = self.service(VerifiedIdentity("issuer", "worker"))
        now = datetime.now(timezone.utc)

        def row(ordinal, activity_id):
            return {"occurrence_id": str(ordinal) * 32, "activity_id": activity_id,
                "flow_id": "flow", "flow_state_token": "a" * 64,
                "flow_digest": "b" * 64, "state_token": "c" * 64,
                "occurrence_state_token": "d" * 64, "occurrence_started_at": now}

        first, elsewhere, next_visible = (row(1, "first"), row(2, "other"), row(3, "next"))
        elsewhere["flow_id"] = "unassigned-blocked"
        blocked = {**row(0, "blocked"), "flow_id": "blocked"}
        model = mock.Mock(digest="b" * 64)
        model.name = "Regional planning"
        kwargs = {"limit": 1, "available_functions": set()}

        def resolve(_db, _scope, selected, *_args, **_kwargs):
            if selected.activity_id == "other":
                raise ValueError("APPLICATION_WORKFLOW_ACTIVITY_NOT_ASSIGNED")
            return {"assignmentId": selected.activity_id}

        def activity_model(_model, identifier):
            selected = mock.Mock(activity_id=identifier, kind="Action", destination={})
            selected.name = identifier
            return selected

        def resolve_flow(_db, _scope, selected, *_args):
            if selected["flow_id"] in ("blocked", "unassigned-blocked"):
                return model, None, "SelectionMetadataChanged"
            return model, {}, None

        def require_principal(selected, *_args):
            if selected.activity_id == "other":
                raise ValueError("APPLICATION_WORKFLOW_ACTIVITY_NOT_ASSIGNED")

        with mock.patch.object(owner, "connect_postgres") as connect, \
                mock.patch.object(service, "_prepare", return_value=AccessDecision("Reader", False)), \
                mock.patch.object(service, "_recheck_authority"), \
                mock.patch.object(service, "_context", return_value={"metadata_revision": 4}), \
                mock.patch.object(service, "_activity", side_effect=activity_model), \
                mock.patch.object(service, "_assignment", side_effect=resolve), \
                mock.patch.object(service, "_current_assignment", return_value=(None, None, "issuer")), \
                mock.patch.object(service, "_require_assignment_principal", side_effect=require_principal), \
                mock.patch.object(service, "_worklist_resolution", side_effect=resolve_flow):
            db = connect.return_value.__enter__.return_value
            query = db.execute.return_value
            query.fetchone.return_value = {"now": now}
            from itertools import islice
            portal = db.cursor.return_value.__enter__.return_value
            def open_cursor():
                pending = iter(rows)
                portal.fetchmany.side_effect = lambda size: list(islice(pending, size))
                return portal
            db.cursor.return_value.__enter__.side_effect = open_cursor
            rows = [first, elsewhere, next_visible]
            page = service.worklist(self.scope, **kwargs)
            self.assertEqual([item["activityId"] for item in page["items"]], ["first"])
            self.assertEqual(page["nextCursor"], {"afterOccurrenceId": first["occurrence_id"],
                "afterActivityId": "first"})

            rows = [elsewhere, next_visible]
            page = service.worklist(self.scope, **kwargs, after_occurrence_id=first["occurrence_id"],
                                    after_activity_id="first")
            self.assertEqual([item["activityId"] for item in page["items"]], ["next"])
            self.assertIsNone(page["nextCursor"])
            parameters = portal.execute.call_args.args[1]
            self.assertEqual((parameters["after_occurrence"], parameters["after_activity"]),
                             (first["occurrence_id"], "first"))

            rows = [elsewhere]
            self.assertEqual(service.worklist(self.scope, **kwargs), {"items": [], "nextCursor": None})
            self.assertEqual(service.worklist(self.scope, include_blocked=True, **kwargs),
                             {"items": [], "blockedItems": [], "nextCursor": None})

            rows = [blocked, elsewhere, next_visible]
            page = service.worklist(self.scope, include_blocked=True, **kwargs)
            self.assertEqual(page, {"items": [], "blockedItems": [{
                "occurrenceId": blocked["occurrence_id"], "activityId": "blocked",
                "flowId": "blocked", "name": "blocked", "reason": "SelectionMetadataChanged",
                "flowName": "Regional planning", "occurrenceStartedAt": now.isoformat(),
            }], "nextCursor": {"afterOccurrenceId": blocked["occurrence_id"], "afterActivityId": "blocked"}})
            self.assertEqual([item["activityId"] for item in service.worklist(self.scope, **kwargs)["items"]],
                             ["next"])

            rows = [{**first, "status": "Blocked"}, {**next_visible, "status": "Ready"}]
            page = service.worklist(self.scope, include_waiting=True, **kwargs)
            self.assertEqual(page, {"items": [], "waitingItems": [{
                "occurrenceId": first["occurrence_id"], "activityId": "first",
                "flowId": "flow", "name": "first", "reason": "DependencyPending",
                "flowName": "Regional planning", "occurrenceStartedAt": now.isoformat(),
            }], "nextCursor": {"afterOccurrenceId": first["occurrence_id"], "afterActivityId": "first"}})

            with mock.patch.object(owner, "_MAX_WORKLIST_SCAN", 1):
                for rows in ([first, elsewhere], [elsewhere, next_visible]):
                    with self.assertRaisesRegex(ValueError, "^APPLICATION_WORKFLOW_WORKLIST_SEARCH_INCOMPLETE$"):
                        service.worklist(self.scope, **kwargs)

            # Sparse eligible work can occur after several bounded fetches.
            rows = [elsewhere] * 250 + [first, next_visible]
            portal.fetchmany.reset_mock()
            page = service.worklist(self.scope, **kwargs)
            self.assertEqual([item["activityId"] for item in page["items"]], ["first"])
            self.assertEqual(page["nextCursor"]["afterActivityId"], "first")
            self.assertEqual([c.args[0] for c in portal.fetchmany.call_args_list], [2, 101, 101, 101])
            query.fetchall.assert_not_called()
            db.cursor.return_value.__exit__.assert_called_with(None, None, None)

            # A corrupt definition/assignment must fail and close the portal,
            # never be mistaken for an unavailable principal or a complete list.
            rows = [first]
            with mock.patch.object(service, "_assignment", side_effect=ValueError("CORRUPT_ASSIGNMENT")):
                with self.assertRaisesRegex(ValueError, "^CORRUPT_ASSIGNMENT$"):
                    service.worklist(self.scope, **kwargs)
            self.assertIs(db.cursor.return_value.__exit__.call_args.args[0], ValueError)

    def test_worklist_reuse_preserves_role_assignment_selection_and_request_boundaries(self):
        from dataclasses import replace
        from itertools import islice
        from types import SimpleNamespace

        service = self.service(VerifiedIdentity("issuer", "worker"))
        now = datetime.now(timezone.utc)
        first = replace(activity("c" * 64), activity_id="first")
        second = replace(first, activity_id="second")
        review = replace(first, activity_id="review", kind="Review")
        other = replace(first, activity_id="other",
            assignment_ref=replace(first.assignment_ref, assignment_id="someone-else"))
        model = SimpleNamespace(name="Forecast", activities=(first, second, review, other))
        def row(ordinal, activity_id, flow="flow"):
            return {"occurrence_id": f"{ordinal:032x}", "activity_id": activity_id,
                "flow_id": flow, "flow_state_token": "a" * 64, "flow_digest": "b" * 64,
                "state_token": "c" * 64, "occurrence_state_token": "d" * 64,
                "occurrence_started_at": now}
        eligible = True
        def assignment(_db, _scope, selected, members, **_kwargs):
            if members != {"Entity": ["CH"]}:
                raise ValueError("APPLICATION_WORKFLOW_SELECTION_NOT_ASSIGNED")
            if not eligible or selected.kind == "Review" or selected.assignment_ref.assignment_id == "someone-else":
                raise ValueError("APPLICATION_WORKFLOW_ACTIVITY_NOT_ASSIGNED")
            return {"assignmentId": "prepare"}
        def flow(_db, _scope, selected, *_args):
            return model, {"Entity": ["CH" if selected["flow_id"] == "flow" else "DE"]}, None
        with mock.patch.object(owner, "connect_postgres") as connect, \
                mock.patch.object(service, "_prepare", return_value=AccessDecision("Reader", False)), \
                mock.patch.object(service, "_recheck_authority"), \
                mock.patch.object(service, "_context", return_value={"metadata_revision": 4}), \
                mock.patch.object(service, "_worklist_resolution", side_effect=flow), \
                mock.patch.object(service, "_assignment", side_effect=assignment) as resolve:
            db = connect.return_value.__enter__.return_value
            db.execute.return_value.fetchone.return_value = {"now": now}
            portal = db.cursor.return_value.__enter__.return_value
            def open_cursor():
                pending = iter(rows)
                portal.fetchmany.side_effect = lambda size: list(islice(pending, size))
                return portal
            db.cursor.return_value.__enter__.side_effect = open_cursor
            rows = [row(1, "first"), row(2, "second"), row(3, "review"), row(4, "other")]
            result = service.worklist(self.scope, available_functions=set())
            self.assertEqual([r["activityId"] for r in result["items"]], ["first", "second"])
            self.assertEqual(resolve.call_count, 3)
            self.assertIsNot(result["items"][0]["assignmentResolution"], result["items"][1]["assignmentResolution"])
            rows.append(row(5, "first", "different-selection"))
            with self.assertRaisesRegex(ValueError, "^APPLICATION_WORKFLOW_SELECTION_NOT_ASSIGNED$"):
                service.worklist(self.scope, available_functions=set())
            rows.pop()
            eligible = False
            self.assertEqual(service.worklist(self.scope, available_functions=set()), {"items": [], "nextCursor": None})

    def test_worklist_authorizes_before_opening_the_business_snapshot(self):
        service = self.service(VerifiedIdentity("issuer", "worker"))
        with mock.patch.object(owner, "connect_postgres") as connect, \
                mock.patch.object(service, "_prepare", side_effect=AccessDenied("APPLICATION_GRANT_REQUIRED")) as authorize:
            with self.assertRaisesRegex(AccessDenied, "^APPLICATION_GRANT_REQUIRED$"):
                service.worklist(self.scope, available_functions=set())
            connect.assert_called_once()
            authority = connect.return_value.__enter__.return_value
            authority.execute.assert_called_once_with("SET TRANSACTION READ ONLY")
            authorize.assert_called_once_with(authority, self.scope, "read", owner.WORKLIST)

    def test_task_projection_withholds_blocked_artifacts_and_preserves_integrity_errors(self):
        db = _Db({"now": datetime.now(timezone.utc)})
        identity = VerifiedIdentity("issuer", "worker")
        check = owner.workflow_activity_task_visible_in_transaction
        with mock.patch.object(PostgresApplicationWorkflowOccurrences, "_occurrence"), \
                mock.patch.object(PostgresApplicationWorkflowOccurrences, "_occurrence_model") as read_model, \
                mock.patch.object(PostgresApplicationWorkflowOccurrences, "_activity"), \
                mock.patch.object(PostgresApplicationWorkflowOccurrences, "_context", return_value={"metadata_revision": 2}), \
                mock.patch.object(owner.PostgresAccessChecker, "current_groups_in_transaction", return_value=()), \
                mock.patch.object(PostgresApplicationWorkflowOccurrences, "_assignment") as assignment, \
                mock.patch.object(owner, "resolve_selection_in_transaction", return_value={"members": {}}) as selection:
            self.assertTrue(check(db, self.scope, identity, "0" * 32, "prepare"))
            assignment.reset_mock()
            selection.side_effect = ValueError("CUBE_SELECTION_METADATA_STALE")
            self.assertFalse(check(db, self.scope, identity, "0" * 32, "prepare", skip_unresolved=True))
            assignment.assert_not_called()
            read_model.side_effect = ValueError("APPLICATION_WORKFLOW_CURRENT_UNAVAILABLE")
            self.assertFalse(check(db, self.scope, identity, "0" * 32, "prepare", skip_unresolved=True))
            with self.assertRaisesRegex(ValueError, "^APPLICATION_WORKFLOW_CURRENT_UNAVAILABLE$"):
                check(db, self.scope, identity, "0" * 32, "prepare")
            read_model.side_effect = ValueError("APPLICATION_WORKFLOW_PERSISTED_DIGEST_MISMATCH")
            with self.assertRaisesRegex(ValueError, "^APPLICATION_WORKFLOW_PERSISTED_DIGEST_MISMATCH$"):
                check(db, self.scope, identity, "0" * 32, "prepare", skip_unresolved=True)

    def test_assessment_revalidates_state_and_preserves_outer_access_denial(self):
        service=self.service(VerifiedIdentity("issuer","reviewer"))
        occurrence_id="a"*32
        occurrence={"occurrence_id":occurrence_id,"state_token":"b"*64}
        row={"status":"Completed","state_token":"c"*64,"operation_id":"operation"}
        stale=owner._assessment_result(occurrence_id,"prepare","Stale",
            basis="ExactNumericEffects",require_current=True,token=row["state_token"])
        args={"occurrence_id":occurrence_id,"activity_id":"prepare"}
        with mock.patch.object(owner,"connect_postgres"), \
                mock.patch.object(owner,"configure_statement_timeout"), \
                mock.patch.object(service,"_prepare",return_value=AccessDecision("Reader",False)) as prepare, \
                mock.patch.object(service,"_recheck_authority"), \
                mock.patch.object(service,"_occurrence",return_value=occurrence), \
                mock.patch.object(service,"_assessment_activity",return_value=row), \
                mock.patch.object(service,"_evaluate_assessment",return_value=stale), \
                mock.patch.object(owner,"application_state") as state:
            state.side_effect=[{"data_revision":5},{"data_revision":5}]
            self.assertEqual(stale,service.assess_evidence(self.scope,**args))
            state.side_effect=[{"data_revision":5},{"data_revision":6}]
            retry=service.assess_evidence(self.scope,**args)
            self.assertEqual("TemporarilyUnavailable",retry["state"])
            self.assertNotIn("activityStateToken",retry)
            prepare.side_effect=AccessDenied("APPLICATION_GRANT_REQUIRED")
            with self.assertRaisesRegex(AccessDenied,"APPLICATION_GRANT_REQUIRED"):
                service.assess_evidence(self.scope,**args)

    def test_assessment_uses_the_exact_event_and_link_before_any_numeric_read(self):
        service=self.service(VerifiedIdentity("issuer","reviewer"))
        occurrence={"occurrence_id":"a"*32}
        now=datetime(2026,11,18,tzinfo=timezone.utc)
        row={"status":"Completed","state_token":"b"*64,"operation_id":"completion",
             "completed_by_issuer":"issuer","completed_by_subject_id":"planner","completed_at":now}
        chosen=activity("a"*64)
        from dataclasses import replace
        chosen=replace(chosen,evidence_contract=(("kind","OperationReceipt"),("requireCurrent",True),
            ("allowedFunctions",("facts.numeric.batch",))))
        normalized={"kind":"OperationReceipt","operationId":"numeric","committedRevision":42,
                    "validator":{"id":"workflow.cube-view-numeric-receipt","version":1}}
        digest=owner._canonical_digest(normalized)
        assignment={"assignmentId":"prepare"}
        event={"actor_issuer":"issuer","actor_subject_id":"planner","created_at":now,
            "evidence":{"artifactEvidence":normalized,"assignmentResolution":assignment},
            "evidence_digest":digest,"link_digest":"x"*64,
            "validator_id":"workflow.cube-view-numeric-receipt","validator_version":1,
            "evidence_operation_id":"numeric","evidence_committed_revision":42}
        model=mock.Mock(activities=(chosen,),normalized=lambda:{"selection":{}})
        with mock.patch.object(service,"_occurrence_model",return_value=model), \
                mock.patch.object(service,"_assignment",return_value=assignment), \
                mock.patch.object(service,"_assessment_event",return_value=event) as event_read, \
                mock.patch.object(owner,"resolve_selection_in_transaction",return_value={"members":{}}), \
                mock.patch.object(owner,"assess_completed_basis",
                    return_value=("ExactNumericEffects",False)) as numeric:
            db=_Db({"now":now})
            self.assertIsNone(service._evaluate_assessment(db,self.scope,occurrence,row,
                {"metadata_revision":4},"prepare",service.identity))
            numeric.assert_not_called()
            event["link_digest"]=digest
            observed=service._evaluate_assessment(db,self.scope,occurrence,row,
                {"metadata_revision":4},"prepare",service.identity)
            self.assertEqual("UnsuitableNow",observed["suitability"])
            self.assertNotIn("evidenceOperationId",observed)
            numeric.assert_called_once()
            event_read.assert_called_with(db,self.scope,occurrence["occurrence_id"],
                "prepare","completion")

    def test_assessment_contract_is_shared_and_refuses_caller_supplied_evidence(self):
        from jsonschema import Draft202012Validator
        from epm_core.postgres_language_v2 import PostgresLanguageV2
        from epm_core.public_program_contracts import public_program_contract
        contract=public_program_contract(EVIDENCE_ASSESSMENT)
        descriptor=PostgresLanguageV2.catalog()["functions"][EVIDENCE_ASSESSMENT]
        self.assertEqual(contract["programSchema"],descriptor["programSchema"])
        self.assertEqual(contract["resultSchema"],descriptor["resultSchema"])
        valid=contract["programContract"]["examples"][0]["program"]
        Draft202012Validator(contract["programSchema"]).validate(valid)
        invalid={**valid,"arguments":{**valid["arguments"],"receiptId":"injected"}}
        self.assertFalse(Draft202012Validator(contract["programSchema"]).is_valid(invalid))
        service=self.service(VerifiedIdentity("issuer","worker"))
        with self.assertRaisesRegex(ValueError,"EVIDENCE_READ_ARGUMENTS_INVALID"):
            service.execute_program(self.scope,invalid,idempotency_key=None,
                available_functions=set())

    def test_receipt_pages_use_visible_boundaries_and_refuse_incomplete_searches(self):
        service=self.service(VerifiedIdentity("issuer","reviewer"))
        now=datetime(2026,11,18,tzinfo=timezone.utc)
        evidence={"kind":"OperationReceipt","allowedFunctions":["facts.numeric.batch"]}
        choice=mock.Mock(evidence_contract=evidence)
        args={"occurrence_id":"a"*32,"activity_id":"prepare","limit":1,
              "available_functions":{"facts.numeric.batch"}}

        def receipt(revision):
            return {"operation_id":f"receipt-{revision}",
                    "committed_revision":revision,"committed_at":now}

        def validate(_db,_scope,_identity,_activity,reference,**_kwargs):
            if reference["operationId"]=="receipt-19":
                raise ValueError("APPLICATION_WORKFLOW_EVIDENCE_UNAVAILABLE")
            self.assertIs(_kwargs["include_currentness"],True)
            return mock.Mock(normalized={"function":"facts.numeric.batch",
                                         "currentAtValidation":False},
                             current_assessment=reference["operationId"]=="receipt-20")

        with mock.patch.object(owner,"connect_postgres") as connect, \
                mock.patch.object(service,"_prepare",return_value=AccessDecision("Reader",False)), \
                mock.patch.object(service,"_recheck_authority"), \
                mock.patch.object(owner,"application_state",return_value={"metadata_revision":4}) as state, \
                mock.patch.object(service,"_occurrence",return_value={"status":"Active"}), \
                mock.patch.object(service,"_occurrence_model"), \
                mock.patch.object(service,"_activity",return_value=choice), \
                mock.patch.object(service,"_assignment"), \
                mock.patch.object(owner.PostgresApplicationWorkflows,"_validate_references",
                                  return_value={"members":{}}), \
                mock.patch.object(owner,"validate_workflow_evidence",side_effect=validate) as validation:
            db=connect.return_value.__enter__.return_value
            row=db.execute.return_value
            row.fetchone.return_value={"status":"Ready","now":now}

            row.fetchall.return_value=[receipt(20),receipt(19),receipt(18)]
            page=service.evidence_options(self.scope,**args)
            self.assertEqual(["receipt-20"],[item["selectionKey"] for item in page["items"]])
            self.assertIs(page["items"][0]["current"],True)
            self.assertEqual(20,page["nextBeforeCommittedRevision"])
            self.assertEqual(3,validation.call_count)

            row.fetchall.return_value=[receipt(19),receipt(18)]
            page=service.evidence_options(self.scope,**args,before_committed_revision=20)
            self.assertEqual(["receipt-18"],[item["selectionKey"] for item in page["items"]])
            self.assertIs(page["items"][0]["current"],False)
            self.assertIsNone(page["nextBeforeCommittedRevision"])
            self.assertEqual((20,20),db.execute.call_args.args[1][2:4])

            row.fetchall.return_value=[receipt(20),receipt(19)]
            self.assertIsNone(service.evidence_options(self.scope,**args)["nextBeforeCommittedRevision"])

            with mock.patch.object(owner,"_MAX_EVIDENCE_SCAN",1):
                with self.assertRaisesRegex(ValueError,"APPLICATION_WORKFLOW_EVIDENCE_SEARCH_INCOMPLETE"):
                    service.evidence_options(self.scope,**args)

            state.side_effect=[{"metadata_revision":4,"data_revision":8},
                               {"metadata_revision":4,"data_revision":9}]
            with self.assertRaisesRegex(ValueError,"APPLICATION_WORKFLOW_EVIDENCE_LIST_STALE"):
                service.evidence_options(self.scope,**args)

    def test_reference_validation_returns_authoritative_resolution(self):
        from epm_core.postgres_application_workflows import PostgresApplicationWorkflows
        model=mock.Mock(activities=(),normalized=lambda:{"selection":{"x":1}})
        resolved={"members":{"Entity":["CH"]},"resolutionDigest":"c"*64}
        with mock.patch(
                "epm_core.postgres_application_workflows.resolve_selection_in_transaction",
                return_value=resolved):
            self.assertIs(resolved,
                PostgresApplicationWorkflows._validate_references(
                    mock.Mock(),self.scope,model,set(),1))

    def test_review_return_invalidates_only_changed_strict_descendants(self):
        ref=AssignmentRef("owners","b"*64,"a"*64,"prepare")
        destination=(("kind","CubeView"),("viewId","view"),
            ("digest","b"*64))
        evidence=(("kind","ManualAttestation"),("statement","Done"))
        def item(identifier,kind,depends=(),return_to=None):
            return Activity(identifier,identifier,kind,depends,return_to,ref,
                destination,evidence)
        model=mock.Mock(activities=(
            item("prepare","Action"),
            item("review","Review",("prepare",),"prepare"),
            item("later","Action",("review",)),
            item("already-blocked","Action",("prepare",)),
            item("independent","Action")))
        empty={"operation_id":None,"completed_by_issuer":None,
            "completed_by_subject_id":None,"completed_at":None,
            "returned_to_activity_id":None}
        rows=[{"activity_id":"prepare","status":"Completed",**empty},
            {"activity_id":"review","status":"Ready",**empty},
            {"activity_id":"later","status":"Completed",
             **{**empty,"operation_id":"later-op"}},
            {"activity_id":"already-blocked","status":"Blocked",**empty},
            {"activity_id":"independent","status":"Completed",
             **{**empty,"operation_id":"independent-op"}}]
        target,invalidated=_review_return_invalidation(model,"review",rows)
        self.assertEqual("prepare",target)
        self.assertEqual(["later"],invalidated)

    def test_review_return_rejects_non_review_activity(self):
        model=mock.Mock(activities=(activity("a"*64),))
        with self.assertRaisesRegex(ValueError,
                "APPLICATION_WORKFLOW_RETURN_UNAVAILABLE"):
            _review_return_invalidation(model,"prepare",[])

    def test_public_dispatch_enforces_exact_keys_and_delegates(self):
        service=self.service(VerifiedIdentity("issuer","worker"))
        occurrence="a"*32
        with mock.patch.object(service,"read",return_value={"status":"Active"}) as read:
            result=service.execute_program(self.scope,{"languageVersion":2,
                "function":"application.workflow.occurrence.read",
                "arguments":{"occurrenceId":occurrence,"eventLimit":25,
                             "afterEventOrdinal":4}},
                idempotency_key=None,available_functions=set())
        self.assertEqual("Active",result["status"])
        read.assert_called_once_with(self.scope,occurrence,event_limit=25,
                                 after_event_ordinal=4,include_current_returns=False)
        with self.assertRaisesRegex(ValueError,"IDEMPOTENCY_REQUIRED"):
            service.execute_program(self.scope,{"languageVersion":2,
                "function":"application.workflow.occurrence.cancel",
                "arguments":{"occurrenceId":occurrence,
                    "expectedOccurrenceStateToken":"a"*64}},idempotency_key=None,
                available_functions=set())
        with self.assertRaisesRegex(ValueError,"READ_KEY_FORBIDDEN"):
            service.execute_program(self.scope,{"languageVersion":2,
                "function":"application.workflow.worklist","arguments":{}},
                idempotency_key="forbidden-key",available_functions=set())
        with self.assertRaisesRegex(ValueError,"READ_ARGUMENTS_INVALID"):
            service.execute_program(self.scope,{"languageVersion":2,
                "function":"application.workflow.occurrence.read",
                "arguments":{"occurrenceId":occurrence,"unknown":1}},
                idempotency_key=None,available_functions=set())
        with mock.patch.object(service,"evidence_options",
                return_value={"items":[],
                              "nextBeforeCommittedRevision":None}) as choices:
            result=service.execute_program(self.scope,{"languageVersion":2,
                "function":EVIDENCE_OPTIONS,"arguments":{
                    "occurrenceId":occurrence,"activityId":"prepare",
                    "limit":25,"beforeCommittedRevision":99}},
                idempotency_key=None,
                available_functions={"application.rule.run"})
        self.assertEqual([],result["items"])
        choices.assert_called_once_with(self.scope,occurrence_id=occurrence,
            activity_id="prepare",limit=25,before_committed_revision=99,
            available_functions={"application.rule.run"})


if __name__=="__main__":unittest.main()
