import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  CoordinateAccessExplanation,
  explainAccess,
} from "./CoordinateAccessExplanation";
import { SavedViewAccessReview, resourceAccess } from "./ResourceAccessRoster";
import { ApiError, readSecurityProgram } from "./api";
import { outcomeAuthorityKey } from "./ReceiptInspector";
import type { ApplicationCatalog, ApplicationSummary } from "./types";
import { securitySectionReads } from "./workspace-navigation";
import { authorizationActionLabel } from "./authorization-display";
import {
  scopeLabel,
  validWorkflowDuties,
  type ResourceScope,
} from "./authorization-config";
import { useViewMemory } from "./view-memory";
import {
  canOpenLegacyGrant,
  type PrincipalKind,
} from "./security-access-functions";

type GrantNavigation = (
  kind: PrincipalKind,
  principalId: string,
  personId: string,
) => void;

const EFFECTIVE_ACCESS_LIST = securitySectionReads["effective-access"];
const PAGE_SIZE = 25;

type Tags = Record<string, string[]>;
type Privilege = {
  action: string;
  scopeId: string;
  scopeName?: string | null;
  scopeKind: ResourceScope["scopeKind"];
  selector: Record<string, unknown>;
  workflowDuties?: string[];
};
type Origin = {
  kind:
    | "application_direct"
    | "application_group"
    | "workspace_direct"
    | "workspace_group";
  groupId: string | null;
  groupName: string | null;
  assignmentId?: string | null;
  role: string;
  roleName?: string | null;
  readTags: Tags;
  writeTags: Tags;
  rulePermissions: Record<string, boolean> | null;
  privileges: Privilege[];
};
type Person = {
  subjectId: string;
  displayName: string | null;
  username: string | null;
  directoryStatus: "Active" | "Inactive" | "Unresolved";
  applicationRole: string | null;
  admitted: boolean | null;
  workspaceAdministrator: boolean | null;
  originsComplete: boolean;
  origins: Origin[];
};
type Report = {
  workspaceId: string;
  applicationId: string;
  authorizationMode: "legacy" | "group_assignments";
  coverage: "complete_in_application" | "partial";
  coverageReasons: string[];
  asOf: string;
  people: Person[];
  nextCursor: string | null;
};
type Lookup = { query?: string; cursor?: string; subjectId?: string };

const originNames: Record<Origin["kind"], string> = {
  application_direct: "Direct application grant",
  application_group: "Application group assignment",
  workspace_direct: "Direct workspace grant",
  workspace_group: "Workspace group assignment",
};

function roleName(origin: Origin) {
  return origin.roleName || origin.role;
}

function showTags(tags: Tags) {
  return Object.entries(tags)
    .map(([axis, values]) => `${axis}: ${values.join(", ")}`)
    .join(" · ");
}

function yesNo(value: boolean | null) {
  return value === null ? "Unconfirmed" : value ? "Yes" : "No";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function isTagMap(value: unknown): value is Tags {
  return (
    isRecord(value) &&
    Object.values(value).every(
      (tags) =>
        Array.isArray(tags) && tags.every((tag) => typeof tag === "string"),
    )
  );
}

function validPrivilege(privilege: Privilege) {
  if (
    !privilege ||
    typeof privilege.action !== "string" ||
    typeof privilege.scopeId !== "string" ||
    !isRecord(privilege.selector) ||
    (privilege.workflowDuties !== undefined &&
      (privilege.action !== "facts.write" ||
        !validWorkflowDuties(privilege.workflowDuties))) ||
    (privilege.scopeName != null && typeof privilege.scopeName !== "string")
  )
    return false;
  switch (privilege.scopeKind) {
    case "entire_application":
      return Object.keys(privilege.selector).length === 0;
    case "dimension_tags":
      return isTagMap(privilege.selector);
    case "exact_object":
      return (
        typeof privilege.selector.objectType === "string" &&
        typeof privilege.selector.objectId === "string"
      );
    default:
      return false;
  }
}

function validOrigin(origin: Origin, mode: Report["authorizationMode"]) {
  if (
    !origin ||
    !Object.hasOwn(originNames, origin.kind) ||
    typeof origin.role !== "string" ||
    (origin.roleName != null && typeof origin.roleName !== "string") ||
    (origin.groupId !== null && typeof origin.groupId !== "string") ||
    (origin.groupName !== null && typeof origin.groupName !== "string") ||
    (origin.assignmentId != null && typeof origin.assignmentId !== "string") ||
    !Array.isArray(origin.privileges) ||
    !origin.privileges.every(validPrivilege)
  )
    return false;
  if (mode === "group_assignments") return true;
  return (
    isTagMap(origin.readTags) &&
    isTagMap(origin.writeTags) &&
    (origin.rulePermissions === null ||
      (isRecord(origin.rulePermissions) &&
        Object.values(origin.rulePermissions).every(
          (enabled) => typeof enabled === "boolean",
        )))
  );
}

function validPerson(person: Person, mode: Report["authorizationMode"]) {
  return (
    person &&
    typeof person.subjectId === "string" &&
    person.subjectId.length > 0 &&
    (person.username === null || typeof person.username === "string") &&
    (person.displayName === null || typeof person.displayName === "string") &&
    ["Active", "Inactive", "Unresolved"].includes(person.directoryStatus) &&
    (person.admitted === null || typeof person.admitted === "boolean") &&
    (person.workspaceAdministrator === null ||
      typeof person.workspaceAdministrator === "boolean") &&
    (person.applicationRole === null ||
      typeof person.applicationRole === "string") &&
    typeof person.originsComplete === "boolean" &&
    Array.isArray(person.origins) &&
    person.origins.every((origin) => validOrigin(origin, mode))
  );
}

function resourcePermissions(privileges: Privilege[]) {
  const groups = new Map<
    string,
    { scope: Privilege; permissions: Privilege[] }
  >();
  for (const privilege of privileges) {
    // Group presentation only, within one origin. Never merge differing scope
    // descriptions or drop action-specific workflow duties.
    const key = JSON.stringify([
      privilege.scopeId,
      privilege.scopeName,
      privilege.scopeKind,
      privilege.selector,
    ]);
    const group = groups.get(key);
    if (group) group.permissions.push(privilege);
    else groups.set(key, { scope: privilege, permissions: [privilege] });
  }
  return [...groups.values()];
}

function SourceList({
  functions,
  person,
  mode,
  onOpenAssignment,
  onOpenGrant,
}: {
  person: Person;
  mode: Report["authorizationMode"];
  onOpenAssignment?: (assignmentId: string, personId: string) => void;
  onOpenGrant?: GrantNavigation;
  functions: Record<string, unknown>;
}) {
  return (
    <>
      <h3>Assignment sources</h3>
      {!person.originsComplete && (
        <p role="status">
          The report includes only part of this person's assignment sources.
        </p>
      )}
      {person.origins.map((origin, index) => (
        <section className="program-inspector access-origin" key={index}>
          <div className="access-origin-identity">
            <h4>
              {originNames[origin.kind]}
              {origin.groupId
                ? ` · ${origin.groupName || "Unnamed group"}`
                : ""}
            </h4>
            {origin.groupId && (
              <p>
                Group ID <code>{origin.groupId}</code>
              </p>
            )}
            <div className="inline-actions">
              <p>
                Assigned role <strong>{roleName(origin)}</strong>
              </p>
              {mode === "group_assignments" &&
                origin.kind === "application_group" &&
                origin.assignmentId &&
                onOpenAssignment && (
                  <button
                    type="button"
                    onClick={() =>
                      onOpenAssignment(origin.assignmentId!, person.subjectId)
                    }
                  >
                    Open assignment
                  </button>
                )}
              {mode === "legacy" &&
                onOpenGrant &&
                (origin.kind === "application_direct" ||
                  (origin.kind === "application_group" && origin.groupId)) &&
                canOpenLegacyGrant(
                  functions,
                  origin.kind === "application_direct" ? "user" : "group",
                ) && (
                  <button
                    type="button"
                    onClick={() =>
                      onOpenGrant(
                        origin.kind === "application_direct" ? "user" : "group",
                        origin.kind === "application_direct"
                          ? person.subjectId
                          : origin.groupId!,
                        person.subjectId,
                      )
                    }
                  >
                    Open{" "}
                    {origin.kind === "application_direct" ? "user" : "group"}{" "}
                    access
                  </button>
                )}
            </div>
          </div>
          {mode === "legacy" && (
            <dl className="access-origin-legacy">
              <dt>Read tag assignments</dt>
              <dd>{showTags(origin.readTags) || "None recorded"}</dd>
              <dt>Write tag assignments</dt>
              <dd>{showTags(origin.writeTags) || "None recorded"}</dd>
              <dt>Rule permissions on this grant</dt>
              <dd>
                {Object.entries(origin.rulePermissions || {})
                  .filter(([, enabled]) => enabled)
                  .map(([action]) => action)
                  .join(", ") || "None recorded"}
              </dd>
            </dl>
          )}
          {origin.privileges.length > 0 && (
            <dl className="access-origin-privileges">
              {resourcePermissions(origin.privileges).map(
                ({ scope, permissions }, i) => (
                  <div key={i}>
                    <dt>
                      {scope.scopeName && <strong>{scope.scopeName} · </strong>}
                      {scopeLabel(scope)} <small>({scope.scopeId})</small>
                    </dt>
                    <dd>
                      <ul>
                        {permissions.map((privilege, j) => (
                          <li key={j}>
                            {authorizationActionLabel(privilege.action)}
                            {privilege.workflowDuties !== undefined && (
                              <div>
                                Linked planning duties ·{" "}
                                {privilege.workflowDuties.join(", ") || "none"}
                              </div>
                            )}
                          </li>
                        ))}
                      </ul>
                    </dd>
                  </div>
                ),
              )}
            </dl>
          )}
        </section>
      ))}
    </>
  );
}

export function EffectiveApplicationAccess({
  app,
  catalog,
  headingActions,
  targetSubjectId,
  onNavigatePerson,
  onOpenAssignment,
  onOpenGrant,
}: {
  app: ApplicationSummary;
  catalog: ApplicationCatalog;
  headingActions?: ReactNode;
  targetSubjectId?: string;
  onNavigatePerson?: (subjectId?: string) => void;
  onOpenAssignment?: (assignmentId: string, subjectId: string) => void;
  onOpenGrant?: GrantNavigation;
}) {
  if (!catalog.functions[EFFECTIVE_ACCESS_LIST]) return null;
  return (
    <ApplicationReport
      key={JSON.stringify([
        outcomeAuthorityKey(app, catalog),
        catalog.revisions.policy,
        catalog.revisions.metadata,
      ])}
      app={app}
      catalog={catalog}
      headingActions={headingActions}
      targetSubjectId={targetSubjectId}
      onNavigatePerson={onNavigatePerson}
      onOpenAssignment={onOpenAssignment}
      onOpenGrant={onOpenGrant}
    />
  );
}

function ApplicationReport({
  app,
  catalog,
  headingActions,
  targetSubjectId,
  onNavigatePerson,
  onOpenAssignment,
  onOpenGrant,
}: {
  app: ApplicationSummary;
  catalog: ApplicationCatalog;
  headingActions?: ReactNode;
  targetSubjectId?: string;
  onNavigatePerson?: (subjectId?: string) => void;
  onOpenAssignment?: (assignmentId: string, subjectId: string) => void;
  onOpenGrant?: GrantNavigation;
}) {
  const Heading = headingActions ? "h1" : "h2";
  type Investigation = "people" | "data" | "views";
  const [investigation, setInvestigation] = useState<Investigation>("people");
  const [visited, setVisited] = useState<Investigation[]>(["people"]);
  const canInspectData =
    catalog.applicationAccess.authorizationModel === "group_assignments" &&
    Boolean(
      catalog.functions[explainAccess] || catalog.functions[resourceAccess],
    ) &&
    Boolean(
      catalog.functions["metadata.dimension.list"] &&
        catalog.functions["metadata.member.list"],
    );
  const canInspectViews =
    catalog.applicationAccess.authorizationModel === "group_assignments" &&
    Boolean(
      catalog.functions[resourceAccess] &&
        catalog.functions["grid.definition.list"],
    );
  function openInvestigation(next: Investigation) {
    setInvestigation(next);
    setVisited((current) =>
      current.includes(next) ? current : [...current, next],
    );
  }
  const [search, setSearch] = useViewMemory<{
    query: string;
    lastQuery: string;
    cursors: readonly string[];
    sourceSubject: string;
    sourceCursors: readonly string[];
  }>(
    JSON.stringify([
      outcomeAuthorityKey(app, catalog),
      catalog.revisions.policy,
      catalog.revisions.metadata,
    ]),
    "effective-access-search",
    {
      query: "",
      lastQuery: "",
      cursors: [""],
      sourceSubject: "",
      sourceCursors: [""],
    },
  );
  const query = search.query;
  const setQuery = (query: string) =>
    setSearch((current) => ({ ...current, query }));
  const listing: Lookup = {
    ...(search.lastQuery ? { query: search.lastQuery } : {}),
    ...(search.cursors.at(-1) ? { cursor: search.cursors.at(-1) } : {}),
  };
  const [selectedSubject, setSelectedSubject] = useState(targetSubjectId || "");
  const detail = Boolean(selectedSubject);
  const cursors = detail ? search.sourceCursors : search.cursors;
  const [loadedReport, setLoadedReport] = useState<{
    data: Report;
    request: AbortController;
    moveFocus: boolean;
  } | null>(null);
  const report = loadedReport?.data || null;
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  const resultHeading = useRef<HTMLHeadingElement>(null);
  const returnToSubject = useRef("");
  const personButtons = useRef(new Map<string, HTMLButtonElement>());

  useEffect(() => {
    void read(
      targetSubjectId
        ? {
            subjectId: targetSubjectId,
            ...(search.sourceSubject === targetSubjectId &&
            search.sourceCursors.at(-1)
              ? { cursor: search.sourceCursors.at(-1) }
              : {}),
          }
        : listing,
      Boolean(targetSubjectId || returnToSubject.current),
    );
    return () => active.current?.abort();
  }, [targetSubjectId]);
  useEffect(() => {
    if (
      investigation !== "people" ||
      !loadedReport?.moveFocus ||
      active.current !== loadedReport.request
    )
      return;
    if (
      !detail &&
      returnToSubject.current &&
      personButtons.current.has(returnToSubject.current)
    )
      personButtons.current.get(returnToSubject.current)?.focus();
    else resultHeading.current?.focus();
    if (!detail) returnToSubject.current = "";
  }, [loadedReport]);

  async function read(lookup: Lookup, moveFocus = true) {
    active.current?.abort();
    const current = new AbortController();
    active.current = current;
    setLoadedReport(null);
    setBusy(true);
    setError("");
    setSelectedSubject(lookup.subjectId || "");
    if (!lookup.subjectId) {
      setSearch((current) => ({
        ...current,
        lastQuery: lookup.query || "",
        cursors: lookup.cursor ? current.cursors : [""],
      }));
    } else {
      setSearch((current) => ({
        ...current,
        sourceSubject: lookup.subjectId!,
        sourceCursors:
          lookup.cursor && current.sourceSubject === lookup.subjectId
            ? current.sourceCursors
            : [""],
      }));
    }
    try {
      const page = await readSecurityProgram<Report>(
        app,
        EFFECTIVE_ACCESS_LIST,
        { ...lookup, limit: PAGE_SIZE },
        current.signal,
      );
      if (current.signal.aborted) return;
      if (
        !page ||
        page.applicationId !== app.applicationId ||
        page.workspaceId !== app.workspaceId ||
        !["legacy", "group_assignments"].includes(page.authorizationMode) ||
        !["partial", "complete_in_application"].includes(page.coverage) ||
        !Number.isFinite(Date.parse(page.asOf)) ||
        !Array.isArray(page.coverageReasons) ||
        !page.coverageReasons.every((reason) => typeof reason === "string") ||
        !Array.isArray(page.people) ||
        page.people.length > PAGE_SIZE ||
        !page.people.every((person) =>
          validPerson(person, page.authorizationMode),
        ) ||
        new Set(page.people.map((person) => person.subjectId)).size !==
          page.people.length ||
        (page.nextCursor !== null &&
          (typeof page.nextCursor !== "string" ||
            !page.nextCursor ||
            page.nextCursor === lookup.cursor)) ||
        (lookup.subjectId &&
          (page.people.length > 1 ||
            page.people.some(
              (person) => person.subjectId !== lookup.subjectId,
            )))
      ) {
        throw new Error("Invalid access report");
      }
      setLoadedReport({ data: page, request: current, moveFocus });
    } catch (reason) {
      if (current.signal.aborted) return;
      if (reason instanceof ApiError && reason.kind === "authentication") {
        setError("Sign in again to review access.");
      } else if (
        reason instanceof ApiError &&
        [
          "EFFECTIVE_ACCESS_CURSOR_STALE",
          "SECURITY_READ_AUTHORIZATION_STALE",
        ].includes(reason.code)
      ) {
        setSearch((current) => ({
          ...current,
          cursors: [""],
          sourceCursors: [""],
        }));
        setError(
          "Access changed during this review. Start a new search for current assignments.",
        );
      } else {
        setError(
          "The access report is unavailable. Start a new search to check current access.",
        );
      }
    } finally {
      if (!current.signal.aborted) setBusy(false);
    }
  }

  const selected = detail ? report?.people[0] : null;
  return (
    <section
      className="panel capability-activity security-workspace effective-access-workspace"
      aria-labelledby="effective-access-heading"
    >
      <div className="section-heading-row">
        <Heading id="effective-access-heading">
          Effective application access
        </Heading>
        {detail && investigation === "people" && (
          <button
            type="button"
            onClick={() => {
              returnToSubject.current = selectedSubject;
              if (onNavigatePerson) onNavigatePerson();
              else void read(listing);
            }}
          >
            Return to people
          </button>
        )}
        {headingActions}
      </div>
      {(canInspectData || canInspectViews) && (
        <nav
          className="access-investigation-nav"
          aria-label="Access investigation"
        >
          {(
            [
              ["people", "People"],
              ...(canInspectData ? [["data", "Data access"]] : []),
              ...(canInspectViews ? [["views", "Saved view access"]] : []),
            ] as [Investigation, string][]
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-current={investigation === value ? "page" : undefined}
              onClick={() => openInvestigation(value)}
            >
              {label}
            </button>
          ))}
        </nav>
      )}
      <div hidden={investigation !== "people"}>
        {!detail && (
          <p>
            Find a person to inspect their combined access and the assignments
            it comes from.
          </p>
        )}
        <form
          className="security-catalog-search"
          hidden={detail}
          onSubmit={(event) => {
            event.preventDefault();
            const term = query.trim();
            returnToSubject.current = "";
            void read(term ? { query: term } : {});
          }}
        >
          <label className="form-field">
            Name or username
            <input
              type="search"
              value={query}
              maxLength={128}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <button type="submit">
            {query.trim()
              ? "Find person"
              : error
                ? "Retry people"
                : "Refresh people"}
          </button>
        </form>
        {busy && <p role="status">Reading current access…</p>}
        {error && <p role="alert">{error}</p>}
        {report && (
          <>
            <h3 ref={resultHeading} tabIndex={-1}>
              {detail
                ? selected?.displayName ||
                  selected?.username ||
                  "Person’s access"
                : "Application roster"}
            </h3>
            <p className="access-report-coverage">
              {report.coverage === "partial"
                ? "Partial coverage in this application."
                : "Complete within this application."}{" "}
              As of{" "}
              <time dateTime={report.asOf}>
                {new Date(report.asOf).toLocaleString()}
              </time>
              .
            </p>
            {report.coverageReasons.length > 0 && (
              <ul aria-label="Coverage details">
                {report.coverageReasons.map((reason) => (
                  <li key={reason}>{reason.replaceAll("_", " ")}</li>
                ))}
              </ul>
            )}
            {!report.people.length && (
              <p>
                {report.coverage === "partial"
                  ? "No matching person was returned in the available information."
                  : "No matching access was found in this application."}
              </p>
            )}
            {selected && (
              <div className="effective-person-layout">
                <section
                  className="effective-person-facts"
                  aria-label="Person access summary"
                >
                  <dl>
                    <div>
                      <dt>Username</dt>
                      <dd>{selected.username || "Unavailable"}</dd>
                    </div>
                    {!selected.username && (
                      <div>
                        <dt>Directory identifier</dt>
                        <dd>
                          <code>{selected.subjectId}</code>
                        </dd>
                      </div>
                    )}
                    <div>
                      <dt>Can open application</dt>
                      <dd>{yesNo(selected.admitted)}</dd>
                    </div>
                    <div>
                      <dt>Directory status</dt>
                      <dd>{selected.directoryStatus}</dd>
                    </div>
                    {report.authorizationMode === "legacy" && (
                      <div>
                        <dt>Workspace administrator</dt>
                        <dd>
                          {selected.workspaceAdministrator === null
                            ? "Directory identity unresolved"
                            : yesNo(selected.workspaceAdministrator)}
                        </dd>
                      </div>
                    )}
                    {report.authorizationMode === "legacy" && (
                      <div>
                        <dt>Effective application role</dt>
                        <dd>{selected.applicationRole || "None confirmed"}</dd>
                      </div>
                    )}
                  </dl>
                </section>
                <div className="effective-person-sources">
                  <SourceList
                    functions={catalog.functions}
                    person={selected}
                    mode={report.authorizationMode}
                    onOpenGrant={
                      catalog.applicationAccess.authorizationModel !==
                      "group_assignments"
                        ? onOpenGrant
                        : undefined
                    }
                    onOpenAssignment={
                      catalog.functions[
                        "security.application.authorization.read"
                      ]
                        ? onOpenAssignment
                        : undefined
                    }
                  />
                </div>
              </div>
            )}
            {!detail && report.people.length > 0 && (
              <div
                className="react-grid-scroll"
                role="region"
                aria-label="Application access roster"
                tabIndex={0}
              >
                <table className="react-cube-grid security-grant-grid">
                  <thead>
                    <tr>
                      <th scope="col">Person</th>
                      <th scope="col">Username</th>
                      <th scope="col">Directory status</th>
                      <th scope="col">Can open application</th>
                      <th scope="col">Assigned roles</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.people.map((person) => (
                      <tr key={person.subjectId}>
                        <th scope="row">
                          <button
                            type="button"
                            ref={(element) => {
                              if (element)
                                personButtons.current.set(
                                  person.subjectId,
                                  element,
                                );
                              else
                                personButtons.current.delete(person.subjectId);
                            }}
                            onClick={() =>
                              onNavigatePerson
                                ? onNavigatePerson(person.subjectId)
                                : void read({ subjectId: person.subjectId })
                            }
                          >
                            {person.displayName ||
                              person.username ||
                              `Unresolved identity · ${person.subjectId}`}
                          </button>
                        </th>
                        <td>{person.username || "Unavailable"}</td>
                        <td>{person.directoryStatus}</td>
                        <td>{yesNo(person.admitted)}</td>
                        <td>
                          {Array.from(
                            new Set(person.origins.map(roleName)),
                          ).join(", ") || "None confirmed"}
                          {!person.originsComplete && " (partial)"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
        {(report?.nextCursor || cursors.length > 1) && (
          <nav
            className="inline-actions access-report-pages"
            aria-label={detail ? "Assignment source pages" : "People pages"}
          >
            <span>Page {cursors.length}</span>
            <button
              type="button"
              disabled={busy || cursors.length < 2}
              onClick={() => {
                const previous = cursors.slice(0, -1);
                setSearch((current) =>
                  detail
                    ? { ...current, sourceCursors: previous }
                    : { ...current, cursors: previous },
                );
                const lookup = detail
                  ? { subjectId: selectedSubject }
                  : {
                      ...(search.lastQuery ? { query: search.lastQuery } : {}),
                    };
                void read({
                  ...lookup,
                  ...(previous.at(-1) ? { cursor: previous.at(-1) } : {}),
                });
              }}
            >
              {detail ? "Previous assignment sources" : "Previous people"}
            </button>
            <button
              type="button"
              disabled={busy || !report?.nextCursor}
              onClick={() => {
                if (!report?.nextCursor) return;
                const next = [...cursors, report.nextCursor];
                setSearch((current) =>
                  detail
                    ? { ...current, sourceCursors: next }
                    : { ...current, cursors: next },
                );
                void read({
                  ...(detail ? { subjectId: selectedSubject } : listing),
                  cursor: report.nextCursor,
                });
              }}
            >
              {detail ? "Next assignment sources" : "Next people"}
            </button>
          </nav>
        )}
      </div>
      {canInspectData && visited.includes("data") && (
        <div hidden={investigation !== "data"}>
          <CoordinateAccessExplanation
            app={app}
            revision={catalog.revisions.metadata}
            canReviewResource={Boolean(catalog.functions[resourceAccess])}
            canExplainPerson={Boolean(catalog.functions[explainAccess])}
            people={report?.people || []}
            activePerson={
              detail &&
              report?.people.some((p) => p.subjectId === selectedSubject)
                ? selectedSubject
                : undefined
            }
          />
        </div>
      )}
      {canInspectViews && visited.includes("views") && (
        <div hidden={investigation !== "views"}>
          <SavedViewAccessReview
            app={app}
            revision={catalog.revisions.metadata}
          />
        </div>
      )}
    </section>
  );
}
