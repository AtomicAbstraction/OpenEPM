import { useEffect, useId, useRef, useState } from "react";
import { ApiError, readProgram } from "./api";
import type { Scope } from "./types";

export const WORKFLOW_LIST = "application.workflow.list";
export const WORKFLOW_READ = "application.workflow.read";
export const WORKFLOW_START = "application.workflow.occurrence.start";

const TOKEN = /^[0-9a-f]{64}$/;
const FLOW_ID = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,299}$/;

type WorkflowSummary = {
  flowId: string;
  name: string;
  status: "Active";
  stateToken: string;
  definitionDigest: string;
};
type Page = {
  workflows: WorkflowSummary[];
  collectionToken: string;
  nextAfterFlowId: string | null;
};
type ListRequest = {
  query: string;
  afterFlowId?: string;
  collectionToken?: string;
};
export type WorkflowStartReview = WorkflowSummary & {
  metadataRevision: number;
  policyRevision: number;
  schemaEpoch: number;
};

function validSummary(row: WorkflowSummary) {
  return (
    row &&
    typeof row.flowId === "string" &&
    FLOW_ID.test(row.flowId) &&
    typeof row.name === "string" &&
    row.name.length > 0 &&
    row.name.length <= 200 &&
    row.status === "Active" &&
    typeof row.stateToken === "string" &&
    TOKEN.test(row.stateToken) &&
    typeof row.definitionDigest === "string" &&
    TOKEN.test(row.definitionDigest)
  );
}

export function WorkflowStarter({
  scope,
  active,
  blocked,
  activityDraft,
  onStart,
}: {
  scope: Scope;
  active: boolean;
  blocked: boolean;
  activityDraft: boolean;
  onStart: (
    review: WorkflowStartReview,
    origin: HTMLButtonElement,
  ) => Promise<{ reloadNotice: string } | undefined>;
}) {
  const [request, setRequest] = useState<ListRequest | null>(null);
  const [history, setHistory] = useState<ListRequest[]>([]);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState<Page | null>(null);
  const [selected, setSelected] = useState<WorkflowSummary | null>(null);
  const [review, setReview] = useState<WorkflowStartReview | null>(null);
  const [error, setError] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const listRead = useRef<AbortController | null>(null);
  const detailRead = useRef<AbortController | null>(null);
  const selectionId = useId();
  useEffect(() => {
    if (active) setRequest((current) => current ?? { query: "" });
  }, [active]);
  const { workspaceId, applicationId } = scope;

  function load(next: ListRequest, trail: ListRequest[]) {
    listRead.current?.abort();
    detailRead.current?.abort();
    setRequest(next);
    setHistory(trail);
    setPage(null);
    setSelected(null);
    setReview(null);
    setError("");
  }

  function changePage(next: ListRequest, trail: ListRequest[]) {
    heading.current?.focus();
    load(next, trail);
  }

  async function submit(
    reviewed: WorkflowStartReview,
    button: HTMLButtonElement,
  ) {
    const document = button.ownerDocument;
    const startedWithFocus = document.activeElement === button;
    const refusal = await onStart(reviewed, button);
    if (!refusal || !heading.current) return;
    if (
      document.activeElement === button ||
      (startedWithFocus && document.activeElement === document.body)
    )
      heading.current.focus();
    setPage(null);
    setSelected(null);
    setReview(null);
    setError(refusal.reloadNotice);
  }

  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    listRead.current = controller;
    void readProgram<Page>(
      { workspaceId, applicationId },
      WORKFLOW_LIST,
      {
        limit: 50,
        status: "Active",
        ...(request.query ? { query: request.query } : {}),
        ...(request.afterFlowId ? { afterFlowId: request.afterFlowId } : {}),
        ...(request.collectionToken
          ? { collectionToken: request.collectionToken }
          : {}),
      },
      controller.signal,
    )
      .then((value) => {
        if (controller.signal.aborted) return;
        if (
          !value ||
          !Array.isArray(value.workflows) ||
          value.workflows.length > 50 ||
          !value.workflows.every(validSummary) ||
          new Set(value.workflows.map((row) => row.flowId)).size !==
            value.workflows.length ||
          typeof value.collectionToken !== "string" ||
          !TOKEN.test(value.collectionToken) ||
          (request.collectionToken &&
            request.collectionToken !== value.collectionToken) ||
          (request.afterFlowId &&
            (value.workflows.length === 0 ||
              value.workflows.some(
                (row) => row.flowId === request.afterFlowId,
              ))) ||
          (value.nextAfterFlowId !== null &&
            (typeof value.nextAfterFlowId !== "string" ||
              value.nextAfterFlowId !== value.workflows.at(-1)?.flowId))
        )
          throw new Error("Invalid workflow page");
        setPage(value);
      })
      .catch((failure) => {
        if (!controller.signal.aborted)
          setError(
            failure instanceof ApiError &&
              failure.code === "APPLICATION_WORKFLOW_COLLECTION_CHANGED"
              ? "The workflow list changed. Open the first page again."
              : "The workflow list could not be read. Open the first page to retry.",
          );
      });
    return () => controller.abort();
  }, [request, workspaceId, applicationId]);

  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    detailRead.current = controller;
    void readProgram<
      WorkflowStartReview & { definition: Scope & { flowId: string } }
    >(
      { workspaceId, applicationId },
      WORKFLOW_READ,
      { flowId: selected.flowId },
      controller.signal,
    )
      .then((value) => {
        if (controller.signal.aborted) return;
        if (
          !validSummary(value) ||
          value.flowId !== selected.flowId ||
          value.stateToken !== selected.stateToken ||
          value.definitionDigest !== selected.definitionDigest ||
          value.definition?.flowId !== selected.flowId ||
          value.definition.workspaceId !== workspaceId ||
          value.definition.applicationId !== applicationId ||
          ![
            value.metadataRevision,
            value.policyRevision,
            value.schemaEpoch,
          ].every((pin) => Number.isSafeInteger(pin) && pin >= 0)
        )
          throw new Error("Invalid workflow start pins");
        setReview(value);
      })
      .catch((failure) => {
        if (controller.signal.aborted) return;
        if (
          failure instanceof ApiError &&
          (failure.kind === "authorization" ||
            failure.kind === "authentication" ||
            [
              "APPLICATION_WORKFLOW_UNAVAILABLE",
              "APPLICATION_WORKFLOW_AUTHORIZATION_STALE",
              "APPLICATION_WORKFLOW_READ_STALE",
            ].includes(failure.code))
        ) {
          heading.current?.focus();
          setPage(null);
          setSelected(null);
          setReview(null);
        }
        setError(
          "The current workflow could not be confirmed. Open the first page to refresh it.",
        );
      });
    return () => controller.abort();
  }, [selected, workspaceId, applicationId]);

  const workflows = page?.workflows ?? [];
  return (
    <section
      className="panel workflow-starter"
      aria-label="Start a workflow"
      hidden={!active}
    >
      <div className="workflow-library-heading">
        <h2 ref={heading} tabIndex={-1}>
          Published workflows
        </h2>
        {page && (
          <span role="status">
            {workflows.length}
            {page.nextAfterFlowId || request?.afterFlowId
              ? " on this page"
              : request?.query
                ? workflows.length === 1
                  ? " match"
                  : " matches"
                : " available"}
            {request?.query && ` for “${request.query}”`}
          </span>
        )}
      </div>
      <form
        className="workflow-library-search"
        onSubmit={(event) => {
          event.preventDefault();
          if (!blocked) load({ query: query.trim() }, []);
        }}
      >
        <label>
          Find a workflow
          <input
            ref={searchInput}
            type="search"
            value={query}
            maxLength={200}
            placeholder="Name or ID"
            disabled={blocked}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <button type="submit" disabled={blocked}>
          Search
        </button>
        {(query || request?.query) && (
          <button
            type="button"
            disabled={blocked}
            onClick={() => {
              searchInput.current?.focus();
              setQuery("");
              load({ query: "" }, []);
            }}
          >
            Clear search
          </button>
        )}
      </form>
      {error ? (
        <p role="alert">{error}</p>
      ) : !page ? (
        <p role="status">Reading workflows…</p>
      ) : null}
      {error && (
        <button
          type="button"
          disabled={blocked}
          onClick={() => changePage({ query: request?.query || "" }, [])}
        >
          First workflow page
        </button>
      )}
      {page && (
        <>
          {workflows.length === 0 && (
            <p>
              {request?.query
                ? `No workflows match “${request.query}”.`
                : "No active workflows."}
            </p>
          )}
          <ul className="workflow-definition-list">
            {workflows.map((row) => (
              <li key={row.flowId}>
                <button
                  type="button"
                  className="workflow-definition-row"
                  aria-label={`Select workflow ${row.name} ${row.flowId}`}
                  aria-expanded={selected?.flowId === row.flowId}
                  aria-controls={
                    selected?.flowId === row.flowId ? selectionId : undefined
                  }
                  disabled={blocked}
                  onClick={() => {
                    setReview(null);
                    setError("");
                    setSelected(selected?.flowId === row.flowId ? null : row);
                  }}
                >
                  <span>
                    <strong>{row.name}</strong>{" "}
                    <span className="workflow-definition-id">{row.flowId}</span>
                  </span>
                  <span aria-hidden="true">
                    {selected?.flowId === row.flowId ? "−" : "+"}
                  </span>
                </button>
                {selected?.flowId === row.flowId && (
                  <div id={selectionId} className="workflow-definition-start">
                    {!review && !error && (
                      <p role="status">Checking the current workflow…</p>
                    )}
                    {review && (
                      <>
                        {activityDraft && (
                          <p>
                            Finish the current activity draft before starting
                            another workflow.
                          </p>
                        )}
                        <button
                          type="button"
                          className="primary"
                          disabled={blocked || activityDraft}
                          onClick={(event) =>
                            void submit(review, event.currentTarget)
                          }
                        >
                          Start workflow
                        </button>
                      </>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
          {(page.nextAfterFlowId || history.length > 0) && request && (
            <nav className="workflow-library-pages" aria-label="Workflow pages">
              <span>Page {history.length + 1}</span>
              <div>
                {history.length > 1 && (
                  <button
                    type="button"
                    disabled={blocked}
                    onClick={() => changePage({ query: request.query }, [])}
                  >
                    First workflow page
                  </button>
                )}
                <button
                  type="button"
                  disabled={blocked || history.length === 0}
                  onClick={() => {
                    const previous = history.at(-1);
                    if (previous) changePage(previous, history.slice(0, -1));
                  }}
                >
                  Previous workflow page
                </button>
                <button
                  type="button"
                  disabled={blocked || !page.nextAfterFlowId}
                  onClick={() =>
                    page.nextAfterFlowId &&
                    changePage(
                      {
                        query: request.query,
                        afterFlowId: page.nextAfterFlowId!,
                        collectionToken: page.collectionToken,
                      },
                      [
                        ...history,
                        { ...request, collectionToken: page.collectionToken },
                      ],
                    )
                  }
                >
                  Next workflow page
                </button>
              </div>
            </nav>
          )}
        </>
      )}
    </section>
  );
}
