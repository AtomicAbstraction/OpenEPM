import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type SetStateAction,
} from "react";
import { ApiError, readProgram } from "./api";
import { focusWhenInteractive } from "./MetadataReceiptRecovery";
import { outcomeAuthorityKey } from "./ReceiptInspector";
import { TaskRuleRun } from "./TaskRuleRun";
import { workflowStatusLabel } from "./workflow-outcome";
import { transferAction } from "./data-transfer-action";
import { useViewMemory } from "./view-memory";
import { useTransferStatusObserver } from "./useTransferStatusObserver";
import type { MonitorProps } from "./Monitor";
import type { ApplicationCatalog, ApplicationSummary } from "./types";

const states = [
  "accepted",
  "running",
  "published",
  "partially_published",
  "failed",
  "cancel_requested",
  "cancelled",
  "needs_inspection",
] as const;
type RunSummary = {
  sequence: number;
  workflowId: string;
  ruleId: string;
  status: string;
  unitCount: number;
  committedUnits: number;
  remainingUnits: number;
  createdAt: string;
  updatedAt: string;
};
type RunPage = { runs: RunSummary[]; nextSequence: number; hasMore: boolean };
const pendingPage = (value: RunPage | null) =>
  Boolean(
    value?.runs.some((run) =>
      ["accepted", "running", "cancel_requested"].includes(run.status),
    ),
  );
const label = (status: string) =>
  workflowStatusLabel(status).replace(/^./, (c) => c.toUpperCase());

export function calculationRunPage(value: RunPage, cursor: number): RunPage {
  const invalid = () =>
    new Error("Calculation runs could not be read. Try again.");
  if (
    !value ||
    !Array.isArray(value.runs) ||
    value.runs.length > 100 ||
    typeof value.hasMore !== "boolean" ||
    !Number.isSafeInteger(value.nextSequence)
  )
    throw invalid();
  let previous = cursor || Number.POSITIVE_INFINITY;
  const seen = new Set<string>();
  for (const run of value.runs) {
    if (
      !run ||
      !Number.isSafeInteger(run.sequence) ||
      run.sequence <= 0 ||
      run.sequence >= previous ||
      typeof run.workflowId !== "string" ||
      !/^[a-f0-9]{32}$/.test(run.workflowId) ||
      seen.has(run.workflowId) ||
      typeof run.ruleId !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(run.ruleId) ||
      !(states as readonly string[]).includes(run.status) ||
      ![run.unitCount, run.committedUnits, run.remainingUnits].every(
        (n) => Number.isSafeInteger(n) && n >= 0,
      ) ||
      run.unitCount < 1 ||
      run.unitCount > 10000 ||
      run.committedUnits + run.remainingUnits !== run.unitCount ||
      (run.status === "published" && run.remainingUnits !== 0) ||
      typeof run.createdAt !== "string" ||
      !Number.isFinite(Date.parse(run.createdAt)) ||
      typeof run.updatedAt !== "string" ||
      !Number.isFinite(Date.parse(run.updatedAt))
    )
      throw invalid();
    previous = run.sequence;
    seen.add(run.workflowId);
  }
  if (
    value.nextSequence !== (value.runs.length ? previous : cursor) ||
    (value.hasMore && !value.runs.length)
  )
    throw invalid();
  return value;
}

export function CalculationRunActivity({
  app,
  catalog,
  targetCalculationRunId,
  onCalculationRunChange,
  onOpenReference,
  onRequestTransition = (action) => action(),
}: MonitorProps & { app: ApplicationSummary; catalog: ApplicationCatalog }) {
  const scope = {
    workspaceId: app.workspaceId,
    applicationId: app.applicationId,
  };
  const [view, setView] = useViewMemory<{
    query: string;
    status: string;
    cursors: readonly number[];
  }>(outcomeAuthorityKey(scope, catalog), "calculation-run-list", {
    query: "",
    status: "",
    cursors: [0],
  });
  const { query, status, cursors } = view;
  function setCursors(update: SetStateAction<readonly number[]>) {
    setView((current) => ({
      ...current,
      cursors: typeof update === "function" ? update(current.cursors) : update,
    }));
  }
  const cursor = cursors.at(-1) || 0;
  const identity = JSON.stringify([query, status, cursor]);
  const [snapshot, setSnapshot] = useState<{
    identity: string;
    page: RunPage;
    observationCursor: number;
  } | null>(null);
  const [reading, setReading] = useState(true);
  const [error, setError] = useState("");
  const [announcement, setAnnouncement] = useState("");
  const [refresh, setRefresh] = useState<{
    version: number;
    quietFor: string | null;
  }>({ version: 0, quietFor: null });
  const [resultRefresh, setResultRefresh] = useState(0);
  const [selected, setSelected] = useState<string | null>(
    targetCalculationRunId || null,
  );
  const page = snapshot?.identity === identity ? snapshot.page : null;
  const busy = reading && !(page && refresh.quietFor === identity);
  const opener = useRef<HTMLButtonElement | null>(null);
  const close = useRef<HTMLButtonElement | null>(null);
  const search = useRef<HTMLInputElement | null>(null);
  const statusFilter = useRef<HTMLSelectElement | null>(null);
  const records = useRef<HTMLDivElement | null>(null);
  const rowButtons = useRef(new Map<string, HTMLButtonElement>());
  const listFocus = useRef<HTMLElement | null>(null);
  const returning = useRef<string | null>(null);
  const drawer = useRef<HTMLElement | null>(null);
  function rememberListFocus() {
    const active = document.activeElement;
    if (active instanceof HTMLElement && records.current?.contains(active))
      listFocus.current = active;
  }
  useLayoutEffect(() => {
    const prior = listFocus.current;
    listFocus.current = null;
    if (prior && !prior.isConnected && document.activeElement === document.body)
      return focusWhenInteractive(
        status ? statusFilter.current : search.current,
      );
  }, [snapshot, error]);
  async function readPage(signal: AbortSignal, beforeSequence: number) {
    return calculationRunPage(
      await readProgram<RunPage>(
        scope,
        "application.rule.run.list",
        {
          beforeSequence,
          limit: 100,
          ...(query.trim() ? { query: query.trim() } : {}),
          ...(status ? { status } : {}),
        },
        signal,
      ),
      beforeSequence,
    );
  }
  function acceptPage(
    value: RunPage,
    observationCursor: number,
    foreground = false,
  ) {
    rememberListFocus();
    const previous = new Map(page?.runs.map((run) => [run.workflowId, run]));
    const removed = page?.runs.some(
      (run) => !value.runs.some((next) => next.workflowId === run.workflowId),
    );
    const changed = value.runs.filter((run) => {
      const prior = previous.get(run.workflowId);
      return (
        prior &&
        (prior.status !== run.status ||
          prior.committedUnits !== run.committedUnits)
      );
    });
    // Announce material progress, not every read. Missing filtered rows do not
    // prove completion, and only currently returned identities may be named.
    if (changed.length === 1 && !removed) {
      const run = changed[0];
      setAnnouncement(
        `${run.ruleId} run #${run.sequence}: ${label(run.status)}. ${run.committedUnits} of ${run.unitCount} ${run.unitCount === 1 ? "step" : "steps"} recorded.`,
      );
    } else if (changed.length > 1 && !removed) {
      const counts = new Map<string, number>();
      for (const run of value.runs)
        counts.set(run.status, (counts.get(run.status) || 0) + 1);
      const states = [...counts]
        .map(([status, count]) => `${count} ${label(status).toLowerCase()}`)
        .join(", ");
      const recorded = value.runs.reduce(
        (sum, run) => sum + run.committedUnits,
        0,
      );
      const total = value.runs.reduce((sum, run) => sum + run.unitCount, 0);
      setAnnouncement(
        `${changed.length} calculation runs updated. ${states}. ${recorded} of ${total} steps recorded on this page.`,
      );
    } else if (removed || !page || foreground) {
      setAnnouncement(
        value.runs.length
          ? `Calculation list updated. ${value.runs.length} ${value.runs.length === 1 ? "run" : "runs"} on this page.`
          : query || status
            ? "No calculation runs match these filters."
            : "No calculation runs are available.",
      );
    }
    setSnapshot({ identity, page: value, observationCursor });
  }
  function refusePage(reason: unknown) {
    rememberListFocus();
    setSnapshot(null);
    setAnnouncement("");
    if (reason instanceof ApiError && [401, 403].includes(reason.status)) {
      returning.current = drawer.current?.contains(document.activeElement)
        ? selected
        : null;
      setSelected(null);
      onCalculationRunChange?.(null);
    }
    setError(
      reason instanceof Error
        ? reason.message
        : "Calculation runs could not be read. Try again.",
    );
  }
  useTransferStatusObserver({
    // Any foreground/filter/detail refresh retires its older background read.
    contextKey: JSON.stringify([identity, refresh.version]),
    enabled: pendingPage(page) && !error,
    paused: reading,
    intervalMs: 5000,
    read: async (signal) => {
      if (!page || !snapshot) return false;
      try {
        const value = await readPage(signal, snapshot.observationCursor);
        if (signal.aborted) return false;
        acceptPage(value, snapshot.observationCursor);
        return pendingPage(value);
      } catch (reason) {
        if (!signal.aborted) refusePage(reason);
        return false;
      }
    },
  });
  useEffect(() => {
    setSelected(targetCalculationRunId || null);
  }, [targetCalculationRunId]);
  useLayoutEffect(() => {
    if (selected && opener.current) return focusWhenInteractive(close.current);
    if (returning.current) {
      const row = rowButtons.current.get(returning.current);
      returning.current = null;
      return focusWhenInteractive(
        row?.isConnected && !row.disabled ? row : search.current,
      );
    }
  }, [selected]);
  useEffect(() => {
    const controller = new AbortController();
    const quiet = refresh.quietFor === identity && page !== null;
    const readCursor = quiet ? snapshot!.observationCursor : cursor;
    setReading(true);
    setError("");
    if (!quiet) setAnnouncement("");
    const timer = window.setTimeout(
      () => {
        void readPage(controller.signal, readCursor)
          .then((value) => {
            if (!controller.signal.aborted) {
              // Keep the displayed admission window during quiet observation.
              // Explicit Refresh/newer navigation discovers later submissions.
              const first = value.runs[0]?.sequence;
              const anchor =
                readCursor ||
                (first && first < Number.MAX_SAFE_INTEGER ? first + 1 : 0);
              acceptPage(value, anchor, !quiet);
            }
          })
          .catch((reason) => {
            if (!controller.signal.aborted) refusePage(reason);
          })
          .finally(() => {
            if (!controller.signal.aborted) setReading(false);
          });
      },
      query && !quiet ? 200 : 0,
    );
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [identity, refresh]);
  const choose = (id: string | null) => {
    setSelected(id);
    onCalculationRunChange?.(id);
  };
  return (
    <section
      className="page monitor-page owned-activity-page calculation-activity-page"
      aria-label="Your calculation runs"
    >
      {busy && (
        <p role="status">
          {page ? "Updating calculation runs…" : "Reading calculation runs…"}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      <p
        className={
          !busy && !error && !page?.runs.length ? undefined : "sr-only"
        }
        role="status"
        aria-label="Calculation run updates"
        aria-atomic="true"
      >
        {announcement}
      </p>
      <div
        className={
          selected ? "monitor-workspace with-task" : "monitor-workspace"
        }
      >
        <div className="monitor-data">
          <div className="page-heading">
            <div>
              <h1>Calculation runs</h1>
              <p>Your runs · newest submissions first</p>
            </div>
            <button
              {...transferAction(busy, () => {
                setCursors([0]);
                setRefresh((v) => ({ version: v.version + 1, quietFor: null }));
                setResultRefresh((n) => n + 1);
              })}
            >
              Refresh runs
            </button>
          </div>
          <div className="calculation-run-filters">
            <label>
              Find rule
              <input
                ref={search}
                type="search"
                value={query}
                maxLength={200}
                placeholder="Rule ID"
                onChange={(e) => {
                  setCursors([0]);
                  setView((v) => ({ ...v, query: e.target.value }));
                }}
              />
            </label>
            <label>
              Run status
              <select
                ref={statusFilter}
                value={status}
                onChange={(e) => {
                  setCursors([0]);
                  setView((v) => ({ ...v, status: e.target.value }));
                }}
              >
                <option value="">All statuses</option>
                {states.map((s) => (
                  <option key={s} value={s}>
                    {label(s)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="monitor-table panel">
            {Boolean(page?.runs.length) && (
              <div
                ref={records}
                className="table-scroll"
                tabIndex={0}
                role="region"
                aria-label="Calculation run records"
              >
                <table>
                  <caption className="sr-only">
                    Calculation runs, newest submissions first
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">Rule · run</th>
                      <th scope="col">Status · steps recorded</th>
                      <th scope="col" className="owned-submitted-column">
                        Submitted
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {page!.runs.map((run) => (
                      <tr
                        key={run.workflowId}
                        className={
                          run.workflowId === selected ? "selected" : undefined
                        }
                      >
                        <td>
                          <button
                            ref={(node) => {
                              if (node)
                                rowButtons.current.set(run.workflowId, node);
                              else rowButtons.current.delete(run.workflowId);
                            }}
                            className="task-link"
                            aria-pressed={run.workflowId === selected}
                            aria-label={`Open ${run.ruleId} run #${run.sequence}`}
                            onClick={(event) => {
                              const button = event.currentTarget;
                              onRequestTransition(() => {
                                opener.current = button;
                                choose(run.workflowId);
                              }, true);
                            }}
                          >
                            {run.ruleId}
                            <span className="owned-change-number">
                              #{run.sequence}
                            </span>
                          </button>
                          <time
                            className="owned-inline-date"
                            dateTime={run.createdAt}
                          >
                            {new Date(run.createdAt).toLocaleString()}
                          </time>
                        </td>
                        <td>
                          <span
                            className={`task-state ${run.status === "published" ? "succeeded" : ["failed", "partially_published", "needs_inspection"].includes(run.status) ? "attention" : ""}`}
                          >
                            {label(run.status)}
                          </span>
                          <span className="calculation-run-count">
                            {run.committedUnits} / {run.unitCount} steps
                          </span>
                        </td>
                        <td className="owned-submitted-column">
                          <time dateTime={run.createdAt}>
                            {new Date(run.createdAt).toLocaleString()}
                          </time>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {(page || cursor > 0) && (
              <footer className="calculation-run-pages">
                <span>
                  {page?.runs.length || 0}{" "}
                  {page?.runs.length === 1 ? "run" : "runs"} on this page
                </span>
                <button
                  {...transferAction(busy || cursors.length < 2, () =>
                    setCursors((v) => v.slice(0, -1)),
                  )}
                >
                  Newer runs
                </button>
                <button
                  {...transferAction(busy || !page?.hasMore, () =>
                    setCursors((v) => [...v, page!.nextSequence]),
                  )}
                >
                  Older runs
                </button>
              </footer>
            )}
          </div>
        </div>
        {selected && (
          <aside
            ref={drawer}
            className="task-drawer"
            aria-label="Selected calculation run"
          >
            <div className="drawer-heading">
              <h2>Calculation result</h2>
              <button
                ref={close}
                aria-label="Close calculation result"
                onClick={() =>
                  onRequestTransition(() => {
                    returning.current = selected;
                    choose(null);
                  }, true)
                }
              >
                Close
              </button>
            </div>
            <TaskRuleRun
              key={selected}
              scope={scope}
              catalog={catalog}
              workflowId={selected}
              refreshGeneration={resultRefresh}
              onChanged={() => {
                if (!error)
                  setRefresh((v) => ({
                    version: v.version + 1,
                    quietFor: identity,
                  }));
              }}
              onOpenReference={onOpenReference}
            />
            <details className="owned-change-reference">
              <summary>Run reference</summary>
              <code>{selected}</code>
            </details>
          </aside>
        )}
      </div>
    </section>
  );
}
