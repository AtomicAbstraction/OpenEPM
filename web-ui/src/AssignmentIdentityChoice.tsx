import { useId, useLayoutEffect, useRef, useState } from "react";

export type AssignmentIdentityOption = {
  id: string;
  name: string;
  detail?: string;
  optionLabel?: string;
  disabled?: boolean;
};

const pageSize = 8;

/** Local presentation of the controller's complete, authorized configuration. */
export function AssignmentIdentityChoice({
  label,
  noun,
  value,
  choices,
  disabled,
  onChange,
}: {
  label: string;
  noun: "group" | "role" | "scope";
  value: string;
  choices: AssignmentIdentityOption[];
  disabled: boolean;
  onChange: (id: string) => void;
}) {
  const id = useId();
  const title = noun.charAt(0).toUpperCase() + noun.slice(1);
  const toggle = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const selected = choices.find((choice) => choice.id === value);
  const names = new Map<string, number>();
  for (const choice of choices)
    names.set(choice.name, (names.get(choice.name) || 0) + 1);
  const ambiguous = (choice: AssignmentIdentityOption) =>
    (names.get(choice.name) || 0) > 1;
  const term = query.trim().toLocaleLowerCase();
  const matching = choices.filter(
    (choice) =>
      !term ||
      `${choice.name} ${choice.id} ${choice.detail || ""}`
        .toLocaleLowerCase()
        .includes(term),
  );
  const currentPage = Math.min(
    page,
    Math.max(0, Math.ceil(matching.length / pageSize) - 1),
  );
  const first = currentPage * pageSize;
  const visible = matching.slice(first, first + pageSize);
  useLayoutEffect(() => {
    if (expanded) search.current?.focus();
  }, [expanded]);
  function close() {
    setExpanded(false);
    toggle.current?.focus();
  }
  function choose(next: string) {
    if (
      disabled ||
      (next &&
        !choices.some((choice) => choice.id === next && !choice.disabled))
    )
      return;
    if (next !== value) onChange(next);
    close();
  }
  if (choices.length <= pageSize)
    return (
      <label className="form-field">
        {label}
        <select
          aria-label={label}
          value={value}
          disabled={disabled}
          onChange={(event) => choose(event.target.value)}
        >
          <option value="">Select a {noun}</option>
          {value && !selected && (
            <option value={value} disabled>
              {title} unavailable · {value}
            </option>
          )}
          {choices.map((choice) => (
            <option
              key={choice.id}
              value={choice.id}
              disabled={choice.disabled}
            >
              {choice.optionLabel || choice.name}
              {ambiguous(choice) ? ` · ${choice.id}` : ""}
            </option>
          ))}
        </select>
        {selected && (
          <span className="authorization-selected-value" aria-hidden="true">
            {selected.name}
            {ambiguous(selected) ? ` · ${selected.id}` : ""}
          </span>
        )}
      </label>
    );
  return (
    <section className="assignment-identity-choice" aria-label={label}>
      <h4>{label}</h4>
      <div className="assignment-identity-selected">
        <div id={`${id}-selected`}>
          <strong>
            {selected?.name ||
              (value ? `${title} unavailable` : `No ${noun} selected`)}
          </strong>
          {selected?.detail && <span>{selected.detail}</span>}
          {value && (!selected || ambiguous(selected)) && <code>{value}</code>}
        </div>
        <button
          type="button"
          ref={toggle}
          disabled={disabled}
          aria-expanded={expanded}
          aria-controls={`${id}-choices`}
          aria-describedby={`${id}-selected`}
          onClick={() => {
            if (expanded) close();
            else {
              setQuery("");
              setPage(0);
              setExpanded(true);
            }
          }}
        >
          {expanded
            ? `Hide ${noun} choices`
            : value
              ? `Change ${noun}`
              : `Choose ${noun}`}
        </button>
      </div>
      {expanded && (
        <div
          id={`${id}-choices`}
          className="assignment-identity-browser"
          onKeyDown={(event) => {
            if (event.key === "Escape" && !event.nativeEvent.isComposing) {
              event.stopPropagation();
              close();
            }
          }}
        >
          <div className="assignment-identity-search">
            <label>
              Find {noun}s
              <input
                type="search"
                ref={search}
                value={query}
                disabled={disabled}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setPage(0);
                }}
              />
            </label>
            {value && (
              <button
                type="button"
                disabled={disabled}
                onClick={() => choose("")}
              >
                Clear {noun}
              </button>
            )}
          </div>
          <p role="status">
            {matching.length
              ? `${first + 1}–${Math.min(first + pageSize, matching.length)} of ${matching.length} ${noun}s`
              : `No ${noun}s match this search.`}
          </p>
          <ul className="assignment-identity-results">
            {visible.map((choice) => (
              <li key={choice.id}>
                <button
                  type="button"
                  disabled={disabled || choice.disabled}
                  onClick={() => choose(choice.id)}
                >
                  <strong>{choice.name}</strong>{" "}
                  {choice.detail && <span>{choice.detail}</span>}{" "}
                  {ambiguous(choice) && <code>{choice.id}</code>}{" "}
                  {choice.id === value && (
                    <span className="assignment-identity-current">
                      Selected
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
          {matching.length > pageSize && (
            <div className="inline-actions">
              <button
                type="button"
                disabled={disabled || currentPage === 0}
                onClick={() => setPage(currentPage - 1)}
              >
                Previous {noun}s
              </button>
              <button
                type="button"
                disabled={disabled || first + pageSize >= matching.length}
                onClick={() => setPage(currentPage + 1)}
              >
                Next {noun}s
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
