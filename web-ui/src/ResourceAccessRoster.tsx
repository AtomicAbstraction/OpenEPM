import { useEffect, useRef, useState } from "react";
import {
  ApiError,
  canonicalJson,
  readProgram,
  readSecurityProgram,
} from "./api";
import "./resource-access-workspace.css";
import { authorizationActionLabel } from "./authorization-display";
import { validWorkflowDuties } from "./authorization-config";
import type { ApplicationSummary } from "./types";

export const resourceAccess = "security.application.resource-access.list";
type Resource = {
  action: string;
  coordinate?: Record<string, string>;
  savedViewId?: string;
};
type Collection = "people" | "groups" | "origins";
type SetState =
  | "open"
  | "locked"
  | "blocked"
  | "unknown"
  | "workflow_role_unbound"
  | "not_applicable";
type Origin = {
  assignmentId: string;
  assignmentRevision: number;
  roleId: string;
  roleRevision: number;
  scopeId: string;
  scopeRevision: number;
  action: string;
  groupId: string;
  workflowDuties?: string[];
};
type Review = Resource & {
  workspaceId: string;
  applicationId: string;
  collection: Collection;
  groupId?: string;
  coverage: "complete_in_application" | "partial" | "unavailable";
  coverageReasons: string[];
  businessState: SetState | "per_assignment";
  asOf: string;
  nextCursor: string | null;
  groups: {
    groupId: string;
    groupName: string | null;
    hasActiveMembers: boolean;
    businessState?: SetState;
    origins: Origin[];
    originsComplete: boolean;
  }[];
  people: {
    subjectId: string;
    username: string | null;
    displayName: string | null;
    grantingGroupIds: string[];
    entryGroupIds: string[];
    businessState?: SetState;
  }[];
  origins: Origin[];
};
const businessLabels = {
  open: "Planning currently allows a numeric Set.",
  locked: "A planning lock currently prevents a numeric Set.",
  blocked: "The current application or planning state prevents a numeric Set.",
  unknown: "The current write state is unconfirmed.",
  workflow_role_unbound:
    "These people have the required coordinate privileges. A write is blocked because the active planning policy requires a verified workflow role.",
  not_applicable: "",
  per_assignment:
    "Write eligibility depends on the planning duties linked to each matching assignment.",
};
const personalLabels: Record<SetState, string> = {
  open: "Planning allows Set",
  locked: "Planning lock blocks Set",
  blocked: "Planning policy or application state blocks Set",
  unknown: "Write eligibility unconfirmed",
  workflow_role_unbound: "No matching assignment supplies a planning duty",
  not_applicable: "",
};
const label = (s: unknown) => typeof s === "string" && s.length > 0;
const nullableLabel = (s: unknown) => s === null || label(s);
function validOrigins(values: Origin[], groupId?: string) {
  return (
    Array.isArray(values) &&
    values.length <= 100 &&
    values.every(
      (o) =>
        o &&
        (o.workflowDuties === undefined ||
          (o.action === "facts.write" &&
            validWorkflowDuties(o.workflowDuties))) &&
        [o.assignmentId, o.groupId, o.roleId, o.scopeId, o.action].every(
          label,
        ) &&
        (!groupId || o.groupId === groupId) &&
        [o.assignmentRevision, o.roleRevision, o.scopeRevision].every(
          Number.isSafeInteger,
        ),
    )
  );
}
function validPage(
  data: Review,
  app: ApplicationSummary,
  resource: Resource,
  collection: Collection,
  groupId?: string,
) {
  return (
    data &&
    data.workspaceId === app.workspaceId &&
    data.applicationId === app.applicationId &&
    data.action === resource.action &&
    data.savedViewId === resource.savedViewId &&
    canonicalJson(data.coordinate ?? null) ===
      canonicalJson(resource.coordinate ?? null) &&
    data.collection === collection &&
    data.groupId === groupId &&
    Number.isFinite(Date.parse(data.asOf)) &&
    ["complete_in_application", "partial", "unavailable"].includes(
      data.coverage,
    ) &&
    Array.isArray(data.coverageReasons) &&
    data.coverageReasons.every(label) &&
    Object.hasOwn(businessLabels, data.businessState) &&
    nullableLabel(data.nextCursor) &&
    Array.isArray(data.people) &&
    data.people.length <= 25 &&
    data.people.every(
      (p) =>
        p &&
        label(p.subjectId) &&
        (p.businessState === undefined
          ? data.businessState !== "per_assignment"
          : Object.hasOwn(personalLabels, p.businessState)) &&
        nullableLabel(p.displayName) &&
        nullableLabel(p.username) &&
        [p.grantingGroupIds, p.entryGroupIds].every(
          (g) => Array.isArray(g) && g.length > 0 && g.every(label),
        ),
    ) &&
    Array.isArray(data.groups) &&
    data.groups.length <= 25 &&
    data.groups.every(
      (g) =>
        g &&
        label(g.groupId) &&
        (g.businessState === undefined
          ? data.businessState !== "per_assignment"
          : Object.hasOwn(personalLabels, g.businessState)) &&
        nullableLabel(g.groupName) &&
        typeof g.hasActiveMembers === "boolean" &&
        typeof g.originsComplete === "boolean" &&
        validOrigins(g.origins, g.groupId),
    ) &&
    validOrigins(data.origins, groupId) &&
    (collection === "origins" || data.origins.length === 0) &&
    (collection === "groups" || data.groups.length === 0) &&
    (collection === "people" || data.people.length === 0) &&
    (data.coverage !== "unavailable" ||
      (!data.people.length &&
        !data.groups.length &&
        !data.origins.length &&
        data.nextCursor === null))
  );
}
export function ResourceAssignmentSources({
  rows,
  showGroups = false,
}: {
  rows: (Omit<Origin, "roleRevision"> & { roleRevision?: number })[];
  showGroups?: boolean;
}) {
  return rows.length ? (
    <table
      role="table"
      className="resource-access-table"
      aria-label="Matching assignments"
    >
      <thead>
        <tr>
          {showGroups && <th scope="col">Group</th>}
          <th scope="col">Permission and role</th>
          <th scope="col">Scope</th>
          <th scope="col">Assignment</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((o) => (
          <tr key={JSON.stringify([o.assignmentId, o.action, o.scopeId])}>
            {showGroups && (
              <td data-label="Group">
                <code>{o.groupId}</code>
              </td>
            )}
            <td data-label="Permission and role">
              <strong>{authorizationActionLabel(o.action)}</strong>
              <code>{o.roleId}</code>
              {o.workflowDuties !== undefined && (
                <div>
                  Linked planning duties ·{" "}
                  {o.workflowDuties.join(", ") || "none"}
                </div>
              )}
            </td>
            <td data-label="Scope">
              <code>{o.scopeId}</code>
            </td>
            <td data-label="Assignment">
              <code>{o.assignmentId}</code>
              <details>
                <summary>Revisions</summary>
                <dl>
                  {o.roleRevision !== undefined && (
                    <>
                      <dt>Role</dt>
                      <dd>{o.roleRevision}</dd>
                    </>
                  )}
                  <dt>Scope</dt>
                  <dd>{o.scopeRevision}</dd>
                  <dt>Assignment</dt>
                  <dd>{o.assignmentRevision}</dd>
                  <dt>Action identifier</dt>
                  <dd>
                    <code>{o.action}</code>
                  </dd>
                </dl>
              </details>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  ) : (
    <p>No matching assignments on this page.</p>
  );
}
type RosterProps = {
  app: ApplicationSummary;
  resource: Resource;
  revision: number;
};
type ResourceNavigation = {
  collection: Collection;
  people: string[];
  groups: string[];
  source: { groupId: string; name: string; cursors: string[] } | null;
};
const initialResourceNavigation = (): ResourceNavigation => ({
  collection: "people",
  people: [""],
  groups: [""],
  source: null,
});
function resourceCursors(position: ResourceNavigation) {
  return position.collection === "origins"
    ? position.source?.cursors || [""]
    : position[position.collection];
}
export function ResourceAccessRoster(props: RosterProps) {
  return (
    <CurrentResourceRoster
      key={canonicalJson([
        props.app.workspaceId,
        props.app.applicationId,
        props.revision,
        props.resource,
      ])}
      {...props}
    />
  );
}
function CurrentResourceRoster({ app, resource, revision }: RosterProps) {
  const [readResult, setReadResult] = useState<{
    owner: AbortController;
    page: Review | null;
    error: string;
  } | null>(null);
  const page = readResult?.page ?? null;
  const error = readResult?.error ?? "";
  const [busy, setBusy] = useState(false);
  const [navigation, setNavigation] = useState(initialResourceNavigation);
  const request = useRef<AbortController | null>(null);
  const readFocus = useRef<{
    owner: AbortController;
    target: "results" | { groupId: string };
  } | null>(null);
  const workspace = useRef<HTMLElement>(null);
  const resultsHeading = useRef<HTMLHeadingElement>(null);
  const errorMessage = useRef<HTMLParagraphElement>(null);
  const groupButtons = useRef(new Map<string, HTMLButtonElement>());
  useEffect(() => {
    void load(initialResourceNavigation());
    return () => request.current?.abort();
  }, []);
  useEffect(() => {
    const intent = readFocus.current;
    if (
      intent &&
      readResult?.owner === intent.owner &&
      request.current === intent.owner &&
      !intent.owner.signal.aborted
    ) {
      const target = intent.target;
      const group =
        target !== "results" && page?.collection === "groups"
          ? groupButtons.current.get(target.groupId)
          : null;
      (error
        ? errorMessage.current
        : group || resultsHeading.current || workspace.current
      )?.focus();
      if (readFocus.current === intent) readFocus.current = null;
    }
  }, [readResult]);
  async function load(
    next: ResourceNavigation,
    focus: "results" | { groupId: string } | null = null,
  ) {
    request.current?.abort();
    const current = new AbortController();
    request.current = current;
    const collection = next.collection;
    const groupId = collection === "origins" ? next.source?.groupId : undefined;
    const cursors = resourceCursors(next),
      cursor = cursors.at(-1);
    readFocus.current = focus ? { owner: current, target: focus } : null;
    setNavigation(next);
    setReadResult(null);
    setBusy(true);
    try {
      const data = await readSecurityProgram<Review>(
        app,
        resourceAccess,
        {
          ...resource,
          collection,
          limit: 25,
          expectedMetadataRevision: revision,
          ...(groupId ? { groupId } : {}),
          ...(cursor ? { cursor } : {}),
        },
        current.signal,
      );
      if (current.signal.aborted) return;
      if (
        !validPage(data, app, resource, collection, groupId) ||
        (data.nextCursor && cursors.includes(data.nextCursor))
      )
        throw new Error("Invalid page");
      setReadResult({ owner: current, page: data, error: "" });
    } catch (reason) {
      if (current.signal.aborted) return;
      if (
        reason instanceof ApiError &&
        reason.code === "APPLICATION_RESOURCE_ACCESS_CURSOR_STALE"
      ) {
        setNavigation({
          ...initialResourceNavigation(),
          collection,
          source: next.source ? { ...next.source, cursors: [""] } : null,
        });
        setReadResult({
          owner: current,
          page: null,
          error:
            "These access results changed or expired. Retry to read the first current page.",
        });
      } else
        setReadResult({
          owner: current,
          page: null,
          error:
            "The resource access review is unavailable or has changed. Retry to read current assignments.",
        });
    } finally {
      if (!current.signal.aborted) setBusy(false);
    }
  }
  const collection = navigation.collection;
  const cursors = resourceCursors(navigation);
  const pageLabel =
    collection === "origins" ? "assignment sources" : collection;
  function changePage(nextCursors: string[]) {
    void load(
      collection === "origins"
        ? {
            ...navigation,
            source: navigation.source
              ? { ...navigation.source, cursors: nextCursors }
              : null,
          }
        : { ...navigation, [collection]: nextCursors },
      "results",
    );
  }
  return (
    <section
      className="resource-access-workspace"
      aria-label="Resource access roster"
      ref={workspace}
      tabIndex={-1}
    >
      <div className="resource-access-toolbar">
        <nav
          className="access-investigation-nav"
          aria-label="Resource access results"
        >
          <button
            type="button"
            aria-current={collection === "people" ? "page" : undefined}
            onClick={() => {
              void load({ ...navigation, collection: "people" });
            }}
          >
            People
          </button>
          <button
            type="button"
            aria-current={collection !== "people" ? "page" : undefined}
            onClick={() => {
              void load({ ...navigation, collection: "groups" });
            }}
          >
            Granting groups
          </button>
        </nav>
        <button
          type="button"
          disabled={busy}
          onClick={() => void load(navigation)}
        >
          {error ? "Retry access results" : "Refresh access results"}
        </button>
      </div>
      {collection === "origins" && navigation.source && (
        <button
          type="button"
          onClick={() => {
            void load(
              { ...navigation, collection: "groups" },
              { groupId: navigation.source!.groupId },
            );
          }}
        >
          Back to granting groups
        </button>
      )}
      {busy && <p role="status">Reading current assignments…</p>}
      {error && (
        <p role="alert" ref={errorMessage} tabIndex={-1}>
          {error}
        </p>
      )}
      {page && (
        <>
          <p className="resource-access-asof">
            As of{" "}
            <time dateTime={page.asOf}>
              {new Date(page.asOf).toLocaleString()}
            </time>
          </p>
          {page.coverage === "unavailable" ? (
            <p role="status">
              The resource or its assignments could not be verified within your
              review scope.
            </p>
          ) : (
            <>
              {page.coverage === "partial" && (
                <p role="status">
                  Directory evidence is incomplete. The results show the people
                  and groups that could be verified.
                </p>
              )}
              {page.action === "facts.write" && (
                <p>{businessLabels[page.businessState]}</p>
              )}
              {page.collection === "people" && (
                <>
                  <h4 ref={resultsHeading} tabIndex={-1}>
                    People with access
                  </h4>
                  {page.people.length ? (
                    <table
                      role="table"
                      className="resource-access-table"
                      aria-label="People with resource access"
                    >
                      <thead>
                        <tr>
                          <th scope="col">Person</th>
                          <th scope="col">Resource grant groups</th>
                          <th scope="col">Application entry groups</th>
                          {page.action === "facts.write" && (
                            <th scope="col">Planning state</th>
                          )}
                        </tr>
                      </thead>
                      <tbody>
                        {page.people.map((p) => (
                          <tr key={p.subjectId}>
                            <th scope="row">
                              <details className="resource-person-identity">
                                <summary>
                                  <strong>
                                    {p.displayName || p.username || p.subjectId}
                                  </strong>
                                </summary>
                                <code>{p.subjectId}</code>
                              </details>
                              {p.username && (
                                <span className="resource-access-secondary">
                                  {p.username}
                                </span>
                              )}
                            </th>
                            <td data-label="Resource grant groups">
                              {p.grantingGroupIds.map((id) => (
                                <code key={id}>{id}</code>
                              ))}
                            </td>
                            <td data-label="Application entry groups">
                              {p.entryGroupIds.map((id) => (
                                <code key={id}>{id}</code>
                              ))}
                            </td>
                            {page.action === "facts.write" && (
                              <td data-label="Planning state">
                                {
                                  personalLabels[
                                    p.businessState ||
                                      (page.businessState === "per_assignment"
                                        ? "unknown"
                                        : page.businessState)
                                  ]
                                }
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : (
                    <p>No matching people on this page.</p>
                  )}
                </>
              )}
              {page.collection === "groups" && (
                <>
                  <h4 ref={resultsHeading} tabIndex={-1}>
                    Groups with a resource grant
                  </h4>
                  {page.groups.length === 0 && (
                    <p>No matching groups on this page.</p>
                  )}
                  <ul className="resource-access-groups">
                    {page.groups.map((g) => (
                      <li key={g.groupId}>
                        <div className="resource-group-heading">
                          <div>
                            <strong>{g.groupName || g.groupId}</strong>
                            <code>{g.groupId}</code>
                          </div>
                          <span>
                            {g.hasActiveMembers
                              ? "Has active members"
                              : "No active members recorded"}
                          </span>
                        </div>
                        {g.businessState && (
                          <p>
                            Using this group’s grants ·{" "}
                            {personalLabels[g.businessState]}
                          </p>
                        )}
                        <details>
                          <summary>
                            {g.originsComplete
                              ? "Matching assignments"
                              : "Matching assignments · partial list"}
                          </summary>
                          <ResourceAssignmentSources rows={g.origins} />
                        </details>
                        {!g.originsComplete && (
                          <button
                            type="button"
                            ref={(el) => {
                              if (el) groupButtons.current.set(g.groupId, el);
                              else groupButtons.current.delete(g.groupId);
                            }}
                            onClick={() => {
                              void load(
                                {
                                  ...navigation,
                                  collection: "origins",
                                  source: {
                                    groupId: g.groupId,
                                    name: g.groupName || g.groupId,
                                    cursors: [""],
                                  },
                                },
                                "results",
                              );
                            }}
                          >
                            All assignment sources for{" "}
                            {g.groupName || g.groupId}
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {page.collection === "origins" && (
                <>
                  <h4 ref={resultsHeading} tabIndex={-1}>
                    Assignment sources ·{" "}
                    {navigation.source?.name || page.groupId}
                  </h4>
                  <ResourceAssignmentSources rows={page.origins} />
                </>
              )}
            </>
          )}
        </>
      )}
      {(page?.nextCursor || cursors.length > 1) && (
        <nav
          className="inline-actions resource-access-pages"
          aria-label={`Resource ${pageLabel} pages`}
        >
          <span>Page {cursors.length}</span>
          <button
            type="button"
            disabled={busy || cursors.length < 2}
            onClick={() => changePage(cursors.slice(0, -1))}
          >
            Previous {pageLabel}
          </button>
          <button
            type="button"
            disabled={busy || !page?.nextCursor}
            onClick={() => {
              if (page?.nextCursor) changePage([...cursors, page.nextCursor]);
            }}
          >
            Next {pageLabel}
          </button>
        </nav>
      )}
    </section>
  );
}

type ViewPage = {
  grids: { gridId: string; name: string }[];
  nextAfterGridId: string | null;
  collectionToken: string;
};
type ViewPosition = { cursors: string[]; token?: string };
export function SavedViewAccessReview(props: {
  app: ApplicationSummary;
  revision: number;
}) {
  return (
    <CurrentSavedViewAccess
      key={canonicalJson([
        props.app.workspaceId,
        props.app.applicationId,
        props.revision,
      ])}
      {...props}
    />
  );
}
function CurrentSavedViewAccess({
  app,
  revision,
}: {
  app: ApplicationSummary;
  revision: number;
}) {
  const [page, setPage] = useState<ViewPage | null>(null);
  const [selected, setSelected] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [position, setPosition] = useState<ViewPosition>({ cursors: [""] });
  const request = useRef<AbortController | null>(null);
  const moveFocus = useRef(false);
  const viewChoices = useRef<HTMLSelectElement>(null);
  const viewRegion = useRef<HTMLElement>(null);
  const listError = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    void list();
    return () => request.current?.abort();
  }, []);
  useEffect(() => {
    if (moveFocus.current && (page || error)) {
      (error
        ? listError.current
        : viewChoices.current || viewRegion.current
      )?.focus();
      moveFocus.current = false;
    }
  }, [page, error]);
  async function list(next: ViewPosition = { cursors: [""] }, focus = false) {
    request.current?.abort();
    const current = new AbortController();
    request.current = current;
    moveFocus.current = focus;
    setPosition(next);
    setSelected("");
    setError("");
    setPage(null);
    setBusy(true);
    try {
      const result = await readProgram<ViewPage>(
        app,
        "grid.definition.list",
        {
          limit: 25,
          ...(next.cursors.at(-1) ? { afterGridId: next.cursors.at(-1) } : {}),
          ...(next.token ? { expectedCollectionToken: next.token } : {}),
        },
        current.signal,
      );
      if (current.signal.aborted) return;
      if (
        !Array.isArray(result.grids) ||
        result.grids.length > 25 ||
        !result.grids.every((g) => g && label(g.gridId) && label(g.name)) ||
        !label(result.collectionToken) ||
        (next.token && next.token !== result.collectionToken) ||
        !nullableLabel(result.nextAfterGridId) ||
        (result.nextAfterGridId &&
          next.cursors.includes(result.nextAfterGridId))
      )
        throw new Error("Invalid page");
      setPage(result);
      setPosition({ ...next, token: result.collectionToken });
    } catch (reason) {
      if (!current.signal.aborted) {
        if (
          reason instanceof ApiError &&
          reason.code === "SAVED_GRID_LIST_STALE"
        )
          setPosition({ cursors: [""] });
        setError(
          "The visible saved views could not be loaded. Retry to read the current list.",
        );
      }
    } finally {
      if (!current.signal.aborted) setBusy(false);
    }
  }
  return (
    <section
      className="saved-view-access-review"
      aria-label="Saved view access review"
      ref={viewRegion}
      tabIndex={-1}
    >
      <h3 className="sr-only">Saved view access</h3>
      <p>
        Select a saved view to see the people and groups that can read its
        definition.
      </p>
      {busy && <p role="status">Loading visible saved views…</p>}
      {error && (
        <p role="alert" ref={listError} tabIndex={-1}>
          {error}
        </p>
      )}
      <div className="resource-choice-controls">
        {page && (
          <>
            {page.grids.length ? (
              <label>
                Saved view{" "}
                <select
                  aria-label="Saved view"
                  ref={viewChoices}
                  value={selected}
                  onChange={(e) => setSelected(e.target.value)}
                >
                  <option value="">Select a saved view</option>
                  {page.grids.map((g) => (
                    <option key={g.gridId} value={g.gridId}>
                      {g.name} · {g.gridId}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <p>No visible saved views on this page.</p>
            )}
          </>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => void list(error ? position : { cursors: [""] }, true)}
        >
          {error ? "Retry saved views" : "Refresh saved views"}
        </button>
      </div>
      {(page?.nextAfterGridId || position.cursors.length > 1) && (
        <nav
          className="inline-actions resource-access-pages"
          aria-label="Saved view pages"
        >
          <span>Page {position.cursors.length}</span>
          <button
            type="button"
            disabled={busy || position.cursors.length < 2}
            onClick={() =>
              void list(
                { ...position, cursors: position.cursors.slice(0, -1) },
                true,
              )
            }
          >
            Previous saved views
          </button>
          <button
            type="button"
            disabled={busy || !page?.nextAfterGridId}
            onClick={() => {
              if (page?.nextAfterGridId)
                void list(
                  {
                    token: page.collectionToken,
                    cursors: [...position.cursors, page.nextAfterGridId],
                  },
                  true,
                );
            }}
          >
            Next saved views
          </button>
        </nav>
      )}
      {selected && (
        <p className="resource-access-context">
          <strong>
            {page?.grids.find((g) => g.gridId === selected)?.name}
          </strong>
          <code>{selected}</code>
        </p>
      )}
      {selected && (
        <ResourceAccessRoster
          key={selected}
          app={app}
          revision={revision}
          resource={{ action: "views.read", savedViewId: selected }}
        />
      )}
    </section>
  );
}
