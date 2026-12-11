import { useTransferStatusObserver } from "./useTransferStatusObserver";
import { buildIsPending } from "./python-authoring";
import { useEffect, useState } from "react";
import { request } from "./api";
import { authoringContextKey, pythonDiagnostics } from "./python-authoring";
import {
  exactPlanBuild,
  type PythonPlanBuild,
} from "./python-execution-contract";
import { PythonBuildOutcome } from "./PythonBuildOutcome";
import { WorkflowCheckpointEvidence } from "./WorkflowCheckpointEvidence";
import { CalculationFailure } from "./CalculationFailure";
import {
  exactWorkflowOutcome,
  workflowCountGuidance,
  workflowStatusLabel,
  workflowUnitCounts,
  type WorkflowOutcome,
} from "./workflow-outcome";
import type { ApplicationCatalog, Scope } from "./types";

type Run = WorkflowOutcome & { buildId: string };
type Inspection = {
  key: string;
  build: PythonPlanBuild | null;
  run: Run | null;
  buildError: string;
  runError: string;
};
const ID = /^[a-f0-9]{32}$/;
const causes: Record<string, string> = {
  PYTHON_SCHEDULE_BUILD_FAILED:
    "Program preparation failed. Inspect the diagnostics and correct the program or schedule inputs.",
  PYTHON_SCHEDULE_AUTHORIZATION_REVOKED:
    "Execution access changed. Review the schedule's execution authority and access to its saved program.",
  PYTHON_SCHEDULE_WORKFLOW_FAILED:
    "Program execution failed. Inspect the available diagnostics and recorded step results.",
  PYTHON_SCHEDULE_WORKFLOW_PARTIALLY_PUBLISHED:
    "Execution stopped after recording completed steps. Inspect which steps completed before starting another run.",
  PYTHON_SCHEDULE_WORKFLOW_READ_UNAVAILABLE:
    "The execution outcome could not be read. Inspect the original execution before starting another run.",
  PYTHON_SCHEDULE_INFRASTRUCTURE_FAILURE:
    "Scheduled execution reported a service failure. Inspect the original run before starting another one.",
  PYTHON_SCHEDULE_WORKER_FAILED:
    "Scheduled execution could not finish. Inspect its preparation and execution details.",
};

/** A workflow may stop before it has a child job. Its native task projection
 * retains that diagnostic without broadening build or job authorization. */
function WorkflowFailureDetail({
  scope,
  workflowId,
  status,
}: {
  scope: Scope;
  workflowId: string;
  status: string;
}) {
  const [result, setResult] = useState<{
    code: string | null;
    error: string;
  } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const taskId = `w:${workflowId}`;
    const expected = (
      {
        failed: "Failed",
        partially_published: "PartiallySucceeded",
        needs_inspection: "NeedsInspection",
      } as Record<string, string>
    )[status];
    setResult(null);
    void request<{
      taskId: string;
      sourceFamily: string;
      sourceId: string;
      function: string;
      status: string;
      latestEvent: {
        event: number;
        status: string;
        errorCode: string | null;
      } | null;
    }>(
      "/api/task",
      {
        workspaceId: scope.workspaceId,
        applicationId: scope.applicationId,
        taskId,
        afterEvent: 0,
        eventLimit: 1,
      },
      controller.signal,
    )
      .then((task) => {
        if (controller.signal.aborted) return;
        if (
          !task ||
          task.taskId !== taskId ||
          task.sourceFamily !== "PythonWorkflow" ||
          task.sourceId !== workflowId ||
          task.function !== "python.program.run" ||
          !expected ||
          task.status !== expected
        )
          throw new Error(
            "The diagnostic response does not match this execution.",
          );
        const latest = task.latestEvent;
        if (
          latest !== null &&
          (!latest ||
            !Number.isSafeInteger(latest.event) ||
            latest.event < 1 ||
            latest.status !== task.status ||
            (latest.errorCode !== null &&
              (typeof latest.errorCode !== "string" ||
                !latest.errorCode.length ||
                latest.errorCode.length > 200)))
        )
          throw new Error(
            "The execution diagnostic is inconsistent with its current task.",
          );
        setResult({ code: latest?.errorCode ?? null, error: "" });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          setResult({
            code: null,
            error:
              error instanceof Error
                ? error.message
                : "Details are unavailable.",
          });
      });
    return () => controller.abort();
  }, [scope.workspaceId, scope.applicationId, workflowId, status]);
  return (
    <section aria-label="Execution diagnostic">
      {!result ? (
        <p role="status">Reading execution diagnostic…</p>
      ) : result.error ? (
        <p role="alert">
          Execution diagnostic could not be read. {result.error}
        </p>
      ) : result.code ? (
        <CalculationFailure code={result.code} />
      ) : (
        <p>No failure diagnostic is available for this execution.</p>
      )}
    </section>
  );
}

export function ScheduleRunFailure({ code }: { code: string }) {
  return (
    <div className="schedule-run-failure">
      <p>
        {Object.hasOwn(causes, code)
          ? causes[code]
          : "This scheduled run reported an error. Inspect its execution details."}
      </p>
      <details>
        <summary>Error code</summary>
        <code>{code}</code>
      </details>
    </div>
  );
}

/** Inspect existing native records only. A retained schedule result is not used
 * to bypass the build, workflow, job or receipt reader's current authorization. */
export function PythonExecutionInspection({
  scope,
  catalog,
  buildId,
  workflowId,
  active = true,
}: {
  scope: Scope;
  catalog: ApplicationCatalog;
  buildId?: string | null;
  workflowId?: string | null;
  active?: boolean;
}) {
  const key = JSON.stringify([
    authoringContextKey(scope, catalog),
    buildId,
    workflowId,
  ]);
  const [inspection, setInspection] = useState<Inspection | null>(null);
  const [refresh, setRefresh] = useState(0);
  const current = active && inspection?.key === key ? inspection : null;

  const pending = (value: Inspection | null) =>
    Boolean(
      value &&
        !value.buildError &&
        !value.runError &&
        ((value.build && buildIsPending(value.build)) ||
          (value.run &&
            ["accepted", "running", "cancel_requested"].includes(
              value.run.status,
            ))),
    );
  async function readInspection(signal: AbortSignal) {
    const build = async () => {
      if (!buildId) return null;
      if (!ID.test(buildId))
        throw new Error("The preparation reference is invalid.");
      const { result } = await request<{ result: PythonPlanBuild }>(
        "/api/python-build",
        {
          workspaceId: scope.workspaceId,
          applicationId: scope.applicationId,
          action: "read",
          buildId,
        },
        signal,
      );
      const value = exactPlanBuild(result, current?.build ?? undefined);
      if (value.buildId !== buildId)
        throw new Error("The preparation response does not match this run.");
      return value;
    };
    const run = async () => {
      if (!workflowId) return null;
      if (!ID.test(workflowId) || !buildId || !ID.test(buildId))
        throw new Error("The execution reference is invalid.");
      const { result } = await request<{ result: Run }>(
        "/api/python-run",
        {
          workspaceId: scope.workspaceId,
          applicationId: scope.applicationId,
          action: "read",
          workflowId,
        },
        signal,
      );
      const value = exactWorkflowOutcome(result, current?.run ?? undefined);
      if (value.workflowId !== workflowId || value.buildId !== buildId)
        throw new Error(
          "The execution response does not match this run's preparation.",
        );
      return value;
    };
    const [b, r] = await Promise.allSettled([build(), run()]);
    if (signal.aborted) return false;
    const message = (result: PromiseRejectedResult) =>
      result.reason instanceof Error
        ? result.reason.message
        : "Details are unavailable.";
    const value: Inspection = {
      key,
      build: b.status === "fulfilled" ? b.value : null,
      run: r.status === "fulfilled" ? r.value : null,
      buildError: b.status === "rejected" ? message(b) : "",
      runError: r.status === "rejected" ? message(r) : "",
    };
    if (
      value.build &&
      value.run &&
      (value.build.status !== "sealed" ||
        value.build.planDigest !== value.run.planDigest)
    ) {
      value.run = null;
      value.runError = "The execution does not match its linked preparation.";
    }
    setInspection(value);
    return pending(value);
  }
  const observer = useTransferStatusObserver({
    contextKey: key,
    enabled: active && pending(current),
    paused: false,
    read: readInspection,
  });
  useEffect(() => {
    setInspection(null);
    if (!active) return;
    const controller = new AbortController();
    void readInspection(controller.signal);
    return () => controller.abort();
  }, [key, refresh, active]);

  if (!active || (!buildId && !workflowId)) return null;
  const diagnostics = pythonDiagnostics(current?.build?.diagnostics);
  return (
    <section
      className="python-execution-inspection"
      aria-label="Scheduled execution details"
    >
      {!current && (
        <p role="status">Reading preparation and execution details…</p>
      )}
      {current?.buildError && (
        <p role="alert">
          Preparation details could not be read. {current.buildError}
        </p>
      )}
      {current?.runError && (
        <p role="alert">
          Execution details could not be read. {current.runError}
        </p>
      )}
      {current?.build &&
        (!current.run || current.build.status !== "sealed") && (
          <PythonBuildOutcome build={current.build} label="Preparation" />
        )}
      {diagnostics && diagnostics.diagnostics.length > 0 && (
        <section aria-label="Preparation diagnostics">
          <h5>Preparation diagnostics</h5>
          <ul>
            {diagnostics.diagnostics.map((item, index) => (
              <li key={index}>
                <p>{item.message}</p>
                {item.hint && <p>{item.hint}</p>}
                {item.span && (
                  <span>Executed source, line {item.span.startLine}</span>
                )}
                <details>
                  <summary>Diagnostic details</summary>
                  <dl>
                    <dt>Code</dt>
                    <dd>
                      <code>{item.code}</code>
                    </dd>
                    <dt>Stage</dt>
                    <dd>{item.stage}</dd>
                  </dl>
                </details>
              </li>
            ))}
          </ul>
          {diagnostics.truncated && (
            <p>Additional diagnostics were omitted from this response.</p>
          )}
        </section>
      )}
      {current?.run && (
        <>
          <p role="status" aria-atomic="true">
            <strong>Execution {workflowStatusLabel(current.run.status)}</strong>{" "}
            · {workflowUnitCounts(current.run)}
          </p>
          {workflowCountGuidance(current.run) && (
            <p>{workflowCountGuidance(current.run)}</p>
          )}
          {["failed", "partially_published", "needs_inspection"].includes(
            current.run.status,
          ) && (
            <WorkflowFailureDetail
              key={`diagnostic-${key}`}
              scope={scope}
              workflowId={current.run.workflowId}
              status={current.run.status}
            />
          )}
          {!current.run.checkpoints.length && (
            <p>No step record is available for this execution.</p>
          )}
          <WorkflowCheckpointEvidence
            key={key}
            workflow={current.run}
            scope={scope}
            catalog={catalog}
          />
        </>
      )}
      {current && (
        <button
          type="button"
          onClick={() => {
            observer.stop();
            setRefresh((value) => value + 1);
          }}
        >
          {current.buildError || current.runError
            ? "Retry execution details"
            : "Refresh execution details"}
        </button>
      )}
      <details>
        <summary>Execution references</summary>
        <dl>
          {buildId && (
            <>
              <dt>Preparation</dt>
              <dd>
                <code>{buildId}</code>
              </dd>
            </>
          )}
          {workflowId && (
            <>
              <dt>Execution</dt>
              <dd>
                <code>{workflowId}</code>
              </dd>
            </>
          )}
        </dl>
      </details>
    </section>
  );
}
