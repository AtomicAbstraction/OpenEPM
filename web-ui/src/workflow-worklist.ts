import { readProgram } from "./api";

export type WorkflowWorkItem = {
  occurrenceId: string;
  activityId: string;
  name: string;
  flowId: string;
  flowName?: string;
  occurrenceStartedAt?: string;
};

const blockedWorkDetails = {
  SelectionMetadataChanged:
    "The model changed after this workflow was published. Ask an application administrator to review it.",
  WorkflowDefinitionUnavailable:
    "The workflow definition is no longer active for this occurrence. Ask an application administrator to review it.",
  WorkflowDependencyUnavailable:
    "A required workflow dependency is unavailable. Ask an application administrator to review it.",
};

export type BlockedWorkflowWork = WorkflowWorkItem & {
  reason: keyof typeof blockedWorkDetails;
};

export const waitingWorkDetails = {
  DependencyPending: "Waiting on an earlier workflow dependency",
  ReturnedForRework: "Waiting for the returned work to be completed",
};

export type WaitingWorkflowWork = WorkflowWorkItem & {
  reason: keyof typeof waitingWorkDetails;
};

export function blockedWorkflowDetail(item: BlockedWorkflowWork) {
  return blockedWorkDetails[item.reason];
}

export type WorkflowWorkPage<T extends WorkflowWorkItem> = {
  items: T[];
  blockedItems?: BlockedWorkflowWork[];
  waitingItems?: WaitingWorkflowWork[];
  nextCursor?: {
    afterOccurrenceId: string;
    afterActivityId: string;
  } | null;
};

export async function readWorkflowWorklistPage<
  T extends WorkflowWorkItem = WorkflowWorkItem,
>(
  scope: { workspaceId: string; applicationId: string },
  options: {
    occurrenceId?: string;
    includeWaiting?: boolean;
    includeBlocked?: boolean;
    cursor?: WorkflowWorkPage<T>["nextCursor"];
  } = {},
  signal?: AbortSignal,
): Promise<
  WorkflowWorkPage<T> & {
    blockedItems: BlockedWorkflowWork[];
    waitingItems: WaitingWorkflowWork[];
  }
> {
  const {
    occurrenceId,
    includeWaiting = false,
    includeBlocked = true,
    cursor: after,
  } = options;
  const page = await readProgram<WorkflowWorkPage<T>>(
    scope,
    "application.workflow.worklist",
    {
      limit: 100,
      ...(includeBlocked ? { includeBlocked: true } : {}),
      ...(includeWaiting ? { includeWaiting: true } : {}),
      ...(occurrenceId ? { occurrenceId } : {}),
      ...(after || {}),
    },
    signal,
  );
  const blocked =
    !includeWaiting && page.blockedItems === undefined ? [] : page.blockedItems;
  const waiting = includeWaiting ? page.waitingItems : [];
  if (
    !Array.isArray(page.items) ||
    !Array.isArray(blocked) ||
    !Array.isArray(waiting)
  )
    throw new Error("Workflow worklist rows are invalid.");
  for (const item of [...page.items, ...blocked, ...waiting]) {
    if (
      !item ||
      typeof item.occurrenceId !== "string" ||
      !item.occurrenceId ||
      (occurrenceId && item.occurrenceId !== occurrenceId) ||
      typeof item.activityId !== "string" ||
      !item.activityId
    )
      throw new Error("Workflow worklist returned an invalid row.");
    if (
      (item.flowName !== undefined &&
        (typeof item.flowName !== "string" || !item.flowName.trim())) ||
      (item.occurrenceStartedAt !== undefined &&
        (typeof item.occurrenceStartedAt !== "string" ||
          !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(
            item.occurrenceStartedAt,
          ) ||
          !Number.isFinite(Date.parse(item.occurrenceStartedAt))))
    )
      throw new Error("Workflow worklist returned invalid run context.");
  }
  for (const item of blocked) {
    if (!Object.prototype.hasOwnProperty.call(blockedWorkDetails, item.reason))
      throw new Error("Workflow worklist returned an invalid blocked reason.");
  }
  for (const item of waiting) {
    if (
      typeof item.name !== "string" ||
      !Object.prototype.hasOwnProperty.call(waitingWorkDetails, item.reason)
    )
      throw new Error("Workflow worklist returned an invalid Waiting row.");
  }
  const cursor = page.nextCursor || null;
  if (cursor) {
    if (
      typeof cursor.afterOccurrenceId !== "string" ||
      !cursor.afterOccurrenceId ||
      (occurrenceId && cursor.afterOccurrenceId !== occurrenceId) ||
      typeof cursor.afterActivityId !== "string" ||
      !cursor.afterActivityId
    )
      throw new Error("Workflow worklist cursor is invalid.");
  }
  const identities = new Set<string>();
  for (const item of [...page.items, ...blocked, ...waiting]) {
    const key = `${item.occurrenceId}\u0000${item.activityId}`;
    if (identities.has(key))
      throw new Error("Workflow worklist continuation repeated a row.");
    identities.add(key);
  }
  return {
    items: page.items,
    blockedItems: blocked,
    waitingItems: waiting,
    nextCursor: cursor,
  };
}
