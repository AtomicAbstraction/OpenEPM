import type { Scope } from "./types";

export type TaskProgressState =
  | "attention"
  | "inProgress"
  | "succeeded"
  | "other";

export type TaskListRow = {
  taskId: string;
  sequence: number;
  function: string;
  status: string;
  progressState: TaskProgressState;
  subject?: { kind: string; id: string } | null;
};

/** Display identity only; it never authorizes a result or opens a definition. */
export function taskSubjectId(
  task: TaskListRow & { sourceFamily: string },
): string | null {
  const subject = task.subject;
  const expectedKind =
    task.sourceFamily === "ApplicationRuleWorkflow"
      ? "ApplicationRule"
      : task.sourceFamily === "ApplicationScheduleOccurrence"
        ? "ApplicationSchedule"
        : null;
  return expectedKind !== null &&
    subject?.kind === expectedKind &&
    typeof subject.id === "string" &&
    /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}(?![\s\S])/.test(subject.id)
    ? subject.id
    : null;
}

/** Native relationship only; opening still rereads the exact task. */
export function taskCalculation(
  task: TaskListRow & {
    sourceFamily: string;
    relatedCalculation?: unknown;
  },
): { taskId: string; ruleId: string; stepOrdinal?: number } | null {
  const value = task.relatedCalculation;
  if (
    !["ApplicationScheduleOccurrence", "Job"].includes(task.sourceFamily) ||
    !value ||
    typeof value !== "object" ||
    Array.isArray(value)
  )
    return null;
  const linked = value as Record<string, unknown>;
  if (
    task.sourceFamily === "Job" &&
    (!Number.isSafeInteger(linked.stepOrdinal) ||
      Number(linked.stepOrdinal) < 1 ||
      Number(linked.stepOrdinal) > 500)
  )
    return null;
  return typeof linked.taskId === "string" &&
    /^[a-z0-9:/._@-]{1,400}(?![\s\S])/i.test(linked.taskId) &&
    linked.taskId !== task.taskId &&
    typeof linked.ruleId === "string" &&
    /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}(?![\s\S])/.test(linked.ruleId)
    ? {
        taskId: linked.taskId,
        ruleId: linked.ruleId,
        ...(task.sourceFamily === "Job"
          ? { stepOrdinal: Number(linked.stepOrdinal) }
          : {}),
      }
    : null;
}

export function taskStepLabel(
  task: TaskListRow & { sourceFamily: string; relatedCalculation?: unknown },
): string | null {
  const calculation = taskCalculation(task);
  return calculation?.stepOrdinal
    ? `${calculation.ruleId} · Step ${calculation.stepOrdinal}`
    : null;
}

export type TaskListPage<T extends TaskListRow> = {
  tasks: T[];
  nextSequence: number;
  hasMore: boolean;
};

/** Presentation boundaries only; every task is reread under current access. */
export type TaskListRange = { beforeSequence: number; throughSequence: number };

export function taskListRange(
  tasks: readonly TaskListRow[],
): TaskListRange | null {
  if (!tasks.length) return null;
  const first = tasks[0].sequence;
  return {
    beforeSequence: first < Number.MAX_SAFE_INTEGER ? first + 1 : 0,
    throughSequence: tasks[tasks.length - 1].sequence,
  };
}

export async function readTaskListRange<T extends TaskListRow>(
  readPage: (cursor: number) => Promise<TaskListPage<T>>,
  range: TaskListRange,
  signal: AbortSignal,
): Promise<TaskListPage<T>> {
  if (
    !Number.isSafeInteger(range.beforeSequence) ||
    range.beforeSequence < 0 ||
    !Number.isSafeInteger(range.throughSequence) ||
    range.throughSequence <= 0 ||
    (range.beforeSequence !== 0 &&
      range.beforeSequence <= range.throughSequence)
  )
    throw new Error("The previous task range is invalid.");
  let list: TaskListPage<T> = {
    tasks: [],
    nextSequence: range.beforeSequence,
    hasMore: true,
  };
  do {
    signal.throwIfAborted();
    const cursor = list.nextSequence;
    const page = await readPage(cursor);
    signal.throwIfAborted();
    list = mergeTaskListPage(list.tasks, page, cursor, true);
  } while (list.hasMore && list.nextSequence > range.throughSequence);
  return list;
}

export const taskListBody = (
  scope: Scope,
  afterSequence = 0,
  attentionOnly = false,
  includeCalculationSteps = false,
) => ({
  ...scope,
  afterSequence,
  limit: 100,
  attentionOnly,
  includeCalculationSteps,
});

export function isTaskProgressState(
  value: unknown,
): value is TaskProgressState {
  return (
    value === "attention" ||
    value === "inProgress" ||
    value === "succeeded" ||
    value === "other"
  );
}

export function mergeTaskListPage<T extends TaskListRow>(
  current: readonly T[],
  page: TaskListPage<T>,
  previousCursor: number,
  append: boolean,
): TaskListPage<T> {
  if (!page || !Array.isArray(page.tasks) || typeof page.hasMore !== "boolean")
    throw new Error("Task continuation response is invalid.");
  const tasks = append ? [...current] : [];
  const identifiers = new Set(tasks.map((task) => task.taskId));
  let cursor = previousCursor;
  for (const task of page.tasks) {
    if (
      !task ||
      typeof task.taskId !== "string" ||
      !task.taskId ||
      typeof task.function !== "string" ||
      typeof task.status !== "string" ||
      !isTaskProgressState(task.progressState)
    )
      throw new Error("Task continuation contains an invalid task.");
    if (identifiers.has(task.taskId))
      throw new Error("Task continuation repeated a task.");
    if (
      !Number.isSafeInteger(task.sequence) ||
      task.sequence <= 0 ||
      (cursor !== 0 && task.sequence >= cursor)
    )
      throw new Error("Task continuation is out of order.");
    cursor = task.sequence;
    identifiers.add(task.taskId);
    tasks.push(task);
  }
  if (page.nextSequence !== cursor || (page.hasMore && !page.tasks.length))
    throw new Error("Task continuation cursor is invalid.");
  return { tasks, nextSequence: cursor, hasMore: page.hasMore };
}

// Presentation vocabulary only. Exact identifiers remain available in detail;
// unknown functions are not classified by a guessed prefix.
export function taskFunctionLabel(functionName: string) {
  const labels: Record<string, string> = {
    "facts.numeric.batch": "Update numeric data",
    "application.rule.run": "Run calculation rule",
    "facts.transfer.import.request": "Import data",
    "facts.transfer.export.request": "Export snapshot",
    "python.program.build": "Build Python source",
    "python.program.run": "Run Python program",
    "python.schedule.run": "Run program schedule",
    "schedule.occurrence.run": "Run rule schedule",
    "facts.cube.aggregate.request": "Aggregate cube data",
    "facts.source.begin": "Prepare source input",
    "application.workflow.occurrence.start": "Start workflow",
    "application.workflow.activity.complete": "Complete workflow activity",
    "metadata.layout.populated.replace.request": "Prepare model replacement",
    "metadata.layout.populated.activate.request": "Activate model replacement",
    "rules.expression.sequence.run": "Run expression sequence",
    "consolidation.full.sequence.run": "Run aggregation sequence",
    "system.transfer.retention.cleanup": "Clean up retained transfers",
  };
  return labels[functionName] || functionName;
}

export function taskFamilyLabel(family: string) {
  const labels: Record<string, string> = {
    Job: "Background jobs",
    ApplicationRuleWorkflow: "Calculation rules",
    ApplicationScheduleOccurrence: "Rule schedules",
    PythonBuild: "Program builds",
    PythonWorkflow: "Program runs",
    PythonScheduleOccurrence: "Program schedules",
    ImportExecution: "Imports",
    ExportProducer: "Exports",
    SourceBatch: "Prepared input",
    CubeAggregate: "Aggregate queries",
    ApplicationWorkflowOccurrence: "Workflows",
    ApplicationWorkflowActivity: "Workflow activities",
    LayoutReplacementBuild: "Layout builds",
    LayoutActivation: "Layout activation",
    ExpressionRuleSequence: "Expression sequences",
    FullAggregateSequence: "Aggregation sequences",
    TransferCleanup: "Transfer cleanup",
  };
  return labels[family] || family;
}

export function taskStatusLabel(status: string) {
  return (
    {
      NeedsInspection: "Needs inspection",
      PartiallySucceeded: "Partially succeeded",
      InterruptRequested: "Interruption requested",
    }[status] || status
  );
}

/** Rotate through known pending rows; each read remains one bounded request. */
export function taskObservationIds(
  tasks: readonly TaskListRow[],
  afterSequence = 0,
) {
  const pending = tasks.filter((task) => task.progressState === "inProgress");
  const next = afterSequence
    ? pending.findIndex((task) => task.sequence < afterSequence)
    : 0;
  return pending
    .slice(next < 0 ? 0 : next, (next < 0 ? 0 : next) + 100)
    .map((task) => task.taskId);
}

/** Replace only requested summaries. Missing rows are unavailable, not completed. */
export function mergeTaskObservation<T extends TaskListRow>(
  current: readonly T[],
  page: TaskListPage<T>,
  taskIds: readonly string[],
): T[] {
  const requested = new Set(taskIds);
  const priorById = new Map(current.map((task) => [task.taskId, task]));
  if (
    !taskIds.length ||
    taskIds.length > 100 ||
    requested.size !== taskIds.length ||
    taskIds.some((id) => !priorById.has(id))
  )
    throw new Error("Task status selection is invalid.");
  const observed = mergeTaskListPage([], page, 0, false);
  if (
    observed.hasMore ||
    observed.tasks.some(
      (task) =>
        !requested.has(task.taskId) ||
        priorById.get(task.taskId)?.sequence !== task.sequence,
    )
  )
    throw new Error("Task status response does not match the requested tasks.");
  const byId = new Map(observed.tasks.map((task) => [task.taskId, task]));
  return current.flatMap((task) =>
    requested.has(task.taskId)
      ? byId.has(task.taskId)
        ? [byId.get(task.taskId)!]
        : []
      : [task],
  );
}
