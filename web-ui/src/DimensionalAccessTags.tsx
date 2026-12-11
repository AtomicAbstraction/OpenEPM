import { useLayoutEffect, useRef, useState } from "react";
import "./dimensional-access-tags.css";

type Kind = "readTags" | "writeTags";
type Draft = Record<Kind, Record<string, string>>;
type Assignments = Record<Kind, Record<string, string[]>>;
type Dimension = {
  dimensionId: string;
  name: string;
  readTags: string[];
  writeTags: string[];
};
const kinds = ["readTags", "writeTags"] as const;
const label = (kind: Kind) => (kind === "readTags" ? "Read" : "Write");
const split = (value: string) =>
  value
    .split(";")
    .map((tag) => tag.trim())
    .filter(Boolean);
const representable = (tag: string) =>
  Boolean(tag) && tag === tag.trim() && !tag.includes(";");

/** Choices edit the existing exact draft. They never compute effective access. */
export function DimensionalAccessTags({
  dimensions,
  value,
  current,
  readOnly,
  disabled,
  onChange,
}: {
  dimensions: Dimension[];
  value: Draft;
  current: Assignments;
  readOnly: boolean;
  disabled: boolean;
  onChange: (kind: Kind, dimensionId: string, value: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [dimensionId, setDimensionId] = useState("");
  const [filter, setFilter] = useState<"all" | "assigned" | "changed">("all");
  const [page, setPage] = useState(0);
  const [exactOpen, setExactOpen] = useState(false);
  const edited = useRef<HTMLInputElement | null>(null);
  const region = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (edited.current && !edited.current.isConnected) region.current?.focus();
    edited.current = null;
  }, [value]);

  const duplicateDraft = dimensions.some((dimension) =>
    kinds.some((kind) => {
      const tags = split(value[kind][dimension.dimensionId] || "");
      return new Set(tags).size !== tags.length;
    }),
  );
  const rows = dimensions.flatMap((dimension) => {
    const draft = Object.fromEntries(
      kinds.map((kind) => [
        kind,
        split(value[kind][dimension.dimensionId] || ""),
      ]),
    ) as Record<Kind, string[]>;
    const saved = Object.fromEntries(
      kinds.map((kind) => [kind, current[kind][dimension.dimensionId] || []]),
    ) as Record<Kind, string[]>;
    return [
      ...new Set([
        ...dimension.readTags,
        ...dimension.writeTags,
        ...draft.readTags,
        ...draft.writeTags,
        ...saved.readTags,
        ...saved.writeTags,
      ]),
    ]
      .sort()
      .map((tag) => ({
        dimension,
        tag,
        draft,
        saved,
        assigned: kinds.some(
          (kind) => draft[kind].includes(tag) || saved[kind].includes(tag),
        ),
        changed: kinds.some(
          (kind) => draft[kind].includes(tag) !== saved[kind].includes(tag),
        ),
      }));
  });
  const normalized = query.trim().toLocaleLowerCase();
  const visible = rows.filter(
    (row) =>
      (!dimensionId || row.dimension.dimensionId === dimensionId) &&
      (normalized
        ? `${row.dimension.name} ${row.dimension.dimensionId} ${row.tag}`
            .toLocaleLowerCase()
            .includes(normalized)
        : filter === "all" || row[filter]),
  );
  const pageSize = 50;
  const activePage = Math.min(
    page,
    Math.max(0, Math.ceil(visible.length / pageSize) - 1),
  );
  const start = activePage * pageSize;
  const shown = visible.slice(start, start + pageSize);
  const changes = rows.reduce(
    (count, row) =>
      count +
      kinds.filter(
        (kind) =>
          row.draft[kind].includes(row.tag) !==
          row.saved[kind].includes(row.tag),
      ).length,
    0,
  );
  const untagged = dimensions.filter(
    (dimension) =>
      !rows.some((row) => row.dimension.dimensionId === dimension.dimensionId),
  );

  function toggle(row: (typeof rows)[number], kind: Kind, checked: boolean) {
    if (readOnly || disabled || duplicateDraft || !representable(row.tag))
      return;
    if (checked && !row.dimension[kind].includes(row.tag)) return;
    const next = checked
      ? [...row.draft[kind], row.tag]
      : row.draft[kind].filter((tag) => tag !== row.tag);
    onChange(kind, row.dimension.dimensionId, next.join("; "));
  }

  return (
    <div className="dimensional-access-tags">
      <div
        className="dimensional-tag-tools"
        hidden={rows.length <= 20 && dimensions.length <= 4}
      >
        <label>
          Find a tag or dimension
          <input
            type="search"
            value={query}
            placeholder="Tag ID or dimension"
            onChange={(event) => {
              setQuery(event.target.value);
              setPage(0);
            }}
          />
        </label>
        {dimensions.length > 1 && (
          <label>
            Dimension
            <select
              aria-label="Dimension"
              value={dimensionId}
              onChange={(event) => {
                setDimensionId(event.target.value);
                setPage(0);
              }}
            >
              <option value="">All dimensions ({dimensions.length})</option>
              {dimensions.map((dimension) => (
                <option
                  key={dimension.dimensionId}
                  value={dimension.dimensionId}
                >
                  {dimension.name}
                  {dimension.name !== dimension.dimensionId
                    ? ` · ${dimension.dimensionId}`
                    : ""}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <div
        className="dimensional-tag-filters"
        role="group"
        aria-label="Dimensional tags shown"
      >
        {(
          [
            ["all", "All tags"],
            ["assigned", "Assigned"],
            ["changed", "Changed"],
          ] as const
        ).map(([key, text]) => (
          <button
            type="button"
            key={key}
            aria-pressed={normalized ? key === "all" : filter === key}
            onClick={() => {
              setQuery("");
              setFilter(key);
              setPage(0);
            }}
          >
            {text}
          </button>
        ))}
        {changes > 0 && (
          <span role="status">
            {changes} unsaved {changes === 1 ? "change" : "changes"}
          </span>
        )}
      </div>
      {duplicateDraft && (
        <p role="status">
          A tag is repeated in the exact ID fields. Remove the duplicate there
          to use the choices.
        </p>
      )}
      <div
        className="dimensional-tag-scroll"
        ref={region}
        role="region"
        tabIndex={0}
        aria-label="Dimensional tag assignments"
      >
        <table className="dimensional-tag-table">
          <caption className="sr-only">
            Assigned read and write tags by dimension
          </caption>
          <thead>
            <tr>
              <th scope="col" className="dimensional-tag-dimension">
                Dimension
              </th>
              <th scope="col">
                <span className="dimensional-tag-mobile-dimension">
                  Dimension /{" "}
                </span>
                Tag
              </th>
              <th scope="col">Read</th>
              <th scope="col">Write</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((row) => (
              <tr key={JSON.stringify([row.dimension.dimensionId, row.tag])}>
                <td className="dimensional-tag-dimension">
                  <span>
                    {row.dimension.name}
                    {row.dimension.name !== row.dimension.dimensionId && (
                      <small> · {row.dimension.dimensionId}</small>
                    )}
                  </span>
                </td>
                <th scope="row">
                  <span className="dimensional-tag-mobile-dimension">
                    {row.dimension.name}
                    {row.dimension.name !== row.dimension.dimensionId
                      ? ` · ${row.dimension.dimensionId}`
                      : ""}
                  </span>
                  <strong>{row.tag}</strong>
                </th>
                {kinds.map((kind) => {
                  const checked = row.draft[kind].includes(row.tag);
                  const before = row.saved[kind].includes(row.tag);
                  const available =
                    row.dimension[kind].includes(row.tag) &&
                    representable(row.tag);
                  const changed = checked !== before;
                  return (
                    <td
                      key={kind}
                      data-change={
                        changed ? (checked ? "added" : "removed") : undefined
                      }
                    >
                      {readOnly ? (
                        <span>{checked ? "Assigned" : "—"}</span>
                      ) : available || checked ? (
                        <label>
                          <input
                            type="checkbox"
                            aria-label={`${row.dimension.name} (${row.dimension.dimensionId}) ${label(kind).toLowerCase()} tag ${row.tag}`}
                            checked={checked}
                            disabled={
                              disabled ||
                              duplicateDraft ||
                              !representable(row.tag)
                            }
                            onChange={(event) => {
                              edited.current = event.currentTarget;
                              toggle(row, kind, event.target.checked);
                            }}
                          />
                          {changed && (
                            <small>{checked ? "Added" : "Removed"}</small>
                          )}
                        </label>
                      ) : (
                        <span className="dimensional-tag-unavailable">
                          {changed ? "Removed" : "Unavailable"}
                        </span>
                      )}
                      {checked && !available && (
                        <small className="dimensional-tag-unavailable">
                          Unavailable
                        </small>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        {!shown.length && (
          <p className="dimensional-tag-empty">
            {normalized
              ? "No tags match this search."
              : filter === "changed"
                ? "No tag assignments have changed."
                : filter === "assigned"
                  ? "No tags are assigned in this view. Choose All tags to add assignments."
                  : "No tag choices in this view."}
          </p>
        )}
      </div>
      <div className="dimensional-tag-pages">
        <span>
          {visible.length
            ? `${start + 1}–${start + shown.length} of ${visible.length} tags`
            : "0 tags"}
        </span>
        {visible.length > pageSize && (
          <>
            <button
              type="button"
              disabled={activePage === 0}
              onClick={() => setPage(activePage - 1)}
            >
              Previous tags
            </button>
            <button
              type="button"
              disabled={start + shown.length >= visible.length}
              onClick={() => setPage(activePage + 1)}
            >
              Next tags
            </button>
          </>
        )}
      </div>
      {untagged.length > 0 && (
        <p>
          No tag choices:{" "}
          {untagged.map((dimension) => dimension.name).join(", ")}.
        </p>
      )}
      <details
        className="dimensional-tag-exact"
        open={exactOpen || duplicateDraft}
        onToggle={(event) => setExactOpen(event.currentTarget.open)}
      >
        <summary>Exact tag IDs</summary>
        {!readOnly && <p>Separate multiple tags with semicolons.</p>}
        {dimensions.map((dimension) => (
          <fieldset key={dimension.dimensionId}>
            <legend>{dimension.name}</legend>
            {kinds.map((kind) => (
              <label key={kind}>
                {label(kind)} tags
                {readOnly ? (
                  <span>
                    {current[kind][dimension.dimensionId]?.join(", ") ||
                      "Unassigned"}
                  </span>
                ) : (
                  <textarea
                    rows={2}
                    aria-label={`${dimension.name} assigned ${label(kind).toLowerCase()} tags`}
                    value={value[kind][dimension.dimensionId] || ""}
                    disabled={disabled}
                    onChange={(event) =>
                      onChange(kind, dimension.dimensionId, event.target.value)
                    }
                  />
                )}
              </label>
            ))}
          </fieldset>
        ))}
      </details>
    </div>
  );
}
