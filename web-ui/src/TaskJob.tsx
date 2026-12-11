import { CalculationFailure } from "./CalculationFailure";
import { useEffect, useRef, useState } from "react";
import { ApiError, isDefiniteEffectRefusal, request } from "./api";
import type { ApplicationCatalog, Scope } from "./types";
import {
  canInspectNonPolicyReceipt,
  ReceiptInspector,
} from "./ReceiptInspector";
import { focusWhenInteractive } from "./MetadataReceiptRecovery";
import { useTransferStatusObserver } from "./useTransferStatusObserver";
import {
  JobTargetDetails,
  readJobTargets,
  type JobTargets,
} from "./JobTargets";

export const jobReadBody = (scope: Scope, jobId: string) => ({
  workspaceId: scope.workspaceId,
  applicationId: scope.applicationId,
  jobId,
});

export const jobCancelBody = (scope: Scope, jobId: string) => ({
  workspaceId: scope.workspaceId,
  applicationId: scope.applicationId,
  jobId,
  confirmed: true,
});

type JobRecord = {
  jobId: string;
  status: string;
  hasReceipt: boolean;
  publishedCount: number | null;
  retryAt: string | null;
  retryLimit: boolean;
  errorCode: string | null;
  targets?: JobTargets;
};

const JOB_ID = /^[0-9a-f]{32}$/;
const CANCELLABLE = new Set(["accepted", "ready", "running", "staged"]);
const PENDING = new Set([...CANCELLABLE, "cancel_requested"]);
const JOB_STATES = new Set([
  ...CANCELLABLE,
  "published",
  "failed",
  "cancel_requested",
  "cancelled",
  "needs_inspection",
]);
const CANCELLATION_REFUSALS = new Set([
  "APPLICATION_GRANT_REQUIRED",
  "APPLICATION_UNAVAILABLE",
  "WORKSPACE_UNAVAILABLE",
  "JOB_UNAVAILABLE",
]);
const JOB_ACCESS_CHANGES = new Set([
  "JOB_READ_AUTHORIZATION_STALE",
  "APPLICATION_UNAVAILABLE",
  "WORKSPACE_UNAVAILABLE",
]);

function jobAccessChanged(reason: unknown) {
  return (
    reason instanceof ApiError &&
    (reason.kind === "authorization" ||
      isDefiniteEffectRefusal(reason, JOB_ACCESS_CHANGES))
  );
}

function exactJob(value: unknown, jobId: string): JobRecord {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("The job response could not be verified.");
  const result = value as Record<string, unknown>;
  if (
    (result.job_id ?? result.jobId) !== jobId ||
    (result.jobId !== undefined && result.jobId !== jobId)
  )
    throw new Error("The response does not match the requested job.");
  if (typeof result.status !== "string" || !JOB_STATES.has(result.status))
    throw new Error("The job response could not be verified.");
  const publication = result.result;
  const summary =
    publication &&
    typeof publication === "object" &&
    !Array.isArray(publication)
      ? (publication as Record<string, unknown>)
      : null;
  return {
    jobId,
    targets: readJobTargets(result.target_summary),
    errorCode: typeof result.error_code === "string" ? result.error_code : null,
    status: result.status,
    hasReceipt:
      (result.status === "published" || result.status === "needs_inspection") &&
      typeof result.receipt_revision === "number" &&
      Number.isSafeInteger(result.receipt_revision) &&
      result.receipt_revision > 0,
    publishedCount:
      result.status === "published" &&
      typeof result.receipt_revision === "number" &&
      Number.isSafeInteger(result.receipt_revision) &&
      result.receipt_revision > 0 &&
      summary?.committedRevision === result.receipt_revision &&
      typeof summary.changedCount === "number" &&
      Number.isSafeInteger(summary.changedCount) &&
      summary.changedCount >= 0
        ? summary.changedCount
        : null,
    retryAt:
      result.status === "ready" &&
      typeof result.next_attempt_at === "string" &&
      /^\d{4}-\d{2}-\d{2}T/.test(result.next_attempt_at) &&
      Number.isFinite(Date.parse(result.next_attempt_at))
        ? result.next_attempt_at
        : null,
    retryLimit:
      result.status === "failed" && result.error_code === "RETRY_LIMIT",
  };
}

export function jobStatusLabel(status: string) {
  return (
    (
      {
        accepted: "Accepted",
        ready: "Waiting",
        running: "Running",
        staged: "Running",
        published: "Succeeded",
        failed: "Failed",
        cancel_requested: "Interruption requested",
        cancelled: "Interrupted",
        needs_inspection: "Needs inspection",
      } as Record<string, string>
    )[status] || status
  );
}

// Parent keys this panel by current authority and exact task identity. Status
// refreshes keep an unresolved cancellation and the user's focus intact.
export function TaskJob({
  scope,
  catalog,
  jobId,
  refreshGeneration = 0,
  readOnly = false,
  onRefreshCatalog,
  onChanged,
}: {
  scope: Scope;
  catalog: ApplicationCatalog;
  jobId: string;
  refreshGeneration?: number;
  readOnly?: boolean;
  onRefreshCatalog?: (signal?: AbortSignal) => Promise<ApplicationCatalog>;
  onChanged?: () => void;
}) {
  const [job, setJob] = useState<JobRecord | null>(null);
  const [accessNeedsRefresh, setAccessNeedsRefresh] = useState(false);
  const [cancellationNotice, setCancellationNotice] = useState<
    "unconfirmed" | "refused" | "published" | null
  >(null);
  const [operation, setOperation] = useState<"read" | "cancel" | null>(null);
  const [error, setError] = useState("");
  const [inspectReceipt, setInspectReceipt] = useState("");
  const activeRequest = useRef<AbortController | null>(null);
  const checkJob = useRef<HTMLButtonElement>(null);
  const cancelJob = useRef<HTMLButtonElement>(null);
  const restoreCancellationFocus = useRef(false);
  const cancellationPending = useRef(false);
  const busy = operation !== null;
  const selectedStatus = job?.status ?? "";
  const groupAssigned =
    catalog.applicationAccess.authorizationModel === "group_assignments";
  const canInspectReceipt = canInspectNonPolicyReceipt(catalog);
  const cancelReady = Boolean(
    !readOnly &&
      (catalog.applicationAccess.authorizationModel === "group_assignments"
        ? catalog.ownedJobOperations?.includes("cancel")
        : ["Editor", "Administrator"].includes(
            catalog.applicationAccess.role,
          )) &&
      !accessNeedsRefresh &&
      !cancellationNotice &&
      job?.jobId === jobId &&
      CANCELLABLE.has(selectedStatus),
  );
  const observation = useTransferStatusObserver({
    contextKey: JSON.stringify([scope.workspaceId, scope.applicationId, jobId]),
    // A successful current read restores observation. A stale catalogue still
    // guards cancellation; refusing a read clears the job and stops polling.
    enabled: Boolean(
      job?.jobId === jobId &&
        PENDING.has(selectedStatus) &&
        !error &&
        !cancellationNotice,
    ),
    paused: busy,
    read: async (signal) => {
      try {
        const current = await readCurrentJob(jobId, signal);
        if (signal.aborted) return false;
        setJob(current);
        const pending = PENDING.has(current.status);
        if (!pending) onChanged?.();
        return pending;
      } catch (reason) {
        if (signal.aborted) return false;
        setJob(null);
        setInspectReceipt("");
        if (jobAccessChanged(reason)) invalidateJobAccess();
        setError(
          reason instanceof Error ? reason.message : "Unable to read job",
        );
        return false;
      }
    },
  });
  useEffect(() => {
    if (!cancellationNotice || busy || !restoreCancellationFocus.current)
      return;
    restoreCancellationFocus.current = false;
    const control = checkJob.current;
    if (
      control &&
      (control.closest("[inert]") || document.activeElement === document.body)
    )
      return focusWhenInteractive(control);
  }, [busy, cancellationNotice]);
  useEffect(
    () => () => activeRequest.current?.abort(),
    [scope.workspaceId, scope.applicationId, jobId],
  );
  useEffect(() => {
    // A surrounding task refresh must not abort an outstanding cancellation
    // and replace its acknowledgement with an earlier status read.
    if (!cancellationPending.current) void read(false);
  }, [scope.workspaceId, scope.applicationId, jobId, refreshGeneration]);
  function startRequest() {
    activeRequest.current?.abort();
    const controller = new AbortController();
    activeRequest.current = controller;
    return controller.signal;
  }
  function invalidateJobAccess() {
    setAccessNeedsRefresh(true);
    setJob(null);
    setCancellationNotice((current) =>
      current === "published" ? null : current,
    );
    setInspectReceipt("");
  }
  async function refreshJobAccess(signal: AbortSignal) {
    if (accessNeedsRefresh && onRefreshCatalog) {
      await onRefreshCatalog(signal);
      signal.throwIfAborted();
      setAccessNeedsRefresh(false);
    }
  }
  async function readCurrentJob(id: string, signal: AbortSignal) {
    return exactJob(
      await request<unknown>("/api/job", jobReadBody(scope, id), signal),
      id,
    );
  }
  async function read(notify: boolean) {
    if (!JOB_ID.test(jobId) || (notify && busy)) return;
    observation.stop();
    const signal = startRequest();
    setOperation("read");
    setError("");
    setJob(null);
    setInspectReceipt("");
    try {
      if (accessNeedsRefresh) await refreshJobAccess(signal);
      const result = await readCurrentJob(jobId, signal);
      if (signal.aborted) return;
      setJob(result);
      setCancellationNotice(null);
      observation.resume();
      if (notify) onChanged?.();
    } catch (reason) {
      if (signal.aborted) return;
      if (jobAccessChanged(reason)) invalidateJobAccess();
      setError(reason instanceof Error ? reason.message : "Unable to read job");
    } finally {
      if (!signal.aborted) setOperation(null);
    }
  }
  async function cancel() {
    if (!cancelReady || busy) return;
    if (!window.confirm("Request cancellation of this current job?")) return;
    observation.stop();
    restoreCancellationFocus.current =
      document.activeElement === cancelJob.current;
    if (restoreCancellationFocus.current) checkJob.current?.focus();
    const signal = startRequest();
    cancellationPending.current = true;
    setOperation("cancel");
    setError("");
    setJob(null);

    setInspectReceipt("");
    try {
      const result = await request<unknown>(
        "/api/cancel",
        jobCancelBody(scope, jobId),
        signal,
      );
      if (signal.aborted) return;
      const confirmed = exactJob(result, jobId);
      if (CANCELLABLE.has(confirmed.status))
        throw new Error("Cancellation response is inconclusive.");
      setJob(confirmed);
      if (PENDING.has(confirmed.status)) observation.resume();
      onChanged?.();
      if (confirmed.status === "published") setCancellationNotice("published");
      if (["published", "needs_inspection"].includes(confirmed.status)) {
        // Cancellation acknowledges status only. Read the same job for its
        // retained receipt; a failed detail read cannot undo that acknowledgement.
        try {
          const current = await readCurrentJob(jobId, signal);
          if (signal.aborted) return;
          if (
            confirmed.status === "published" &&
            (current.status !== "published" || !current.hasReceipt)
          )
            throw new Error("The published job details could not be verified.");
          setJob(current);
        } catch (reason) {
          if (signal.aborted) return;
          if (jobAccessChanged(reason)) {
            setCancellationNotice(null);
            invalidateJobAccess();
          }
          setError(
            "Could not load job details. Check current job to try again.",
          );
        }
      }
    } catch (reason) {
      if (signal.aborted) return;
      const refused = isDefiniteEffectRefusal(reason, CANCELLATION_REFUSALS);
      setCancellationNotice(refused ? "refused" : "unconfirmed");
      if (refused) setError(reason.message);
      if (jobAccessChanged(reason)) {
        invalidateJobAccess();
      }
    } finally {
      cancellationPending.current = false;
      if (!signal.aborted) setOperation(null);
    }
  }

  return (
    <section className="task-job" aria-label="Background job">
      <div className="job-record">
        {(operation === "read" || operation === "cancel") && (
          <p role="status">
            {operation === "read"
              ? "Reading current job…"
              : "Requesting cancellation…"}
          </p>
        )}
        {job && (
          <div role="status" aria-atomic="true">
            <small>Status</small>
            <strong>{jobStatusLabel(job.status)}</strong>
          </div>
        )}
        {groupAssigned && job?.publishedCount != null && (
          <p>
            Published {job.publishedCount}{" "}
            {job.publishedCount === 1 ? "cell" : "cells"}
          </p>
        )}
        {job?.errorCode && !job.retryLimit && (
          <CalculationFailure code={job.errorCode} />
        )}
        {job?.retryAt && (
          <p role="status">
            The same job is eligible for another worker attempt from{" "}
            <time dateTime={job.retryAt}>
              {new Date(job.retryAt).toLocaleString()}
            </time>
            .
          </p>
        )}
        {job?.retryLimit && (
          <p role="status">
            This job reached its worker retry limit. Check its recorded outcome
            before starting new work.
          </p>
        )}
        {selectedStatus === "needs_inspection" && (
          <p role="status">
            This job needs inspection. Review its recorded outcome before
            starting new work.
          </p>
        )}
        {cancellationNotice && (
          <p role="status">
            {cancellationNotice === "unconfirmed"
              ? "Cancellation outcome unconfirmed. Check the current job before requesting cancellation again."
              : cancellationNotice === "published"
                ? "This job finished before it could be cancelled."
                : "Cancellation was refused. Check the current job before requesting cancellation again."}
          </p>
        )}
        {selectedStatus === "cancel_requested" && (
          <p role="status">
            Cancellation requested. Waiting for the final outcome.
          </p>
        )}
        <button
          type="button"
          ref={checkJob}
          aria-disabled={busy || undefined}
          onClick={() => void read(true)}
        >
          Check current job
        </button>

        {!readOnly && (
          <button
            className="danger-action"
            ref={cancelJob}
            disabled={!cancelReady || busy}
            onClick={cancel}
          >
            Request cancellation
          </button>
        )}
        {job?.hasReceipt && canInspectReceipt && (
          <button type="button" onClick={() => setInspectReceipt(job.jobId)}>
            {selectedStatus === "published"
              ? "View publication outcome"
              : "Inspect recorded receipt"}
          </button>
        )}
      </div>
      {job?.targets && <JobTargetDetails targets={job.targets} />}
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      {inspectReceipt && canInspectReceipt && (
        <ReceiptInspector
          scope={scope}
          catalog={catalog}
          operationId={inspectReceipt}
          close={() => setInspectReceipt("")}
        />
      )}
    </section>
  );
}
