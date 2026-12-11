import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  personApplications,
  workspaceAccessRead,
  workspacePeople,
} from "./workspace-access";
import type { EntitledApplication, WorkspacePerson } from "./workspace-access";

type Page = {
  coverage: "complete_in_workspace" | "partial";
  coverageReasons: string[];
  asOf: string;
  nextCursor: string | null;
};
type PeopleSearch = { kind: "people"; query: string; admins: boolean };
type Search = PeopleSearch | { kind: "applications"; person: WorkspacePerson };
type Position = { cursors: (string | null)[]; index: number };
type View = (
  | (PeopleSearch & { people: WorkspacePerson[] })
  | {
      kind: "applications";
      person: WorkspacePerson;
      applications: EntitledApplication[];
    }
) & { page: Page; position: Position };
const firstPage = (): Position => ({ cursors: [null], index: 0 });
const personName = (person: WorkspacePerson) =>
  person.displayName || person.username || person.subjectId;

export function WorkspaceAccessReview({
  workspaceId,
  workspaceName,
  autoOpen = false,
  active = true,
}: {
  workspaceId: string;
  workspaceName?: string;
  autoOpen?: boolean;
  active?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [admins, setAdmins] = useState(false);
  const [view, setView] = useState<View | null>(null);
  const [destination, setDestination] = useState<Search>({
    kind: "people",
    query: "",
    admins: false,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const listing = useRef<{ search: PeopleSearch; position: Position }>({
    search: { kind: "people", query: "", admins: false },
    position: firstPage(),
  });
  const heading = useRef<HTMLHeadingElement>(null);
  const personButtons = useRef(new Map<string, HTMLButtonElement>());
  const returnPerson = useRef("");
  const focusAfterRead = useRef(true);
  const requestedView = useRef<{ search: Search; position: Position }>({
    search: { kind: "people", query: "", admins: false },
    position: firstPage(),
  });
  useEffect(() => () => request.current?.abort(), []);
  useLayoutEffect(() => {
    if (!autoOpen) return;
    if (active) {
      setOpen(true);
      void read(
        requestedView.current.search,
        requestedView.current.position,
        false,
      );
    } else {
      request.current?.abort();
      setBusy(false);
    }
  }, [autoOpen, active]);
  useLayoutEffect(() => {
    if (!active || !focusAfterRead.current || (!view && !error)) return;
    const origin =
      view?.kind === "people"
        ? personButtons.current.get(returnPerson.current)
        : null;
    (origin || heading.current)?.focus();
    if (!origin)
      heading.current?.scrollIntoView?.({ block: "start", inline: "nearest" });
    returnPerson.current = "";
  }, [view, error]);

  async function read(
    search: Search,
    position = firstPage(),
    focusResult = true,
  ) {
    focusAfterRead.current = focusResult;
    search =
      search.kind === "people"
        ? { kind: "people", query: search.query, admins: search.admins }
        : { kind: "applications", person: search.person };
    requestedView.current = { search, position };
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setDestination(search);
    setView(null);
    setError("");
    setBusy(true);
    const cursor = position.cursors[position.index];
    const args = { limit: 25, ...(cursor ? { cursor } : {}) };
    try {
      const repeatedCursor = (page: Page) =>
        page.nextCursor &&
        position.cursors.slice(0, position.index + 1).includes(page.nextCursor);
      if (search.kind === "people") {
        const page = await workspaceAccessRead(
          workspaceId,
          workspacePeople,
          {
            ...args,
            ...(search.query ? { query: search.query } : {}),
            administratorsOnly: search.admins,
          },
          controller.signal,
        );
        if (repeatedCursor(page)) throw new Error("Repeated workspace cursor");
        if (!controller.signal.aborted) {
          listing.current = { search, position };
          setView({ ...search, page, people: page.people, position });
        }
      } else {
        const page = await workspaceAccessRead(
          workspaceId,
          personApplications,
          { ...args, subjectId: search.person.subjectId },
          controller.signal,
        );
        if (repeatedCursor(page)) throw new Error("Repeated workspace cursor");
        if (!controller.signal.aborted)
          setView({
            ...search,
            page,
            applications: page.applications,
            position,
          });
      }
    } catch {
      if (!controller.signal.aborted)
        setError(
          "The workspace access report is unavailable or has changed. Reload to read the current list.",
        );
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  function toggle() {
    request.current?.abort();
    setView(null);
    setError("");
    setBusy(false);
    setOpen(!open);
    returnPerson.current = "";
    if (!open) void read({ kind: "people", query: query.trim(), admins });
  }
  function backToPeople() {
    if (destination.kind === "applications")
      returnPerson.current = destination.person.subjectId;
    setQuery(listing.current.search.query);
    setAdmins(listing.current.search.admins);
    void read(listing.current.search, listing.current.position);
  }
  const viewingPerson = destination.kind === "applications";
  return (
    <section
      aria-labelledby="workspace-review-title"
      className="panel workspace-access-review"
    >
      <div className="workspace-access-heading">
        <div>
          <h2 id="workspace-review-title">Workspace access</h2>
          <p>{workspaceName || workspaceId} · People and application entry</p>
        </div>
        {!autoOpen && (
          <button
            type="button"
            onClick={toggle}
            aria-expanded={open}
            aria-controls="workspace-access-search"
          >
            {open ? "Close access review" : "Review people and administrators"}
          </button>
        )}
      </div>
      {open && (
        <div id="workspace-access-search">
          {!viewingPerson && (
            <form
              className="workspace-access-toolbar"
              onSubmit={(event) => {
                event.preventDefault();
                returnPerson.current = "";
                void read({ kind: "people", query: query.trim(), admins });
              }}
            >
              <label>
                Name or username
                <input
                  type="search"
                  maxLength={128}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </label>
              <label className="review-check">
                <input
                  type="checkbox"
                  checked={admins}
                  onChange={(event) => setAdmins(event.target.checked)}
                />
                Workspace administrators only
              </label>
              <button type="submit">
                {query.trim()
                  ? "Find person in workspace"
                  : "List workspace people"}
              </button>
            </form>
          )}
          <div className="workspace-access-result-heading">
            <h3 ref={heading} tabIndex={-1}>
              {viewingPerson
                ? `Applications for ${personName(destination.person)}`
                : destination.admins
                  ? "Workspace administrators"
                  : "People in this workspace"}
            </h3>
            {viewingPerson && (
              <button type="button" onClick={backToPeople}>
                Back to people
              </button>
            )}
          </div>
          {viewingPerson && (
            <p className="workspace-access-person-id">
              Directory subject <code>{destination.person.subjectId}</code>
            </p>
          )}
          {busy && <p role="status">Reading workspace access…</p>}
          {error && (
            <div role="alert">
              <p>{error}</p>
              <button type="button" onClick={() => void read(destination)}>
                Reload {viewingPerson ? "applications" : "people"}
              </button>
            </div>
          )}
          {view && (
            <>
              <p className="workspace-access-asof">
                Directory access as of{" "}
                <time dateTime={view.page.asOf}>
                  {new Date(view.page.asOf).toLocaleString()}
                </time>
                .
              </p>
              {view.page.coverage === "partial" && (
                <p role="status">
                  Partial workspace coverage.{" "}
                  {view.page.coverageReasons
                    .map((value) =>
                      value === "directory_identity_unresolved"
                        ? "Some directory identities are unresolved."
                        : value.replaceAll("_", " "),
                    )
                    .join(" ")}
                </p>
              )}
              {view.kind === "people" ? (
                <>
                  {!view.people.length ? (
                    <p>No matching access records in this workspace.</p>
                  ) : (
                    <table
                      className="workspace-access-table"
                      aria-label="People in this workspace"
                    >
                      <thead>
                        <tr>
                          <th scope="col">Person</th>
                          <th scope="col">Directory status</th>
                          <th scope="col">Workspace administration</th>
                        </tr>
                      </thead>
                      <tbody>
                        {view.people.map((person) => (
                          <tr key={person.subjectId}>
                            <th scope="row">
                              <button
                                type="button"
                                className="workspace-person-link"
                                aria-label={`View applications for ${personName(person)}`}
                                ref={(element) => {
                                  if (element)
                                    personButtons.current.set(
                                      person.subjectId,
                                      element,
                                    );
                                  else
                                    personButtons.current.delete(
                                      person.subjectId,
                                    );
                                }}
                                onClick={() =>
                                  void read({ kind: "applications", person })
                                }
                              >
                                {personName(person)}{" "}
                                <span aria-hidden="true">→</span>
                              </button>
                              <span className="workspace-access-identity">
                                {person.username && (
                                  <span>{person.username}</span>
                                )}
                                <code>{person.subjectId}</code>
                              </span>
                            </th>
                            <td data-label="Directory status">
                              <span className="workspace-access-status">
                                {person.directoryStatus}
                              </span>
                            </td>
                            <td data-label="Workspace administration">
                              <span>
                                {person.workspaceAdministrator === null
                                  ? "Unresolved"
                                  : person.workspaceAdministrator
                                    ? "Granted"
                                    : "No current access"}
                              </span>
                              {(person.origins.length > 0 ||
                                !person.originsComplete) && (
                                <details className="workspace-grant-sources">
                                  <summary>
                                    {person.origins.length} grant{" "}
                                    {person.origins.length === 1
                                      ? "source"
                                      : "sources"}
                                    {!person.originsComplete && " shown"}
                                  </summary>
                                  <ul>
                                    {person.origins.map((origin, index) => (
                                      <li key={index}>
                                        {origin.kind === "workspace_group"
                                          ? `Workspace group · ${origin.groupName || "Unnamed group"} (${origin.groupId})`
                                          : "Direct workspace assignment"}
                                      </li>
                                    ))}
                                  </ul>
                                  {!person.originsComplete && (
                                    <p>
                                      Additional workspace grant sources exist.
                                    </p>
                                  )}
                                </details>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </>
              ) : (
                <>
                  {!view.applications.length ? (
                    <p>
                      No current application entries were returned in this
                      workspace.
                    </p>
                  ) : (
                    <table
                      className="workspace-access-table workspace-application-table"
                      aria-label={`Applications for ${personName(view.person)}`}
                    >
                      <thead>
                        <tr>
                          <th scope="col">Application</th>
                          <th scope="col">Entry source</th>
                          <th scope="col">Roles</th>
                        </tr>
                      </thead>
                      <tbody>
                        {view.applications.map((application) => (
                          <tr key={application.applicationId}>
                            <th scope="row">
                              {application.applicationName}
                              <span className="workspace-access-identity">
                                <code>{application.applicationId}</code>
                              </span>
                            </th>
                            <td data-label="Entry source">
                              {application.workspaceInherited
                                ? "Inherited through workspace administration"
                                : application.authorizationMode ===
                                    "group_assignments"
                                  ? "Entry through group assignment"
                                  : "Application grant"}
                            </td>
                            <td data-label="Roles">
                              {application.roleNames.join(", ") ||
                                application.applicationRole ||
                                "No named role returned"}
                              {!application.rolesComplete && (
                                <span className="workspace-access-identity">
                                  Additional roles exist
                                </span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </>
              )}
              <nav
                className="workspace-access-pagination"
                aria-label={
                  view.kind === "people"
                    ? "Workspace people pages"
                    : "Person application pages"
                }
              >
                <span>
                  Page {view.position.index + 1} ·{" "}
                  {view.kind === "people"
                    ? `${view.people.length} people`
                    : `${view.applications.length} applications`}{" "}
                  shown
                </span>
                <div>
                  {view.position.index > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        void read(view, {
                          ...view.position,
                          index: view.position.index - 1,
                        })
                      }
                    >
                      Previous{" "}
                      {view.kind === "people" ? "people" : "applications"}
                    </button>
                  )}
                  {view.page.nextCursor && (
                    <button
                      type="button"
                      onClick={() =>
                        void read(view, {
                          cursors: [
                            ...view.position.cursors.slice(
                              0,
                              view.position.index + 1,
                            ),
                            view.page.nextCursor,
                          ],
                          index: view.position.index + 1,
                        })
                      }
                    >
                      Next {view.kind === "people" ? "people" : "applications"}
                    </button>
                  )}
                </div>
              </nav>
            </>
          )}
        </div>
      )}
    </section>
  );
}
