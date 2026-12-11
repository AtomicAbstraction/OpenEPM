import { useEffect, useRef, useState } from "react";
import { readProgram } from "./api";
import { MetadataClassificationEditor } from "./MetadataClassificationEditor";
import type { MetadataDestination } from "./metadata-navigation";
import type { ApplicationCatalog, ApplicationSummary } from "./types";
import "./model-access-workspace.css";

export const classificationRead = "metadata.classification.list";
type Target = {
  dimensionId: string;
  targetId: string;
  name: string;
  readTags: string[];
  writeTags: string[];
};
type Page = {
  workspaceId: string;
  applicationId: string;
  targetKind: "Dimension" | "Member";
  dimensionId: string | null;
  dimensionName: string | null;
  rows: Target[];
  metadataRevision: number;
  securityRevision: number;
  readContext: string;
  hasMore: boolean;
  nextAfterId: string | null;
  nextPageToken: string | null;
};
type Cursor = Pick<Page, "nextAfterId" | "nextPageToken" | "metadataRevision">;
type Props = {
  app?: ApplicationSummary;
  catalog: ApplicationCatalog | null;
  dimensionId?: string;
  memberId?: string;
  onNavigate: (destination: MetadataDestination) => void;
  onRequestTransition: (action: () => void) => void;
};

function validPage(
  value: Page,
  app: ApplicationSummary,
  kind: Page["targetKind"],
  dimension?: string,
) {
  const strings = (items: unknown): items is string[] =>
    Array.isArray(items) && items.every((item) => typeof item === "string");
  return (
    value &&
    value.workspaceId === app.workspaceId &&
    value.applicationId === app.applicationId &&
    value.targetKind === kind &&
    value.dimensionId === (dimension || null) &&
    (dimension
      ? typeof value.dimensionName === "string"
      : value.dimensionName === null) &&
    Number.isSafeInteger(value.metadataRevision) &&
    value.metadataRevision >= 0 &&
    Number.isSafeInteger(value.securityRevision) &&
    value.securityRevision >= 0 &&
    typeof value.readContext === "string" &&
    /^[0-9a-f]{64}$/.test(value.readContext) &&
    Array.isArray(value.rows) &&
    value.rows.length <= 50 &&
    value.rows.every(
      (row) =>
        typeof row?.targetId === "string" &&
        row.targetId.length > 0 &&
        typeof row.name === "string" &&
        typeof row.dimensionId === "string" &&
        (kind === "Dimension"
          ? row.dimensionId === row.targetId
          : row.dimensionId === dimension) &&
        strings(row.readTags) &&
        strings(row.writeTags),
    ) &&
    new Set(value.rows.map((row) => row.targetId)).size === value.rows.length &&
    typeof value.hasMore === "boolean" &&
    (value.hasMore
      ? value.rows.length > 0 &&
        value.nextAfterId === value.rows.at(-1)?.targetId &&
        typeof value.nextPageToken === "string" &&
        value.nextPageToken.length > 0
      : value.nextAfterId === null && value.nextPageToken === null)
  );
}

export function ModelAccessWorkspace(props: Props) {
  const { app, catalog, dimensionId } = props;
  const owner = JSON.stringify([
    app?.workspaceId,
    app?.applicationId,
    catalog?.applicationAccess.issuer,
    catalog?.applicationAccess.subjectId,
    dimensionId,
  ]);
  return <AccessDirectory key={owner} {...props} />;
}

function AccessDirectory({
  app,
  catalog,
  dimensionId,
  memberId,
  onNavigate,
  onRequestTransition,
}: Props) {
  const kind = dimensionId ? "Member" : "Dimension";
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState({ query: "", untaggedOnly: false });
  const [cursors, setCursors] = useState<(Cursor | null)[]>([null]);
  const [index, setIndex] = useState(0);
  const [reload, setReload] = useState(0);
  const [selectedId, setSelectedId] = useState(memberId || "");
  const [showTags, setShowTags] = useState(false);
  const [notice, setNotice] = useState("");
  const [state, setState] = useState<{
    owner: string;
    boundary: string;
    page?: Page;
    error?: string;
    loading?: boolean;
  } | null>(null);
  const enabled = Boolean(app && catalog?.functions[classificationRead]);
  const cursor = cursors[index] || null;
  // Query and principal/function boundaries never borrow an earlier page.
  const boundary = JSON.stringify([
    app?.workspaceId,
    app?.applicationId,
    catalog?.applicationAccess,
    catalog?.revisions.capability,
    catalog?.revisions.schemaEpoch,
    Object.keys(catalog?.functions || {}).sort(),
    kind,
    dimensionId,
    filter,
    cursor,
  ]);
  const owner = JSON.stringify([
    boundary,
    catalog?.accessContext,
    catalog?.metadataReadContext,
    catalog?.revisions.metadata,
    catalog?.revisions.security,
    catalog?.revisions.policy,
  ]);
  const matchesCurrent = (snapshot: typeof state) =>
    Boolean(
      snapshot &&
        (snapshot.owner === owner ||
          (snapshot.boundary === boundary &&
            snapshot.page &&
            snapshot.page.readContext === catalog?.metadataReadContext &&
            snapshot.page.metadataRevision >=
              (catalog?.revisions.metadata ?? 0) &&
            snapshot.page.securityRevision >=
              (catalog?.revisions.security ?? 0))),
    );
  const currentOwner = useRef(owner);
  currentOwner.current = owner;
  const page = matchesCurrent(state) ? state?.page : undefined;
  const error = state?.owner === owner ? state.error : undefined;
  const busy = enabled && (state?.owner !== owner || Boolean(state.loading));
  const selected = page?.rows.find((row) => row.targetId === selectedId);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (!app || !enabled) return;
    const request = new AbortController();
    // A fresh page can precede the periodic catalogue. Preserve its editor
    // only when the server's exact read binding proves that catalogue catch-up.
    // Real authority/query changes still withdraw it while reading anew.
    setState((current) =>
      matchesCurrent(current)
        ? { ...current, owner, boundary, error: undefined, loading: true }
        : { owner, boundary, loading: true },
    );
    const args = {
      targetKind: kind,
      ...(dimensionId ? { dimensionId } : {}),
      limit: 50,
      ...(filter.query ? { query: filter.query } : {}),
      untaggedOnly: filter.untaggedOnly,
      ...(cursor
        ? {
            afterId: cursor.nextAfterId,
            expectedMetadataRevision: cursor.metadataRevision,
            expectedPageToken: cursor.nextPageToken,
          }
        : {}),
    };
    void readProgram<Page>(app, classificationRead, args, request.signal)
      .then((result) => {
        if (request.signal.aborted || currentOwner.current !== owner) return;
        if (
          !validPage(result, app, kind, dimensionId) ||
          result.metadataRevision < (catalog?.revisions.metadata ?? 0) ||
          result.securityRevision < (catalog?.revisions.security ?? 0)
        )
          throw new Error("The model access list could not be read.");
        setState({ owner, boundary, page: result });
      })
      .catch((reason: unknown) => {
        if (!request.signal.aborted && currentOwner.current === owner)
          setState({
            owner,
            boundary,
            error:
              reason instanceof Error
                ? reason.message
                : "Unable to load model access.",
          });
      });
    return () => request.abort();
  }, [owner, enabled, reload]);

  useEffect(() => {
    if (selected) heading.current?.focus();
  }, [selected?.targetId]);
  function restart() {
    setCursors([null]);
    setIndex(0);
    setReload((value) => value + 1);
  }
  async function changed() {
    setNotice("Model access updated.");
    restart();
  }
  const navigate = (destination: MetadataDestination) =>
    onRequestTransition(() => onNavigate(destination));
  const open = (row: Target) =>
    onRequestTransition(() => {
      setSelectedId(row.targetId);
      setShowTags(false);
      setNotice("");
    });

  return (
    <div className="page model-access-page">
      <header className="metadata-page-heading">
        <div>
          <h1>Model access</h1>
          <p>Set read and write tags for dimensions and members.</p>
        </div>
        <div className="metadata-heading-actions">
          {Boolean(catalog?.functions["metadata.dimension.list"]) && (
            <button onClick={() => navigate({ section: "dimensions" })}>
              Browse model
            </button>
          )}
          <button
            disabled={!enabled || busy}
            onClick={() => onRequestTransition(restart)}
          >
            Refresh
          </button>
        </div>
      </header>
      <nav aria-label="Model access location" className="model-access-location">
        {dimensionId ? (
          <>
            <button onClick={() => navigate({ section: "access" })}>
              Dimensions
            </button>
            <span aria-hidden="true">/</span>
            <strong>{page?.dimensionName || dimensionId}</strong>
            <span>Members</span>
          </>
        ) : (
          <strong>Dimensions</strong>
        )}
      </nav>
      {notice && <p role="status">{notice}</p>}
      {!enabled ? (
        <p role="status">
          Model access is not available in the current application.
        </p>
      ) : (
        <>
          <form
            className="model-access-filters"
            onSubmit={(event) => {
              event.preventDefault();
              onRequestTransition(() => {
                setFilter({ ...filter, query: query.trim() });
                restart();
              });
            }}
          >
            <label>
              Find {kind === "Dimension" ? "dimensions" : "members"}
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Name or stable ID"
                maxLength={128}
              />
            </label>
            <button type="submit" disabled={busy}>
              Search
            </button>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={filter.untaggedOnly}
                onChange={(event) => {
                  const value = event.target.checked;
                  onRequestTransition(() => {
                    setFilter({ ...filter, untaggedOnly: value });
                    restart();
                  });
                }}
              />
              Without read tags
            </label>
          </form>
          {busy && (
            <p role="status">
              Loading {kind === "Dimension" ? "dimensions" : "members"}…
            </p>
          )}
          {error && (
            <div role="alert">
              <p>{error}</p>
              <button onClick={() => onRequestTransition(restart)}>
                Reload model access
              </button>
            </div>
          )}
          {page && (
            <div
              className={`model-access-layout${selected && !showTags ? " has-selection" : ""}`}
            >
              <section
                aria-label={`${kind} access directory`}
                hidden={showTags}
              >
                <div
                  className="model-access-table"
                  tabIndex={0}
                  role="region"
                  aria-label={`${kind} access table`}
                >
                  <table>
                    <thead>
                      <tr>
                        <th scope="col">{kind}</th>
                        <th scope="col">Read tags</th>
                        <th scope="col">Write tags</th>
                        <th scope="col">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {page.rows.map((row) => (
                        <tr
                          key={row.targetId}
                          className={
                            selectedId === row.targetId ? "selected" : ""
                          }
                        >
                          <th scope="row">
                            <button
                              className="model-access-name"
                              onClick={() => open(row)}
                            >
                              {row.name}
                            </button>
                            {row.name !== row.targetId && (
                              <small>{row.targetId}</small>
                            )}
                          </th>
                          <td>
                            <span
                              className="model-access-tag-summary"
                              title={row.readTags.join(", ")}
                            >
                              {row.readTags.join(", ") || "None"}
                            </span>
                          </td>
                          <td>
                            <span
                              className="model-access-tag-summary"
                              title={row.writeTags.join(", ")}
                            >
                              {row.writeTags.join(", ") || "None"}
                            </span>
                          </td>
                          <td>
                            <div className="model-access-row-actions">
                              <button
                                aria-label={`Edit access for ${row.name}`}
                                onClick={() => open(row)}
                              >
                                Edit access
                              </button>
                              {kind === "Dimension" && (
                                <button
                                  aria-label={`Members of ${row.name}`}
                                  onClick={() =>
                                    navigate({
                                      section: "access",
                                      dimensionId: row.dimensionId,
                                    })
                                  }
                                >
                                  Members
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {!page.rows.length && (
                  <div className="model-access-empty">
                    <p>
                      {filter.query || filter.untaggedOnly
                        ? "No objects match these filters."
                        : kind === "Dimension"
                          ? "No active dimensions are available."
                          : "This dimension has no active members."}
                    </p>
                    {(filter.query || filter.untaggedOnly) && (
                      <button
                        onClick={() =>
                          onRequestTransition(() => {
                            setQuery("");
                            setFilter({ query: "", untaggedOnly: false });
                            restart();
                          })
                        }
                      >
                        Clear filters
                      </button>
                    )}
                  </div>
                )}
                <div className="model-access-paging">
                  <span>
                    Page {index + 1} · {page.rows.length}{" "}
                    {kind === "Dimension" ? "dimensions" : "members"}
                  </span>
                  <button
                    disabled={index === 0}
                    onClick={() =>
                      onRequestTransition(() => setIndex(index - 1))
                    }
                  >
                    Previous
                  </button>
                  <button
                    disabled={!page.hasMore}
                    onClick={() =>
                      onRequestTransition(() => {
                        setCursors((values) => [
                          ...values.slice(0, index + 1),
                          {
                            nextAfterId: page.nextAfterId,
                            nextPageToken: page.nextPageToken,
                            metadataRevision: page.metadataRevision,
                          },
                        ]);
                        setIndex(index + 1);
                      })
                    }
                  >
                    Next
                  </button>
                </div>
              </section>
              {selected && (
                <section
                  aria-label="Selected model access"
                  className="model-access-detail"
                >
                  <header>
                    <div>
                      <h2 ref={heading} tabIndex={-1}>
                        {selected.name}
                      </h2>
                      {selected.name !== selected.targetId && (
                        <small>{selected.targetId}</small>
                      )}
                    </div>
                    <button
                      onClick={() =>
                        onRequestTransition(() => {
                          setSelectedId("");
                          setShowTags(false);
                        })
                      }
                    >
                      Close details
                    </button>
                  </header>
                  <MetadataClassificationEditor
                    app={app}
                    catalog={catalog}
                    targetKind={kind}
                    contextual
                    targetId={selected.targetId}
                    dimensionId={selected.dimensionId}
                    metadataRevision={page.metadataRevision}
                    securityRevision={page.securityRevision}
                    manageTags={showTags}
                    onManageTags={(value) =>
                      onRequestTransition(() => setShowTags(value))
                    }
                    onChanged={changed}
                  />
                </section>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
