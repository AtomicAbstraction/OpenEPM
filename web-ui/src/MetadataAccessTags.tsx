import { useLayoutEffect, useRef, useState } from "react";
import type { SecurityTagRow } from "./SecurityTagCatalog";
import "./metadata-access-tags.css";

type Columns = { read: string[]; write: string[] };
const representableTag = (id: string) =>
  id === id.trim() && /^[A-Za-z0-9][A-Za-z0-9._-]{0,19}$/.test(id);

// Presentation only: recognize a string we can edit without losing information.
// The fixed Python compiler remains responsible for validity and known tags.
function columns(value: string): Columns | null {
  if (value === "") return { read: [], write: [] };
  const match = /^read=([^;]*);write=([^;]*)$/.exec(value);
  if (!match || match[0] !== value) return null;
  const parts = match.slice(1).map((part) => (part ? part.split(",") : []));
  if (
    parts.some(
      (tags) =>
        tags.some((tag) => !representableTag(tag)) ||
        new Set(tags).size !== tags.length,
    )
  )
    return null;
  return { read: parts[0], write: parts[1] };
}

export function MetadataAccessTags({
  value,
  current,
  tags,
  loading,
  catalogueMessage,
  disabled,
  readOnly,
  targetKind,
  onChange,
}: {
  value: string;
  current: string;
  tags: SecurityTagRow[] | null;
  loading: boolean;
  catalogueMessage: string;
  disabled: boolean;
  readOnly: boolean;
  targetKind: string;
  onChange: (value: string) => void;
}) {
  const draft = columns(value);
  const saved = columns(current);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"selected" | "all" | "changed">(() =>
    readOnly ||
    draft?.read.length ||
    draft?.write.length ||
    saved?.read.length ||
    saved?.write.length
      ? "selected"
      : "all",
  );
  const [technicalOpen, setTechnicalOpen] = useState(false);
  const [page, setPage] = useState(0);
  const tableRegion = useRef<HTMLDivElement>(null);
  const editedControl = useRef<HTMLInputElement | null>(null);
  useLayoutEffect(() => {
    if (editedControl.current && !editedControl.current.isConnected)
      tableRegion.current?.focus();
    editedControl.current = null;
  }, [value]);
  const selectedIds = new Set([
    ...(draft?.read || []),
    ...(draft?.write || []),
    ...(saved?.read || []),
    ...(saved?.write || []),
  ]);
  const catalogue = new Map(tags?.map((tag) => [tag.tag_id, tag]) || []);
  const ids = [...new Set([...selectedIds, ...catalogue.keys()])].sort();
  const changedIds = new Set(
    ids.filter(
      (id) =>
        draft &&
        saved &&
        (draft.read.includes(id) !== saved.read.includes(id) ||
          draft.write.includes(id) !== saved.write.includes(id)),
    ),
  );
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const visible = ids.filter((id) => {
    const tag = catalogue.get(id);
    // A search always includes all available tags: an existing selection filter
    // must not make an add-by-name search silently miss an available tag.
    return (
      (normalizedQuery ||
        filter === "all" ||
        (filter === "changed" ? changedIds.has(id) : selectedIds.has(id))) &&
      `${id} ${tag?.display_name || ""} ${tag?.short_description || ""}`
        .toLocaleLowerCase()
        .includes(normalizedQuery)
    );
  });
  const selectedCount = new Set([
    ...(draft?.read || []),
    ...(draft?.write || []),
  ]).size;
  const pageSize = 50;
  const activePage = Math.min(
    page,
    Math.max(0, Math.ceil(visible.length / pageSize) - 1),
  );
  const offset = activePage * pageSize;
  const pageRows = visible.slice(offset, offset + pageSize);
  const emptyIsKnown =
    (!normalizedQuery && filter !== "all") || (!loading && tags !== null);
  const changeCount =
    draft && saved
      ? (["read", "write"] as const).reduce(
          (count, kind) =>
            count +
            ids.filter(
              (id) => draft[kind].includes(id) !== saved[kind].includes(id),
            ).length,
          0,
        )
      : 0;

  function toggle(id: string, kind: keyof Columns, checked: boolean) {
    if (!draft || disabled || readOnly) return;
    const next = {
      ...draft,
      [kind]: checked
        ? [...draft[kind], id]
        : draft[kind].filter((tag) => tag !== id),
    };
    onChange(`read=${next.read.join(",")};write=${next.write.join(",")}`);
  }

  return (
    <div className="metadata-access-tags">
      <details className="access-tag-explanation">
        <summary>How tags affect access</summary>
        <p>
          These tags describe this {targetKind.toLowerCase()} for the
          application’s access policy. They do not grant someone access to the
          application.
        </p>
      </details>
      {draft && (
        <>
          <div className="access-tag-summary" aria-live="polite">
            <span>
              <b>{draft.read.length}</b> read tags
            </span>
            <span>
              <b>{draft.write.length}</b> write tags
            </span>
            {changeCount > 0 && (
              <span>
                {changeCount} unsaved {changeCount === 1 ? "change" : "changes"}
              </span>
            )}
          </div>
          <div className="access-tag-tools">
            <label>
              Find a tag
              <input
                type="search"
                value={query}
                placeholder="Name or tag ID"
                onChange={(event) => {
                  setQuery(event.target.value);
                  setPage(0);
                }}
              />
            </label>
            <div
              className="access-tag-filters"
              role="group"
              aria-label="Tags shown"
            >
              <button
                type="button"
                aria-pressed={filter === "selected" && !normalizedQuery}
                onClick={() => {
                  setQuery("");
                  setFilter("selected");
                  setPage(0);
                }}
              >
                Selected ({selectedCount})
              </button>
              <button
                type="button"
                aria-pressed={filter === "all" || Boolean(normalizedQuery)}
                onClick={() => {
                  setFilter("all");
                  setPage(0);
                }}
              >
                All tags{tags !== null ? ` (${ids.length})` : ""}
              </button>
              <button
                type="button"
                aria-pressed={filter === "changed" && !normalizedQuery}
                onClick={() => {
                  setQuery("");
                  setFilter("changed");
                  setPage(0);
                }}
              >
                Changed ({changedIds.size})
              </button>
            </div>
          </div>
          {loading && <p role="status">Loading tag names and choices…</p>}
          {catalogueMessage && <p>{catalogueMessage}</p>}
          <div
            className="access-tag-table-scroll"
            ref={tableRegion}
            tabIndex={0}
            role="region"
            aria-label={`${targetKind} access tags`}
          >
            <table className="access-tag-table">
              <caption className="sr-only">
                Read and write tags for this {targetKind.toLowerCase()}
              </caption>
              <thead>
                <tr>
                  <th scope="col">Tag</th>
                  <th scope="col">Read</th>
                  <th scope="col">Write</th>
                  <th scope="col" className="access-tag-meaning">
                    Description
                  </th>
                </tr>
              </thead>
              <tbody>
                {pageRows.map((id) => {
                  const tag = catalogue.get(id);
                  const wasSelected =
                    saved?.read.includes(id) || saved?.write.includes(id);
                  return (
                    <tr key={id}>
                      <th scope="row">
                        <strong>{tag?.display_name || id}</strong>
                        {tag?.display_name && tag.display_name !== id && (
                          <code>{id}</code>
                        )}
                        {tag?.status === "Inactive" && (
                          <small>Inactive tag</small>
                        )}
                        {!representableTag(id) && (
                          <small>
                            This tag ID cannot be used in a Security String.
                          </small>
                        )}
                        {tags && !tag && (
                          <small>Not in the current tag catalogue</small>
                        )}
                        {wasSelected &&
                          !draft.read.includes(id) &&
                          !draft.write.includes(id) && (
                            <small>Removed from this draft</small>
                          )}
                      </th>
                      {(["read", "write"] as const).map((kind) => {
                        const checked = draft[kind].includes(id);
                        const before = saved?.[kind].includes(id) || false;
                        const changed = Boolean(saved && checked !== before);
                        return (
                          <td
                            key={kind}
                            data-change={
                              changed
                                ? checked
                                  ? "added"
                                  : "removed"
                                : undefined
                            }
                          >
                            <label>
                              <input
                                type="checkbox"
                                aria-label={`${kind === "read" ? "Read" : "Write"} tag ${id}`}
                                checked={checked}
                                disabled={
                                  disabled ||
                                  readOnly ||
                                  !representableTag(id) ||
                                  (!checked &&
                                    !before &&
                                    tag?.status !== "Active")
                                }
                                onChange={(event) => {
                                  editedControl.current = event.currentTarget;
                                  toggle(id, kind, event.target.checked);
                                }}
                              />
                              {changed && (
                                <small>{checked ? "Added" : "Removed"}</small>
                              )}
                            </label>
                          </td>
                        );
                      })}
                      <td className="access-tag-meaning">
                        {tag?.short_description || "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {!visible.length && emptyIsKnown && (
              <p className="access-tag-empty">
                {normalizedQuery
                  ? "No tags match this search."
                  : filter === "changed"
                    ? "No tag assignments have changed."
                    : filter === "selected"
                      ? readOnly
                        ? "No access tags are assigned."
                        : "No tags selected. Choose All tags to add a tag."
                      : "No tag choices available."}
              </p>
            )}
          </div>
          {(visible.length > 0 || emptyIsKnown) && (
            <p className="access-tag-count">
              {normalizedQuery
                ? `${visible.length} matching ${visible.length === 1 ? "tag" : "tags"}`
                : `${visible.length} ${visible.length === 1 ? "tag" : "tags"} shown`}
              {selectedCount === 0
                ? ". Untagged access follows the application’s policy."
                : ""}
            </p>
          )}
          {visible.length > pageSize && (
            <nav className="access-tag-pages" aria-label="Tag rows">
              <span>
                {offset + 1}–{offset + pageRows.length} of {visible.length}
              </span>
              <button
                type="button"
                disabled={activePage === 0}
                onClick={() => setPage(activePage - 1)}
              >
                Previous tags
              </button>
              <button
                type="button"
                disabled={offset + pageRows.length >= visible.length}
                onClick={() => setPage(activePage + 1)}
              >
                Next tags
              </button>
            </nav>
          )}
        </>
      )}
      {!draft && (
        <p role="status">
          {readOnly
            ? "This value cannot be shown as tag choices. The exact Security String is below."
            : "This draft cannot be shown as tag choices. Edit the exact Security String below; it will be checked when saved."}
        </p>
      )}
      <details
        className="access-tag-technical"
        open={technicalOpen || !draft}
        onToggle={(event) => setTechnicalOpen(event.currentTarget.open)}
      >
        <summary>Security String</summary>
        {value !== current && (
          <p>
            Current value: <code>{current || "(empty)"}</code>
          </p>
        )}
        <label>
          Canonical Security String
          <textarea
            rows={3}
            aria-label={`${targetKind} Security String`}
            value={value}
            disabled={disabled}
            readOnly={readOnly}
            onChange={(event) => onChange(event.target.value)}
            placeholder="read=NorthRead;write=NorthWrite"
          />
        </label>
        <p>
          Use <code>read=…;write=…</code> with active, case-sensitive tag IDs.
        </p>
      </details>
    </div>
  );
}
