import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ApiError, request } from "./api";
import { parameterObject } from "./ParameterFields";
import type { ApplicationCatalog, ApplicationSummary } from "./types";
import { outcomeAuthorityKey } from "./ReceiptInspector";
import { useViewMemory } from "./view-memory";
import { recordedTimestampLabel } from "./workflow-display";

export type WorkFocus = {
  workspaceId?: string;
  applicationId?: string;
  assignmentId?: string;
  occurrenceId?: string;
  activityId?: string;
};

type WorkPage = "flows";
type Item = {
  key: string;
  title: string;
  detail: string;
  source: string;
  flowId?: string;
  flowName?: string;
  occurrenceStartedAt?: string;
  startedLabel?: string;
  page: WorkPage;
  focus: WorkFocus;
  state: "ready" | "waiting" | "blocked";
};

import {
  blockedWorkflowDetail,
  waitingWorkDetails,
  readWorkflowWorklistPage,
  type WorkflowWorkItem,
  type WorkflowWorkPage,
  type WaitingWorkflowWork,
  type BlockedWorkflowWork,
} from "./workflow-worklist";
export { blockedWorkflowDetail } from "./workflow-worklist";
export type {
  WorkflowWorkItem,
  BlockedWorkflowWork,
} from "./workflow-worklist";

type CompleteWorkflowWork<T extends WorkflowWorkItem> = {
  items: T[];
  blockedItems: BlockedWorkflowWork[];
  waitingItems: WaitingWorkflowWork[];
};

type WaitingTaskPage = {
  tasks: Array<{
    taskId: string;
    sourceFamily: string;
    sourceId: string;
    status: string;
  }>;
  nextSequence?: number | null;
  hasMore?: boolean;
};

export async function readCompleteWorkflowWorklist<
  T extends WorkflowWorkItem = WorkflowWorkItem,
>(
  scope: { workspaceId: string; applicationId: string },
  signal?: AbortSignal,
  {
    occurrenceId,
    includeWaiting = false,
    onFirstPage,
  }: {
    occurrenceId?: string;
    includeWaiting?: boolean;
    onFirstPage?: (worklist: CompleteWorkflowWork<T>) => void;
  } = {},
): Promise<CompleteWorkflowWork<T>> {
  const items: T[] = [];
  const blockedItems: BlockedWorkflowWork[] = [];
  const waitingItems: WaitingWorkflowWork[] = [];
  let cursor: WorkflowWorkPage<T>["nextCursor"] = null;
  const seen = new Set<string>();
  const seenItems = new Set<string>();
  do {
    const page: WorkflowWorkPage<T> & {
      blockedItems: BlockedWorkflowWork[];
      waitingItems: WaitingWorkflowWork[];
    } = await readWorkflowWorklistPage<T>(
      scope,
      { occurrenceId, includeWaiting, cursor },
      signal,
    );
    const blocked = page.blockedItems;
    const waiting = page.waitingItems;
    for (const item of [...page.items, ...blocked, ...waiting]) {
      const identity = `${item.occurrenceId}\u0000${item.activityId}`;
      if (seenItems.has(identity))
        throw new Error("Workflow worklist continuation repeated a row.");
      seenItems.add(identity);
    }
    items.push(...page.items);
    blockedItems.push(...blocked);
    waitingItems.push(...waiting);
    cursor = page.nextCursor || null;
    if (cursor) {
      const key = `${cursor.afterOccurrenceId}\u0000${cursor.afterActivityId}`;
      if (seen.has(key)) throw new Error("Workflow worklist cursor repeated.");
      seen.add(key);
      // Expose only a fully validated first page. Keep accumulating privately
      // until the native cursor establishes completion, avoiding repeated copies
      // of an ever-growing worklist and premature complete/empty claims.
      if (seen.size === 1)
        onFirstPage?.({
          items: [...items],
          blockedItems: [...blockedItems],
          waitingItems: [...waitingItems],
        });
    }
  } while (cursor);
  return { items, blockedItems, waitingItems };
}

export async function readCompleteWaitingTasks(
  scope: { workspaceId: string; applicationId: string },
  signal?: AbortSignal,
) {
  const tasks: WaitingTaskPage["tasks"] = [];
  let afterSequence = 0;
  const seen = new Set<string>();
  while (true) {
    const page = await request<WaitingTaskPage>(
      "/api/tasks",
      { ...scope, afterSequence, limit: 100 },
      signal,
    );
    if (!Array.isArray(page.tasks) || typeof page.hasMore !== "boolean")
      throw new Error("Task worklist response is invalid.");
    for (const task of page.tasks) {
      if (
        !task ||
        typeof task.taskId !== "string" ||
        !task.taskId ||
        typeof task.sourceFamily !== "string" ||
        typeof task.sourceId !== "string" ||
        typeof task.status !== "string" ||
        seen.has(task.taskId)
      )
        throw new Error("Task worklist contains an invalid or repeated task.");
      seen.add(task.taskId);
      tasks.push(task);
    }
    if (!page.hasMore) return tasks;
    const next = page.nextSequence;
    if (
      typeof next !== "number" ||
      !Number.isSafeInteger(next) ||
      next <= 0 ||
      (afterSequence !== 0 && next >= afterSequence)
    )
      throw new Error("Task worklist continuation is invalid.");
    afterSequence = next;
  }
}

type WorklistContext = {
  workspaceId: string;
  applicationId: string;
  catalog: ApplicationCatalog;
  refresh: number;
  nativeWaiting: boolean;
};
type WorkRead<Context, Rows> =
  | {
      context: Context;
      rows: Rows;
      complete?: boolean;
      error?: undefined;
      accessDenied?: undefined;
    }
  | {
      context: Context;
      rows?: undefined;
      error: string;
      accessDenied?: boolean;
    };

export function MyWork({
  app,
  catalog,
  catalogueUnavailable = false,
  open,
}: {
  app?: ApplicationSummary;
  catalog: ApplicationCatalog | null;
  catalogueUnavailable?: boolean;
  open: (page: WorkPage, focus?: WorkFocus) => void;
}) {
  const [read, setRead] = useState<WorkRead<WorklistContext, Item[]> | null>(
    null,
  );
  const [refresh, setRefresh] = useState(0);
  const [waitingRetry, setWaitingRetry] = useState(0);
  const workHeading = useRef<HTMLHeadingElement>(null);
  const workRoot = useRef<HTMLDivElement>(null);
  const workspaceId = app?.workspaceId;
  const applicationId = app?.applicationId;
  const worklistSpec = parameterObject(
    catalog?.functions["application.workflow.worklist"],
  );
  const schema = parameterObject(worklistSpec?.programSchema);
  const args = parameterObject(parameterObject(schema?.properties)?.arguments);
  const waitingSchema = parameterObject(
    parameterObject(args?.properties)?.includeWaiting,
  );
  const nativeWaiting = waitingSchema?.type === "boolean";
  const viewOwner =
    app && catalog
      ? JSON.stringify([
          outcomeAuthorityKey(app, catalog),
          catalog.applicationAccess.authorizationModel,
          Boolean(catalog.functions["application.workflow.worklist"]),
          nativeWaiting,
        ])
      : "";
  const [view, setView] = useViewMemory(viewOwner, "my-work", {
    query: "",
    state: "all" as "all" | Item["state"],
    readyPage: 0,
    waitingPage: 0,
    blockedPage: 0,
    returnKey: "",
  });
  const query = view.query;
  const workState = view.state;
  const returnFocus = useRef({
    owner: viewOwner,
    pending: Boolean(view.returnKey),
  });
  const [returnNotice, setReturnNotice] = useState<{
    owner: string;
    text: string;
  } | null>(null);
  function setQuery(query: string) {
    returnFocus.current.pending = false;
    setReturnNotice(null);
    setView((current) => ({
      ...current,
      query,
      readyPage: 0,
      waitingPage: 0,
      blockedPage: 0,
      returnKey: "",
    }));
  }
  function setWorkState(state: "all" | Item["state"]) {
    returnFocus.current.pending = false;
    setReturnNotice(null);
    setView((current) => ({ ...current, state }));
  }
  function pageKey(state: Item["state"]) {
    return state === "ready"
      ? "readyPage"
      : state === "waiting"
        ? "waitingPage"
        : "blockedPage";
  }
  function activityKey(item: Item) {
    return JSON.stringify([item.focus.occurrenceId, item.focus.activityId]);
  }
  const context = useMemo(
    () =>
      workspaceId && applicationId && catalog
        ? { workspaceId, applicationId, catalog, refresh, nativeWaiting }
        : null,
    [workspaceId, applicationId, catalog, refresh, nativeWaiting],
  );
  const waitingContext = useMemo(
    () =>
      context && !context.nativeWaiting
        ? { worklist: context, retry: waitingRetry }
        : null,
    [context, waitingRetry],
  );
  const [waitingRead, setWaitingRead] = useState<WorkRead<
    NonNullable<typeof waitingContext>,
    WaitingTaskPage["tasks"]
  > | null>(null);
  const canRead = Boolean(catalog?.functions["application.workflow.worklist"]);
  const current = canRead && read?.context === context ? read : null;
  const currentWaiting =
    canRead && waitingRead?.context === waitingContext ? waitingRead : null;
  const accessFailure = currentWaiting?.accessDenied
    ? currentWaiting.error
    : undefined;
  const loadError = accessFailure ?? current?.error;
  const loading = Boolean(context && canRead && !current && !accessFailure);
  const assignmentRead = Boolean(current?.rows && accessFailure === undefined);
  const completingWork = Boolean(
    assignmentRead && current?.rows && current.complete === false,
  );
  const waitingConfirmed = nativeWaiting
    ? assignmentRead
    : Boolean(currentWaiting?.rows);

  useEffect(() => {
    if (!context || !canRead) return;
    const controller = new AbortController();
    const { signal } = controller;
    const scope = {
      workspaceId: context.workspaceId,
      applicationId: context.applicationId,
    };
    const showWorklist = (
      worklist: CompleteWorkflowWork<WorkflowWorkItem>,
      complete: boolean,
    ) => {
      if (signal.aborted) return;
      const assignment = (
        item: WorkflowWorkItem,
        detail: string,
        state: Item["state"],
      ): Item => ({
        key: `flow-${item.occurrenceId}-${item.activityId}`,
        title: item.name,
        detail,
        source: "Workflow",
        flowId: typeof item.flowId === "string" ? item.flowId : undefined,
        flowName: item.flowName,
        occurrenceStartedAt: item.occurrenceStartedAt,
        startedLabel: recordedTimestampLabel(item.occurrenceStartedAt),
        page: "flows",
        focus: {
          ...scope,
          occurrenceId: item.occurrenceId,
          activityId: item.activityId,
        },
        state,
      });
      const ready = worklist.items.map((item) =>
        assignment(item, "Ready for your action", "ready"),
      );
      const blocked = worklist.blockedItems.map((item) =>
        assignment(item, blockedWorkflowDetail(item), "blocked"),
      );
      const waiting = worklist.waitingItems.map((item) =>
        assignment(item, waitingWorkDetails[item.reason], "waiting"),
      );
      setRead({ context, rows: [...ready, ...blocked, ...waiting], complete });
    };
    void readCompleteWorkflowWorklist(scope, signal, {
      includeWaiting: context.nativeWaiting,
      // Legacy Waiting uses a second projection; retain its complete-read
      // reconciliation until that native catalogue exposes includeWaiting.
      ...(context.nativeWaiting
        ? {
            onFirstPage: (worklist: CompleteWorkflowWork<WorkflowWorkItem>) =>
              showWorklist(worklist, false),
          }
        : {}),
    })
      .then((worklist) => showWorklist(worklist, true))
      .catch((reason: Error) => {
        if (!signal.aborted) setRead({ context, error: reason.message });
      });
    return () => controller.abort();
  }, [context, canRead]);

  useEffect(() => {
    if (!waitingContext || !canRead) return;
    const controller = new AbortController();
    const { signal } = controller;
    const { workspaceId, applicationId } = waitingContext.worklist;
    void readCompleteWaitingTasks({ workspaceId, applicationId }, signal)
      .then((rows) => {
        if (!signal.aborted) setWaitingRead({ context: waitingContext, rows });
      })
      .catch((reason: Error) => {
        if (!signal.aborted)
          setWaitingRead({
            context: waitingContext,
            error: reason.message,
            accessDenied:
              reason instanceof ApiError && [401, 403].includes(reason.status),
          });
      });
    return () => controller.abort();
  }, [waitingContext, canRead]);

  const rows = useMemo(() => {
    const assigned = current?.rows;
    if (!assigned || !context) return [];
    const tasks = currentWaiting?.rows;
    if (!tasks) return assigned;
    const assignedKeys = new Set(
      assigned.map(({ focus }) => `${focus.occurrenceId}/${focus.activityId}`),
    );
    const waiting = tasks.flatMap((task): Item[] => {
      if (
        task.sourceFamily !== "ApplicationWorkflowActivity" ||
        task.status !== "Waiting" ||
        assignedKeys.has(task.sourceId)
      )
        return [];
      const separator = task.sourceId.indexOf("/");
      if (separator <= 0 || separator === task.sourceId.length - 1) return [];
      return [
        {
          key: `waiting-${task.taskId}`,
          title: "Workflow activity",
          detail: "Waiting on an earlier workflow dependency",
          source: "Workflow",
          page: "flows",
          focus: {
            workspaceId: context.workspaceId,
            applicationId: context.applicationId,
            occurrenceId: task.sourceId.slice(0, separator),
            activityId: task.sourceId.slice(separator + 1),
          },
          state: "waiting",
        },
      ];
    });
    return [...assigned, ...waiting];
  }, [context, current, currentWaiting]);

  const matching = rows.filter((item) =>
    `${item.title} ${item.detail} ${item.flowId || ""} ${item.flowName || ""} ${item.focus.occurrenceId || ""} ${item.occurrenceStartedAt || ""} ${item.startedLabel || ""}`
      .toLocaleLowerCase()
      .includes(query.trim().toLocaleLowerCase()),
  );
  const ready = matching.filter((item) => item.state === "ready");
  const waiting = matching.filter((item) => item.state === "waiting");
  const blocked = matching.filter((item) => item.state === "blocked");
  const showBlocked =
    rows.some((item) => item.state === "blocked") || workState === "blocked";
  const columns = [
    {
      key: "ready" as const,
      label: "Ready",
      dot: "blue-dot",
      items: ready,
      empty: "No work is currently ready",
    },
    {
      key: "waiting" as const,
      label: "Waiting",
      dot: "muted-dot",
      items: waitingConfirmed ? waiting : undefined,
      empty: "No work waiting on dependencies",
    },
    ...(showBlocked
      ? [
          {
            key: "blocked" as const,
            label: "Blocked",
            dot: "muted-dot",
            items: blocked,
            empty: "No blocked activities",
          },
        ]
      : []),
  ];
  const visibleColumns =
    workState === "all"
      ? columns
      : columns.filter((item) => item.key === workState);
  useLayoutEffect(() => {
    if (returnFocus.current.owner !== viewOwner)
      returnFocus.current = {
        owner: viewOwner,
        pending: Boolean(view.returnKey),
      };
    if (
      !returnFocus.current.pending ||
      !view.returnKey ||
      !assignmentRead ||
      completingWork ||
      loadError !== undefined
    )
      return;
    const item = rows.find((item) => activityKey(item) === view.returnKey);
    // A legacy waiting projection may still supply the original activity.
    if ((!item || item.state === "waiting") && !waitingConfirmed) return;
    const column = visibleColumns.find((column) => column.key === item?.state);
    const index =
      column?.items?.findIndex(
        (item) => activityKey(item) === view.returnKey,
      ) ?? -1;
    if (item && index >= 0) {
      const key = pageKey(item.state);
      const page = Math.floor(index / activityPageSize);
      if (view[key] !== page) {
        setView((current) => ({ ...current, [key]: page }));
        return;
      }
      const button = [
        ...(workRoot.current?.querySelectorAll<HTMLButtonElement>(
          "button[data-work-key]",
        ) ?? []),
      ].find((button) => button.dataset.workKey === view.returnKey);
      if (!button) return;
      returnFocus.current.pending = false;
      button.focus();
      button.scrollIntoView?.({ block: "nearest" });
    } else {
      returnFocus.current.pending = false;
      setReturnNotice({
        owner: viewOwner,
        text: item
          ? "The activity you opened is no longer in this filtered list. Your filters are unchanged."
          : "The activity you opened is no longer in your current worklist.",
      });
      setView((current) => ({ ...current, returnKey: "" }));
      workHeading.current?.focus();
    }
  }, [
    viewOwner,
    view,
    rows,
    visibleColumns,
    assignmentRead,
    loadError,
    waitingConfirmed,
    completingWork,
  ]);
  return (
    <div
      className="page work-page"
      ref={workRoot}
      onPointerDownCapture={() => {
        returnFocus.current.pending = false;
      }}
      onKeyDownCapture={() => {
        returnFocus.current.pending = false;
      }}
    >
      <div className="page-heading">
        <div>
          <h1 ref={workHeading} tabIndex={-1}>
            My Work
          </h1>
        </div>
      </div>
      {returnNotice?.owner === viewOwner && (
        <p role="status">{returnNotice.text}</p>
      )}
      <div className="work-toolbar">
        <div
          className="filter-row"
          role="group"
          aria-label="Filter work by state"
        >
          {[
            ["all", "All", waitingConfirmed ? matching.length : "—"],
            ["ready", "Ready", ready.length],
            ["waiting", "Waiting", waitingConfirmed ? waiting.length : "—"],
            ...(showBlocked ? [["blocked", "Blocked", blocked.length]] : []),
          ].map(([value, label, count]) => (
            <button
              key={String(value)}
              className={workState === value ? "selected" : ""}
              aria-pressed={workState === value}
              disabled={!assignmentRead}
              onClick={() => setWorkState(value as typeof workState)}
            >
              {label}{" "}
              <span>
                {assignmentRead
                  ? completingWork && count !== "—"
                    ? `${count} loaded`
                    : count
                  : "—"}
              </span>
            </button>
          ))}
        </div>
        <label className="work-search">
          <span className="sr-only">Find an activity</span>
          <input
            type="search"
            value={query}
            placeholder="Find an activity…"
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
      </div>
      {loadError !== undefined && (
        <div className="alert" role="alert">
          {loadError}
          <p>
            Your work could not be loaded. Empty columns are not a confirmed
            result.
          </p>
          <button
            type="button"
            onClick={() => {
              workHeading.current?.focus();
              setRefresh((value) => value + 1);
            }}
          >
            Retry worklist
          </button>
        </div>
      )}
      {loading && <p role="status">Loading your work…</p>}
      {completingWork && (
        <p role="status">
          Loading remaining work… Counts show loaded activities.
        </p>
      )}
      {assignmentRead && (
        <section className="work-board" aria-label="Assigned activities">
          {visibleColumns.map((column) => (
            <WorkColumn
              key={`${column.key}:${query}`}
              label={column.label}
              dot={column.dot}
              items={column.items}
              empty={column.empty}
              complete={!completingWork}
              page={view[pageKey(column.key)]}
              onPage={(page) =>
                setView((current) => ({
                  ...current,
                  [pageKey(column.key)]: page,
                }))
              }
              error={
                column.key === "waiting" ? currentWaiting?.error : undefined
              }
              retry={
                column.key === "waiting"
                  ? () => setWaitingRetry((value) => value + 1)
                  : undefined
              }
              open={(page, focus) => {
                setView((current) => ({
                  ...current,
                  returnKey: JSON.stringify([
                    focus?.occurrenceId,
                    focus?.activityId,
                  ]),
                }));
                open(page, focus);
              }}
            />
          ))}
        </section>
      )}
      {!app && (
        <p className="context-note">Choose an application to see your work.</p>
      )}
      {app && !catalog && (
        <p role="status">
          {catalogueUnavailable
            ? "Access to assigned work could not be confirmed."
            : "Checking access to assigned work…"}
        </p>
      )}
      {app && catalog && !canRead && (
        <p role="status">
          The current application catalogue does not include assigned work.
        </p>
      )}
    </div>
  );
}

function EmptyWork({ text }: { text: string }) {
  return (
    <div className="empty-work">
      <p>{text}</p>
    </div>
  );
}

const activityPageSize = 50;

export function activityPageBounds(page: number, count: number) {
  const start = Math.min(
    page * activityPageSize,
    Math.max(0, Math.ceil(count / activityPageSize) - 1) * activityPageSize,
  );
  return { start, end: Math.min(start + activityPageSize, count), count };
}

export function ActivityPagination({
  label,
  bounds: { start, end, count },
  empty,
  complete = true,
  hideSinglePageControls = false,
  onPage,
}: {
  label: string;
  bounds: ReturnType<typeof activityPageBounds>;
  empty?: string;
  complete?: boolean;
  hideSinglePageControls?: boolean;
  onPage: (page: number) => void;
}) {
  const canGoBack = start > 0;
  const canGoForward = end < count;
  const activities = `${label.toLowerCase()} activities`;
  return (
    <div className="directory-pagination work-pagination">
      <span role="status">
        {count
          ? `${start + 1}–${end} of ${count} ${complete ? "" : "loaded "}${activities}`
          : empty}
      </span>
      {(!hideSinglePageControls || !complete || canGoBack || canGoForward) && (
        <div>
          <button
            type="button"
            aria-label={`Previous ${activities}`}
            aria-disabled={!canGoBack || undefined}
            tabIndex={canGoBack ? undefined : -1}
            onClick={() => {
              if (canGoBack) onPage(start / activityPageSize - 1);
            }}
          >
            Previous
          </button>
          <button
            type="button"
            aria-label={`Next ${activities}`}
            aria-disabled={!canGoForward || undefined}
            tabIndex={canGoForward ? undefined : -1}
            onClick={() => {
              if (canGoForward) onPage(start / activityPageSize + 1);
            }}
          >
            Next
          </button>
        </div>
      )}
    </div>
  );
}

function WorkColumn({
  label,
  dot,
  items,
  empty,
  complete,
  error,
  retry,
  page,
  onPage,
  open,
}: {
  label: string;
  dot: string;
  items?: Item[];
  empty: string;
  complete: boolean;
  error?: string;
  retry?: () => void;
  page: number;
  onPage: (page: number) => void;
  open: (page: WorkPage, focus?: WorkFocus) => void;
}) {
  const header = useRef<HTMLElement>(null);
  const count = items?.length ?? 0;
  const bounds = activityPageBounds(page, count);
  const firstFlow = items?.[0]?.flowId;
  const firstFlowName = items?.[0]?.flowName;
  const commonFlow =
    firstFlow &&
    items?.every(
      (item) => item.flowId === firstFlow && item.flowName === firstFlowName,
    )
      ? firstFlowName || firstFlow
      : undefined;
  return (
    <div className="work-column">
      <header ref={header} tabIndex={-1}>
        <span className={dot} />
        {label}
        {commonFlow && (
          <span className="work-section-context">
            Workflow <span>{commonFlow}</span>
          </span>
        )}
        <b>{items ? (complete ? count : `${count} loaded`) : "—"}</b>
      </header>
      {!items ? (
        error !== undefined ? (
          <div className="alert">
            <p role="alert">Waiting work could not be loaded. {error}</p>
            <button
              type="button"
              onClick={() => {
                header.current?.focus();
                retry?.();
              }}
            >
              Retry Waiting
            </button>
          </div>
        ) : (
          <p role="status">Loading waiting work…</p>
        )
      ) : items.length ? (
        <>
          {count > activityPageSize && (
            <ActivityPagination
              label={label}
              bounds={bounds}
              complete={complete}
              onPage={onPage}
            />
          )}
          <div className="work-items">
            {items.slice(bounds.start, bounds.end).map((item) => (
              <article
                key={item.key}
                data-work-state={item.state}
                data-work-context={Boolean(
                  (item.flowId && !commonFlow) || item.startedLabel,
                )}
              >
                <button
                  type="button"
                  className="work-item-open"
                  aria-label={`Open activity ${item.title}`}
                  aria-describedby={
                    item.startedLabel ? `work-run-${item.key}` : undefined
                  }
                  data-work-key={JSON.stringify([
                    item.focus.occurrenceId,
                    item.focus.activityId,
                  ])}
                  onClick={() => open(item.page, item.focus)}
                >
                  <strong>{item.title}</strong>
                  <span aria-hidden="true">→</span>
                </button>
                {((item.flowId && !commonFlow) || item.startedLabel) && (
                  <p className="work-item-context" id={`work-run-${item.key}`}>
                    {item.flowId && !commonFlow && (
                      <span>{item.flowName || item.flowId}</span>
                    )}
                    {item.startedLabel && (
                      <span className="work-run-start">
                        Run started{" "}
                        <time
                          dateTime={item.occurrenceStartedAt}
                          title={item.occurrenceStartedAt}
                        >
                          {item.startedLabel}
                        </time>
                      </span>
                    )}
                  </p>
                )}
                {item.state !== "ready" && (
                  <p className="work-item-reason">{item.detail}</p>
                )}
              </article>
            ))}
          </div>
        </>
      ) : !complete ? (
        <p role="status">Still loading {label.toLowerCase()} activities…</p>
      ) : (
        <EmptyWork text={empty} />
      )}
    </div>
  );
}
