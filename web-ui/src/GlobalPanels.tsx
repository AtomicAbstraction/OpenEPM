import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { FunctionReference } from "./FunctionReference";
import { request } from "./api";
import {
  mergeTaskListPage,
  taskListBody,
  taskFunctionLabel,
  taskStatusLabel,
  taskFamilyLabel,
} from "./task-list";
import type { TaskListPage, TaskListRow } from "./task-list";
import type { ApplicationCatalog, ApplicationSummary, Scope } from "./types";
import { primary, type NavigationFocus } from "./application-navigation";
import "./global-navigation.css";

export type NavigationTarget = {
  id: string;
  label: string;
  keywords?: string[];
  focus?: NavigationFocus;
};

const focusableSelector = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "summary",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

function usePanelKeyboard(
  open: boolean,
  close: () => void,
  panel: React.RefObject<HTMLElement | null>,
  trapFocus: boolean,
) {
  const trigger = useRef<HTMLElement | null>(null);
  const closeRef = useRef(close);
  closeRef.current = close;
  if (
    open &&
    trigger.current === null &&
    document.activeElement instanceof HTMLElement
  )
    trigger.current = document.activeElement;
  useEffect(() => {
    if (!open) return;
    let keyboardNavigation = false;
    const outsideFocus = (event: FocusEvent) => {
      if (
        !trapFocus &&
        keyboardNavigation &&
        event.target instanceof Node &&
        !panel.current?.contains(event.target) &&
        event.target !== trigger.current
      )
        closeRef.current();
      keyboardNavigation = false;
    };
    const outsidePointer = (event: PointerEvent) => {
      if (
        !trapFocus &&
        event.target instanceof Node &&
        !panel.current?.contains(event.target) &&
        !trigger.current?.contains(event.target)
      )
        closeRef.current();
    };
    if (!trapFocus)
      panel.current
        ?.querySelector<HTMLButtonElement>("button:not([disabled])")
        ?.focus();
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeRef.current();
        return;
      }
      if (event.key === "Tab" && !trapFocus) {
        keyboardNavigation = true;
        setTimeout(() => {
          keyboardNavigation = false;
        }, 0);
        return;
      }
      if (event.key !== "Tab" || !trapFocus || !panel.current) return;
      const controls = Array.from(
        panel.current.querySelectorAll<HTMLElement>(focusableSelector),
      ).filter((control) => {
        if (control.closest("[hidden], [inert]")) return false;
        for (
          let ancestor: HTMLElement | null = control;
          ancestor;
          ancestor = ancestor.parentElement
        ) {
          const style = getComputedStyle(ancestor);
          if (style.display === "none" || style.visibility === "hidden")
            return false;
          if (ancestor instanceof HTMLDetailsElement && !ancestor.open) {
            const summary = ancestor.querySelector(":scope > summary");
            if (!summary?.contains(control)) return false;
          }
        }
        return true;
      });
      if (!controls.length) return;
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", keyboard);
    if (!trapFocus) window.addEventListener("focusin", outsideFocus);
    if (!trapFocus) window.addEventListener("pointerdown", outsidePointer);
    return () => {
      window.removeEventListener("keydown", keyboard);
      window.removeEventListener("focusin", outsideFocus);
      window.removeEventListener("pointerdown", outsidePointer);
      if (document.activeElement === document.body) trigger.current?.focus();
      trigger.current = null;
    };
  }, [open, panel, trapFocus]);
}

export function GlobalSearch({
  open,
  close,
  applications,
  selectedApplication,
  targets,
  catalog,
  go,
  chooseApplication,
}: {
  open: boolean;
  close: () => void;
  applications: ApplicationSummary[];
  selectedApplication?: ApplicationSummary;
  targets: NavigationTarget[];
  catalog: ApplicationCatalog | null;
  go: (id: string, focus?: NavigationFocus) => void;
  chooseApplication: (index: number) => void;
}) {
  const [query, setQuery] = useState("");
  const panel = useRef<HTMLElement>(null);
  usePanelKeyboard(open, close, panel, true);
  useEffect(() => {
    if (!open) setQuery("");
  }, [open]);

  const normalized = query.trim().toLocaleLowerCase();
  const applicationNameCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const app of applications) {
      const key = JSON.stringify([app.workspaceId, app.name]);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }, [applications]);
  const words = normalized.split(/\s+/).filter(Boolean);
  const matches = (values: string[]) => {
    const text = values.join(" ").toLocaleLowerCase();
    return words.every((word) => text.includes(word));
  };
  const applicationResults = applications
    .map((app, index) => ({ app, index }))
    .filter(({ app }) =>
      matches([
        app.name,
        app.workspaceName || "",
        app.workspaceId,
        app.applicationId,
      ]),
    );
  const navigationResults = targets.filter(
    (item) =>
      matches([item.label, ...(item.keywords || [])]) &&
      (Boolean(normalized) || !item.focus),
  );
  const functionResults = normalized
    ? Object.keys(catalog?.functions || {}).filter((name) => matches([name]))
    : [];
  const isGlobal = (item: NavigationTarget) =>
    primary.some((target) => target.id === item.id);
  const applicationDestinations = navigationResults.filter(
    (item) => !isGlobal(item),
  );
  const globalDestinations = navigationResults.filter(isGlobal);
  const noMatches =
    normalized.length > 0 &&
    !applicationResults.length &&
    !navigationResults.length &&
    !functionResults.length;

  if (!open) return null;
  const destinationButton = (item: NavigationTarget) => (
    <button
      key={`${item.id}:${JSON.stringify(item.focus || {})}`}
      onClick={() => {
        if (item.focus) go(item.id, item.focus);
        else go(item.id);
        close();
      }}
    >
      <span className="result-icon" aria-hidden="true">
        →
      </span>
      <span>
        <strong>{item.label}</strong>{" "}
        {!normalized && item.keywords?.length ? (
          <small>{item.keywords.join(" · ")}</small>
        ) : null}
      </span>
    </button>
  );
  return (
    <div
      className="modal-backdrop search-backdrop"
      role="presentation"
      onMouseDown={close}
    >
      <section
        ref={panel}
        id="global-search-panel"
        className="global-panel search-panel"
        role="dialog"
        aria-modal="true"
        aria-label="Search Open EPM"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header>
          <div>
            <h2>Find applications and work</h2>
          </div>
          <button aria-label="Close search" onClick={close}>
            ×
          </button>
        </header>
        <label className="search-input">
          <span aria-hidden="true">⌕</span>
          <input
            aria-label="Search applications, pages or authorized functions"
            autoFocus
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search applications, pages or authorized functions"
          />
        </label>
        <div role="status" className={noMatches ? "empty-state" : undefined}>
          {noMatches ? "No accessible result matches your search." : ""}
        </div>
        {!noMatches ? (
          <div
            className={`search-results ${normalized ? "has-query" : "is-browsing"}`}
          >
            <div className="search-destinations">
              {applicationDestinations.length > 0 && (
                <ResultGroup
                  title={
                    selectedApplication
                      ? `In ${selectedApplication.name}`
                      : "Application destinations"
                  }
                >
                  {selectedApplication && (
                    <p className="search-scope">
                      {selectedApplication.workspaceName ||
                        selectedApplication.workspaceId}
                    </p>
                  )}
                  {applicationDestinations.map(destinationButton)}
                </ResultGroup>
              )}
              {globalDestinations.length > 0 && (
                <ResultGroup title="Open EPM">
                  {globalDestinations.map(destinationButton)}
                </ResultGroup>
              )}
            </div>
            {applicationResults.length > 0 && (
              <ResultGroup
                title={`Applications · ${applicationResults.length}`}
              >
                {applicationResults.map(({ app, index }) => (
                  <button
                    key={`${app.workspaceId}/${app.applicationId}`}
                    onClick={() => {
                      chooseApplication(index);
                      close();
                    }}
                  >
                    <span className="result-icon" aria-hidden="true">
                      {app.name.slice(0, 1)}
                    </span>
                    <span>
                      <strong>{app.name}</strong>{" "}
                      <small>
                        {app.workspaceName || app.workspaceId} · {app.status}
                      </small>
                      {((applicationNameCounts.get(
                        JSON.stringify([app.workspaceId, app.name]),
                      ) ?? 0) > 1 ||
                        normalized.includes(
                          app.applicationId.toLocaleLowerCase(),
                        )) && <small>{app.applicationId}</small>}
                    </span>
                  </button>
                ))}
              </ResultGroup>
            )}
            {catalog && functionResults.length > 0 && (
              <FunctionSearchResults
                key={JSON.stringify([
                  selectedApplication?.workspaceId,
                  selectedApplication?.applicationId,
                  normalized,
                ])}
                catalog={catalog}
                names={functionResults}
                expanded={
                  !navigationResults.length && !applicationResults.length
                }
              />
            )}
          </div>
        ) : null}
      </section>
    </div>
  );
}

function FunctionSearchResults({
  catalog,
  names,
  expanded,
}: {
  catalog: ApplicationCatalog;
  names: string[];
  expanded: boolean;
}) {
  const [page, setPage] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const focusPage = useRef(false);
  const pageSize = 12;
  const currentPage = Math.min(
    page,
    Math.max(0, Math.ceil(names.length / pageSize) - 1),
  );
  const start = currentPage * pageSize;
  const shown = names.slice(start, start + pageSize);
  useLayoutEffect(() => {
    if (!focusPage.current) return;
    focusPage.current = false;
    list.current?.querySelector<HTMLElement>("summary")?.focus();
  }, [currentPage]);
  function changePage(next: number) {
    focusPage.current = true;
    setPage(next);
  }
  return (
    <details className="search-functions" open={expanded}>
      <summary>
        Function reference · {names.length}{" "}
        {names.length === 1 ? "match" : "matches"}
      </summary>
      {names.length > pageSize && (
        <nav className="search-function-pages" aria-label="Function results">
          <span role="status">
            {start + 1}–{start + shown.length} of {names.length}
          </span>
          <button
            type="button"
            disabled={currentPage === 0}
            onClick={() => changePage(currentPage - 1)}
          >
            Previous functions
          </button>
          <button
            type="button"
            disabled={start + shown.length === names.length}
            onClick={() => changePage(currentPage + 1)}
          >
            Next functions
          </button>
        </nav>
      )}
      <div ref={list}>
        <FunctionReference catalog={catalog} names={shown} />
      </div>
    </details>
  );
}

function ResultGroup({
  title,
  children,
}: React.PropsWithChildren<{ title: string }>) {
  return (
    <section className="result-group">
      <h3>{title}</h3>
      {children}
    </section>
  );
}

type TaskNotice = TaskListRow & { sourceFamily: string };
type NotificationResult =
  | { scope: Scope; state: "ready"; notices: TaskNotice[] }
  | { scope: Scope; state: "error" };

export function Notifications({
  open,
  close,
  app,
  goMonitor,
}: {
  open: boolean;
  close: () => void;
  app?: ApplicationSummary;
  goMonitor: (taskId?: string) => void;
}) {
  const workspaceId = app?.workspaceId;
  const applicationId = app?.applicationId;
  const scope = useMemo(
    () =>
      open && workspaceId && applicationId
        ? { workspaceId, applicationId }
        : null,
    [open, workspaceId, applicationId],
  );
  const [result, setResult] = useState<NotificationResult | null>(null);
  const panel = useRef<HTMLElement>(null);
  usePanelKeyboard(open, close, panel, false);
  useEffect(() => {
    if (!scope) return;
    const controller = new AbortController();
    const { signal } = controller;
    request<TaskListPage<TaskNotice>>(
      "/api/tasks",
      taskListBody(scope, 0, true),
      signal,
    )
      .then((value) => {
        if (signal.aborted) return;
        const { tasks } = mergeTaskListPage([], value, 0, false);
        if (tasks.some((task) => task.progressState !== "attention"))
          throw new Error("Task attention response is invalid.");
        setResult({ scope, state: "ready", notices: tasks.slice(0, 12) });
      })
      .catch(() => {
        if (!signal.aborted) setResult({ scope, state: "error" });
      });
    return () => controller.abort();
  }, [scope]);
  const current = result?.scope === scope ? result : null;
  if (!open) return null;
  return (
    <section
      ref={panel}
      id="notification-panel"
      className="global-panel notification-panel"
      role="dialog"
      aria-modal="false"
      aria-label="Notifications"
    >
      <header>
        <div>
          <small>NOTIFICATIONS</small>
          <h2>Work needing attention</h2>
        </div>
        <button aria-label="Close notifications" onClick={close}>
          ×
        </button>
      </header>
      {!scope && (
        <p className="panel-hint">
          Choose an application to see its notifications.
        </p>
      )}
      {scope && !current && (
        <p className="panel-hint" role="status">
          Reading task status…
        </p>
      )}
      {current?.state === "error" && (
        <div className="inline-error" role="alert">
          Notifications could not be loaded. Reopen this panel to try again.
        </div>
      )}
      {current?.state === "ready" && !current.notices.length && (
        <div className="empty-state">
          <strong>No task currently needs attention</strong>
        </div>
      )}
      {current?.state === "ready" && current.notices.length > 0 && (
        <div className="notice-list">
          {current.notices.map((task) => (
            <article key={task.taskId}>
              <span className="task-state attention">
                {taskStatusLabel(task.status)}
              </span>
              <button
                type="button"
                onClick={() => {
                  goMonitor(task.taskId);
                  close();
                }}
              >
                {taskFunctionLabel(task.function)}
              </button>
              <small>{taskFamilyLabel(task.sourceFamily)}</small>
            </article>
          ))}
        </div>
      )}
      {scope && (
        <button
          className="primary-link panel-action"
          onClick={() => {
            goMonitor();
            close();
          }}
        >
          Open Activity →
        </button>
      )}
    </section>
  );
}

export function ApplicationContextPanel({
  open,
  application,
  close,
}: {
  open: boolean;
  application?: ApplicationSummary;
  close: () => void;
}) {
  const panel = useRef<HTMLElement>(null);
  usePanelKeyboard(open, close, panel, true);
  if (!open || !application) return null;
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={close}>
      <section
        ref={panel}
        id="application-context-panel"
        className="global-panel application-context-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="application-context-heading"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header>
          <h2 id="application-context-heading">Application details</h2>
          <button
            autoFocus
            aria-label="Close application details"
            onClick={close}
          >
            ×
          </button>
        </header>
        <dl>
          <div>
            <dt>Application</dt>
            <dd>{application.name}</dd>
          </div>
          <div>
            <dt>Application ID</dt>
            <dd>
              <code>{application.applicationId}</code>
            </dd>
          </div>
          <div>
            <dt>Workspace</dt>
            <dd>{application.workspaceName || application.workspaceId}</dd>
          </div>
          <div>
            <dt>Workspace ID</dt>
            <dd>
              <code>{application.workspaceId}</code>
            </dd>
          </div>
        </dl>
      </section>
    </div>
  );
}

export function HelpPanel({
  open,
  close,
}: {
  open: boolean;
  close: () => void;
}) {
  const panel = useRef<HTMLElement>(null);
  usePanelKeyboard(open, close, panel, true);
  if (!open) return null;
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={close}>
      <section
        ref={panel}
        id="keyboard-help-panel"
        className="global-panel help-panel"
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard help"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header>
          <div>
            <small>KEYBOARD HELP</small>
            <h2>Move through Open EPM efficiently</h2>
          </div>
          <button autoFocus aria-label="Close keyboard help" onClick={close}>
            ×
          </button>
        </header>
        <div className="shortcut-groups">
          <section>
            <h3>Anywhere</h3>
            <dl>
              <div>
                <dt>Search applications and authorized work</dt>
                <dd>
                  <kbd>Ctrl</kbd>/<kbd>⌘</kbd> + <kbd>K</kbd>
                </dd>
              </div>
              <div>
                <dt>Open this keyboard help</dt>
                <dd>
                  <kbd>?</kbd>
                </dd>
              </div>
              <div>
                <dt>Close the active panel or drawer</dt>
                <dd>
                  <kbd>Esc</kbd>
                </dd>
              </div>
              <div>
                <dt>Move through controls</dt>
                <dd>
                  <kbd>Tab</kbd> / <kbd>Shift</kbd> + <kbd>Tab</kbd>
                </dd>
              </div>
            </dl>
          </section>
          <section>
            <h3>Analyze grid</h3>
            <dl>
              <div>
                <dt>Move between visible cells</dt>
                <dd>
                  <kbd>↑</kbd> <kbd>↓</kbd> <kbd>←</kbd> <kbd>→</kbd>
                </dd>
              </div>
              <div>
                <dt>First or last cell in the row</dt>
                <dd>
                  <kbd>Home</kbd> / <kbd>End</kbd>
                </dd>
              </div>
              <div>
                <dt>Open the selected cell</dt>
                <dd>
                  <kbd>Enter</kbd>
                </dd>
              </div>
            </dl>
          </section>
        </div>
        <p className="panel-hint">
          Shortcuts never bypass review, authorization, validation or durable
          publication. When focus is inside a text field, typing remains with
          that field.
        </p>
      </section>
    </div>
  );
}
