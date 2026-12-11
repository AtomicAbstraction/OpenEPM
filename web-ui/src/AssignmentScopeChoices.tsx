import { useId, useLayoutEffect, useRef, useState } from "react";
import { scopeLabel, type ResourceScope } from "./authorization-config";

const pageSize = 8;

/** Presentation only: the assignment controller owns compatibility and privileges. */
export function AssignmentScopeChoices({
  label,
  available,
  selectedIds,
  disabled,
  canDelegate,
  onToggle,
}: {
  label: string;
  available: ResourceScope[];
  selectedIds: string[];
  disabled: boolean;
  canDelegate: boolean;
  onToggle: (scopeId: string, checked: boolean) => void;
}) {
  const id = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const afterRemove = useRef<number | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState("");
  const [selectedOnly, setSelectedOnly] = useState(false);
  const [page, setPage] = useState(0);
  const byId = new Map(available.map((scope) => [scope.scopeId, scope]));
  const chosen = new Set(selectedIds);
  const choices = [
    ...available.map((scope) => scope.scopeId),
    ...selectedIds.filter((scopeId) => !byId.has(scopeId)),
  ];
  const large = choices.length > pageSize;
  const name = (scopeId: string) =>
    byId.get(scopeId)?.name || "Unavailable resource scope";
  const description = (scopeId: string) => {
    const scope = byId.get(scopeId);
    return scope ? scopeLabel(scope) : "Not available in this configuration";
  };
  const term = query.trim().toLocaleLowerCase();
  const matching = choices.filter(
    (scopeId) =>
      (!selectedOnly || chosen.has(scopeId)) &&
      (!term ||
        `${name(scopeId)} ${description(scopeId)} ${scopeId}`
          .toLocaleLowerCase()
          .includes(term)),
  );
  const currentPage = Math.min(
    page,
    Math.max(0, Math.ceil(matching.length / pageSize) - 1),
  );
  const first = currentPage * pageSize;
  const visible = large ? matching.slice(first, first + pageSize) : choices;
  useLayoutEffect(() => {
    if (afterRemove.current === null) return;
    const inputs = list.current?.querySelectorAll<HTMLInputElement>(
      'input[type="checkbox"]',
    );
    const next = inputs?.[Math.min(afterRemove.current, inputs.length - 1)];
    afterRemove.current = null;
    (next || search.current)?.focus();
  }, [selectedIds]);
  function close() {
    toggle.current?.focus();
    setExpanded(false);
  }
  return (
    <fieldset className="assignment-scope-choices">
      <legend className="sr-only">{label}</legend>
      <span className="assignment-permission-label" aria-hidden="true">
        {label}
      </span>
      <div className="assignment-scope-controls">
        {!canDelegate && (
          <p className="assignment-scope-note">Outside your delegation.</p>
        )}
        {large && (
          <div className="assignment-scope-summary">
            {selectedIds.length ? (
              <ul aria-label="Selected resource scopes">
                {selectedIds.slice(0, 3).map((scopeId) => (
                  <li key={scopeId}>
                    <strong>{name(scopeId)}</strong>{" "}
                    <span>
                      {description(scopeId)}
                      {!byId.has(scopeId) && (
                        <>
                          {" "}
                          · <code>{scopeId}</code>
                        </>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p>No resource scopes selected.</p>
            )}
            <div className="inline-actions">
              <button
                type="button"
                ref={toggle}
                aria-expanded={expanded}
                aria-controls={id}
                onClick={() => (expanded ? close() : setExpanded(true))}
              >
                {expanded
                  ? "Hide choices"
                  : selectedIds.length
                    ? "Change scopes"
                    : "Choose scopes"}
              </button>
              {selectedIds.length > 3 && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedOnly(true);
                    setQuery("");
                    setPage(0);
                    setExpanded(true);
                  }}
                >
                  View all {selectedIds.length} selected
                </button>
              )}
            </div>
          </div>
        )}
        {(!large || expanded) && (
          <div
            id={id}
            className="assignment-scope-browser"
            onKeyDown={(event) => {
              if (
                large &&
                event.key === "Escape" &&
                !event.nativeEvent.isComposing
              ) {
                event.stopPropagation();
                close();
              }
            }}
          >
            {large && (
              <div className="assignment-scope-toolbar">
                <label>
                  Find resource scopes
                  <input
                    type="search"
                    ref={search}
                    value={query}
                    onChange={(event) => {
                      setQuery(event.target.value);
                      setPage(0);
                    }}
                  />
                </label>
                <div
                  className="inline-actions"
                  role="group"
                  aria-label="Show resource scopes"
                >
                  <button
                    type="button"
                    aria-pressed={!selectedOnly}
                    onClick={() => {
                      setSelectedOnly(false);
                      setPage(0);
                    }}
                  >
                    All scopes ({choices.length})
                  </button>
                  <button
                    type="button"
                    aria-pressed={selectedOnly}
                    onClick={() => {
                      setSelectedOnly(true);
                      setPage(0);
                    }}
                  >
                    Selected scopes ({selectedIds.length})
                  </button>
                </div>
              </div>
            )}
            <div ref={list} className="assignment-scope-options">
              {visible.map((scopeId, index) => (
                <label className="review-checkbox" key={scopeId}>
                  <input
                    type="checkbox"
                    disabled={disabled || !canDelegate || !byId.has(scopeId)}
                    checked={chosen.has(scopeId)}
                    onChange={(event) => {
                      if (disabled || !canDelegate || !byId.has(scopeId))
                        return;
                      if (large && selectedOnly && !event.target.checked)
                        afterRemove.current = index;
                      onToggle(scopeId, event.target.checked);
                    }}
                  />
                  {large ? (
                    <span>
                      <strong>{name(scopeId)}</strong>{" "}
                      <span className="assignment-scope-description">
                        {description(scopeId)} · <code>{scopeId}</code>
                      </span>
                    </span>
                  ) : (
                    <span>
                      {name(scopeId)} · {description(scopeId)}
                      {!byId.has(scopeId) && (
                        <>
                          {" "}
                          · <code>{scopeId}</code>
                        </>
                      )}
                    </span>
                  )}
                </label>
              ))}
            </div>
            {!visible.length && (
              <p>
                {term
                  ? "No resource scopes match this search."
                  : selectedOnly
                    ? "No resource scopes selected."
                    : "No compatible resource scope is available."}
              </p>
            )}
            {large && matching.length > 0 && (
              <div className="workspace-window-controls">
                <span>
                  {first + 1}–{first + visible.length} of {matching.length}{" "}
                  {selectedOnly ? "selected scopes" : "scopes"}
                </span>
                {matching.length > pageSize && (
                  <>
                    <button
                      type="button"
                      disabled={currentPage === 0}
                      onClick={() => setPage(currentPage - 1)}
                    >
                      Previous scopes
                    </button>
                    <button
                      type="button"
                      disabled={first + pageSize >= matching.length}
                      onClick={() => setPage(currentPage + 1)}
                    >
                      Next scopes
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </fieldset>
  );
}
