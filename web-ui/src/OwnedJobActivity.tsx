import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type SetStateAction,
} from "react";
import { request } from "./api";
import { transferAction } from "./data-transfer-action";
import { useTransferStatusObserver } from "./useTransferStatusObserver";
import { focusWhenInteractive } from "./MetadataReceiptRecovery";
import { TaskJob, jobStatusLabel } from "./TaskJob";
import { outcomeAuthorityKey } from "./ReceiptInspector";
import { useViewMemory } from "./view-memory";
import type { MonitorProps } from "./Monitor";
import type { ApplicationCatalog, ApplicationSummary } from "./types";
import {
  compareJobTargets,
  readJobTargets,
  targetMembers,
  type JobTargets,
} from "./JobTargets";

type JobSummary = {
  sequence: number;
  job_id: string;
  function_name: string;
  status: string;
  created_at: string;
  updated_at: string;
  cell_count: number;
  target_summary?: JobTargets;
};
type JobPage = { jobs: JobSummary[]; nextSequence: number; hasMore: boolean };
const pendingPage = (page: JobPage | null) =>
  Boolean(
    page?.jobs.some((job) =>
      ["accepted", "ready", "running", "staged", "cancel_requested"].includes(
        job.status,
      ),
    ),
  );
const JOB_ID = /^[0-9a-f]{32}$/;
const JOB_STATES = new Set([
  "accepted",
  "ready",
  "running",
  "staged",
  "published",
  "failed",
  "cancel_requested",
  "cancelled",
  "needs_inspection",
]);

function jobPage(value: JobPage, cursor: number): JobPage {
  const invalid = () => new Error("Activity could not be read. Try again.");
  if (
    !value ||
    !Array.isArray(value.jobs) ||
    value.jobs.length > 100 ||
    typeof value.hasMore !== "boolean" ||
    !Number.isSafeInteger(value.nextSequence)
  )
    throw invalid();
  let sequence = cursor || Number.POSITIVE_INFINITY;
  const identities = new Set<string>();
  for (const job of value.jobs) {
    if (
      !job ||
      !Number.isSafeInteger(job.sequence) ||
      job.sequence <= 0 ||
      job.sequence >= sequence ||
      typeof job.job_id !== "string" ||
      !JOB_ID.test(job.job_id) ||
      identities.has(job.job_id) ||
      job.function_name !== "facts.numeric.batch" ||
      !JOB_STATES.has(job.status) ||
      !Number.isSafeInteger(job.cell_count) ||
      job.cell_count < 1 ||
      job.cell_count > 500 ||
      typeof job.created_at !== "string" ||
      !Number.isFinite(Date.parse(job.created_at)) ||
      typeof job.updated_at !== "string" ||
      !Number.isFinite(Date.parse(job.updated_at))
    )
      throw invalid();
    readJobTargets(job.target_summary);
    sequence = job.sequence;
    identities.add(job.job_id);
  }
  if (
    value.nextSequence !== (value.jobs.length ? sequence : cursor) ||
    (value.hasMore && !value.jobs.length)
  )
    throw invalid();
  return value;
}

const changeLabel = (job: JobSummary) =>
  `${job.cell_count} ${job.cell_count === 1 ? "cell" : "cells"}`;

const changeStateClass = (status: string) =>
  status === "published"
    ? "succeeded"
    : status === "failed" || status === "needs_inspection"
      ? "attention"
      : status === "cancelled"
        ? ""
        : "running";

function ChangeReference({
  jobId,
  initiallyOpen,
}: {
  jobId: string;
  initiallyOpen: boolean;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  return (
    <details
      className="owned-change-reference"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Change reference</summary>
      <code>{jobId}</code>
    </details>
  );
}

// Group assignments show only currently authorized, owner-visible numeric jobs.
// The server pages immutable admission order and reads current job state once.
export function OwnedJobActivity({
  app,
  catalog,
  targetTaskId,
  onTaskContextChange,
  onOwnedJobChange,
  onRefreshCatalog,
  onCloseTask,
  onRequestTransition = (action) => action(),
}: MonitorProps & { app: ApplicationSummary; catalog: ApplicationCatalog }) {
  const scope = {
    workspaceId: app.workspaceId,
    applicationId: app.applicationId,
  };
  const [view, setView] = useViewMemory<{ cursors: readonly number[] }>(
    outcomeAuthorityKey(scope, catalog),
    "data-change-pages",
    { cursors: [0] },
  );
  const { cursors } = view;
  function setCursors(update: SetStateAction<readonly number[]>) {
    setView((current) => ({
      cursors: typeof update === "function" ? update(current.cursors) : update,
    }));
  }
  const cursor = cursors.at(-1) || 0;
  const [snapshot, setSnapshot] = useState<{
    cursor: number;
    page: JobPage;
    observationCursor: number;
  } | null>(null);
  const page = snapshot?.cursor === cursor ? snapshot.page : null;
  const rows = page?.jobs || [];
  const targets = compareJobTargets(rows);
  const hasTargets = rows.some((row) => row.target_summary);
  const [reading, setReading] = useState(true);
  const [error, setError] = useState("");
  const [announcement, setAnnouncement] = useState("");
  const [refresh, setRefresh] = useState<{
    version: number;
    quietFor: number | null;
  }>({ version: 0, quietFor: null });
  const [resultRefresh, setResultRefresh] = useState(0);
  const [selected, setSelected] = useState<string | null>(targetTaskId || null);
  const busy = reading && !(page && refresh.quietFor === cursor);
  const opener = useRef<HTMLButtonElement | null>(null);
  const close = useRef<HTMLButtonElement | null>(null);
  const refreshButton = useRef<HTMLButtonElement | null>(null);
  const records = useRef<HTMLDivElement | null>(null);
  const rowButtons = useRef(new Map<string, HTMLButtonElement>());
  const drawer = useRef<HTMLElement | null>(null);
  const listFocus = useRef<HTMLElement | null>(null);
  const returning = useRef<string | null>(null);
  const latestOpener = useRef<HTMLButtonElement | null>(null);
  const canRead = Boolean(catalog.ownedJobOperations?.includes("read"));
  const selectedRow = rows.find((row) => row.job_id === selected);
  const routedSelection = Boolean(onOwnedJobChange);

  useLayoutEffect(() => {
    const prior = latestOpener.current;
    latestOpener.current = null;
    if (prior && !prior.isConnected && document.activeElement === document.body)
      return focusWhenInteractive(refreshButton.current);
  }, [cursor]);

  function rememberListFocus() {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && records.current?.contains(focused))
      listFocus.current = focused;
  }
  useLayoutEffect(() => {
    const prior = listFocus.current;
    listFocus.current = null;
    if (prior && !prior.isConnected && document.activeElement === document.body)
      return focusWhenInteractive(refreshButton.current);
  }, [snapshot, error]);
  async function readPage(signal: AbortSignal, beforeSequence: number) {
    return jobPage(
      await request<JobPage>(
        "/api/jobs",
        { ...scope, beforeSequence, limit: 100 },
        signal,
      ),
      beforeSequence,
    );
  }
  function acceptPage(
    value: JobPage,
    observationCursor: number,
    foreground = false,
  ) {
    rememberListFocus();
    const previous = new Map(rows.map((row) => [row.job_id, row]));
    const removed = rows.some(
      (row) => !value.jobs.some((job) => job.job_id === row.job_id),
    );
    const changed = value.jobs.filter(
      (job) =>
        previous.has(job.job_id) &&
        previous.get(job.job_id)!.status !== job.status,
    );
    // Only name identities returned by this current-authority read. A missing
    // row does not prove that its work completed.
    if (changed.length === 1 && !removed) {
      const job = changed[0];
      setAnnouncement(
        `Change #${job.sequence}: ${jobStatusLabel(job.status)}.`,
      );
    } else if (changed.length > 1 && !removed) {
      const counts = new Map<string, number>();
      for (const job of value.jobs)
        counts.set(job.status, (counts.get(job.status) || 0) + 1);
      setAnnouncement(
        `${changed.length} data changes updated. ${[...counts].map(([status, count]) => `${count} ${jobStatusLabel(status).toLowerCase()}`).join(", ")} on this page.`,
      );
    } else if (removed || !page || foreground) {
      setAnnouncement(
        value.jobs.length
          ? `Activity updated. ${value.jobs.length} ${value.jobs.length === 1 ? "change" : "changes"} on this page.`
          : "No data changes are available on this page.",
      );
    }
    setSnapshot({ cursor, page: value, observationCursor });
  }
  function refusePage(reason: unknown) {
    rememberListFocus();
    returning.current = drawer.current?.contains(document.activeElement)
      ? selected
      : null;
    setSnapshot(null);
    setSelected(null);
    onOwnedJobChange?.(null);
    setAnnouncement("");
    setError(
      reason instanceof Error
        ? reason.message
        : "Activity could not be read. Try again.",
    );
  }
  useTransferStatusObserver({
    contextKey: JSON.stringify([cursor, refresh.version]),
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
    const controller = new AbortController();
    const quiet = refresh.quietFor === cursor && page !== null;
    const readCursor = quiet ? snapshot!.observationCursor : cursor;
    setReading(true);
    setError("");
    if (!quiet) setAnnouncement("");
    void readPage(controller.signal, readCursor)
      .then((value) => {
        if (controller.signal.aborted) return;
        const first = value.jobs[0]?.sequence;
        const anchor =
          readCursor ||
          (first && first < Number.MAX_SAFE_INTEGER ? first + 1 : 0);
        acceptPage(value, anchor, !quiet);
      })
      .catch((reason) => {
        if (!controller.signal.aborted) refusePage(reason);
      })
      .finally(() => {
        if (!controller.signal.aborted) setReading(false);
      });
    return () => controller.abort();
  }, [cursor, refresh]);
  useEffect(() => {
    setSelected(targetTaskId || null);
  }, [targetTaskId]);
  useEffect(() => {
    // Publish context only after the selected identity matches its route.
    // The route survives navigation/reload; the current read supplies access.
    if (!routedSelection || selected === (targetTaskId || null))
      onTaskContextChange?.(selected);
  }, [selected, targetTaskId, routedSelection, onTaskContextChange]);
  useLayoutEffect(() => {
    if (selected && opener.current) return focusWhenInteractive(close.current);
    if (returning.current) {
      const row = rowButtons.current.get(returning.current);
      returning.current = null;
      return focusWhenInteractive(
        row?.isConnected && !row.disabled ? row : refreshButton.current,
      );
    }
  }, [selected]);

  return (
    <section
      className="page monitor-page owned-activity-page"
      aria-label="Your data changes"
    >
      <div className="page-heading">
        <div>
          <h1>Activity</h1>
          <p>Your data changes · newest submissions first</p>
        </div>
        <button
          ref={refreshButton}
          {...transferAction(busy, () => {
            setRefresh((value) => ({
              version: value.version + 1,
              quietFor: null,
            }));
            setResultRefresh((value) => value + 1);
          })}
        >
          Refresh activity
        </button>
      </div>
      {busy && <p role="status">Reading activity…</p>}
      {error && <p role="alert">{error}</p>}
      <p
        role="status"
        aria-label="Data change updates"
        aria-live="polite"
        aria-atomic="true"
        className={
          !busy && !error && page && !rows.length ? undefined : "sr-only"
        }
      >
        {announcement}
      </p>
      <div
        className={
          selected ? "monitor-workspace with-task" : "monitor-workspace"
        }
      >
        <div
          className={`monitor-table panel${hasTargets ? " owned-target-table" : ""}`}
        >
          {targets.shared.length > 0 && (
            <div
              className="owned-shared-targets"
              role="group"
              aria-label="Shared targets on this page"
            >
              <span>All changes on this page</span>
              <dl>
                {targets.shared.slice(0, 5).map((axis) => (
                  <div key={axis.dimensionId}>
                    <dt>{axis.dimensionId}</dt>
                    <dd>{targetMembers(axis)}</dd>
                  </div>
                ))}
              </dl>
              {targets.shared.length > 5 && (
                <details>
                  <summary>
                    {targets.shared.length - 5} more shared dimensions
                  </summary>
                  <dl>
                    {targets.shared.slice(5).map((axis) => (
                      <div key={axis.dimensionId}>
                        <dt>{axis.dimensionId}</dt>
                        <dd>{targetMembers(axis)}</dd>
                      </div>
                    ))}
                  </dl>
                </details>
              )}
            </div>
          )}
          {rows.length > 0 && (
            <div
              ref={records}
              className="table-scroll"
              tabIndex={0}
              role="region"
              aria-label="Data change records"
            >
              <table
                className={hasTargets ? "owned-target-columns" : undefined}
              >
                <caption className="sr-only">
                  Data changes, newest submissions first
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Change</th>
                    {targets.columns.map((axis) => (
                      <th
                        scope="col"
                        className="owned-target-column"
                        key={axis}
                      >
                        {axis}
                      </th>
                    ))}
                    <th scope="col" className="owned-status-column">
                      Status
                    </th>
                    <th scope="col" className="owned-submitted-column">
                      Submitted
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr
                      key={row.job_id}
                      className={
                        selected === row.job_id ? "selected" : undefined
                      }
                    >
                      <td>
                        <div className="owned-row-primary">
                          <button
                            ref={(node) => {
                              if (node)
                                rowButtons.current.set(row.job_id, node);
                              else rowButtons.current.delete(row.job_id);
                            }}
                            disabled={!canRead}
                            className="task-link"
                            aria-pressed={selected === row.job_id}
                            aria-label={`Open ${changeLabel(row)} #${row.sequence}${row.target_summary && targets.columns.length ? ` — ${targets.columns.map((id) => `${id}: ${targetMembers(row.target_summary?.dimensions.find((axis) => axis.dimensionId === id))}`).join("; ")}` : ""}`}
                            onClick={(event) => {
                              const button = event.currentTarget;
                              onRequestTransition(() => {
                                opener.current = button;
                                setSelected(row.job_id);
                                onOwnedJobChange?.(row.job_id);
                              }, true);
                            }}
                          >
                            {targets.columns.length > 0 &&
                              row.target_summary && (
                                <span className="owned-target-primary">
                                  {targets.columns
                                    .map((id) =>
                                      targetMembers(
                                        row.target_summary?.dimensions.find(
                                          (axis) => axis.dimensionId === id,
                                        ),
                                      ),
                                    )
                                    .join(" · ")}
                                </span>
                              )}
                            <span className="owned-change-label">
                              {changeLabel(row)}{" "}
                              <span className="owned-change-number">
                                #{row.sequence}
                              </span>
                            </span>
                          </button>
                          {hasTargets && (
                            <span
                              className={`owned-inline-status task-state ${changeStateClass(row.status)}`}
                            >
                              {jobStatusLabel(row.status)}
                            </span>
                          )}
                        </div>
                        <div className="owned-row-secondary">
                          {hasTargets && (
                            <span
                              className="owned-inline-reference"
                              aria-hidden="true"
                            >
                              {changeLabel(row)} · #{row.sequence}
                            </span>
                          )}
                          <time
                            className="owned-inline-date"
                            dateTime={row.created_at}
                          >
                            {new Date(row.created_at).toLocaleString()}
                          </time>
                        </div>
                      </td>
                      {targets.columns.map((id) => (
                        <td className="owned-target-column" key={id}>
                          {targetMembers(
                            row.target_summary?.dimensions.find(
                              (axis) => axis.dimensionId === id,
                            ),
                          )}
                        </td>
                      ))}
                      <td className="owned-status-column">
                        <span
                          className={`task-state ${changeStateClass(row.status)}`}
                        >
                          {jobStatusLabel(row.status)}
                        </span>
                      </td>
                      <td className="owned-submitted-column">
                        <time dateTime={row.created_at}>
                          {new Date(row.created_at).toLocaleString()}
                        </time>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {targets.varyingCount > targets.columns.length && (
            <p className="owned-target-note">
              {targets.columns.length} of {targets.varyingCount} varying
              dimensions shown. Open a change for its target summary.
            </p>
          )}
          {(snapshot || cursor > 0) && (
            <footer className="owned-change-pages">
              <span>
                {rows.length} {rows.length === 1 ? "change" : "changes"} on this
                page
              </span>
              {cursors.length > 1 && (
                <button
                  {...transferAction(busy, (origin) => {
                    latestOpener.current =
                      document.activeElement === origin ? origin : null;
                    setCursors([0]);
                  })}
                >
                  Latest changes
                </button>
              )}
              <button
                {...transferAction(busy || cursors.length < 2, () =>
                  setCursors((value) => value.slice(0, -1)),
                )}
              >
                Newer changes
              </button>
              <button
                {...transferAction(busy || !page?.hasMore, () =>
                  setCursors((value) => [...value, page!.nextSequence]),
                )}
              >
                Older changes
              </button>
            </footer>
          )}
        </div>
        {selected && (
          <aside
            ref={drawer}
            className="task-drawer"
            aria-label="Selected data change"
          >
            <div className="drawer-heading">
              <div>
                <h2>
                  {selectedRow
                    ? `Change #${selectedRow.sequence}`
                    : "Data change"}
                </h2>
                {selectedRow && (
                  <p className="owned-change-context">
                    Update {changeLabel(selectedRow)} · Submitted{" "}
                    <time dateTime={selectedRow.created_at}>
                      {new Date(selectedRow.created_at).toLocaleString()}
                    </time>
                  </p>
                )}
              </div>
              <button
                ref={close}
                onClick={() => {
                  if (onCloseTask) {
                    onCloseTask();
                    return;
                  }
                  onRequestTransition(() => {
                    returning.current = selected;
                    setSelected(null);
                    onOwnedJobChange?.(null);
                  }, true);
                }}
              >
                Close data change
              </button>
            </div>
            <ChangeReference
              key={`reference-${selected}`}
              jobId={selected}
              initiallyOpen={!selectedRow}
            />
            {canRead && JOB_ID.test(selected) ? (
              <TaskJob
                key={`job-${selected}`}
                scope={scope}
                catalog={catalog}
                jobId={selected}
                refreshGeneration={resultRefresh}
                onRefreshCatalog={onRefreshCatalog}
                onChanged={() => {
                  if (!error)
                    setRefresh((value) => ({
                      version: value.version + 1,
                      quietFor: cursor,
                    }));
                }}
              />
            ) : (
              <p>This data change is unavailable for your current access.</p>
            )}
          </aside>
        )}
      </div>
    </section>
  );
}
