"""Receipt-backed current lifecycle for domain-neutral workflows.

The repository stores one current workflow definition per stable flow ID.  It
does not execute activities or validate completion evidence; those state-machine
boundaries are separate so merely saving a definition can never create business
effects.
"""
from __future__ import annotations

import re
from collections.abc import Collection

from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

from .application_workflow import (
    FORMAT, ApplicationWorkflow, compile_application_workflow, workflow_definition_schema)
from .current_object_contract import (
    STATE_TOKEN_PATTERN, new_state_token, require_state_token)
from .persistence_contract import ApplicationScope
from .postgres_access import PostgresAccessChecker,VerifiedIdentity,assert_nonowner_role
from .postgres_application_assignments import PostgresApplicationAssignments
from .postgres_application_workflow_evidence import (
    validate_workflow_receipt_contract, validate_workflow_view_evidence_scope)
from .postgres_connection import connect_postgres
from .postgres_definition_lifecycle import (
    governance_revisions, read_governance_definition, read_governance_definition_page)
from .postgres_jobs import _canonical_digest
from .postgres_numeric_store import PostgresNumericFactStore
from .postgres_processing_limits import configure_lock_wait,configure_statement_timeout
from .postgres_selection_preview import resolve_selection_in_transaction
from .selection_contract import FORMAT as SELECTION_FORMAT, structural_schema_definitions

RETIRED_SEQUENCE_FUNCTIONS = frozenset((
    "rules.numeric_sequence.read", "rules.numeric_sequence.list",
    "rules.numeric_sequence.run"))


SAVE="application.workflow.save"
ACTIVATE="application.workflow.activate"
DEACTIVATE="application.workflow.deactivate"
READ="application.workflow.read"
LIST="application.workflow.list"
MUTATIONS=frozenset((SAVE,ACTIVATE,DEACTIVATE))
READS=frozenset((READ,LIST))
FUNCTIONS=MUTATIONS|READS
_ID=re.compile(r"[A-Za-z0-9][A-Za-z0-9._:@/-]{0,299}\Z")
_KEY=re.compile(r"[A-Za-z0-9._-]{8,128}\Z")


def workflow_program_contract(function: str) -> dict:
    from .metadata_read_contract import read_contract, read_example
    from .postgres_numeric_catalog import obj

    identifier = {"type": "string", "pattern": "^" + _ID.pattern.removesuffix(r"\Z") + r"(?![\s\S])"}
    token = {"type": "string", "pattern": "^" + STATE_TOKEN_PATTERN.pattern.removesuffix(r"\Z") + r"(?![\s\S])"}
    nullable_identifier = {"anyOf": [identifier, {"type": "null"}]}
    revision = {"type": "integer", "minimum": 0}
    revisions = {"metadataRevision": revision, "policyRevision": revision, "schemaEpoch": revision}
    expected = dict.fromkeys(("expectedMetadataRevision", "expectedPolicyRevision", "expectedSchemaEpoch"), revision)
    definition = {"$ref": "#/$defs/workflowDefinition"}
    summary = {"flowId": identifier, "stateToken": token, "definitionDigest": token,
               "status": {"enum": ["Saved", "Active"]}}
    flow_id = "example-workflow"
    example_token = "a" * 64

    if function in READS:
        observed = {**revisions, "commitRevision": revision}
        record = {**summary, "name": {"type": "string", "minLength": 1, "maxLength": 200},
            "definition": definition, "updatedAt": {"type": "string"},
            "updatedBy": obj({"issuer": {"type": "string"}, "subjectId": {"type": "string"}})}
        if function == READ:
            arguments = obj({"flowId": identifier})
            result = obj({**record, **observed})
            examples = [read_example(function, {"flowId": flow_id},
                name="Read the exact current workflow",
                binding="Replace example-workflow with a flowId from the same application's authorized list.")]
        else:
            arguments = obj({"limit": {**revision, "minimum": 1, "maximum": 100},
                "afterFlowId": nullable_identifier, "collectionToken": token,
                "query": {"type": "string", "maxLength": 200,
                    "description": "Literal case-insensitive substring of workflow name or ID across the authorized collection. Keep the exact query when continuing a page."},
                "status": summary["status"]}, [])
            result = obj({"workflows": {"type": "array", "maxItems": 100, "items": obj(record)},
                "nextAfterFlowId": nullable_identifier, "collectionToken": token, **observed})
            examples = [read_example(function, {"limit": 1}, name="Read the first workflow page",
                binding="Choose a currently readable application from discovery."),
                read_example(function, {"limit": 1, "afterFlowId": flow_id, "collectionToken": example_token},
                    name="Continue the same workflow collection",
                    binding="Copy nextAfterFlowId and collectionToken from the previous page and keep any status filter. A null cursor ends the list."),
                read_example(function, {"limit": 20, "status": "Active"},
                    name="Find active workflows to start",
                    binding="Choose a currently readable application. Read an exact active definition before proposing a start."),
                read_example(function, {"limit": 20, "status": "Active", "query": "review"},
                    name="Find a published workflow by name or ID",
                    binding="Search covers the authorized collection, not only a previously loaded page. Copy nextAfterFlowId and collectionToken while retaining the exact query and status. Percent and underscore are literal characters.")]
    else:
        pins = dict.fromkeys(expected, 1)
        if function == SAVE:
            arguments = obj({"definition": definition, **expected,
                "expectedStateToken": {"anyOf": [token, {"type": "null"}]}}, ["definition", *expected])
            example_definition = {"format": FORMAT, "workspaceId": "example-workspace",
                "applicationId": "example-application", "flowId": flow_id, "name": "Review inputs",
                "selection": {"format": SELECTION_FORMAT, "metadataRevision": 1, "dimensions": [
                    {"dimensionId": "custom-axis", "include": {"kind": "member", "memberId": "member-a"},
                     "exclude": None}]},
                "activities": [{"activityId": "check", "name": "Check inputs", "kind": "Action",
                    "dependsOn": [], "returnTo": None, "assignmentRef": {
                        "assignmentSetId": "example-assignment", "stateToken": example_token,
                        "digest": example_token, "assignmentId": "review"},
                    "destination": {"kind": "CubeView", "viewId": "example-view", "digest": example_token},
                    "evidenceContract": {"kind": "ManualAttestation", "statement": "I checked the selected inputs."}}]}
            create = {"definition": example_definition, **pins}
            binding = ("Bind the routed scope, complete current cube selection and revision pins. Use the active "
                       "assignment's stateToken, definitionDigest and exact assignmentId. Bind destination.viewId "
                       "and digest to gridId and canonicalDigest from the saved view read.")
            examples = [read_example(function, create, name="Save a new workflow definition", binding=binding),
                read_example(function, {**create, "expectedStateToken": example_token},
                    name="Replace the exact current workflow definition",
                    binding=binding + " Use the exact current definition and stateToken from application.workflow.read.")]
        else:
            arguments = obj({"flowId": identifier, "expectedStateToken": token, **expected})
            examples = [read_example(function, {"flowId": flow_id, "expectedStateToken": example_token, **pins},
                name="Activate the exact saved workflow" if function == ACTIVATE else "Deactivate the exact active workflow",
                binding="Use the flowId, stateToken and revision pins from an exact current workflow read.")]
        result = obj({**summary, **revisions, "status": {"const": "Active" if function == ACTIVATE else "Saved"},
            "operationId": {"type": "string", "pattern": "^" + _KEY.pattern.removesuffix(r"\Z") + r"(?![\s\S])"}})
    definitions = ({**structural_schema_definitions(),
                    "workflowDefinition": workflow_definition_schema(include_retired=function in READS)}
        if function in READS or function == SAVE else None)
    contract = read_contract(function, arguments, result, owner="PostgresApplicationWorkflows",
        examples=examples, definitions=definitions, semantic_rules=[
            "The native owner checks complete current selection grain, exact assignment and destination references, and valid activity dependencies on Save.",
            "Save leaves the workflow Saved. Activate and Deactivate change availability for new occurrences and advance the policy revision.",
            "An active workflow occurrence blocks replacement. Occurrence start separately checks current references, access and the active workflow token.",
            "Reads and list pages return definitions and revision pins from the same database snapshot.",
            *(["Current dimensional READ covers the workflow selection, linked assignment sets and saved-view destinations before a complete definition is returned. Protected and absent definitions share the same unavailable outcome. Protected list continuations bind the current actor and scope."] if function in READS else []),
            "ApplicationSequence references can describe existing history. Current authoring requires a currently supported destination.",
            *(["Every operation-receipt choice must match a current fixed-core validator for the activity destination. "
                "APPLICATION_WORKFLOW_RECEIPT_CONTRACT_UNSUPPORTED means the workflow needs a supported evidence condition.",
                "A receipt-backed saved view must resolve to the workflow selection. Read the current view and review its "
                "effective members after APPLICATION_WORKFLOW_EVIDENCE_VIEW_SCOPE_MISMATCH."]
                if function in (SAVE, ACTIVATE) else []),
            *(
                ["List accepts status Active or Saved. The filter applies before pagination, and continuation keeps the same filter."]
                if function == LIST else []
            ),
        ])
    if function in READS:
        contract["programSchema"].pop("$defs")
    elif function == SAVE:
        contract["resultSchema"].pop("$defs")
    contract["programContract"]["recovery"] = (
        "Restart list discovery after APPLICATION_WORKFLOW_COLLECTION_CHANGED. For a stale write or unavailable reference, "
        "read the current definition and dependency pins before proposing a new intent. Retry the exact signed packet "
        "to recover an unanswered operation. After admission expires, current administrators can recover its "
        "original receipt only if it committed.")
    return contract


def catalog() -> dict:
    common={"previewRequired":False,"workClass":"short",
            "requiredCapabilities":[]}
    revisions={"expectedMetadataRevision":"current metadata revision",
        "expectedPolicyRevision":"current policy revision",
        "expectedSchemaEpoch":"current schema epoch"}
    mutation={**common,"permission":"admin","idempotencyRequired":True}
    read={**common,"permission":"read","idempotencyRequired":False}
    functions = {
        SAVE:{**mutation,"mode":"current_workflow_write","arguments":{
            "definition":"canonical application-task-flow v2",
            **revisions},"optionalArguments":{"expectedStateToken":
            "required to replace current workflow"},
            "result":"current workflow and state token"},
        ACTIVATE:{**mutation,"mode":"atomic_policy_write","arguments":{
            "flowId":"stable workflow ID","expectedStateToken":
            "current workflow state token",**revisions},
            "result":"active current workflow and fresh state token"},
        DEACTIVATE:{**mutation,"mode":"atomic_policy_write","arguments":{
            "flowId":"stable workflow ID",
            "expectedStateToken":"current workflow state token",
            **revisions},"result":"saved current workflow and fresh state token"},
        READ:{**read,"mode":"read","arguments":{"flowId":"stable workflow ID"},
            "result":"verified current workflow definition"},
        LIST:{**read,"mode":"read","arguments":{},"optionalArguments":{
            "limit":"1-100","afterFlowId":"keyset cursor",
            "status":"optional Active or Saved workflow filter",
            "query":"optional literal case-insensitive name or ID substring, up to 200 characters",
            "collectionToken":"collection pin returned by the previous page"},
            "result":"bounded latest workflow definitions"}}
    return {function: {**entry, **workflow_program_contract(function)}
            for function, entry in functions.items()}


def _identifier(value: object) -> str:
    if type(value) is not str or _ID.fullmatch(value) is None:
        raise ValueError("APPLICATION_WORKFLOW_FLOW_ID_INVALID")
    return value


def _revision(value: object,code: str) -> int:
    if type(value) is not int or value<0:raise ValueError(code)
    return value


def _program(value: object) -> tuple[str,dict]:
    if (type(value) is not dict
            or set(value)!={"languageVersion","function","arguments"}
            or value.get("languageVersion")!=2
            or value.get("function") not in FUNCTIONS
            or type(value.get("arguments")) is not dict):
        raise ValueError("APPLICATION_WORKFLOW_PROGRAM_INVALID")
    return value["function"],value["arguments"]


class PostgresApplicationWorkflows:
    def __init__(self,dsn: str,*,identity: VerifiedIdentity):
        if not isinstance(identity,VerifiedIdentity):
            raise ValueError("A verified identity is required")
        assert_nonowner_role(dsn,"epm_runtime",(
            "application_workflow_definition",
            "application_workflow_assignment_pin"))
        self.dsn,self.identity=dsn,identity

    @staticmethod
    def _scope(db,scope: ApplicationScope) -> None:
        if not isinstance(scope,ApplicationScope):
            raise ValueError("APPLICATION_WORKFLOW_SCOPE_INVALID")
        configure_lock_wait(db);configure_statement_timeout(db,5000)
        PostgresNumericFactStore._set_scope(db,scope)

    @staticmethod
    def _context(db,scope: ApplicationScope,*,lock: bool) -> dict:
        row=db.execute("""SELECT s.metadata_revision,s.policy_revision,
            s.schema_epoch,s.commit_revision,s.processing_mode,
            a.status application_status
            FROM epm.application_state s JOIN epm.application a
              USING(workspace_id,application_id)
            WHERE s.workspace_id=%s AND s.application_id=%s"""+
            (" FOR UPDATE OF s" if lock else ""),
            (scope.workspace_id,scope.application_id)).fetchone()
        if row is None:raise ValueError("APPLICATION_UNAVAILABLE")
        return row

    @staticmethod
    def _assert_context(state: dict,metadata: int,policy: int,schema: int)->None:
        if (state["metadata_revision"]!=metadata
                or state["policy_revision"]!=policy
                or state["schema_epoch"]!=schema):
            raise ValueError("APPLICATION_WORKFLOW_STALE_CONTEXT")

    @staticmethod
    def _verified(scope: ApplicationScope,row: dict)->ApplicationWorkflow:
        try:model=compile_application_workflow(row["definition"])
        except (TypeError,ValueError) as error:
            raise ValueError(
                "APPLICATION_WORKFLOW_PERSISTED_DEFINITION_INVALID") from error
        if (model.scope!=scope or model.flow_id!=row["flow_id"]
                or model.digest!=row["definition_digest"]):
            raise ValueError("APPLICATION_WORKFLOW_PERSISTED_DIGEST_MISMATCH")
        return model

    @staticmethod
    def _functions(value: Collection[str] | None)->frozenset[str]:
        if (value is None or isinstance(value,(str,bytes))
                or any(type(item) is not str for item in value)):
            raise ValueError("APPLICATION_WORKFLOW_FUNCTION_CATALOG_REQUIRED")
        return frozenset(value)-FUNCTIONS

    @classmethod
    def _validate_references(cls,db,scope: ApplicationScope,
            model: ApplicationWorkflow,available_functions: Collection[str],
            metadata_revision: int, *, validate_receipt_contracts: bool = False) -> dict:
        functions=cls._functions(available_functions)
        selection=model.normalized()["selection"]
        resolved=resolve_selection_in_transaction(db,scope,selection,
                                                  metadata_revision)
        assignment_cache={}
        for activity in model.activities:
            ref=activity.assignment_ref
            key=(ref.assignment_set_id,ref.state_token,ref.digest)
            if key not in assignment_cache:
                row=db.execute("""SELECT *
                    FROM epm.application_assignment_definition
                    WHERE workspace_id=%s AND application_id=%s
                      AND assignment_set_id=%s AND state_token=%s
                      AND definition_digest=%s AND status='Active'""",(scope.workspace_id,
                    scope.application_id,*key)).fetchone()
                if row is None:
                    raise ValueError("APPLICATION_WORKFLOW_ASSIGNMENT_UNAVAILABLE")
                assignment_cache[key]=PostgresApplicationAssignments._verified(
                    scope,row)
            if ref.assignment_id not in {
                    item.assignment_id for item in assignment_cache[key].assignments}:
                raise ValueError("APPLICATION_WORKFLOW_ASSIGNMENT_UNAVAILABLE")
            destination=dict(activity.destination)
            view=None
            if destination["kind"]=="CubeView":
                view=db.execute("""SELECT canonical_digest,definition,metadata_revision,
                    definition#>>'{dataSource,kind}' AS source_kind
                    FROM epm.saved_grid_definition WHERE workspace_id=%s
                      AND application_id=%s AND grid_id=%s""",(
                    scope.workspace_id,scope.application_id,
                    destination["viewId"])).fetchone()
                if view is None or view["canonical_digest"]!=destination["digest"]:
                    raise ValueError("APPLICATION_WORKFLOW_VIEW_UNAVAILABLE")
            elif destination["kind"]=="Artifact":
                kind=destination["artifactKind"]
                if kind=="ApplicationSequence":
                    # Decoding old workflow history remains valid; new/current
                    # references cannot target the retired public owner.
                    raise ValueError("APPLICATION_FUNCTION_RETIRED")
                read_function={
                    "ApplicationRule":"application.rule.read",
                    "CalculatedMember":"calculated.member.read",
                    "ApplicationSequence":"rules.numeric_sequence.read",
                    "ApplicationSchedule":"schedule.read"}[kind]
                if read_function not in functions:
                    raise ValueError("APPLICATION_WORKFLOW_FUNCTION_UNAVAILABLE")
                if kind=="ApplicationSchedule":
                    artifact=db.execute("""SELECT definition_digest digest
                        FROM epm.application_schedule_definition
                        WHERE workspace_id=%s AND application_id=%s
                          AND schedule_id=%s AND state_token=%s
                          AND status='Active'""",(
                        scope.workspace_id,scope.application_id,
                        destination["artifactId"],
                        destination["stateToken"])).fetchone()
                else:
                    stored_function={
                        "ApplicationRule":"application.rule.plan",
                        "CalculatedMember":"calculated.member.definition",
                        "ApplicationSequence":"rules.numeric_sequence.template"
                    }[kind]
                    artifact=db.execute("""SELECT program_digest digest
                        FROM epm.expression_rule_definition
                        WHERE workspace_id=%s AND application_id=%s
                          AND rule_id=%s AND state_token=%s AND status='Active'
                          AND program->>'function'=%s""",(
                        scope.workspace_id,scope.application_id,
                        destination["artifactId"],destination["stateToken"],
                        stored_function)).fetchone()
                if (artifact is None or artifact["digest"]!=destination["digest"]):
                    raise ValueError("APPLICATION_WORKFLOW_ARTIFACT_UNAVAILABLE")
            elif destination["function"] in RETIRED_SEQUENCE_FUNCTIONS:
                raise ValueError("APPLICATION_FUNCTION_RETIRED")
            elif destination["function"] not in functions:
                raise ValueError("APPLICATION_WORKFLOW_FUNCTION_UNAVAILABLE")
            evidence=dict(activity.evidence_contract)
            if evidence["kind"]=="OperationReceipt":
                if RETIRED_SEQUENCE_FUNCTIONS.intersection(evidence["allowedFunctions"]):
                    raise ValueError("APPLICATION_FUNCTION_RETIRED")
                if not set(evidence["allowedFunctions"])<=functions:
                    raise ValueError("APPLICATION_WORKFLOW_FUNCTION_UNAVAILABLE")
                if validate_receipt_contracts:
                    validate_workflow_receipt_contract(destination,evidence["allowedFunctions"],
                        view_source_kind=view["source_kind"] if view is not None else None)
                    if view is not None:
                        validate_workflow_view_evidence_scope(db,scope,view,destination,resolved,
                            require_current=evidence["requireCurrent"])
        return resolved

    @staticmethod
    def _result(scope: ApplicationScope,row: dict)->dict:
        model=PostgresApplicationWorkflows._verified(scope,row)
        return {"flowId":model.flow_id,"stateToken":row["state_token"],
            "name":model.name,"definition":row["definition"],
            "definitionDigest":model.digest,
            "status":row["status"],
            "updatedBy":{"issuer":row["updater_issuer"],
                       "subjectId":row["updater_subject_id"]},
            "updatedAt":row["updated_at"].isoformat()}

    def execute(self,scope: ApplicationScope,program: object,*,
            idempotency_key: str|None=None,
            available_functions: Collection[str]|None=None,replay_only: bool=False)->dict|None:
        function,args=_program(program)
        if function in READS:
            if idempotency_key is not None or replay_only:
                raise ValueError("APPLICATION_WORKFLOW_IDEMPOTENCY_UNEXPECTED")
            return self.read_program(scope,program)
        if type(idempotency_key) is not str or _KEY.fullmatch(idempotency_key) is None:
            raise ValueError("APPLICATION_WORKFLOW_IDEMPOTENCY_KEY_INVALID")
        revisions={"expectedMetadataRevision","expectedPolicyRevision",
                   "expectedSchemaEpoch"}
        if function==SAVE:
            required={"definition",*revisions}
            if set(args) not in (required,required|{"expectedStateToken"}):
                raise ValueError("APPLICATION_WORKFLOW_ARGUMENTS_INVALID")
            model=compile_application_workflow(args["definition"])
            if not isinstance(scope,ApplicationScope) or model.scope!=scope:
                raise ValueError("APPLICATION_WORKFLOW_SCOPE_MISMATCH")
            flow_id=model.flow_id;expected_token=args.get("expectedStateToken")
        else:
            if set(args)!={"flowId","expectedStateToken",*revisions}:
                raise ValueError("APPLICATION_WORKFLOW_ARGUMENTS_INVALID")
            flow_id=_identifier(args["flowId"]);model=None
            expected_token=args["expectedStateToken"]
        if function != SAVE or expected_token is not None:
            require_state_token(expected_token,error="APPLICATION_WORKFLOW_STATE_TOKEN_INVALID")
        metadata=_revision(args["expectedMetadataRevision"],
            "APPLICATION_WORKFLOW_METADATA_REVISION_INVALID")
        policy=_revision(args["expectedPolicyRevision"],
            "APPLICATION_WORKFLOW_POLICY_REVISION_INVALID")
        schema=_revision(args["expectedSchemaEpoch"],
            "APPLICATION_WORKFLOW_SCHEMA_EPOCH_INVALID")
        command_digest=_canonical_digest({"scope":[scope.workspace_id,
            scope.application_id],"identity":[self.identity.issuer,
            self.identity.subject_id],"program":program})
        with connect_postgres(self.dsn,row_factory=dict_row) as db:
          with db.transaction():
            if replay_only:db.execute("SET TRANSACTION READ ONLY")
            self._scope(db,scope);PostgresAccessChecker.lock_workspace(db,scope.workspace_id)
            state=None if replay_only else self._context(db,scope,lock=True)
            PostgresAccessChecker.check_in_transaction(db,self.identity,scope,"write")
            PostgresAccessChecker.check_in_transaction(db,self.identity,scope,"admin")
            prior=db.execute("""SELECT command_digest,actor_id,result
                FROM epm.operation_receipt WHERE workspace_id=%s
                  AND application_id=%s AND operation_id=%s""",(
                scope.workspace_id,scope.application_id,idempotency_key)).fetchone()
            if prior:
                if prior["command_digest"]!=command_digest or prior["actor_id"]!=self.identity.subject_id:
                    raise ValueError("APPLICATION_WORKFLOW_IDEMPOTENCY_CONFLICT")
                return prior["result"]
            if replay_only:return None
            if state["application_status"]!="Active" or state["processing_mode"]!="Active":
                raise ValueError("APPLICATION_NOT_WRITABLE")
            self._assert_context(state,metadata,policy,schema)
            current=db.execute("""SELECT * FROM epm.application_workflow_definition
                WHERE workspace_id=%s AND application_id=%s AND flow_id=%s
                FOR UPDATE""",(scope.workspace_id,scope.application_id,flow_id)).fetchone()
            if ((current is None)!=(expected_token is None)
                    or current is not None and current["state_token"]!=expected_token):
                raise ValueError("STALE_APPLICATION_WORKFLOW_STATE_TOKEN")
            if function==SAVE and current is not None and db.execute(
                    """SELECT 1 FROM epm.application_workflow_occurrence
                       WHERE workspace_id=%s AND application_id=%s AND flow_id=%s
                         AND status='Active' LIMIT 1""",(scope.workspace_id,
                         scope.application_id,flow_id)).fetchone() is not None:
                raise ValueError("APPLICATION_WORKFLOW_ACTIVE_OCCURRENCES")
            if function==ACTIVATE and current["status"]=="Active":
                raise ValueError("APPLICATION_WORKFLOW_ALREADY_ACTIVE")
            if function==DEACTIVATE and current["status"]!="Active":
                raise ValueError("APPLICATION_WORKFLOW_NOT_ACTIVE")
            if function==SAVE:
                assert model is not None
                self._validate_references(db,scope,model,available_functions,metadata,
                                          validate_receipt_contracts=True)
                definition=model.normalized();digest=model.digest;name=model.name;status="Saved"
            else:
                if function==ACTIVATE:
                    model=self._verified(scope,current)
                    self._validate_references(db,scope,model,available_functions,metadata,
                                              validate_receipt_contracts=True)
                definition=current["definition"];digest=current["definition_digest"]
                name=current["name"];status="Active" if function==ACTIVATE else "Saved"
            commit=state["commit_revision"]+1
            next_policy=state["policy_revision"]+(function!=SAVE)
            token=new_state_token()
            result={"operationId":idempotency_key,"flowId":flow_id,
                "stateToken":token,"status":status,"definitionDigest":digest,
                "metadataRevision":metadata,"policyRevision":next_policy,
                "schemaEpoch":schema}
            db.execute("""UPDATE epm.application_state SET policy_revision=%s,
                commit_revision=%s WHERE workspace_id=%s AND application_id=%s""",
                (next_policy,commit,scope.workspace_id,scope.application_id))
            db.execute("""INSERT INTO epm.operation_receipt(workspace_id,
                application_id,operation_id,command_digest,actor_id,
                committed_revision,result) VALUES(%s,%s,%s,%s,%s,%s,%s)""",(
                scope.workspace_id,scope.application_id,idempotency_key,
                command_digest,self.identity.subject_id,commit,Jsonb(result)))
            db.execute("""INSERT INTO epm.application_workflow_definition(
                workspace_id,application_id,flow_id,state_token,status,name,
                definition,definition_digest,updated_operation_id,
                updater_issuer,updater_subject_id)
                VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
                ON CONFLICT(workspace_id,application_id,flow_id)
                DO UPDATE SET state_token=EXCLUDED.state_token,
                  status=EXCLUDED.status,name=EXCLUDED.name,
                  definition=EXCLUDED.definition,
                  definition_digest=EXCLUDED.definition_digest,
                  updated_operation_id=EXCLUDED.updated_operation_id,
                  updater_issuer=EXCLUDED.updater_issuer,
                  updater_subject_id=EXCLUDED.updater_subject_id,
                  updated_at=transaction_timestamp()""",(scope.workspace_id,
                scope.application_id,flow_id,token,status,name,Jsonb(definition),
                digest,idempotency_key,self.identity.issuer,
                self.identity.subject_id))
            if function==SAVE:
                db.execute("""DELETE FROM epm.application_workflow_assignment_pin
                    WHERE workspace_id=%s AND application_id=%s AND flow_id=%s""",
                    (scope.workspace_id,scope.application_id,flow_id))
                for item in model.activities:
                    db.execute("""INSERT INTO epm.application_workflow_assignment_pin(
                        workspace_id,application_id,flow_id,activity_id,
                        assignment_set_id,assignment_state_token,assignment_digest,
                        assignment_id) VALUES(%s,%s,%s,%s,%s,%s,%s,%s)""",(
                        scope.workspace_id,scope.application_id,flow_id,
                        item.activity_id,item.assignment_ref.assignment_set_id,
                        item.assignment_ref.state_token,item.assignment_ref.digest,
                        item.assignment_ref.assignment_id))
            return result

    def read_program(self,scope: ApplicationScope,program: object)->dict:
        function,args=_program(program)
        if function not in READS:
            raise ValueError("APPLICATION_WORKFLOW_READ_FUNCTION_INVALID")
        with connect_postgres(self.dsn,row_factory=dict_row) as db:
          with db.transaction():
            db.execute("SET TRANSACTION READ ONLY");self._scope(db,scope)
            access = PostgresAccessChecker.check_in_transaction(
                db,self.identity,scope,"read",function=function)
            if function==READ:
                if set(args)!={"flowId"}:
                    raise ValueError("APPLICATION_WORKFLOW_ARGUMENTS_INVALID")
                row = read_governance_definition(db, scope, 'Workflow', _identifier(args['flowId']),
                    identity=self.identity, function=function, access=access)
                if row is None:raise ValueError("APPLICATION_WORKFLOW_UNAVAILABLE")
                return {**self._result(scope, row), **governance_revisions(row)}
            if set(args)-{"limit","afterFlowId","collectionToken","status","query"}:
                raise ValueError("APPLICATION_WORKFLOW_ARGUMENTS_INVALID")
            limit=args.get("limit",100);after=args.get("afterFlowId")
            if type(limit) is not int or not 1<=limit<=100:
                raise ValueError("APPLICATION_WORKFLOW_LIST_LIMIT_INVALID")
            if after is not None:_identifier(after)
            status = args.get("status")
            if "status" in args and status not in ("Saved", "Active"):
                raise ValueError("APPLICATION_WORKFLOW_LIST_STATUS_INVALID")
            query = args.get("query")
            if "query" in args and (type(query) is not str or len(query) > 200 or "\x00" in query):
                raise ValueError("APPLICATION_WORKFLOW_LIST_QUERY_INVALID")
            if query:
                try:
                    query.encode('utf-8')
                except UnicodeEncodeError as error:
                    raise ValueError("APPLICATION_WORKFLOW_LIST_QUERY_INVALID") from error
            page, token, revisions = read_governance_definition_page(
                db, scope, 'Workflow', after=after, limit=limit, status=status,
                query=query or None,
                identity=self.identity, function=function, access=access)
            if "collectionToken" in args and args["collectionToken"]!=token:
                raise ValueError("APPLICATION_WORKFLOW_COLLECTION_CHANGED")
            values=[self._result(scope,row) for row in page[:limit]]
            return {"workflows":values,"collectionToken":token,
                "nextAfterFlowId":(values[-1]["flowId"] if len(page)>limit else None),
                **revisions}
