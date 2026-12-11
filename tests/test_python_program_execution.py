import json
import unittest
from dataclasses import replace
from hashlib import sha256

from epm_core.persistence_contract import ApplicationScope
from epm_core.python_program_execution import (
    BuildRecord, BuildStatus, MAX_BUILD_LOG_BYTES, PythonBuildCoordinator,
    SealedPlan, UnitCheckpoint,
    WorkflowRecord, WorkflowStatus, validate_build_artifacts,
    validate_proposed_plan, verify_plan_identity)


class Registry:
    allowed = {"facts.numeric.batch", "facts.text.batch"}

    def validate_operation(self, scope, function, arguments):
        if function not in self.allowed:
            raise ValueError("FUNCTION_UNAVAILABLE")
        if any(key.lower() in ("sql", "backend", "engine") for key in arguments):
            raise ValueError("CALLER_EXECUTION_CONTROL_FORBIDDEN")
        return dict(sorted(arguments.items()))


SCOPE = ApplicationScope("w", "a")


class Repository:
    def __init__(self): self.cas = []; self.sealed = []
    def compare_and_set(self, current, updated):
        self.cas.append((current, updated)); return True
    def store_sealed(self, current, updated, plan, *, source_map, build_log):
        self.sealed.append((current, updated, plan, source_map, build_log)); return True


class Launcher:
    def __init__(self): self.started = []; self.collected = []; self.terminated = []
    def start(self, **values): self.started.append(values)
    def collect(self, **values):
        self.collected.append(values)
        return type("Output", (), {"proposed_plan": proposed(),
            "source_map": {}, "build_log": "ok"})()
    def terminate(self, **values): self.terminated.append(values)


def proposed():
    return {"format": "openepm-python-plan-v1", "units": [
        {"name": "seed", "operations": [{"languageVersion": 2,
            "function": "facts.numeric.batch", "arguments": {"mutations": []}}]},
        {"name": "copy", "operations": [{"languageVersion": 2,
            "function": "facts.text.batch", "arguments": {"policy": "p"}}]},
    ]}


class PythonProgramExecutionTests(unittest.TestCase):
    def test_sandbox_json_is_normalized_and_sealed(self):
        plan = validate_proposed_plan(SCOPE, proposed(), registry=Registry(),
                                      compiler_version="v2-python-1")
        self.assertEqual(2, plan.unit_count)
        self.assertEqual(2, plan.operation_count)
        self.assertEqual(plan.digest, sha256(plan.canonical_bytes).hexdigest())
        self.assertEqual(plan.canonical_plan, json.loads(plan.canonical_bytes))
        verify_plan_identity(plan, plan.digest)

    def test_plan_rejects_code_sql_backend_and_noncanonical_values(self):
        cases = []
        value = proposed(); value["source"] = "print('x')"; cases.append(value)
        value = proposed(); value["units"][0]["operations"][0]["arguments"] = {"sql": "select 1"}; cases.append(value)
        value = proposed(); value["units"][0]["operations"][0]["arguments"] = {"rate": 0.1}; cases.append(value)
        value = proposed(); value["units"][0]["operations"][0]["function"] = "internal.sql"; cases.append(value)
        for value in cases:
            with self.subTest(value=value), self.assertRaises(ValueError):
                validate_proposed_plan(SCOPE, value, registry=Registry(),
                                       compiler_version="v2-python-1")

    def test_strict_plan_shape_rejects_empty_units_and_extra_operation_fields(self):
        for value in (
            {"format": "openepm-python-plan-v1", "units": []},
            {"format": "openepm-python-plan-v1", "units": [{"name": "x", "operations": []}]},
        ):
            with self.assertRaises(ValueError):
                validate_proposed_plan(SCOPE, value, registry=Registry(), compiler_version="v2-python-1")
        value = proposed(); value["units"][0]["operations"][0]["python"] = "x"
        with self.assertRaisesRegex(ValueError, "OPERATION_INVALID"):
            validate_proposed_plan(SCOPE, value, registry=Registry(), compiler_version="v2-python-1")

    def test_build_claim_fencing_and_seal(self):
        plan = validate_proposed_plan(SCOPE, proposed(), registry=Registry(), compiler_version="v2-python-1")
        record = BuildRecord(SCOPE, "a" * 32, "b" * 64, BuildStatus.ACCEPTED)
        claimed = record.ready().claim("worker-1", lease_until=100)
        self.assertEqual(1, claimed.claim_generation)
        self.assertEqual(1, claimed.attempts)
        renewed = claimed.renew("worker-1", 1, lease_until=200)
        with self.assertRaisesRegex(ValueError, "STALE_CLAIM"):
            renewed.seal("old-worker", 1, plan)
        sealed = renewed.seal("worker-1", 1, plan)
        self.assertEqual(BuildStatus.SEALED, sealed.status)
        self.assertEqual(plan.digest, sealed.plan_digest)
        self.assertIsNone(sealed.claimant)

    def test_build_cancellation_is_cooperative_and_fenced(self):
        running = BuildRecord(SCOPE, "a" * 32, "b" * 64,
            BuildStatus.ACCEPTED).ready().claim("worker-1", lease_until=100)
        requested = running.request_cancel()
        self.assertEqual(BuildStatus.CANCEL_REQUESTED, requested.status)
        with self.assertRaisesRegex(ValueError, "CANCELLED_BEFORE_SEAL"):
            requested.seal("worker-1", 1, validate_proposed_plan(
                SCOPE, proposed(), registry=Registry(), compiler_version="v2-python-1"))
        self.assertEqual(BuildStatus.CANCELLED,
                         requested.cancel_claimed("worker-1", 1).status)

    def test_artifact_bounds_and_digest_recheck(self):
        plan = validate_proposed_plan(SCOPE, proposed(), registry=Registry(), compiler_version="v2-python-1")
        raw, log = validate_build_artifacts(plan, source_map={"1": [1, 2]}, build_log="ok")
        self.assertEqual(b'{"1":[1,2]}', raw); self.assertEqual("ok", log)
        with self.assertRaisesRegex(ValueError, "BUILD_LOG_INVALID"):
            validate_build_artifacts(plan, source_map={}, build_log="x" * (MAX_BUILD_LOG_BYTES + 1))
        tampered = replace(plan, canonical_bytes=plan.canonical_bytes + b" ")
        with self.assertRaisesRegex(ValueError, "INTERNAL_DIGEST"):
            verify_plan_identity(tampered, plan.digest)
        with self.assertRaisesRegex(ValueError, "SOURCE_MAP_INVALID"):
            validate_build_artifacts(plan, source_map=[], build_log="ok")

    def test_plan_identity_rechecks_structure_canonical_bytes_counts_and_compiler(self):
        plan = validate_proposed_plan(SCOPE, proposed(), registry=Registry(),
                                      compiler_version="v2-python-1")
        changed = json.loads(plan.canonical_bytes)
        changed["units"][0]["operations"][0]["arguments"] = {
            "mutations": [{"unexpected": "effect"}]}
        for tampered, code in (
            (replace(plan, canonical_plan=changed), "CANONICAL_MISMATCH"),
            (replace(plan, unit_count=3), "COUNT_MISMATCH"),
            (replace(plan, operation_count=3), "COUNT_MISMATCH"),
            (replace(plan, compiler_version="bad compiler"), "COMPILER_INVALID"),
        ):
            with self.subTest(code=code), self.assertRaisesRegex(ValueError, code):
                verify_plan_identity(tampered, plan.digest)
        invalid_shape = json.loads(plan.canonical_bytes)
        invalid_shape["units"][0]["operations"][0]["python"] = "pass"
        with self.assertRaisesRegex(ValueError, "STRUCTURE_MISMATCH"):
            verify_plan_identity(replace(plan, canonical_plan=invalid_shape),
                                 plan.digest)

    def test_coordinator_passes_only_fixed_sandbox_controls_and_seals(self):
        repository, launcher = Repository(), Launcher()
        service = PythonBuildCoordinator(repository, launcher, Registry(),
                                         compiler_version="v2-python-1")
        accepted = BuildRecord(SCOPE, "a" * 32, "b" * 64, BuildStatus.ACCEPTED)
        ready = service.dispatch(accepted)
        self.assertFalse(launcher.started)
        running = service.claim(ready, "worker-1", lease_until=100,
            environment_id="approved-env", environment_version=3,
            capability_token="short-lived")
        self.assertEqual({"build_id", "environment_id", "environment_version",
            "capability_token", "claim_generation", "cpu_limit", "memory_mib",
            "wall_seconds"},
            set(launcher.started[0]))
        self.assertNotIn("source", launcher.started[0])
        self.assertEqual(1, launcher.started[0]["claim_generation"])
        sealed, plan = service.seal(running, "worker-1", 1,
            proposed_plan=proposed(), source_map={}, build_log="ok")
        self.assertEqual(BuildStatus.SEALED, sealed.status)
        self.assertEqual(plan.digest, repository.sealed[0][1].plan_digest)

    def test_coordinator_collects_and_seals_under_same_claim_generation(self):
        repository, launcher = Repository(), Launcher()
        service = PythonBuildCoordinator(repository, launcher, Registry(),
                                         compiler_version="v2-python-1")
        running = BuildRecord(SCOPE, "a" * 32, "b" * 64,
            BuildStatus.ACCEPTED).ready().claim("worker-1", lease_until=100)
        sealed, _ = service.collect_and_seal(running, "worker-1", 1)
        self.assertEqual(BuildStatus.SEALED, sealed.status)
        self.assertEqual({"build_id": "a" * 32, "claim_generation": 1,
                          "wall_seconds": 60}, launcher.collected[0])

    def test_coordinator_cancellation_terminates_claim_generation(self):
        repository, launcher = Repository(), Launcher()
        service = PythonBuildCoordinator(repository, launcher, Registry(),
                                         compiler_version="v2-python-1")
        running = BuildRecord(SCOPE, "a" * 32, "b" * 64,
            BuildStatus.ACCEPTED).ready().claim("worker-1", lease_until=100)
        requested = service.cancel(running)
        self.assertEqual(BuildStatus.CANCEL_REQUESTED, requested.status)
        self.assertEqual({"build_id": "a" * 32, "claim_generation": 1},
                         launcher.terminated[0])

    def test_multi_unit_workflow_reports_partial_publication(self):
        workflow = WorkflowRecord(SCOPE, "c" * 32, "a" * 32, "d" * 64, 2).start()
        workflow = workflow.checkpoint(UnitCheckpoint(1, "job-1", True, "receipt-1"))
        failed = workflow.fail()
        self.assertEqual(WorkflowStatus.PARTIALLY_PUBLISHED, failed.status)
        self.assertEqual(1, failed.committed_units)
        self.assertEqual(1, failed.remaining_units)

    def test_workflow_requires_order_and_all_receipts_to_publish(self):
        workflow = WorkflowRecord(SCOPE, "c" * 32, "a" * 32, "d" * 64, 2).start()
        with self.assertRaisesRegex(ValueError, "CHECKPOINT_ORDER"):
            workflow.checkpoint(UnitCheckpoint(2, "job-2", False))
        workflow = workflow.checkpoint(UnitCheckpoint(1, "job-1", True, "receipt-1"))
        workflow = workflow.checkpoint(UnitCheckpoint(2, "job-2", True, "receipt-2"))
        self.assertEqual(WorkflowStatus.PUBLISHED, workflow.finish().status)

    def test_cancel_after_commit_retains_partial_outcome(self):
        workflow = WorkflowRecord(SCOPE, "c" * 32, "a" * 32, "d" * 64, 2).start()
        workflow = workflow.checkpoint(UnitCheckpoint(1, "job-1", True, "receipt-1"))
        settled = workflow.request_cancel().settle_cancel()
        self.assertEqual(WorkflowStatus.PARTIALLY_PUBLISHED, settled.status)
        self.assertEqual(1, settled.remaining_units)
        self.assertEqual("receipt-1", settled.checkpoints[0].receipt_id)


if __name__ == "__main__":
    unittest.main()
