import { useEffect, useMemo, useState } from "react";
import { outcomeAuthorityKey } from "./ReceiptInspector";
import type { ApplicationCatalog, Scope } from "./types";
import type { WorkflowReference } from "./reference-handoff";
import {
  currentWorkflowReturn,
  readWorkflowOccurrencePage,
  reviewReturnEvidence,
} from "./workflow-occurrence";

/** Current review text belongs to this read, never to the URL or view memory. */
export function useWorkflowFeedback(
  scope: Scope | undefined,
  catalog: ApplicationCatalog | null,
  target: WorkflowReference,
  disabled: boolean,
) {
  const workspaceId = scope?.workspaceId;
  const applicationId = scope?.applicationId;
  const occurrenceId = target.occurrenceId;
  const activityId = target.activityId;
  const owner =
    scope &&
    catalog &&
    activityId &&
    !disabled &&
    catalog.functions["application.workflow.occurrence.read"]
      ? JSON.stringify([
          outcomeAuthorityKey(scope, catalog),
          catalog.revisions.metadata,
          catalog.revisions.policy,
          catalog.revisions.schemaEpoch,
          occurrenceId,
          activityId,
        ])
      : "";
  const [retry, setRetry] = useState(0);
  const commit = catalog?.revisions.commit;
  const request = useMemo(
    () =>
      owner && workspaceId && applicationId && activityId
        ? {
            owner,
            scope: { workspaceId, applicationId },
            occurrenceId,
            activityId,
            commit,
            retry,
          }
        : null,
    [
      owner,
      workspaceId,
      applicationId,
      occurrenceId,
      activityId,
      commit,
      retry,
    ],
  );
  const [result, setResult] = useState<{
    request: NonNullable<typeof request>;
    feedback: { reason: string; operationId: string } | null;
    failed: boolean;
  } | null>(null);
  useEffect(() => {
    if (!request) {
      setResult(null);
      return;
    }
    setResult((previous) =>
      previous?.request.owner === request.owner ? previous : null,
    );
    const controller = new AbortController();
    void readWorkflowOccurrencePage(
      request.scope,
      request.occurrenceId,
      0,
      true,
      controller.signal,
      1,
    )
      .then((occurrence) => {
        if (controller.signal.aborted) return;
        const event = currentWorkflowReturn(occurrence, request.activityId);
        const evidence = event && reviewReturnEvidence(event);
        setResult({
          request,
          failed: false,
          feedback:
            evidence && event?.operationId
              ? { reason: evidence.reason, operationId: event.operationId }
              : null,
        });
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setResult({ request, failed: true, feedback: null });
      });
    return () => controller.abort();
  }, [request]);
  // Keep the same authorized feedback steady during a data revision read.
  // Authority, target and application changes suppress it synchronously.
  const current =
    request && result?.request.owner === request.owner ? result : null;
  return {
    owner,
    feedback: current?.feedback ?? null,
    failed: Boolean(current?.request === request && current?.failed),
    retry: () => setRetry((value) => value + 1),
  };
}
