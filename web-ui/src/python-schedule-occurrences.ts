import type { Scope } from "./types";

export type PythonOccurrenceSummary = {
  occurrence_id: string;
  schedule_id: string;
  due_at: string;
  status: string;
};
export type PythonOccurrence = PythonOccurrenceSummary & {
  workspace_id: string;
  application_id: string;
  schedule_state_token: string;
  build_id?: string | null;
  workflow_id?: string | null;
  error_code?: string | null;
};
export type PythonOccurrencePage = {
  occurrences: PythonOccurrenceSummary[];
  nextAfterOccurrenceId: string | null;
};
const id = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{32}$/.test(value);
const statuses = new Set([
  "ready",
  "running",
  "building",
  "running_program",
  "published",
  "failed",
  "cancel_requested",
  "cancelled",
  "needs_inspection",
]);
export const pythonOccurrencePending = (value: PythonOccurrenceSummary) =>
  [
    "ready",
    "running",
    "building",
    "running_program",
    "cancel_requested",
  ].includes(value.status);

function summary(value: PythonOccurrenceSummary): boolean {
  return Boolean(
    value &&
      id(value.occurrence_id) &&
      typeof value.schedule_id === "string" &&
      /^[A-Za-z0-9._-]{1,200}$/.test(value.schedule_id) &&
      typeof value.due_at === "string" &&
      Number.isFinite(Date.parse(value.due_at)) &&
      statuses.has(value.status),
  );
}

/** The native list projects four fields, not a full occurrence or its authority. */
export function exactPythonOccurrencePage(
  value: PythonOccurrencePage,
  after: string | null = null,
): PythonOccurrencePage {
  if (
    !value ||
    !Array.isArray(value.occurrences) ||
    value.occurrences.length > 100 ||
    !value.occurrences.every(summary) ||
    new Set(value.occurrences.map((row) => row.occurrence_id)).size !==
      value.occurrences.length ||
    value.occurrences.some((row) => row.occurrence_id === after) ||
    (value.nextAfterOccurrenceId !== null &&
      (!id(value.nextAfterOccurrenceId) ||
        !value.occurrences.length ||
        value.nextAfterOccurrenceId !==
          value.occurrences.at(-1)?.occurrence_id))
  )
    throw new Error(
      "The schedule run list could not be verified. Read the latest runs again.",
    );
  return value;
}

export function exactPythonOccurrence(
  value: { defined: boolean; occurrence: PythonOccurrence | null },
  scope: Scope,
  occurrenceId: string,
): PythonOccurrence {
  if (value?.defined === false && value.occurrence === null)
    throw new Error("That schedule occurrence is unavailable.");
  const item = value?.occurrence;
  if (
    value?.defined !== true ||
    !item ||
    !summary(item) ||
    item.occurrence_id !== occurrenceId ||
    item.workspace_id !== scope.workspaceId ||
    item.application_id !== scope.applicationId ||
    typeof item.schedule_state_token !== "string" ||
    !/^[a-f0-9]{64}$/.test(item.schedule_state_token) ||
    [item.build_id, item.workflow_id].some(
      (value) => value != null && !id(value),
    ) ||
    (item.workflow_id != null && !item.build_id) ||
    (item.error_code != null && typeof item.error_code !== "string")
  )
    throw new Error(
      "The schedule run could not be verified. Open it again to review the current run.",
    );
  return item;
}

export function pythonOccurrenceBody(
  app: Scope,
  action: "read" | "cancel",
  occurrenceId: string,
  idempotencyKey?: string,
) {
  return {
    workspaceId: app.workspaceId,
    applicationId: app.applicationId,
    ...(action === "cancel" ? { idempotencyKey, confirmed: true } : {}),
    program: {
      languageVersion: 2,
      function: `python.schedule.occurrence.${action}`,
      arguments: { occurrenceId },
    },
  };
}

export function pythonOccurrenceListBody(
  app: Scope,
  afterOccurrenceId?: string | null,
) {
  return {
    workspaceId: app.workspaceId,
    applicationId: app.applicationId,
    program: {
      languageVersion: 2,
      function: "python.schedule.occurrence.list",
      arguments: {
        limit: 100,
        ...(afterOccurrenceId ? { afterOccurrenceId } : {}),
      },
    },
  };
}
