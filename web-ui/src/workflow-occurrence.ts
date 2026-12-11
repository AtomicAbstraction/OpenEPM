import { readProgram } from "./api";
import type { Scope } from "./types";

export type Occurrence = {
  occurrenceId: string;
  flowId: string;
  flowStateToken: string;
  definitionDigest: string;
  status: string;
  startedAt?: string;
  occurrenceStateToken: string;
  lastEventOrdinal: number;
  activities: Array<{
    activityId: string;
    kind: "Action" | "Review";
    status: string;
    activityStateToken: string;
    operationId?: string | null;
    completedAt?: string | null;
    returnedToActivityId?: string | null;
  }>;
  events: Array<{
    ordinal: number;
    eventType: string;
    activityId?: string | null;
    operationId?: string | null;
    evidence?: unknown;
    committedRevision: number;
    createdAt: string;
  }>;
  nextEventOrdinal?: number | null;
  currentReturns?: Occurrence["events"];
};

export function reviewReturnEvidence(event: Occurrence["events"][number]) {
  if (event.eventType !== "ActivityReturned") return null;
  const value = event.evidence as
    | {
        kind?: unknown;
        reason?: unknown;
        targetActivityId?: unknown;
      }
    | null
    | undefined;
  return value?.kind === "ReviewReturn" &&
    typeof value.reason === "string" &&
    value.reason.trim() &&
    typeof value.targetActivityId === "string" &&
    value.targetActivityId.trim()
    ? { reason: value.reason, targetActivityId: value.targetActivityId }
    : null;
}

export async function readWorkflowOccurrencePage(
  scope: Scope,
  occurrenceId: string,
  afterEventOrdinal: number,
  includeCurrentReturns: boolean,
  signal: AbortSignal,
  eventLimit = 50,
): Promise<Occurrence> {
  const page = await readProgram<Occurrence>(
    scope,
    "application.workflow.occurrence.read",
    {
      occurrenceId,
      eventLimit,
      afterEventOrdinal,
      ...(includeCurrentReturns ? { includeCurrentReturns: true } : {}),
    },
    signal,
  );
  if (
    page.occurrenceId !== occurrenceId ||
    !/^[0-9a-f]{64}$/.test(page.occurrenceStateToken) ||
    !/^[0-9a-f]{64}$/.test(page.flowStateToken) ||
    !/^[0-9a-f]{64}$/.test(page.definitionDigest) ||
    !Array.isArray(page.activities) ||
    !Array.isArray(page.events) ||
    !Number.isSafeInteger(page.lastEventOrdinal) ||
    page.lastEventOrdinal < 0 ||
    (includeCurrentReturns && !Array.isArray(page.currentReturns))
  )
    throw new Error("INVALID_WORKFLOW_OCCURRENCE_PAGE");
  let previousEvent = afterEventOrdinal;
  for (const event of page.events) {
    if (
      !Number.isSafeInteger(event.ordinal) ||
      event.ordinal <= previousEvent ||
      event.ordinal > page.lastEventOrdinal
    )
      throw new Error("INVALID_WORKFLOW_EVENT_CONTINUATION");
    previousEvent = event.ordinal;
  }
  if (
    page.nextEventOrdinal != null &&
    (page.nextEventOrdinal !== previousEvent ||
      previousEvent <= afterEventOrdinal ||
      previousEvent >= page.lastEventOrdinal)
  )
    throw new Error("INVALID_WORKFLOW_EVENT_CONTINUATION");
  return page;
}

/** Select only feedback attached to the currently returned review operation. */
export function currentWorkflowReturn(
  occurrence: Occurrence,
  activityId: string,
) {
  const focused = occurrence.activities.find(
    (item) => item.activityId === activityId,
  );
  if (occurrence.status !== "Active" || focused?.status !== "Ready")
    return undefined;
  return occurrence.currentReturns?.findLast((event) => {
    const evidence = reviewReturnEvidence(event);
    return (
      evidence?.targetActivityId === focused.activityId &&
      Number.isSafeInteger(event.ordinal) &&
      event.ordinal > 0 &&
      event.ordinal <= occurrence.lastEventOrdinal &&
      typeof event.operationId === "string" &&
      event.operationId.length > 0 &&
      occurrence.activities.some(
        (item) =>
          item.activityId === event.activityId &&
          item.kind === "Review" &&
          item.status === "Returned" &&
          item.operationId === event.operationId &&
          item.returnedToActivityId === focused.activityId,
      )
    );
  });
}
