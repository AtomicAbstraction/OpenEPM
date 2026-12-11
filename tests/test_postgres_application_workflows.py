import unittest
from unittest import mock

from epm_core.persistence_contract import ApplicationScope
from epm_core.postgres_access import VerifiedIdentity
from epm_core.postgres_application_workflows import (
    ACTIVATE,DEACTIVATE,FUNCTIONS,LIST,READ,SAVE,
    PostgresApplicationWorkflows,catalog)


class PostgresApplicationWorkflowsTests(unittest.TestCase):
    def setUp(self):
        self.scope=ApplicationScope("workspace","application")
        self.identity=VerifiedIdentity("issuer","subject")
        self.service=object.__new__(PostgresApplicationWorkflows)
        self.service.dsn="unused";self.service.identity=self.identity

    def test_catalog_is_generic_receipt_backed_and_bounded(self):
        functions=catalog()
        self.assertEqual(set(functions),set(FUNCTIONS))
        for function in (SAVE,ACTIVATE,DEACTIVATE):
            self.assertTrue(functions[function]["idempotencyRequired"])
            self.assertEqual("admin",functions[function]["permission"])
        for function in (READ,LIST):
            self.assertFalse(functions[function]["idempotencyRequired"])
            self.assertEqual("read",functions[function]["permission"])
        serialized=str(functions).lower()
        for domain in ("planning","forecast","consolidation","intercompany"):
            self.assertNotIn(domain,serialized)

    def test_scope_setup_uses_fixed_positive_budgets(self):
        db=object()
        with mock.patch(
                "epm_core.postgres_application_workflows.configure_lock_wait") as lock, \
             mock.patch(
                "epm_core.postgres_application_workflows.configure_statement_timeout") as timeout, \
             mock.patch(
                "epm_core.postgres_application_workflows.PostgresNumericFactStore._set_scope") as set_scope:
            PostgresApplicationWorkflows._scope(db,self.scope)
        lock.assert_called_once_with(db);timeout.assert_called_once_with(db,5000)
        set_scope.assert_called_once_with(db,self.scope)

    def test_program_shape_rejects_caller_sql_and_unknown_function(self):
        with self.assertRaisesRegex(ValueError,
                                    "APPLICATION_WORKFLOW_PROGRAM_INVALID"):
            self.service.execute(self.scope,{"languageVersion":2,
                "function":SAVE,"arguments":{},"sql":"select 1"},
                idempotency_key="request-0001",available_functions=set())
        with self.assertRaisesRegex(ValueError,
                                    "APPLICATION_WORKFLOW_PROGRAM_INVALID"):
            self.service.execute(self.scope,{"languageVersion":2,
                "function":"planning.taskflow.save","arguments":{}},
                idempotency_key="request-0001",available_functions=set())

    def test_reads_reject_idempotency_keys_before_database_access(self):
        with self.assertRaisesRegex(ValueError,
                           "APPLICATION_WORKFLOW_IDEMPOTENCY_UNEXPECTED"):
            self.service.execute(self.scope,{"languageVersion":2,
                "function":READ,"arguments":{"flowId":"flow"}},
                idempotency_key="request-0001")

    def test_activation_changes_require_an_existing_token_before_database_access(self):
        with mock.patch("epm_core.postgres_application_workflows.connect_postgres") as connect:
            for function in (ACTIVATE, DEACTIVATE):
                with self.subTest(function=function):
                    with self.assertRaisesRegex(ValueError, "^APPLICATION_WORKFLOW_STATE_TOKEN_INVALID$"):
                        self.service.execute(self.scope, {"languageVersion": 2, "function": function,
                            "arguments": {"flowId": "missing", "expectedStateToken": None,
                                "expectedMetadataRevision": 1, "expectedPolicyRevision": 2,
                                "expectedSchemaEpoch": 3}}, idempotency_key="request-0001")
            connect.assert_not_called()

    def test_function_catalog_is_server_owned_and_excludes_self_recursion(self):
        with self.assertRaisesRegex(ValueError,"FUNCTION_CATALOG_REQUIRED"):
            PostgresApplicationWorkflows._functions(None)
        self.assertEqual(frozenset({"application.rule.run"}),
            PostgresApplicationWorkflows._functions(
            {"application.rule.run",SAVE,ACTIVATE}))

    def test_reference_validation_binds_current_application_rule_and_digest(self):
        assignment_row={"active_version":1}
        artifact_row={"digest":"d"*64}
        db=mock.Mock()
        db.execute.side_effect=[
            mock.Mock(fetchone=lambda:assignment_row),
            mock.Mock(fetchone=lambda:artifact_row),
        ]
        ref=mock.Mock(assignment_set_id="set",version=1,digest="a"*64,
                      assignment_id="owner")
        activity=mock.Mock(assignment_ref=ref,destination=tuple(sorted({
            "kind":"Artifact","artifactKind":"ApplicationRule",
            "artifactId":"close.rule","stateToken":"b"*64,
            "digest":"d"*64}.items())),
            evidence_contract=(('kind','ManualAttestation'),('statement','Done')))
        model=mock.Mock(activities=(activity,),normalized=lambda:{"selection":{}})
        with mock.patch(
                "epm_core.postgres_application_workflows.resolve_selection_in_transaction",
                return_value={}), mock.patch(
                "epm_core.postgres_application_workflows.PostgresApplicationAssignments._verified",
                return_value=mock.Mock(assignments=(mock.Mock(
                    assignment_id="owner"),))):
            PostgresApplicationWorkflows._validate_references(
                db,self.scope,model,{"application.rule.read"},1)
        artifact_sql=db.execute.call_args_list[1].args[0]
        self.assertIn("expression_rule_definition",artifact_sql)
        self.assertEqual(("workspace","application","close.rule","b"*64,
                          "application.rule.plan"),
                         db.execute.call_args_list[1].args[1])

    def test_reference_validation_binds_published_calculated_member(self):
        assignment_row={"active_version":1}
        artifact_row={"digest":"d"*64}
        db=mock.Mock()
        db.execute.side_effect=[
            mock.Mock(fetchone=lambda:assignment_row),
            mock.Mock(fetchone=lambda:artifact_row),
        ]
        ref=mock.Mock(assignment_set_id="set",version=1,digest="a"*64,
                      assignment_id="owner")
        activity=mock.Mock(assignment_ref=ref,destination=tuple(sorted({
            "kind":"Artifact","artifactKind":"CalculatedMember",
            "artifactId":"margin.calculated","stateToken":"b"*64,
            "digest":"d"*64}.items())),evidence_contract=(
                ('kind','ManualAttestation'),('statement','Done')))
        model=mock.Mock(activities=(activity,),normalized=lambda:{"selection":{}})
        with mock.patch(
                "epm_core.postgres_application_workflows.resolve_selection_in_transaction",
                return_value={}), mock.patch(
                "epm_core.postgres_application_workflows.PostgresApplicationAssignments._verified",
                return_value=mock.Mock(assignments=(mock.Mock(
                    assignment_id="owner"),))):
            PostgresApplicationWorkflows._validate_references(db,self.scope,
                model,{"calculated.member.read"},1)
        artifact_sql=db.execute.call_args_list[1].args[0]
        self.assertIn("expression_rule_definition",artifact_sql)
        self.assertEqual(("workspace","application","margin.calculated","b"*64,
                          "calculated.member.definition"),
                         db.execute.call_args_list[1].args[1])

    def test_reference_validation_binds_schedule_family(self):
        for kind,function,stored,table in (
                ("ApplicationSchedule","schedule.read",None,
                 "application_schedule_definition"),):
            db=mock.Mock();db.execute.side_effect=[
                mock.Mock(fetchone=lambda:{"active_version":1}),
                mock.Mock(fetchone=lambda:{"digest":"d"*64})]
            ref=mock.Mock(assignment_set_id="set",version=1,digest="a"*64,
                          assignment_id="owner")
            activity=mock.Mock(assignment_ref=ref,destination=tuple(sorted({
                "kind":"Artifact","artifactKind":kind,"artifactId":"nightly",
                "stateToken":"b"*64,"digest":"d"*64}.items())),evidence_contract=(
                    ('kind','ManualAttestation'),('statement','Done')))
            model=mock.Mock(activities=(activity,),
                            normalized=lambda:{"selection":{}})
            with mock.patch(
                    "epm_core.postgres_application_workflows.resolve_selection_in_transaction",
                    return_value={}), mock.patch(
                    "epm_core.postgres_application_workflows.PostgresApplicationAssignments._verified",
                    return_value=mock.Mock(assignments=(mock.Mock(
                        assignment_id="owner"),))):
                PostgresApplicationWorkflows._validate_references(
                    db,self.scope,model,{function},1)
            sql=db.execute.call_args_list[1].args[0]
            self.assertIn(table,sql)
            expected=("workspace","application","nightly","b"*64)
            if stored is not None:expected=(*expected,stored)
            self.assertEqual(expected,db.execute.call_args_list[1].args[1])

    def test_new_legacy_sequence_artifact_reference_is_retired_before_lookup(self):
        db=mock.Mock();db.execute.return_value=mock.Mock(fetchone=lambda:{"active_version":1})
        ref=mock.Mock(assignment_set_id="set",version=1,digest="a"*64,
                      assignment_id="owner")
        activity=mock.Mock(assignment_ref=ref,destination=tuple(sorted({
            "kind":"Artifact","artifactKind":"ApplicationSequence",
            "artifactId":"old-sequence","stateToken":"b"*64,
            "digest":"d"*64}.items())),evidence_contract=(
                ('kind','ManualAttestation'),('statement','Done')))
        model=mock.Mock(activities=(activity,),normalized=lambda:{"selection":{}})
        with mock.patch(
                "epm_core.postgres_application_workflows.resolve_selection_in_transaction",
                return_value={}), mock.patch(
                "epm_core.postgres_application_workflows.PostgresApplicationAssignments._verified",
                return_value=mock.Mock(assignments=(mock.Mock(
                    assignment_id="owner"),))):
            with self.assertRaisesRegex(ValueError,"APPLICATION_FUNCTION_RETIRED"):
                PostgresApplicationWorkflows._validate_references(
                    db,self.scope,model,{"rules.numeric_sequence.read"},1)
        self.assertEqual(db.execute.call_count,1)

    def test_new_legacy_sequence_function_or_receipt_reference_is_retired(self):
        ref=mock.Mock(assignment_set_id="set",version=1,digest="a"*64,
                      assignment_id="owner")
        for destination,evidence,functions in (
                ({"kind":"Function","function":"rules.numeric_sequence.run",
                  "argumentsDigest":"b"*64},
                 {"kind":"ManualAttestation","statement":"Done"},
                 {"rules.numeric_sequence.run"}),
                ({"kind":"Function","function":"application.rule.read",
                  "argumentsDigest":"b"*64},
                 {"kind":"OperationReceipt","allowedFunctions":[
                    "rules.numeric_sequence.run"]},
                 {"application.rule.read","rules.numeric_sequence.run"})):
            with self.subTest(destination=destination,evidence=evidence):
                db=mock.Mock();db.execute.return_value=mock.Mock(
                    fetchone=lambda:{"active_version":1})
                activity=mock.Mock(assignment_ref=ref,
                    destination=tuple(sorted(destination.items())),
                    evidence_contract=tuple(sorted(evidence.items())))
                model=mock.Mock(activities=(activity,),
                    normalized=lambda:{"selection":{}})
                with mock.patch(
                        "epm_core.postgres_application_workflows.resolve_selection_in_transaction",
                        return_value={}), mock.patch(
                        "epm_core.postgres_application_workflows.PostgresApplicationAssignments._verified",
                        return_value=mock.Mock(assignments=(mock.Mock(
                            assignment_id="owner"),))):
                    with self.assertRaisesRegex(ValueError,"APPLICATION_FUNCTION_RETIRED"):
                        PostgresApplicationWorkflows._validate_references(
                            db,self.scope,model,functions,1)
                self.assertEqual(db.execute.call_count,1)

    def test_artifact_reference_requires_authorized_exact_read(self):
        db=mock.Mock()
        db.execute.return_value=mock.Mock(fetchone=lambda:{"active_version":1})
        ref=mock.Mock(assignment_set_id="set",version=1,digest="a"*64,
                      assignment_id="owner")
        activity=mock.Mock(assignment_ref=ref,destination=tuple(sorted({
            "kind":"Artifact","artifactKind":"CalculatedMember",
            "artifactId":"margin.calculated","version":2,
            "digest":"d"*64}.items())),evidence_contract=(
                ('kind','ManualAttestation'),('statement','Done')))
        model=mock.Mock(activities=(activity,),normalized=lambda:{"selection":{}})
        with mock.patch(
                "epm_core.postgres_application_workflows.resolve_selection_in_transaction",
                return_value={}), mock.patch(
                "epm_core.postgres_application_workflows.PostgresApplicationAssignments._verified",
                return_value=mock.Mock(assignments=(mock.Mock(
                    assignment_id="owner"),))):
            with self.assertRaisesRegex(ValueError,
                    "APPLICATION_WORKFLOW_FUNCTION_UNAVAILABLE"):
                PostgresApplicationWorkflows._validate_references(
                    db,self.scope,model,set(),1)


if __name__=="__main__":unittest.main()
