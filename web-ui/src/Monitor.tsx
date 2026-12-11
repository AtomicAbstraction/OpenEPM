import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
} from "react";
import { ApiError, request } from "./api";
import type { ApplicationCatalog, ApplicationSummary, Scope } from "./types";
import { outcomeAuthorityKey } from "./ReceiptInspector";
import { TaskJob } from "./TaskJob";
import { OwnedJobActivity } from "./OwnedJobActivity";
import { ApplicationQueue } from "./ApplicationQueue";
import { LayoutActivation } from "./LayoutActivation";
import { focusWhenInteractive } from "./MetadataReceiptRecovery";
import { workflowCountBasis } from "./workflow-outcome";
import { useViewMemory } from "./view-memory";
import { useTransferStatusObserver } from "./useTransferStatusObserver";
import { TaskRuleRun } from "./TaskRuleRun";
import { CalculationFailure } from "./CalculationFailure";
import { authoringContextKey } from "./python-authoring";
import type { ReferenceHandoff } from "./reference-handoff";
import {
  isTaskProgressState,
  mergeTaskListPage,
  mergeTaskObservation,
  taskObservationIds,
  readTaskListRange,
  taskListRange,
  taskListBody,
  taskFunctionLabel,
  taskFamilyLabel,
  taskStatusLabel,
  taskSubjectId,
  taskCalculation,
  taskStepLabel,
} from "./task-list";
import type { TaskListPage, TaskListRow } from "./task-list";
import { TaskHistoryTimeline, type TaskEvent } from "./TaskHistoryTimeline";
import "./activity-workspace.css";

type TaskSummary = TaskListRow & {
  relatedCalculation?: unknown;
  sourceFamily: string;
  sourceId?: string;
  interruptible: boolean;
  rerunSupported: boolean;
  createdAt?: string;
  updatedAt?: string;
  latestEvent: TaskEvent | null;
  recoveryState?:
    | "workflowCancellationPaused"
    | "scheduleCancellationUnresolved"
    | null;
};

type TaskDetail = TaskSummary & {
  events?: TaskEvent[];
  nextEvent?: number;
  hasMoreEvents?: boolean;
  result?: unknown;
};

type TaskSourceLog = {
  kind?: string;
  text?: string;
  totalCharacters?: number;
  nextCharacter?: number | null;
  hasMore?: boolean;
};

type TaskLogPage = {
  taskId: string;
  lifecycle: { events: TaskEvent[]; nextEvent: number; hasMore: boolean };
  sourceLog: TaskSourceLog | null;
};

export function mergeTaskLogPage(
  current: TaskLogPage,
  next: TaskLogPage,
): TaskLogPage {
  if (
    !next ||
    typeof next.taskId !== "string" ||
    !next.taskId ||
    !next.lifecycle ||
    !Array.isArray(next.lifecycle.events) ||
    !Number.isSafeInteger(next.lifecycle.nextEvent) ||
    next.lifecycle.nextEvent < 0 ||
    typeof next.lifecycle.hasMore !== "boolean" ||
    (next.sourceLog !== null &&
      (!next.sourceLog ||
        typeof next.sourceLog.kind !== "string" ||
        typeof next.sourceLog.text !== "string" ||
        !Number.isSafeInteger(next.sourceLog.totalCharacters) ||
        (next.sourceLog.totalCharacters ?? -1) < 0 ||
        !Number.isSafeInteger(next.sourceLog.nextCharacter) ||
        (next.sourceLog.nextCharacter ?? -1) < 0 ||
        typeof next.sourceLog.hasMore !== "boolean"))
  )
    throw new Error("Task diagnostic response is invalid.");
  if (next.taskId !== current.taskId)
    throw new Error("Task diagnostic identity changed between pages.");
  const currentEvents = current.lifecycle.events;
  const nextEvents = next.lifecycle.events;
  if (!Array.isArray(currentEvents) || !Array.isArray(nextEvents))
    throw new Error("Task diagnostic lifecycle is invalid.");
  if (
    nextEvents.length > 0 &&
    (!Number.isSafeInteger(next.lifecycle.nextEvent) ||
      next.lifecycle.nextEvent <= current.lifecycle.nextEvent)
  )
    throw new Error("Task diagnostic event cursor did not advance.");
  const eventOrdinals = new Set(
    currentEvents
      .map((event) => event.event)
      .filter((event): event is number => typeof event === "number"),
  );
  for (const event of nextEvents) {
    if (
      !event ||
      !Number.isSafeInteger(event.event) ||
      (event.event ?? 0) <= 0 ||
      typeof event.status !== "string" ||
      !event.status
    )
      throw new Error("Task diagnostic lifecycle is invalid.");
    if (eventOrdinals.has(event.event as number))
      throw new Error("Task diagnostic lifecycle repeated an event.");
    eventOrdinals.add(event.event as number);
  }
  let eventCursor = current.lifecycle.nextEvent;
  for (const event of nextEvents) {
    if ((event.event as number) <= eventCursor)
      throw new Error("Task diagnostic events are out of order.");
    eventCursor = event.event as number;
  }
  if (
    next.lifecycle.nextEvent !== eventCursor ||
    (next.lifecycle.hasMore && !nextEvents.length)
  )
    throw new Error("Task diagnostic event cursor is invalid.");
  let sourceLog: TaskSourceLog | null = null;
  if (next.sourceLog) {
    const prior = current.sourceLog;
    if (
      prior &&
      (next.sourceLog.kind !== prior.kind ||
        next.sourceLog.totalCharacters !== prior.totalCharacters)
    )
      throw new Error("Task diagnostic source identity changed between pages.");
    const nextText = next.sourceLog.text || "";
    const priorCursor = prior?.nextCharacter ?? 0;
    if (
      nextText &&
      (typeof next.sourceLog.nextCharacter !== "number" ||
        next.sourceLog.nextCharacter <= priorCursor)
    )
      throw new Error("Task diagnostic character cursor did not advance.");
    if (
      next.sourceLog.nextCharacter !==
        priorCursor + Array.from(nextText).length ||
      next.sourceLog.nextCharacter! > next.sourceLog.totalCharacters! ||
      next.sourceLog.hasMore !==
        next.sourceLog.nextCharacter! < next.sourceLog.totalCharacters! ||
      (next.sourceLog.hasMore && !nextText)
    )
      throw new Error("Task diagnostic character cursor is invalid.");
    sourceLog = {
      ...next.sourceLog,
      text: `${prior?.text || ""}${nextText}`,
    };
  }
  return {
    ...next,
    lifecycle: {
      ...next.lifecycle,
      events: [...currentEvents, ...nextEvents],
    },
    sourceLog,
  };
}

type ProgressState = "attention" | "running" | "succeeded" | "other";

export type TaskProgressRow = {
  sourceFamily: string;
  attention: number;
  running: number;
  succeeded: number;
  other: number;
  total: number;
};

async function readTaskDetail(
  scope: Scope,
  taskId: string,
  signal: AbortSignal,
) {
  const detail = await request<TaskDetail>(
    "/api/task",
    {
      ...scope,
      taskId,
      afterEvent: 0,
      eventLimit: 100,
    },
    signal,
  );
  if (detail.taskId !== taskId)
    throw new Error(
      "The task response does not match the requested reference.",
    );
  if (!isTaskProgressState(detail.progressState))
    throw new Error("Task progress is unavailable.");
  return detail;
}

function taskStateClass(task: TaskSummary) {
  if (task.progressState === "inProgress") return "running";
  if (task.progressState === "other") return "neutral";
  return task.progressState;
}

const TASK_PAGE_SIZE = 100;

function matchingTasks(
  tasks: TaskSummary[],
  query: string,
  family: string,
  state: string,
) {
  const search = query.trim().toLocaleLowerCase();
  return tasks.filter(
    (task) =>
      (!family || task.sourceFamily === family) &&
      (state === "all" ||
        (state === "other"
          ? taskStateClass(task) === "neutral"
          : taskStateClass(task) === state)) &&
      (!search ||
        `${taskSubjectId(task) || ""} ${taskStepLabel(task) || ""} ${task.taskId} ${task.sourceId || ""} ${task.function} ${taskFunctionLabel(task.function)} ${task.sourceFamily} ${taskFamilyLabel(task.sourceFamily)} ${task.status} ${taskStatusLabel(task.status)}`
          .toLocaleLowerCase()
          .includes(search)),
  );
}

export function taskProgressRows(tasks: TaskSummary[]): TaskProgressRow[] {
  const rows = new Map<string, TaskProgressRow>();
  tasks.forEach((task) => {
    const sourceFamily = task.sourceFamily || "Unclassified";
    const row = rows.get(sourceFamily) || {
      sourceFamily,
      attention: 0,
      running: 0,
      succeeded: 0,
      other: 0,
      total: 0,
    };
    const state = taskStateClass(task);
    const group: ProgressState =
      state === "attention" || state === "running" || state === "succeeded"
        ? state
        : "other";
    row[group] += 1;
    row.total += 1;
    rows.set(sourceFamily, row);
  });
  return [...rows.values()].sort(
    (left, right) =>
      right.attention + right.running - (left.attention + left.running) ||
      right.total - left.total ||
      left.sourceFamily.localeCompare(right.sourceFamily),
  );
}

function time(value?: string) {
  if (!value) return "—";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString();
}

function fitTaskTableViewport(element: HTMLDivElement) {
  if (window.innerWidth <= 1200 || window.innerHeight <= 500) {
    element.style.removeProperty("--task-table-height");
    return;
  }
  const footer = element.parentElement?.querySelector("footer");
  const documentTop = element.getBoundingClientRect().top + window.scrollY;
  const available =
    window.innerHeight -
    documentTop -
    (footer?.getBoundingClientRect().height || 0) -
    16;
  element.style.setProperty(
    "--task-table-height",
    `${Math.max(200, Math.min(620, available))}px`,
  );
}

function observeTaskTableViewport(element: HTMLDivElement | null) {
  if (!element || typeof ResizeObserver === "undefined") return;
  const update = () => fitTaskTableViewport(element);
  const observer = new ResizeObserver(update);
  // Header wrapping and expanded workload information change the space above
  // the table. Page scrolling must not continuously resize its inner viewport.
  observer.observe(element);
  const main = element.closest("main");
  const workspace = element.closest(".monitor-page");
  if (main) observer.observe(main);
  if (workspace) observer.observe(workspace);
  window.addEventListener("resize", update);
  update();
  return () => {
    observer.disconnect();
    window.removeEventListener("resize", update);
    element.style.removeProperty("--task-table-height");
  };
}

import { CalculationRunActivity } from "./CalculationRunActivity";

export type MonitorProps = {
  activitySection?: string;
  targetCalculationRunId?: string;
  onCalculationRunChange?: (workflowId: string | null) => void;
  onOwnedJobChange?: (jobId: string | null) => void;
  app?: ApplicationSummary;
  catalog: ApplicationCatalog | null;
  onRefreshCatalog?: (signal?: AbortSignal) => Promise<ApplicationCatalog>;
  onRequestTransition?: (action: () => void, preserveDrafts?: boolean) => void;
  targetTaskId?: string;
  onTaskContextChange?: (taskId: string | null) => void;
  onTaskSelectionChange?: (taskId: string | null) => void;
  onCloseTask?: () => void;
  onOpenReference?: (reference: ReferenceHandoff) => void;
};

export function Monitor(props: MonitorProps) {
  const { app, catalog } = props;
  if (!app || !catalog) return <p role="status">Reading application access…</p>;
  if (catalog.applicationAccess.authorizationModel === "group_assignments") {
    const calculations = Boolean(
      catalog.functions["application.rule.run.list"] &&
        catalog.functions["application.rule.run.read"],
    );
    const section =
      props.activitySection ||
      (props.targetTaskId
        ? "changes"
        : calculations
          ? "calculations"
          : "changes");
    if (section === "calculations") {
      if (!calculations)
        return <p>Calculation runs are unavailable for your current access.</p>;
      return (
        <CalculationRunActivity
          {...props}
          app={app}
          catalog={catalog}
          key={JSON.stringify([
            outcomeAuthorityKey(app, catalog),
            catalog.revisions.metadata,
            catalog.revisions.policy,
            catalog.revisions.schemaEpoch,
            Boolean(catalog.functions["application.rule.run.list"]),
            Boolean(catalog.functions["application.rule.run.read"]),
          ])}
        />
      );
    }
    if (!catalog.ownedJobOperations?.includes("list"))
      return <p>Activity is unavailable for your current access.</p>;
    return (
      <OwnedJobActivity
        {...props}
        app={app}
        catalog={catalog}
        key={JSON.stringify([
          outcomeAuthorityKey(app, catalog),
          catalog.revisions.metadata,
          catalog.revisions.policy,
          catalog.revisions.schemaEpoch,
          catalog.ownedJobOperations,
        ])}
      />
    );
  }
  return <TaskActivity {...props} />;
}

function TaskActivity({
  app,
  catalog,
  onRefreshCatalog,
  onRequestTransition = (action) => action(),
  targetTaskId,
  onTaskContextChange,
  onTaskSelectionChange,
  onCloseTask,
  onOpenReference,
}: MonitorProps) {
  const scope = app
    ? { workspaceId: app.workspaceId, applicationId: app.applicationId }
    : null;
  const taskResultsStatusId = useId();
  const [tasks, setTasks] = useState<TaskSummary[]>([]);
  const [taskListState, setTaskListState] = useState<
    "loading" | "ready" | "unavailable"
  >("loading");
  const [nextSequence, setNextSequence] = useState<number | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [view, setView] = useViewMemory<{
    query: string;
    attentionOnly: boolean;
    includeCalculationSteps: boolean;
    family: string;
    state: string;
    beforeSequence: number;
    throughSequence: number;
    lastTaskId: string;
    pageStart: number;
  }>(scope && catalog ? outcomeAuthorityKey(scope, catalog) : "", "activity", {
    query: "",
    attentionOnly: false,
    includeCalculationSteps: false,
    family: "",
    state: "all",
    beforeSequence: 0,
    throughSequence: 0,
    lastTaskId: "",
    pageStart: 0,
  });
  const [resumedList, setResumedList] = useState(false);
  const [resultRefreshGeneration, setResultRefreshGeneration] = useState(0);
  const attentionOnly = view.attentionOnly;
  const includeCalculationSteps = view.includeCalculationSteps === true;
  const query = view.query;
  const selectedFamily = view.family;
  const selectedState = view.state as ProgressState | "all";
  const setQuery = (query: string) => {
    resetTaskScroll();
    setView((current) => ({ ...current, query, pageStart: 0 }));
  };
  const setSelectedFamily = (family: string) => {
    resetTaskScroll();
    setView((current) => ({ ...current, family, pageStart: 0 }));
  };
  const setSelectedState = (state: ProgressState | "all") => {
    resetTaskScroll();
    setView((current) => ({ ...current, state, pageStart: 0 }));
  };
  const [selected, setSelected] = useState<TaskDetail | null>(null);
  const [readingTaskId, setReadingTaskId] = useState<string | null>(null);
  const [listError, setListError] = useState("");
  const [detailError, setDetailError] = useState("");
  const [statusGeneration, setStatusGeneration] = useState(0);
  const [statusAnnouncement, setStatusAnnouncement] = useState("");
  const lastObservedSequence = useRef(0);
  const observationFocus = useRef<HTMLElement | null>(null);
  const listControls = useRef<HTMLDivElement | null>(null);
  const busy = taskListState === "loading" || readingTaskId !== null;
  const error = detailError || listError;
  const taskListRead = useRef<AbortController | null>(null);
  const taskDetailRead = useRef<AbortController | null>(null);
  const initialTaskListRead = useRef<AbortSignal | null>(null);
  // A route requests an initial selection. Close and filtering may dismiss it
  // without changing that route; list reloads must respect the current intent.
  const requestedTask = useRef<string | null>(targetTaskId || null);
  const routedTaskSelection = Boolean(onTaskSelectionChange);
  const selectionRouteEcho = useRef<{ taskId: string | null } | null>(null);
  function publishTaskSelection(taskId: string | null) {
    if (!onTaskSelectionChange || taskId === (targetTaskId || null)) return;
    selectionRouteEcho.current = { taskId };
    onTaskSelectionChange(taskId);
  }
  useLayoutEffect(() => {
    requestedTask.current = targetTaskId || null;
  }, [app?.workspaceId, app?.applicationId, targetTaskId]);
  const taskOpener = useRef<{
    element: HTMLButtonElement;
    returnElement?: HTMLButtonElement;
    entering: boolean;
  } | null>(null);
  const closeTaskButton = useRef<HTMLButtonElement>(null);
  const taskSearch = useRef<HTMLInputElement>(null);
  const returnTaskFocus = useRef<HTMLElement | null>(null);
  const taskButtons = useRef(new Map<string, HTMLButtonElement>());
  const taskRecords = useRef<HTMLDivElement>(null);
  const bindTaskRecords = useCallback((element: HTMLDivElement | null) => {
    taskRecords.current = element;
    return observeTaskTableViewport(element);
  }, []);
  const restoreTaskPosition = useRef<string | null>(null);
  function resetTaskScroll() {
    if (taskRecords.current) taskRecords.current.scrollTop = 0;
  }

  useLayoutEffect(() => {
    if (
      taskListState !== "ready" ||
      readingTaskId ||
      !restoreTaskPosition.current
    )
      return;
    const button = taskButtons.current.get(restoreTaskPosition.current);
    const region = taskRecords.current;
    restoreTaskPosition.current = null;
    if (!button || !region) return;
    fitTaskTableViewport(region);
    const row = button.closest("tr")!;
    const headerHeight =
      region.querySelector("thead")?.getBoundingClientRect().height || 0;
    // Restore the row inside its table, without scrolling the whole page or
    // stealing focus from the returning detail or a control the user chose.
    region.scrollTop +=
      row.getBoundingClientRect().top -
      region.getBoundingClientRect().top -
      headerHeight;
  }, [tasks, selected, taskListState, readingTaskId]);

  useLayoutEffect(() => {
    if (selected) {
      const opener = taskOpener.current;
      if (!opener?.entering) return;
      opener.entering = false;
      // Keep the user's new position if they moved elsewhere while reading.
      if (
        opener.element.ownerDocument.activeElement === opener.element ||
        (!opener.element.isConnected &&
          document.activeElement === document.body)
      )
        return focusWhenInteractive(closeTaskButton.current);
    } else if (returnTaskFocus.current) {
      const opener = returnTaskFocus.current;
      returnTaskFocus.current = null;
      return focusWhenInteractive(
        opener.isConnected ? opener : taskSearch.current,
      );
    }
  }, [selected]);

  function changeTaskContext(action?: () => void, clearRoute = true) {
    onRequestTransition(() => {
      requestedTask.current = null;
      taskDetailRead.current?.abort();
      taskOpener.current = null;
      setReadingTaskId(null);
      setDetailError("");
      setSelected(null);
      onTaskContextChange?.(null);
      if (clearRoute) publishTaskSelection(null);
      action?.();
    }, true);
  }

  function closeTaskDetail() {
    // Search stays mounted even when the refreshed list removes the prior row.
    const original =
      taskOpener.current?.returnElement ?? taskOpener.current?.element;
    const opener =
      taskListState === "loading"
        ? null
        : original?.isConnected
          ? original
          : routedTaskSelection && selected
            ? taskButtons.current.get(selected.taskId)
            : null;
    changeTaskContext(() => {
      returnTaskFocus.current = opener ?? taskSearch.current;
    });
  }

  useLayoutEffect(() => {
    const prior = observationFocus.current;
    observationFocus.current = null;
    if (
      prior &&
      (!prior.isConnected ||
        (prior instanceof HTMLButtonElement && prior.disabled)) &&
      document.activeElement === document.body
    )
      return focusWhenInteractive(taskSearch.current);
  }, [tasks, taskListState]);
  const taskObserver = useTransferStatusObserver({
    contextKey: JSON.stringify([
      scope && catalog ? outcomeAuthorityKey(scope, catalog) : "",
      attentionOnly,
      includeCalculationSteps,
      statusGeneration,
    ]),
    enabled:
      taskListState === "ready" &&
      tasks.some((task) => task.progressState === "inProgress"),
    paused: false,
    intervalMs: 5000,
    read: async (signal) => {
      if (!scope) return false;
      const ids = taskObservationIds(tasks, lastObservedSequence.current);
      if (!ids.length) return false;
      const rememberFocus = () => {
        const active = document.activeElement;
        if (
          active instanceof HTMLElement &&
          listControls.current?.contains(active)
        )
          observationFocus.current = active;
      };
      try {
        const page = await request<TaskListPage<TaskSummary>>(
          "/api/tasks",
          {
            ...taskListBody(scope, 0, attentionOnly, includeCalculationSteps),
            taskIds: ids,
          },
          signal,
        );
        if (signal.aborted) return false;
        const current = mergeTaskObservation(tasks, page, ids);
        const removed = current.length < tasks.length;
        const priorById = new Map(tasks.map((task) => [task.taskId, task]));
        const changed = page.tasks.filter((task) => {
          const prior = priorById.get(task.taskId)!;
          return (
            task.status !== prior.status ||
            task.progressState !== prior.progressState ||
            task.recoveryState !== prior.recoveryState
          );
        });
        rememberFocus();
        if (removed)
          setStatusAnnouncement(
            `Task list updated. ${current.length} tasks loaded.`,
          );
        else if (changed.length === 1) {
          const task = changed[0];
          setStatusAnnouncement(
            `${taskSubjectId(task) || taskStepLabel(task) || taskFunctionLabel(task.function)} #${task.sequence}: ${taskStatusLabel(task.status)}.`,
          );
        } else if (changed.length > 1) {
          const counts = new Map<string, number>();
          for (const task of changed)
            counts.set(task.status, (counts.get(task.status) || 0) + 1);
          setStatusAnnouncement(
            `${changed.length} tasks updated: ${[...counts].map(([status, count]) => `${count} ${taskStatusLabel(status).toLowerCase()}`).join(", ")}.`,
          );
        }
        lastObservedSequence.current = tasks.find(
          (task) => task.taskId === ids.at(-1),
        )!.sequence;
        setTasks(current);
        return current.some((task) => task.progressState === "inProgress");
      } catch (reason) {
        if (signal.aborted) return false;
        rememberFocus();
        setTasks([]);
        setNextSequence(null);
        setHasMore(false);
        setStatusAnnouncement("");
        setTaskListState("unavailable");
        setListError(
          reason instanceof Error
            ? reason.message
            : "Unable to read task status",
        );
        if (reason instanceof ApiError && [401, 403].includes(reason.status)) {
          taskDetailRead.current?.abort();
          setReadingTaskId(null);
          if (document.activeElement?.closest(".task-drawer"))
            returnTaskFocus.current = taskSearch.current;
          setSelected(null);
          onTaskContextChange?.(null);
        }
        return false;
      }
    },
  });

  async function load(append = false, restore = false, keepRange = false) {
    if (!scope) return;
    taskObserver.stop();
    setStatusGeneration((value) => value + 1);
    lastObservedSequence.current = 0;
    setStatusAnnouncement("");
    taskListRead.current?.abort();
    const controller = new AbortController();
    taskListRead.current = controller;
    const { signal } = controller;
    setTaskListState("loading");
    setListError("");
    try {
      const range =
        (restore || keepRange) && view.throughSequence > 0
          ? {
              beforeSequence: view.beforeSequence,
              throughSequence: view.throughSequence,
            }
          : null;
      if (!append && !keepRange) {
        setResumedList(Boolean(range));
        restoreTaskPosition.current = range ? view.lastTaskId : null;
      }
      const readPage = (cursor: number) =>
        request<TaskListPage<TaskSummary>>(
          "/api/tasks",
          taskListBody(scope, cursor, attentionOnly, includeCalculationSteps),
          signal,
        );
      const cursor = append ? nextSequence || 0 : 0;
      const list = range
        ? await readTaskListRange(readPage, range, signal)
        : mergeTaskListPage(tasks, await readPage(cursor), cursor, append);
      if (signal.aborted) return;
      setTasks(list.tasks);
      setNextSequence(list.nextSequence);
      setHasMore(list.hasMore);
      setTaskListState("ready");
      const remembered = taskListRange(list.tasks);
      setView((current) => {
        const matches = matchingTasks(
          list.tasks,
          current.query,
          current.family,
          current.state,
        );
        let pageStart = range || keepRange ? current.pageStart : 0;
        if (append) {
          const previous = matchingTasks(
            tasks,
            current.query,
            current.family,
            current.state,
          ).length;
          // Show the first newly loaded match; an empty older page leaves the
          // existing result page in place and still advances the server cursor.
          pageStart =
            matches.length > previous
              ? Math.floor(previous / TASK_PAGE_SIZE) * TASK_PAGE_SIZE
              : current.pageStart;
          restoreTaskPosition.current = matches[previous]?.taskId ?? null;
        } else if (range && !keepRange) {
          const anchor = matches.findIndex(
            (task) => task.taskId === current.lastTaskId,
          );
          if (anchor >= 0)
            pageStart = Math.floor(anchor / TASK_PAGE_SIZE) * TASK_PAGE_SIZE;
        }
        return {
          ...current,
          pageStart,
          beforeSequence: remembered?.beforeSequence ?? 0,
          throughSequence: remembered?.throughSequence ?? 0,
        };
      });
    } catch (reason) {
      if (signal.aborted) return;
      setTasks([]);
      setNextSequence(null);
      setHasMore(false);
      setTaskListState("unavailable");
      setListError(
        reason instanceof Error ? reason.message : "Unable to read tasks",
      );
    }
  }

  async function open(
    task: Pick<TaskSummary, "taskId">,
    {
      opener,
      returnElement,
      refresh = false,
    }: {
      opener?: HTMLButtonElement;
      returnElement?: HTMLButtonElement;
      refresh?: boolean;
    } = {},
  ) {
    if (!scope) return;
    requestedTask.current = task.taskId;
    taskDetailRead.current?.abort();
    const controller = new AbortController();
    taskDetailRead.current = controller;
    const { signal } = controller;
    setReadingTaskId(task.taskId);
    setDetailError("");
    if (!refresh) {
      taskOpener.current = opener
        ? { element: opener, returnElement, entering: true }
        : null;
      setSelected(null);
      onTaskContextChange?.(null);
    }
    try {
      const detail = await readTaskDetail(scope, task.taskId, signal);
      if (signal.aborted || requestedTask.current !== task.taskId) return;
      if (!refresh) {
        setView((current) => ({ ...current, lastTaskId: detail.taskId }));
        const returnedRow = taskButtons.current.get(detail.taskId);
        if (!opener && returnedRow)
          taskOpener.current = { element: returnedRow, entering: false };
      }
      setSelected(detail);
      if (!refresh) onTaskContextChange?.(detail.taskId);
      if (!refresh && opener) publishTaskSelection(detail.taskId);
    } catch (reason) {
      if (signal.aborted) return;
      if (refresh) {
        setSelected(null);
        onTaskContextChange?.(null);
      }
      setDetailError(
        reason instanceof Error ? reason.message : "Unable to read task",
      );
      if (!refresh && opener) publishTaskSelection(task.taskId);
    } finally {
      if (!signal.aborted) setReadingTaskId(null);
    }
  }

  useLayoutEffect(
    () => () => {
      taskListRead.current?.abort();
      taskDetailRead.current?.abort();
    },
    [app?.workspaceId, app?.applicationId],
  );
  useEffect(() => {
    if (!scope) return;
    taskListRead.current?.abort();
    taskDetailRead.current?.abort();
    taskOpener.current = null;
    setTasks([]);
    setSelected(null);
    setReadingTaskId(null);
    setDetailError("");
    onTaskContextChange?.(null);
    const requested = requestedTask.current;
    const loading = load(false, !requested || requested === view.lastTaskId);
    const signal = taskListRead.current?.signal;
    initialTaskListRead.current = signal ?? null;
    void loading.then(() => {
      if (initialTaskListRead.current === signal)
        initialTaskListRead.current = null;
      if (signal && !signal.aborted && requestedTask.current)
        void open({ taskId: requestedTask.current });
    });
  }, [
    app?.workspaceId,
    app?.applicationId,
    attentionOnly,
    includeCalculationSteps,
  ]);
  useEffect(() => {
    const target = targetTaskId || null;
    // Ignore an older effect after a newer local close/selection. Route changes
    // inspect a task; they do not replace or cancel the current list page.
    if (target !== requestedTask.current) return;
    if (selectionRouteEcho.current?.taskId === target) {
      selectionRouteEcho.current = null;
      return;
    }
    // Initial/context reads open the latest requested task after loading rows.
    if (
      initialTaskListRead.current?.aborted === false ||
      taskListState !== "ready" ||
      target === (selected?.taskId || null)
    )
      return;
    taskDetailRead.current?.abort();
    if (target) void open({ taskId: target });
    else {
      taskOpener.current = null;
      setSelected(null);
      setReadingTaskId(null);
      setDetailError("");
      onTaskContextChange?.(null);
    }
  }, [targetTaskId]);
  useEffect(() => {
    if (
      routedTaskSelection &&
      (selected?.taskId || null) === (targetTaskId || null)
    )
      onTaskContextChange?.(selected?.taskId || null);
  }, [
    selected?.taskId,
    targetTaskId,
    routedTaskSelection,
    onTaskContextChange,
  ]);

  const progressRows = useMemo(() => taskProgressRows(tasks), [tasks]);
  const counts = useMemo(
    () =>
      progressRows.reduce(
        (summary, row) => ({
          visible: summary.visible + row.total,
          attention: summary.attention + row.attention,
          running: summary.running + row.running,
          succeeded: summary.succeeded + row.succeeded,
        }),
        { visible: 0, attention: 0, running: 0, succeeded: 0 },
      ),
    [progressRows],
  );
  const visibleTasks = useMemo(
    () => matchingTasks(tasks, query, selectedFamily, selectedState),
    [tasks, selectedFamily, selectedState, query],
  );
  const pageStart = Math.min(
    view.pageStart,
    Math.max(
      0,
      Math.floor((visibleTasks.length - 1) / TASK_PAGE_SIZE) * TASK_PAGE_SIZE,
    ),
  );
  const pageTasks = visibleTasks.slice(pageStart, pageStart + TASK_PAGE_SIZE);
  const taskPageId = useId();
  function changeResultPage(start: number) {
    changeTaskContext(() => {
      resetTaskScroll();
      setView((current) => ({ ...current, pageStart: start }));
    });
  }

  function selectProgress(sourceFamily: string, state: ProgressState) {
    if (selectedFamily === sourceFamily && selectedState === state) {
      setSelectedFamily("");
      setSelectedState("all");
      return;
    }
    setSelectedFamily(sourceFamily);
    setSelectedState(state);
  }

  return (
    <div className="page monitor-page task-activity-page">
      {targetTaskId && readingTaskId === targetTaskId && !selected && (
        <p className="context-note" role="status">
          Checking current access to the referenced task…
        </p>
      )}
      {error && (
        <div className="inline-error" role="alert">
          {error}
        </div>
      )}
      <p
        className="sr-only"
        id={taskResultsStatusId}
        role="status"
        aria-live="polite"
        aria-atomic="true"
        aria-label="Task updates"
      >
        <span>
          {taskListState === "loading"
            ? "Reading task results…"
            : taskListState === "unavailable"
              ? "Task results are unavailable. Refresh to retry."
              : busy
                ? "Reading task details…"
                : statusAnnouncement ||
                  `${counts.visible} ${counts.visible === 1 ? "task" : "tasks"} loaded.${hasMore ? " More tasks are available." : ""}`}
        </span>
      </p>
      <div
        className={
          selected ? "monitor-workspace with-task" : "monitor-workspace"
        }
      >
        <div className="monitor-data" ref={listControls}>
          <div className="page-heading">
            <div>
              <h1>Activity</h1>
              <p>Operations and their current status in this application.</p>
            </div>
            <div className="page-actions">
              <button
                aria-pressed={includeCalculationSteps}
                aria-disabled={busy || undefined}
                onClick={() => {
                  if (busy) return;
                  changeTaskContext(() => {
                    setView((current) => ({
                      ...current,
                      includeCalculationSteps: !includeCalculationSteps,
                      family: "",
                      state: "all",
                      beforeSequence: 0,
                      throughSequence: 0,
                      lastTaskId: "",
                    }));
                    setNextSequence(null);
                  });
                }}
              >
                {includeCalculationSteps
                  ? "Hide calculation steps"
                  : "Show calculation steps"}
              </button>
              <button
                className={attentionOnly ? "active" : ""}
                aria-pressed={attentionOnly}
                aria-disabled={busy || undefined}
                onClick={() => {
                  if (busy) return;
                  changeTaskContext(() => {
                    setView((current) => ({
                      ...current,
                      attentionOnly: !current.attentionOnly,
                      family: "",
                      state: "all",
                      beforeSequence: 0,
                      throughSequence: 0,
                      lastTaskId: "",
                    }));
                    setNextSequence(null);
                  });
                }}
              >
                {attentionOnly ? "Show all operations" : "Needs attention"}
              </button>
              <button
                aria-disabled={
                  readingTaskId !== null ||
                  (taskListState === "loading" && !resumedList) ||
                  undefined
                }
                onClick={() => {
                  if (
                    readingTaskId !== null ||
                    (taskListState === "loading" && !resumedList)
                  )
                    return;
                  setResultRefreshGeneration((value) => value + 1);
                  void load();
                  if (requestedTask.current)
                    void open(
                      { taskId: requestedTask.current },
                      { refresh: selected !== null },
                    );
                }}
              >
                {resumedList ? "Show newest work" : "Refresh"}
              </button>
            </div>
          </div>
          {attentionOnly && !resumedList && taskListState === "ready" && (
            <p className="context-note" role="status">
              Showing the newest server-filtered tasks that need attention.
            </p>
          )}
          {resumedList && taskListState !== "unavailable" && (
            <p className="context-note" role="status">
              {taskListState === "loading"
                ? "Restoring your previous task list…"
                : "Previous task list · current results"}
            </p>
          )}
          <div
            className="monitor-summary"
            role="group"
            aria-label="Loaded task counts"
          >
            <SummaryMetric
              label="Loaded work"
              value={taskListState === "ready" ? counts.visible : null}
            />
            <SummaryMetric
              label="Needs attention"
              value={taskListState === "ready" ? counts.attention : null}
              tone="attention"
            />
            <SummaryMetric
              label="In progress"
              value={taskListState === "ready" ? counts.running : null}
              tone="running"
            />
            <SummaryMetric
              label="Succeeded"
              value={taskListState === "ready" ? counts.succeeded : null}
              tone="succeeded"
            />
          </div>
          <details className="monitor-breakdown">
            <summary>Workload by type</summary>
            <section
              className="panel workload-matrix"
              aria-labelledby="workload-title"
            >
              <div className="section-title">
                <div>
                  <h2 id="workload-title">Workload by type</h2>
                  <p>Select a count to filter the loaded task records.</p>
                </div>
              </div>
              <div
                className="workload-matrix-scroll"
                tabIndex={0}
                role="region"
                aria-label="Task progress matrix"
                aria-busy={taskListState === "loading"}
              >
                <table>
                  <caption>Task progress by work family</caption>
                  <thead>
                    <tr>
                      <th scope="col">Work family</th>
                      <th scope="col">Needs attention</th>
                      <th scope="col">In progress</th>
                      <th scope="col">Succeeded</th>
                      <th scope="col">Other</th>
                      <th scope="col">Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {progressRows.map((row) => (
                      <tr key={row.sourceFamily}>
                        <th scope="row">{taskFamilyLabel(row.sourceFamily)}</th>
                        {(
                          [
                            ["attention", row.attention],
                            ["running", row.running],
                            ["succeeded", row.succeeded],
                            ["other", row.other],
                          ] as Array<[ProgressState, number]>
                        ).map(([state, value]) => (
                          <td key={state}>
                            <button
                              type="button"
                              className={
                                selectedFamily === row.sourceFamily &&
                                selectedState === state
                                  ? `matrix-count ${state} selected`
                                  : `matrix-count ${state}`
                              }
                              aria-pressed={
                                selectedFamily === row.sourceFamily &&
                                selectedState === state
                              }
                              aria-label={`${taskFamilyLabel(row.sourceFamily)}, ${state === "running" ? "in progress" : state}, ${value}`}
                              disabled={!value}
                              onClick={() =>
                                selectProgress(row.sourceFamily, state)
                              }
                            >
                              {value}
                            </button>
                          </td>
                        ))}
                        <td>{row.total}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {!progressRows.length && !busy && taskListState === "ready" && (
                <p className="empty-monitor">No task families are visible.</p>
              )}
            </section>
          </details>
          {(selectedFamily || selectedState !== "all") && (
            <div className="monitor-active-filter">
              <span>
                Loaded records: {taskFamilyLabel(selectedFamily)} ·{" "}
                {selectedState === "running" ? "in progress" : selectedState}
              </span>
              <button
                type="button"
                onClick={() => {
                  setSelectedFamily("");
                  setSelectedState("all");
                }}
              >
                Clear matrix filter
              </button>
            </div>
          )}
          <section className="monitor-table panel">
            <div className="monitor-search">
              <label>
                Search loaded tasks
                <input
                  ref={taskSearch}
                  type="search"
                  value={query}
                  placeholder="Rule, task ID, operation or status"
                  onChange={(event) => setQuery(event.target.value)}
                />
              </label>
              {taskListState === "ready" && (
                <span>
                  {visibleTasks.length} matching · {tasks.length} loaded
                  {hasMore ? " · more available" : ""}
                </span>
              )}
            </div>
            <div
              className="table-scroll"
              ref={bindTaskRecords}
              tabIndex={0}
              role="region"
              aria-label="Task records"
            >
              <table aria-rowcount={visibleTasks.length + 1}>
                <caption>Loaded operations</caption>
                <thead>
                  <tr>
                    <th scope="col">Work</th>
                    <th scope="col">Status</th>
                    <th scope="col" className="task-updated-column">
                      Updated
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {pageTasks.map((task, index) => (
                    <tr
                      key={task.taskId}
                      aria-rowindex={pageStart + index + 2}
                      className={
                        selected?.taskId === task.taskId
                          ? "selected"
                          : undefined
                      }
                    >
                      <td>
                        <button
                          className="task-link"
                          aria-describedby={`${taskResultsStatusId}-${task.taskId}`}
                          ref={(element) => {
                            if (element)
                              taskButtons.current.set(task.taskId, element);
                            else taskButtons.current.delete(task.taskId);
                          }}
                          aria-disabled={busy || undefined}
                          aria-pressed={selected?.taskId === task.taskId}
                          onClick={(event) => {
                            if (busy) return;
                            const opener = event.currentTarget;
                            changeTaskContext(
                              () => void open(task, { opener }),
                              false,
                            );
                          }}
                        >
                          {taskSubjectId(task) ||
                            taskStepLabel(task) ||
                            taskFunctionLabel(task.function)}
                        </button>
                        <span
                          className="task-source"
                          id={`${taskResultsStatusId}-${task.taskId}`}
                        >
                          <span>
                            {taskSubjectId(task) || taskStepLabel(task)
                              ? taskFunctionLabel(task.function)
                              : taskFamilyLabel(task.sourceFamily)}
                          </span>
                          <span>#{task.sequence}</span>
                        </span>
                        <time
                          className="task-inline-date"
                          dateTime={task.updatedAt}
                        >
                          Updated {time(task.updatedAt)}
                        </time>
                      </td>
                      <td>
                        <span className={`task-state ${taskStateClass(task)}`}>
                          {taskStatusLabel(task.status)}
                        </span>
                      </td>
                      <td className="task-time task-updated-column">
                        <time dateTime={task.updatedAt}>
                          {time(task.updatedAt)}
                        </time>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!visibleTasks.length && !busy && taskListState === "ready" && (
              <p className="empty-monitor">
                {tasks.length
                  ? "No loaded tasks match the current filters."
                  : resumedList
                    ? "No tasks remain visible in this previous list. Show newest work to restart."
                    : attentionOnly
                      ? "No visible tasks need attention."
                      : "No visible durable tasks for this application."}
              </p>
            )}
            <footer>
              {visibleTasks.length > TASK_PAGE_SIZE && (
                <nav
                  className="task-result-pages"
                  aria-label="Task result pages"
                >
                  <button
                    aria-disabled={busy || pageStart === 0 || undefined}
                    aria-describedby={taskPageId}
                    onClick={() => {
                      if (!busy && pageStart > 0)
                        changeResultPage(pageStart - TASK_PAGE_SIZE);
                    }}
                  >
                    Previous page
                  </button>
                  <span id={taskPageId} aria-live="polite" aria-atomic="true">
                    {pageStart + 1}–{pageStart + pageTasks.length} of{" "}
                    {visibleTasks.length} matching
                  </span>
                  <button
                    aria-disabled={
                      busy ||
                      pageStart + TASK_PAGE_SIZE >= visibleTasks.length ||
                      undefined
                    }
                    aria-describedby={taskPageId}
                    onClick={() => {
                      if (
                        !busy &&
                        pageStart + TASK_PAGE_SIZE < visibleTasks.length
                      )
                        changeResultPage(pageStart + TASK_PAGE_SIZE);
                    }}
                  >
                    Next page
                  </button>
                </nav>
              )}
              <button
                aria-disabled={busy || !hasMore || undefined}
                aria-describedby={taskResultsStatusId}
                tabIndex={hasMore ? 0 : -1}
                onClick={() => {
                  if (!busy && hasMore)
                    changeTaskContext(() => void load(true));
                }}
              >
                Load older tasks
              </button>
            </footer>
          </section>
          <div className="monitor-specialist">
            {scope && catalog?.applicationAccess.role === "Administrator" && (
              <ApplicationQueue
                key={outcomeAuthorityKey(scope, catalog)}
                scope={scope}
              />
            )}
          </div>
        </div>
        {selected && (
          <TaskPanel
            key={JSON.stringify([
              scope!.workspaceId,
              scope!.applicationId,
              selected.taskId,
              catalog ? outcomeAuthorityKey(scope!, catalog) : null,
            ])}
            task={selected}
            scope={scope!}
            catalog={catalog}
            onOpenReference={onOpenReference}
            onOpenCalculation={(taskId, opener) => {
              const returnElement =
                taskOpener.current?.returnElement ??
                taskOpener.current?.element;
              onRequestTransition(
                () => void open({ taskId }, { opener, returnElement }),
                true,
              );
            }}
            onRefreshCatalog={onRefreshCatalog}
            resultRefreshGeneration={resultRefreshGeneration}
            onOutcomeChanged={() => {
              void load(false, false, true);
              void open(selected, { refresh: true });
            }}
            closeButtonRef={closeTaskButton}
            onUnavailable={(message) => {
              taskDetailRead.current?.abort();
              setReadingTaskId(null);
              returnTaskFocus.current = taskSearch.current;
              setSelected(null);
              onTaskContextChange?.(null);
              setDetailError(message);
            }}
            close={
              selected.taskId === targetTaskId && onCloseTask
                ? onCloseTask
                : closeTaskDetail
            }
          />
        )}
      </div>
    </div>
  );
}

function SummaryMetric({
  label,
  value,
  tone = "",
}: {
  label: string;
  value: number | null;
  tone?: string;
}) {
  return (
    <div className={tone}>
      <small>{label}</small>
      <strong>{value ?? "—"}</strong>
    </div>
  );
}

function TaskPanel({
  task,
  scope,
  catalog,
  close,
  closeButtonRef,
  onUnavailable,
  onOpenReference,
  onRefreshCatalog,
  onOutcomeChanged,
  resultRefreshGeneration,
  onOpenCalculation,
}: {
  task: TaskDetail;
  scope: Scope;
  catalog: ApplicationCatalog | null;
  close: () => void;
  closeButtonRef: Ref<HTMLButtonElement>;
  onUnavailable: (message: string) => void;
  onOpenReference?: (reference: ReferenceHandoff) => void;
  onRefreshCatalog?: (signal?: AbortSignal) => Promise<ApplicationCatalog>;
  onOutcomeChanged: () => void;
  resultRefreshGeneration: number;
  onOpenCalculation: (taskId: string, opener: HTMLButtonElement) => void;
}) {
  const latest = task.latestEvent;
  const calculation = taskCalculation(task);
  const layoutTarget =
    task.sourceId && task.sourceFamily === "LayoutReplacementBuild"
      ? { kind: "replacement" as const, id: task.sourceId }
      : task.sourceId && task.sourceFamily === "LayoutActivation"
        ? { kind: "activation" as const, id: task.sourceId }
        : null;
  return (
    <aside
      className="task-drawer"
      aria-label="Selected task detail"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
    >
      <div className="drawer-heading">
        <div>
          <span>
            {taskFamilyLabel(task.sourceFamily)} · #{task.sequence}
          </span>
          <h2>
            {taskSubjectId(task) ||
              taskStepLabel(task) ||
              taskFunctionLabel(task.function)}
          </h2>
          {(taskSubjectId(task) || taskStepLabel(task)) && (
            <p>{taskFunctionLabel(task.function)}</p>
          )}
        </div>
        <button
          ref={closeButtonRef}
          aria-label="Close task detail"
          onClick={close}
        >
          Close
        </button>
      </div>
      {task.sourceFamily === "Job" &&
      catalog &&
      /^[a-f0-9]{32}$/.test(task.taskId) ? (
        <TaskJob
          scope={scope}
          catalog={catalog}
          jobId={task.taskId}
          refreshGeneration={resultRefreshGeneration}
          onRefreshCatalog={onRefreshCatalog}
          onChanged={onOutcomeChanged}
        />
      ) : (
        <section
          className={`task-outcome ${taskStateClass(task)}`}
          aria-label="Recorded task outcome"
        >
          <strong>{taskStatusLabel(task.status)}</strong>
          {task.progressState === "succeeded" &&
            task.sourceFamily === "LayoutReplacementBuild" && (
              <p>
                Private layout validation completed. Publication requires a
                separate activation.
              </p>
            )}
          {latest?.errorCode && <CalculationFailure code={latest.errorCode} />}
        </section>
      )}
      {calculation && (
        <section
          className="task-outcome"
          aria-label={
            calculation.stepOrdinal
              ? "Calculation run"
              : "Scheduled calculation"
          }
        >
          <strong>{calculation.ruleId}</strong>
          <p>
            <button
              onClick={(event) =>
                onOpenCalculation(calculation.taskId, event.currentTarget)
              }
            >
              Open calculation
            </button>
          </p>
        </section>
      )}
      {task.sourceFamily === "ApplicationRuleWorkflow" &&
        task.sourceId &&
        /^[a-f0-9]{32}$/.test(task.sourceId) &&
        Boolean(catalog?.functions["application.rule.run.read"]) &&
        catalog && (
          <TaskRuleRun
            key={JSON.stringify([
              authoringContextKey(scope, catalog),
              catalog.revisions.capability,
              task.sourceId,
            ])}
            scope={scope}
            catalog={catalog}
            workflowId={task.sourceId}
            taskId={task.taskId}
            refreshGeneration={resultRefreshGeneration}
            onChanged={onOutcomeChanged}
            displayedRuleId={taskSubjectId(task)}
            onOpenReference={onOpenReference}
          />
        )}
      <dl className="task-dates">
        <div>
          <dt>Created</dt>
          <dd>{time(task.createdAt)}</dd>
        </div>
        <div>
          <dt>Updated</dt>
          <dd>{time(task.updatedAt)}</dd>
        </div>
      </dl>
      <details className="task-identifiers">
        <summary>Operation identifiers</summary>
        <dl>
          <dt>Function</dt>
          <dd>{task.function}</dd>
          <dt>Task</dt>
          <dd>{task.taskId}</dd>
          {task.sourceId && (
            <>
              <dt>Source</dt>
              <dd>{task.sourceId}</dd>
            </>
          )}
          {taskStatusLabel(task.status) !== task.status && (
            <>
              <dt>Stored status</dt>
              <dd>{task.status}</dd>
            </>
          )}
        </dl>
      </details>
      {layoutTarget && (
        <LayoutActivation
          key={JSON.stringify([
            task.status,
            task.updatedAt,
            task.latestEvent?.event,
          ])}
          scope={scope}
          catalog={catalog}
          target={layoutTarget}
        />
      )}
      {task.status === "NeedsInspection" && (
        <p className="context-note" role="status">
          Review the task history. Reconcile the original task and receipt
          before submitting new work. Recovery could not establish a final
          outcome.
        </p>
      )}
      {task.recoveryState === "workflowCancellationPaused" && (
        <p className="context-note" role="status">
          Cancellation recovery is paused. Review the task history, restore
          required access or resolve the child task, then request interruption
          again for this same task with an authorized client.{" "}
          {workflowCountBasis} Repeating interruption continues cancellation
          reconciliation only; it does not restart the workflow.
        </p>
      )}
      {task.recoveryState === "scheduleCancellationUnresolved" && (
        <p className="context-note" role="status">
          Scheduled cancellation remains unresolved. A current application
          administrator can inspect this occurrence and its linked build or
          workflow tasks, then request cancellation again for this same
          scheduled occurrence with an authorized client to resume cancellation
          checks. Restoring access alone does not resume parked recovery. A
          missing historical link cannot prove that no work was accepted;
          unknown work stays unresolved and is never attached by guessing.
          Repeating cancellation cannot build, rerun or admit new work. Existing
          receipts and confirmed work are retained.
        </p>
      )}
      <TaskHistory
        key={JSON.stringify([
          task.status,
          task.updatedAt,
          task.latestEvent?.event,
        ])}
        task={task}
        scope={scope}
        onUnavailable={onUnavailable}
      />
    </aside>
  );
}

function TaskHistory({
  task,
  scope,
  onUnavailable,
}: {
  task: TaskDetail;
  scope: Scope;
  onUnavailable: (message: string) => void;
}) {
  const [log, setLog] = useState<TaskLogPage | null>(null);
  const [logBusy, setLogBusy] = useState(false);
  const [showMoreLog, setShowMoreLog] = useState(false);
  const [actionError, setActionError] = useState("");
  const logRequest = useRef<AbortController | null>(null);
  const initialHistory = {
    events: task.events || [],
    nextEvent: task.nextEvent ?? 0,
    hasMore: task.hasMoreEvents === true,
  };
  const history = log?.lifecycle || initialHistory;
  const latestHistoryEvent =
    !history.hasMore && history.events.at(-1)?.event === task.latestEvent?.event
      ? task.latestEvent?.event
      : undefined;
  const historyHeadingId = useId();
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);

  // History is keyed by its exact task revision. New history withdraws stale
  // diagnostics without remounting cancellation controls or moving focus.
  useEffect(() => () => logRequest.current?.abort(), []);

  async function readLogs(append = false) {
    if (logRequest.current) return;
    const controller = new AbortController();
    logRequest.current = controller;
    setLogBusy(true);
    setActionError("");
    try {
      const next = await request<TaskLogPage>(
        "/api/task-logs",
        {
          ...scope,
          taskId: task.taskId,
          afterEvent: append ? history.nextEvent : 0,
          eventLimit: 100,
          afterCharacter: append ? log?.sourceLog?.nextCharacter || 0 : 0,
          characterLimit: 16384,
        },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      const baseline: TaskLogPage = (append && log) || {
        taskId: task.taskId,
        lifecycle: append
          ? initialHistory
          : { events: [], nextEvent: 0, hasMore: true },
        sourceLog: null,
      };
      setLog(mergeTaskLogPage(baseline, next));
      setShowMoreLog((wasShown) =>
        append
          ? wasShown || next.sourceLog?.hasMore === true
          : next.sourceLog?.hasMore === true,
      );
    } catch (reason) {
      if (controller.signal.aborted) return;
      const message =
        reason instanceof Error ? reason.message : "Unable to read task logs";
      if (
        reason instanceof ApiError &&
        (reason.kind === "authorization" || reason.code === "TASK_UNAVAILABLE")
      ) {
        setLog(null);
        onUnavailable(message);
      } else setActionError(message);
    } finally {
      if (logRequest.current === controller) logRequest.current = null;
      if (!controller.signal.aborted) setLogBusy(false);
    }
  }

  return (
    <>
      <section className="task-history" aria-labelledby={historyHeadingId}>
        <div className="section-title">
          <h3 id={historyHeadingId}>History</h3>
          <span role="status">
            {history.events.length}{" "}
            {history.events.length === 1 ? "event" : "events"} loaded
            {history.hasMore ? " · more available" : ""}
          </span>
        </div>
        <div
          className="task-history-scroll"
          role="region"
          aria-label="Task history"
          tabIndex={0}
        >
          <TaskHistoryTimeline
            events={history.events}
            latestEvent={latestHistoryEvent}
            formatTime={time}
          />
          {!history.events.length && <p>No history events were returned.</p>}
        </div>
        {(initialHistory.hasMore || history.hasMore) && (
          <button
            type="button"
            aria-disabled={logBusy || !history.hasMore || undefined}
            tabIndex={history.hasMore ? 0 : -1}
            onClick={() => {
              if (!logBusy && history.hasMore) void readLogs(true);
            }}
          >
            More history
          </button>
        )}
      </section>
      {actionError && (
        <p className="inline-error" role="alert">
          {actionError}
        </p>
      )}
      <details
        className="task-diagnostics"
        open={diagnosticsOpen}
        onToggle={(event) => {
          const open = event.currentTarget.open;
          setDiagnosticsOpen(open);
          if (open && !log && !logBusy && !actionError) void readLogs();
        }}
      >
        <summary>Diagnostic log</summary>
        <div className="task-log">
          {logBusy && <p role="status">Reading diagnostics…</p>}
          {log?.sourceLog ? (
            <>
              <p>
                {Array.from(log.sourceLog.text || "").length} of{" "}
                {log.sourceLog.totalCharacters} characters loaded
              </p>
              <pre role="region" tabIndex={0} aria-label="Task diagnostic log">
                {log.sourceLog.text || "The source log is empty."}
              </pre>
              {showMoreLog && (
                <button
                  type="button"
                  aria-disabled={logBusy || !log.sourceLog.hasMore || undefined}
                  tabIndex={log.sourceLog.hasMore ? 0 : -1}
                  onClick={() => {
                    if (!logBusy && log.sourceLog?.hasMore) void readLogs(true);
                  }}
                >
                  More log
                </button>
              )}
            </>
          ) : (
            log && <p>No source log is available for this task.</p>
          )}
          <button
            type="button"
            aria-disabled={logBusy || undefined}
            onClick={() => {
              if (!logBusy) void readLogs();
            }}
          >
            {actionError ? "Retry diagnostics" : "Refresh history and log"}
          </button>
        </div>
      </details>
    </>
  );
}
