import { type ReactNode } from "react";
import { useViewMemory } from "./view-memory";
import { SecurityTableViewport } from "./SecurityTableViewport";

type Row = {
  id: string;
  search: string;
  cells: ReactNode[] | ((query: string) => ReactNode[]);
  label: string;
};

/** Comparison lists for the three parts of an authorization configuration. */
export function AuthorizationCatalogue({
  viewOwner,
  name,
  columns,
  rows,
  locked,
  createLabel,
  onCreate,
  onOpen,
}: {
  viewOwner: string;
  name: string;
  columns: string[];
  rows: Row[];
  locked: boolean;
  createLabel?: string;
  onCreate?: (trigger: HTMLButtonElement) => void;
  onOpen: (id: string, trigger: HTMLButtonElement) => void;
}) {
  const [view, setView] = useViewMemory(viewOwner, `authorization-${name}`, {
    query: "",
    page: 0,
  });
  const { query, page } = view;
  function setPage(page: number) {
    setView((current) => ({ ...current, page }));
  }
  const filtered = rows.filter((row) =>
    row.search.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );
  const first = Math.min(
    page * 50,
    Math.max(0, Math.ceil(filtered.length / 50) - 1) * 50,
  );
  const visible = filtered.slice(first, first + 50);
  return (
    <section
      className="authorization-catalogue"
      data-catalogue={name}
      aria-label={`${name} catalogue`}
    >
      <div className="authorization-catalogue-toolbar">
        <label>
          Find {name.toLocaleLowerCase()}
          <input
            type="search"
            value={query}
            onChange={(event) => {
              setView({ query: event.target.value, page: 0 });
            }}
          />
        </label>
        <span>{rows.length} loaded</span>
        {onCreate && (
          <button
            type="button"
            className="primary"
            disabled={locked}
            onClick={(event) => onCreate(event.currentTarget)}
          >
            {createLabel}
          </button>
        )}
      </div>
      <SecurityTableViewport label={`${name} comparison`}>
        <table className="react-cube-grid authorization-catalogue-grid">
          <thead>
            <tr>
              {columns.map((column) => (
                <th scope="col" key={column}>
                  {column}
                </th>
              ))}
              <th scope="col">Inspect</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => (
              <tr key={row.id}>
                {(typeof row.cells === "function"
                  ? row.cells(query)
                  : row.cells
                ).map((cell, index) =>
                  index === 0 ? (
                    <th scope="row" key={index}>
                      {cell}
                    </th>
                  ) : (
                    <td key={index}>{cell}</td>
                  ),
                )}
                <td>
                  <button
                    type="button"
                    disabled={locked}
                    aria-label={`Open ${row.label}`}
                    onClick={(event) => onOpen(row.id, event.currentTarget)}
                  >
                    Open
                  </button>
                </td>
              </tr>
            ))}
            {!visible.length && (
              <tr>
                <td colSpan={columns.length + 1}>
                  {rows.length
                    ? "No loaded records match this search."
                    : `No ${name.toLocaleLowerCase()} are loaded.`}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </SecurityTableViewport>
      {filtered.length > 50 && (
        <div className="workspace-window-controls">
          <span>
            {first + 1}–{first + visible.length} of {filtered.length} loaded
            matches
          </span>
          <button
            type="button"
            disabled={first === 0}
            onClick={() => setPage(first / 50 - 1)}
          >
            Previous {name.toLocaleLowerCase()}
          </button>
          <button
            type="button"
            disabled={first + 50 >= filtered.length}
            onClick={() => setPage(first / 50 + 1)}
          >
            Next {name.toLocaleLowerCase()}
          </button>
        </div>
      )}
    </section>
  );
}
