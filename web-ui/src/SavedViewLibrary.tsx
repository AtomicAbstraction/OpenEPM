import { useId, useMemo } from "react";
import { useViewMemory } from "./view-memory";

type Choice = {
  gridId: string;
  name: string;
  definition?: {
    layout?: { rows?: string[]; columns?: string[] };
    dataSource?: { kind?: string };
  } | null;
};

/** Navigation and management selection use separate controls on authorized views. */
export function SavedViewLibrary<T extends Choice>({
  grids,
  selected,
  onSelect,
  onOpen,
  openDisabled,
  disabled,
  dimensions,
  canOpen,
  owner,
}: {
  grids: T[];
  selected: string;
  onSelect: (id: string) => void;
  onOpen: (grid: T) => void;
  openDisabled: boolean;
  disabled: boolean;
  dimensions: { dimension_id: string; name?: string }[];
  canOpen: (grid: T) => boolean;
  owner: string;
}) {
  const name = useId();
  const [{ query, offset }, setLibrary] = useViewMemory(
    owner,
    "saved-view-library",
    { query: "", offset: 0 },
  );
  const setOffset = (offset: number) =>
    setLibrary((current) => ({ ...current, offset }));
  const matches = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    return term
      ? grids.filter((grid) =>
          `${grid.name}\n${grid.gridId}`.toLocaleLowerCase().includes(term),
        )
      : grids;
  }, [grids, query]);
  const start = Math.min(
    offset,
    Math.max(0, Math.ceil(matches.length / 25) - 1) * 25,
  );
  const dimensionNames = new Map(
    dimensions.map((dimension) => [
      dimension.dimension_id,
      dimension.name || dimension.dimension_id,
    ]),
  );
  const axis = (ids?: string[]) =>
    ids?.map((id) => dimensionNames.get(id) || id).join(" / ") || "—";
  return (
    <div className="saved-view-choices">
      <div className="saved-view-library-heading">
        <h2>Saved views</h2>
        <label>
          Find a saved view
          <input
            type="search"
            value={query}
            placeholder="Name or ID"
            onChange={(event) => {
              setLibrary({ query: event.target.value, offset: 0 });
            }}
          />
        </label>
      </div>
      {grids.length > 0 && (
        <>
          <div className="saved-view-column-heads" aria-hidden="true">
            <span>View</span>
            <span>Rows / Columns</span>
            <span>Data layer</span>
          </div>
          <div
            className="saved-view-options"
            role="radiogroup"
            aria-label="Saved view"
          >
            {matches.slice(start, start + 25).map((grid) => (
              <div
                className="saved-view-option"
                key={grid.gridId}
                data-selected={grid.gridId === selected}
                onClick={(event) => {
                  // Preserve the row's selection shortcut without turning a
                  // named navigation action into a management selection.
                  if (
                    !disabled &&
                    event.target instanceof Element &&
                    !event.target.closest("button,input,label")
                  )
                    onSelect(grid.gridId);
                }}
              >
                <label className="saved-view-select">
                  <input
                    type="radio"
                    name={name}
                    value={grid.gridId}
                    checked={grid.gridId === selected}
                    disabled={disabled}
                    onChange={() => onSelect(grid.gridId)}
                    aria-label={`Select view ${grid.name} (${grid.gridId})`}
                  />
                </label>
                <span className="saved-view-identity">
                  <button
                    type="button"
                    className="saved-view-name-action"
                    aria-label={`Open view ${grid.name} (${grid.gridId})`}
                    disabled={openDisabled || !canOpen(grid)}
                    onClick={(event) => {
                      event.stopPropagation();
                      onOpen(grid);
                    }}
                  >
                    {grid.name}
                  </button>
                  <code>{grid.gridId}</code>
                  {!canOpen(grid) && (
                    <small>Unavailable in the current application</small>
                  )}
                </span>
                <span className="saved-view-axes">
                  <span>
                    <span className="saved-view-axis-label">Rows: </span>
                    {axis(grid.definition?.layout?.rows)}
                  </span>
                  <span>
                    <span className="saved-view-axis-label">Columns: </span>
                    {axis(grid.definition?.layout?.columns)}
                  </span>
                </span>
                <span className="saved-view-layer">
                  {(
                    {
                      raw: "Raw",
                      calculated: "Calculated",
                      combined: "Combined",
                    } as Record<string, string>
                  )[grid.definition?.dataSource?.kind || ""] || "—"}
                </span>
              </div>
            ))}
          </div>
          {!matches.length && (
            <p role="status">No saved views match “{query.trim()}”.</p>
          )}
          {matches.length > 25 && (
            <div className="saved-view-pages">
              <span aria-live="polite">
                {start + 1}–{Math.min(start + 25, matches.length)} of{" "}
                {matches.length}
                {query.trim() ? " matches" : " views"}
              </span>
              <button
                type="button"
                aria-label="Previous saved views"
                disabled={start === 0}
                onClick={() => setOffset(start - 25)}
              >
                Previous
              </button>
              <button
                type="button"
                aria-label="Next saved views"
                disabled={start + 25 >= matches.length}
                onClick={() => setOffset(start + 25)}
              >
                Next
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
