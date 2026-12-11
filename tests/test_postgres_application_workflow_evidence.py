from datetime import datetime,timezone
from hashlib import sha256
import json
import unittest
from unittest import mock

from epm_core.application_workflow import Activity,AssignmentRef
from epm_core.persistence_contract import ApplicationScope
from epm_core.postgres_access import AccessDenied, VerifiedIdentity
from epm_core.postgres_application_workflow_evidence import (
    assess_completed_basis, validate_workflow_evidence, validate_workflow_receipt_contract,
    validate_workflow_view_evidence_scope)
from epm_core.postgres_jobs import (_NUMERIC_COMPILER,_NUMERIC_PLAN_DIGEST,
                                    _canonical_digest)
from epm_core.selection_resolver import resolve_selection


class _Result:
    def __init__(self,*,one=None,many=None):self.one=one;self.many=many
    def fetchone(self):return self.one
    def fetchall(self):return self.many


class _Db:
    def __init__(self,receipt=None,effects=None,*,view=None,state=None):
        self.receipt=receipt;self.effects=effects or []
        self.view=view;self.state=state
    def execute(self,sql,_args=None):
        if "transaction_timestamp" in sql:
            return _Result(one={"now":datetime(2026,11,2,
                tzinfo=timezone.utc)})
        if "FROM epm.operation_receipt" in sql:
            return _Result(one=self.receipt)
        if "FROM epm.numeric_fact_event" in sql:
            return _Result(many=self.effects)
        if "FROM epm.saved_grid_definition" in sql:
            return _Result(one=self.view)
        if "FROM epm.application_state" in sql:
            return _Result(one=self.state)
        raise AssertionError(sql)


def assignment():return AssignmentRef("owners",1,"a"*64,"owner")


def manual():
    return Activity("prepare","Prepare","Action",(),None,assignment(),
        tuple(sorted({"kind":"CubeView","viewId":"view",
            "digest":"b"*64}.items())),
        tuple(sorted({"kind":"ManualAttestation",
            "statement":"Values checked"}.items())))


def numeric(program_digest,*,current=True):
    return Activity("write","Write","Action",(),None,assignment(),
        tuple(sorted({"kind":"Function","function":"facts.numeric.batch",
            "argumentsDigest":program_digest}.items())),
        tuple(sorted({"kind":"OperationReceipt",
            "allowedFunctions":("facts.numeric.batch",),
            "requireCurrent":current}.items())))


def rule_parent(arguments_digest,*,current=False):
    return Activity("calculate","Calculate","Action",(),None,assignment(),
        tuple(sorted({"kind":"Function","function":"application.rule.run",
            "argumentsDigest":arguments_digest}.items())),
        tuple(sorted({"kind":"OperationReceipt",
            "allowedFunctions":("application.rule.run",),
            "requireCurrent":current}.items())))


def cube_view(*,current=True,digest="b"*64):
    return Activity("write","Write","Action",(),None,assignment(),
        tuple(sorted({"kind":"CubeView","viewId":"input.view",
            "digest":digest}.items())),
        tuple(sorted({"kind":"OperationReceipt",
            "allowedFunctions":("facts.numeric.batch",),
            "requireCurrent":current}.items())))


def cube_view_definition():
    return {"format":"openepm-cube-view-v1","viewId":"input.view",
        "name":"Input view","selection":{
          "format":"openepm-cube-selection-v1","metadataRevision":4,
          "dimensions":[
            {"dimensionId":"Entity","include":{
              "kind":"members","memberIds":["CH"]},"exclude":None},
            {"dimensionId":"Scenario","include":{
              "kind":"member","memberId":"Actual"},"exclude":None}]},
        "layout":{"pages":[],"rows":["Entity"],"columns":["Scenario"],
          "filters":[]},"dataSource":{"kind":"raw","resultKey":None},
        "suppression":{"missing":False,"zero":False},"pageSize":100}


class _RuleDb:
    def __init__(self):
        self.arguments_digest="a"*64;self.workflow_id="1"*32
        self.operation={"languageVersion":2,"function":"facts.numeric.batch",
            "arguments":{"mutations":[{"members":{"Metric":"A"},
                "kind":"set","amount":"7","expectedChangeId":""}]}}
        self.program_digest=_canonical_digest(self.operation)
        self.plan={"units":[{"name":"write",
            "operations":[self.operation]}]}
        self.plan_digest=sha256(json.dumps(self.plan,sort_keys=True,
            separators=(",",":"),ensure_ascii=True).encode("ascii")).hexdigest()
        self.parent_receipt={"status":"Published",
            "function":"application.rule.run","workflowId":self.workflow_id,
            "ruleId":"generic.rule","stateToken":"e"*64,
            "argumentsDigest":self.arguments_digest,
            "planDigest":self.plan_digest,"childReceipts":["child-job"],
            "committedRevision":30}
        self.parent={"workflow_id":self.workflow_id,"status":"published",
            "request_digest":"b"*64,"subject_id":"subject",
            "rule_id":"generic.rule","rule_state_token":"e"*64,
            "result":{"unitCount":1,"argumentsDigest":self.arguments_digest,
                "checkpoints":[{"ordinal":1,"jobId":"child-job",
                    "committed":True,"receiptId":"child-job"}]},
            "sealed_plan":self.plan,"plan_digest":self.plan_digest,
            "publication_operation_id":None,"program_digest":"c"*64,
            "published_revision":12,"expected_metadata_revision":1,
            "expected_policy_revision":2,"expected_schema_epoch":3}
        self.state={"metadata_revision":1,"policy_revision":2,"schema_epoch":3}
        self.publication={"state_token":"e"*64,"status":"Active","program_digest":"c"*64,
                          "definition_kind":"ApplicationRule"}

    def execute(self,sql,_args=None):
        if "FROM epm.operation_receipt o" in sql:
            return _Result(one={"operation_id":self.workflow_id,
                "command_digest":"b"*64,"actor_id":"subject",
                "committed_revision":30,"result":self.parent_receipt,
                "function_name":None,"normalized_program":None,
                "compiler_version":None,"program_digest":None,
                "plan_digest":None,"status":None,"receipt_revision":None,
                "job_result":None,"subject_id":None})
        if "FROM epm.application_rule_workflow\n" in sql:
            return _Result(one=self.parent)
        if "FROM epm.application_rule_workflow_child" in sql:
            return _Result(many=[{"unit_ordinal":1,"job_id":"child-job",
                "function_name":"facts.numeric.batch","status":"published",
                "normalized_program":self.operation,
                "program_digest":self.program_digest,
                "plan_digest":"d"*64,"receipt_revision":29,
                "subject_id":"subject","command_digest":self.program_digest,
                "actor_id":"subject","committed_revision":29,
                "receipt_result":{"status":"Published"}}])
        if "FROM epm.job_dependency" in sql:
            return _Result(many=[])
        if "FROM epm.application_state" in sql:
            return _Result(one=self.state)
        if "FROM epm.expression_rule_definition" in sql:
            return _Result(one=self.publication)
        raise AssertionError(sql)


class WorkflowEvidenceTests(unittest.TestCase):
    def test_authoring_receipt_contract_matches_fixed_destination_validator(self):
        for kind, function, source_kind, allowed, valid in (
            ('Function', 'facts.numeric.batch', None, ['facts.numeric.batch'], True),
            ('Function', 'application.rule.run', None, ['application.rule.run'], True),
            ('Function', 'application.rule.run', None, ['facts.numeric.batch'], False),
            ('Function', 'facts.expression.calculate', None, ['facts.expression.calculate'], False),
            ('CubeView', None, 'raw', ['facts.numeric.batch'], True),
            ('CubeView', None, 'calculated', ['facts.expression.calculate'], True),
            ('CubeView', None, 'raw', ['facts.expression.calculate'], False),
            ('CubeView', None, 'combined', ['facts.expression.calculate'], False),
            ('Artifact', None, None, ['application.rule.run'], False),
        ):
            destination = {'kind': kind, 'function': function}
            with self.subTest(kind=kind, source=source_kind, function=function, allowed=allowed):
                if valid:
                    validate_workflow_receipt_contract(destination, allowed, view_source_kind=source_kind)
                else:
                    with self.assertRaisesRegex(ValueError, '^APPLICATION_WORKFLOW_RECEIPT_CONTRACT_UNSUPPORTED$'):
                        validate_workflow_receipt_contract(destination, allowed, view_source_kind=source_kind)

    def setUp(self):
        self.scope=ApplicationScope("workspace","application")
        self.identity=VerifiedIdentity("issuer","subject")
        patch=mock.patch("epm_core.postgres_application_workflow_evidence.authorize_coordinates")
        self.check_coordinates=patch.start()
        self.addCleanup(patch.stop)
        resolver = mock.patch('epm_core.postgres_application_workflow_evidence.resolve_selection_in_transaction',
                              side_effect=self.resolve_view)
        resolver.start()
        self.addCleanup(resolver.stop)

    @staticmethod
    def resolve_view(_db, _scope, selection, metadata_revision, **_options):
        dims = ['Entity', 'Scenario']
        return resolve_selection(selection, metadata_revision=metadata_revision, active_dimensions=dims,
            members={'Entity': {'CH': 'CH', 'US': 'US'}, 'Scenario': {'Actual': 'Actual'}},
            relationships={axis: [] for axis in dims}, placement_relationships={axis: [] for axis in dims},
            attributes={axis: {} for axis in dims}, attribute_types={axis: {} for axis in dims}, member_lists={})

    def test_manual_attestation_uses_configured_statement_server_actor_and_time(self):
        result=validate_workflow_evidence(_Db(),self.scope,self.identity,
            manual(),{"kind":"ManualAttestation","confirmed":True})
        self.assertEqual("workflow.manual-attestation",result.validator_id)
        self.assertEqual({"issuer":"issuer","subjectId":"subject"},
                         result.normalized["actor"])
        self.assertNotIn("statement",result.normalized)
        with self.assertRaisesRegex(ValueError,"EVIDENCE_INVALID"):
            validate_workflow_evidence(_Db(),self.scope,self.identity,manual(),
                {"kind":"ManualAttestation","confirmed":True,
                 "statement":"Caller text"})

    def test_numeric_receipt_requires_coordinate_read_before_lookup_of_effects(self):
        db,activity,receipt=self.fixture()
        evidence={"kind":"OperationReceipt","operationId":receipt["operation_id"]}
        self.check_coordinates.side_effect=AccessDenied("DIMENSIONAL_SCOPE_DENIED")
        with mock.patch.object(db,"execute",wraps=db.execute) as execute:
            with self.assertRaisesRegex(ValueError,"^APPLICATION_WORKFLOW_EVIDENCE_UNAVAILABLE$"):
                validate_workflow_evidence(db,self.scope,self.identity,activity,evidence)
        self.assertTrue(self.check_coordinates.called)
        self.assertFalse(any("FROM epm.numeric_fact_event" in call.args[0]
                             for call in execute.call_args_list))

    def fixture(self,*,current=True):
        program={"version":1,"function":"facts.numeric.batch","mutations":[
            {"members":{"Entity":"CH","Scenario":"Actual"},
             "kind":"set","amount":"7",
             "expectedChangeId":""}]}
        digest=_canonical_digest(program);revision=12
        result={"changedCount":1,"payloadDigest":"c"*64}
        job_result={"changedCount":1,"committedRevision":revision}
        receipt={"operation_id":"1"*32,"command_digest":digest,
            "actor_id":"subject","committed_revision":revision,
            "result":result,"function_name":"facts.numeric.batch",
            "normalized_program":program,"compiler_version":_NUMERIC_COMPILER,
            "program_digest":digest,"plan_digest":_NUMERIC_PLAN_DIGEST,
            "status":"published","receipt_revision":revision,
            "job_result":job_result,"subject_id":"subject"}
        effect={"line_ordinal":1,"kind":"set","present":True,
            "resulting_amount":7,"change_id":"12:1",
            "committed_revision":revision,
            "members":{"Entity":"CH","Scenario":"Actual"},
            "current_present":True,"current_amount":7,
            "current_change_id":"12:1" if current else "13:1",
            "current_revision":revision if current else 13}
        return _Db(receipt,[effect]),numeric(digest),receipt

    @staticmethod
    def resolved(*,entity="CH"):
        return {"format":"openepm-resolved-selection-v1",
            "metadataRevision":4,
            "members":{"Entity":[entity],"Scenario":["Actual"]},
            "placements":{"Entity":[],"Scenario":[]},
            "memberListPins":[],"resolutionDigest":"e"*64}

    def test_numeric_job_receipt_is_authoritative_and_current_by_coordinate(self):
        db,activity,receipt=self.fixture()
        evidence=validate_workflow_evidence(db,self.scope,self.identity,activity,
            {"kind":"OperationReceipt","operationId":receipt["operation_id"]})
        self.assertEqual("workflow.numeric-job-receipt",evidence.validator_id)
        self.assertEqual(12,evidence.evidence_committed_revision)
        self.assertEqual(receipt["program_digest"],
                         evidence.normalized["programDigest"])

    def test_later_write_to_touched_coordinate_is_stale_but_history_can_validate(self):
        db,activity,receipt=self.fixture(current=False)
        request={"kind":"OperationReceipt",
                 "operationId":receipt["operation_id"]}
        with self.assertRaisesRegex(ValueError,"EVIDENCE_NOT_CURRENT"):
            validate_workflow_evidence(db,self.scope,self.identity,activity,
                                       request)
        historical=numeric(receipt["program_digest"],current=False)
        result=validate_workflow_evidence(db,self.scope,self.identity,
                                          historical,request)
        self.assertFalse(result.normalized["currentAtValidation"])

    def test_numeric_listing_observes_currentness_without_changing_the_certificate(self):
        for is_current in (True,False):
            db,_,receipt=self.fixture(current=is_current)
            activity=numeric(receipt["program_digest"],current=False)
            request={"kind":"OperationReceipt","operationId":receipt["operation_id"]}
            completion=validate_workflow_evidence(db,self.scope,self.identity,activity,request)
            listed=validate_workflow_evidence(db,self.scope,self.identity,activity,request,
                include_currentness=True)
            self.assertIs(listed.current_assessment,is_current)
            self.assertIsNone(completion.current_assessment)
            self.assertEqual((completion.digest,completion.normalized),
                             (listed.digest,listed.normalized))

    def test_caller_cannot_declare_function_or_result_and_unknown_family_fails(self):
        db,activity,receipt=self.fixture()
        with self.assertRaisesRegex(ValueError,"EVIDENCE_INVALID"):
            validate_workflow_evidence(db,self.scope,self.identity,activity,
                {"kind":"OperationReceipt","operationId":receipt["operation_id"],
                 "function":"facts.numeric.batch"})
        row=dict(receipt,function_name="unsupported.function")
        with self.assertRaises(ValueError):
            validate_workflow_evidence(_Db(row,db.effects),self.scope,
                self.identity,activity,{"kind":"OperationReceipt",
                    "operationId":receipt["operation_id"]})

    def test_application_rule_parent_receipt_proves_complete_child_chain(self):
        db=_RuleDb();activity=rule_parent(db.arguments_digest)
        evidence=validate_workflow_evidence(db,self.scope,self.identity,activity,
            {"kind":"OperationReceipt","operationId":db.workflow_id})
        self.assertEqual("workflow.application-rule-parent-receipt",
                         evidence.validator_id)
        self.assertEqual(30,evidence.evidence_committed_revision)
        self.assertEqual("child-job",
            evidence.normalized["childReceipts"][0]["operationId"])
        self.assertFalse(evidence.normalized["currentAtValidation"])
        module="epm_core.postgres_application_workflow_evidence."
        with mock.patch(module+"resolution_context",return_value={}), \
                mock.patch(module+"current_state") as lifecycle:
            for is_current in (True,False):
                lifecycle.return_value={"executable":is_current}
                listed=validate_workflow_evidence(db,self.scope,self.identity,activity,
                    {"kind":"OperationReceipt","operationId":db.workflow_id},
                    include_currentness=True)
                self.assertIs(listed.current_assessment,is_current)
                self.assertEqual((evidence.digest,evidence.normalized),
                                 (listed.digest,listed.normalized))
                self.assertEqual(assess_completed_basis(db,self.scope,self.identity,
                    activity,evidence),("RulePublication",is_current))

            lifecycle.return_value={"executable":True}
            required=rule_parent(db.arguments_digest,current=True)
            reference={"kind":"OperationReceipt","operationId":db.workflow_id}
            accepted=validate_workflow_evidence(db,self.scope,self.identity,required,reference)
            db.publication["state_token"]="7"*64
            self.assertEqual(assess_completed_basis(db,self.scope,self.identity,
                required,accepted),("RulePublication",False))
            with self.assertRaisesRegex(ValueError,"^APPLICATION_WORKFLOW_EVIDENCE_NOT_CURRENT$"):
                validate_workflow_evidence(db,self.scope,self.identity,required,reference)
            db.parent_receipt["childReceipts"]=["different-child"]
            self.assertIsNone(assess_completed_basis(db,self.scope,self.identity,required,accepted))

    def test_application_rule_parent_receipt_rejects_destination_mismatch(self):
        db=_RuleDb();activity=rule_parent("f"*64)
        with self.assertRaisesRegex(ValueError,"RECEIPT_MISMATCH"):
            validate_workflow_evidence(db,self.scope,self.identity,activity,
                {"kind":"OperationReceipt","operationId":db.workflow_id})

    def test_cube_view_receipt_proves_exact_resolved_effect_scope(self):
        db,_,receipt=self.fixture()
        db.view={"definition":cube_view_definition(),"canonical_digest":"b"*64,
            "metadata_revision":4}
        db.state={"metadata_revision":4}
        evidence=validate_workflow_evidence(db,self.scope,self.identity,
            cube_view(),{"kind":"OperationReceipt",
                "operationId":receipt["operation_id"]},
            resolved_selection=self.resolved())
        self.assertEqual("workflow.cube-view-numeric-receipt",
                         evidence.validator_id)
        self.assertEqual(1,evidence.normalized["effectCount"])
        self.assertEqual("e"*64,
            evidence.normalized["selectionResolutionDigest"])
        for metadata,is_current in ((4,True),(5,False)):
            db.state={"metadata_revision":metadata}
            listed=validate_workflow_evidence(db,self.scope,self.identity,
                cube_view(current=False),{"kind":"OperationReceipt",
                    "operationId":receipt["operation_id"]},
                resolved_selection=self.resolved(),include_currentness=True)
            self.assertIs(listed.current_assessment,is_current)
            self.assertFalse(listed.normalized["currentAtValidation"])

    def test_cube_view_receipt_rejects_effect_outside_scope_or_wrong_view(self):
        db,_,receipt=self.fixture()
        db.view={"definition":cube_view_definition(),"canonical_digest":"b"*64,
            "metadata_revision":4}
        request={"kind":"OperationReceipt",
                 "operationId":receipt["operation_id"]}
        with self.assertRaisesRegex(ValueError,"VIEW_SCOPE_MISMATCH"):
            validate_workflow_evidence(db,self.scope,self.identity,
                cube_view(current=False),request,
                resolved_selection=self.resolved(entity="US"))
        with self.assertRaisesRegex(ValueError,"VIEW_MISMATCH"):
            validate_workflow_evidence(db,self.scope,self.identity,
                cube_view(current=False,digest="f"*64),request,
                resolved_selection=self.resolved())

    def test_cube_view_receipt_refuses_member_excluded_from_saved_view(self):
        db, _, receipt = self.fixture()
        definition = cube_view_definition()
        entity = definition['selection']['dimensions'][0]
        entity['include'] = {'kind': 'members', 'memberIds': ['CH', 'US']}
        entity['exclude'] = {'kind': 'member', 'memberId': 'CH'}
        db.view = {'definition': definition, 'canonical_digest': 'b' * 64, 'metadata_revision': 4}
        workflow = self.resolved()
        workflow['members']['Entity'] = ['CH', 'US']
        with self.assertRaisesRegex(ValueError, '^APPLICATION_WORKFLOW_EVIDENCE_VIEW_SCOPE_MISMATCH$'):
            validate_workflow_evidence(db, self.scope, self.identity, cube_view(current=False),
                {'kind': 'OperationReceipt', 'operationId': receipt['operation_id']},
                resolved_selection=workflow)

        entity['exclude']['memberId'] = 'US'
        accepted = validate_workflow_evidence(db, self.scope, self.identity, cube_view(current=False),
            {'kind': 'OperationReceipt', 'operationId': receipt['operation_id']},
            resolved_selection=self.resolved())
        self.assertEqual(accepted.normalized['effectCount'], 1)

    def test_calculated_view_preflight_preserves_exact_resolution_binding(self):
        definition = cube_view_definition()
        definition['dataSource'] = {'kind': 'calculated', 'resultKey': 'reviewed-result'}
        view = {'definition': definition, 'canonical_digest': 'b' * 64,
                'metadata_revision': 4, 'source_kind': 'calculated'}
        destination = dict(cube_view().destination)
        resolved = self.resolve_view(None, self.scope, definition['selection'], 4)
        validate_workflow_view_evidence_scope(None, self.scope, view, destination, resolved, require_current=True)
        with self.assertRaisesRegex(ValueError, '^APPLICATION_WORKFLOW_EVIDENCE_VIEW_SCOPE_MISMATCH$'):
            validate_workflow_view_evidence_scope(None, self.scope, view, destination,
                {**resolved, 'resolutionDigest': 'e' * 64}, require_current=True)
        definition['selection']['dimensions'][0]['include'] = {'kind': 'member', 'memberId': 'missing'}
        with self.assertRaisesRegex(ValueError, '^APPLICATION_WORKFLOW_EVIDENCE_VIEW_SCOPE_MISMATCH$'):
            validate_workflow_view_evidence_scope(None, self.scope, view, destination, resolved, require_current=True)

    def test_cube_view_receipt_requires_server_resolved_selection(self):
        db,_,receipt=self.fixture()
        request={"kind":"OperationReceipt",
                 "operationId":receipt["operation_id"]}
        with self.assertRaisesRegex(ValueError,"SCOPE_REQUIRED"):
            validate_workflow_evidence(db,self.scope,self.identity,
                cube_view(),request)


if __name__=="__main__":unittest.main()
