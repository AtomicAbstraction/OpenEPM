import type { ApplicationCatalog, Scope } from "./types";
import type {
  ReferenceHandoff,
  TaskReference,
  WorkflowReference,
} from "./reference-handoff";
import { outcomeAuthorityKey } from "./ReceiptInspector";
import { useViewMemory } from "./view-memory";

export type WorkNavigationFocus = Partial<Scope> & {
  referenceHandoff?: ReferenceHandoff;
  occurrenceId?: string;
  activityId?: string;
  returnTaskId?: string;
  pendingTaskId?: string;
};

export function workReturn(
  focus: WorkNavigationFocus,
): TaskReference | WorkflowReference | null {
  return (
    focus.referenceHandoff?.returnTo ||
    (focus.returnTaskId
      ? { kind: "task", taskId: focus.returnTaskId }
      : focus.occurrenceId
        ? {
            kind: "workflowActivity",
            occurrenceId: focus.occurrenceId,
            ...(focus.activityId ? { activityId: focus.activityId } : {}),
          }
        : null)
  );
}

export function pendingWorkOperation(
  focus: WorkNavigationFocus,
): TaskReference | null {
  return (
    focus.referenceHandoff?.pendingOperation ||
    (focus.pendingTaskId ? { kind: "task", taskId: focus.pendingTaskId } : null)
  );
}

const workspaces = new Set(["grid", "rules", "data", "monitor"]);

/** Carry the originating work, never the previous workspace's selected object.
 * Explicit new work and application changes own their own return context. */
export function continuingWorkFocus(
  currentPage: string,
  targetPage: string,
  scope: Scope | undefined,
  current: WorkNavigationFocus,
  destination: WorkNavigationFocus,
): WorkNavigationFocus {
  if (
    !scope ||
    !workspaces.has(currentPage) ||
    !workspaces.has(targetPage) ||
    [current, destination].some(
      (focus) =>
        (focus.workspaceId && focus.workspaceId !== scope.workspaceId) ||
        (focus.applicationId && focus.applicationId !== scope.applicationId),
    ) ||
    ["referenceHandoff", "occurrenceId", "returnTaskId"].some((key) =>
      Object.hasOwn(destination, key),
    )
  )
    return {};
  const origin = workReturn(current);
  const pending = pendingWorkOperation(current);
  return {
    ...(origin?.kind === "task"
      ? { returnTaskId: origin.taskId }
      : origin
        ? { occurrenceId: origin.occurrenceId, activityId: origin.activityId }
        : {}),
    ...(pending ? { pendingTaskId: pending.taskId } : {}),
  };
}

/** Presentation labels only. The route owns exact IDs; native reads own status. */
export function useWorkOrigin(
  scope: Scope | undefined,
  catalog: ApplicationCatalog | null,
) {
  const owner =
    scope && catalog
      ? JSON.stringify([
          outcomeAuthorityKey(scope, catalog),
          catalog.revisions.metadata,
          catalog.revisions.policy,
          catalog.revisions.schemaEpoch,
        ])
      : "unavailable";
  return useViewMemory(owner, "work-origin", {
    occurrenceId: "",
    activityId: "",
    activityName: "",
    workflowName: "",
    startedAt: "",
  });
}
