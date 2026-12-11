import { useId, useRef, useState, type ReactNode } from "react";
import { recordedTimestampLabel } from "./workflow-display";

export type WorkflowEvidenceOption = {
  selectionKey: string;
  label: string;
  occurredAt: string;
  outcome: "Committed";
  current: boolean;
};

const pageSize = 5;
const evidenceLabel = (option: WorkflowEvidenceOption) =>
  option.current ? "Current at last check" : "Historical at last check";
const completedAt = (option: WorkflowEvidenceOption) =>
  recordedTimestampLabel(option.occurredAt);

/** Presentation only: the workflow controller owns options, selection and effects. */
export function WorkflowEvidencePicker({
  context,
  options,
  value,
  disabled,
  requireCurrent,
  onChange,
  children,
}: {
  context: object | null;
  options: readonly WorkflowEvidenceOption[];
  value: string;
  disabled: boolean;
  requireCurrent: boolean;
  onChange: (value: string) => void;
  children?: ReactNode;
}) {
  const choicesId = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const [stored, setStored] = useState({
    context,
    expanded: !value,
    query: "",
    page: 0,
  });
  const view =
    stored.context === context
      ? stored
      : { context, expanded: !value, query: "", page: 0 };
  const selected = options.find((option) => option.selectionKey === value);
  const term = view.query.trim().toLocaleLowerCase();
  const matching = term
    ? options.filter((option) =>
        [
          option.label,
          option.selectionKey,
          completedAt(option),
          new Date(option.occurredAt).toLocaleString(),
          option.occurredAt,
          option.outcome,
          evidenceLabel(option),
        ].some((part) => part?.toLocaleLowerCase().includes(term)),
      )
    : options;
  const page = Math.min(
    view.page,
    Math.max(0, Math.ceil(matching.length / pageSize) - 1),
  );
  const start = page * pageSize;
  const visible = matching.slice(start, start + pageSize);
  function choose(next: string) {
    const option = options.find((item) => item.selectionKey === next);
    if (disabled || (next && (!option || (requireCurrent && !option.current))))
      return;
    toggle.current?.focus();
    setStored({ ...view, expanded: !next });
    onChange(next);
  }
  return (
    <fieldset className="workflow-evidence-picker" disabled={disabled}>
      <legend>Completion evidence</legend>
      <div className="workflow-evidence-selection">
        <output aria-label="Selected completed activity">
          {selected ? (
            <>
              <strong>{selected.label}</strong>
              <time dateTime={selected.occurredAt} title={selected.occurredAt}>
                {completedAt(selected)}
              </time>
              <span>
                {selected.outcome} · {evidenceLabel(selected)}
              </span>
            </>
          ) : (
            <span>No completed activity selected</span>
          )}
        </output>
        <div className="workflow-evidence-selection-actions">
          <button
            type="button"
            ref={toggle}
            aria-expanded={view.expanded}
            aria-controls={choicesId}
            onClick={() => setStored({ ...view, expanded: !view.expanded })}
          >
            {view.expanded
              ? "Hide completed activities"
              : selected
                ? "Change completed activity"
                : "Choose completed activity"}
          </button>
          {selected && (
            <button type="button" onClick={() => choose("")}>
              Clear selection
            </button>
          )}
        </div>
      </div>
      <div
        id={choicesId}
        hidden={!view.expanded}
        className="workflow-evidence-choices"
        onKeyDown={(event) => {
          if (event.key === "Escape" && !event.nativeEvent.isComposing) {
            event.stopPropagation();
            toggle.current?.focus();
            setStored({ ...view, expanded: false });
          }
        }}
      >
        {(options.length > pageSize || view.query) && (
          <label className="workflow-evidence-search">
            Find in loaded activities
            <input
              type="search"
              value={view.query}
              onChange={(event) =>
                setStored({ ...view, query: event.target.value, page: 0 })
              }
            />
          </label>
        )}
        {options.length > 0 && (
          <>
            <div className="workflow-evidence-columns" aria-hidden="true">
              <span>Completed activity</span>
              <span>Completed at</span>
              <span>Evidence</span>
              <span />
            </div>
            <ul
              aria-label="Committed activities"
              className="workflow-evidence-options"
            >
              {visible.map((option) => (
                <li
                  key={option.selectionKey}
                  data-selected={option.selectionKey === value}
                >
                  <div className="workflow-evidence-name">
                    <strong>{option.label}</strong>
                    <details>
                      <summary>Receipt ID</summary>
                      <code>{option.selectionKey}</code>
                    </details>
                  </div>
                  <time dateTime={option.occurredAt} title={option.occurredAt}>
                    {completedAt(option)}
                  </time>
                  <span>{evidenceLabel(option)}</span>
                  <button
                    type="button"
                    aria-label={`${option.selectionKey === value ? "Selected" : "Select"} receipt ${option.selectionKey}`}
                    disabled={requireCurrent && !option.current}
                    onClick={() => choose(option.selectionKey)}
                  >
                    {option.selectionKey === value ? "Selected" : "Select"}
                  </button>
                </li>
              ))}
            </ul>
            {!matching.length && (
              <p role="status">
                No loaded completed activity matches this search.
              </p>
            )}
            {(matching.length > pageSize || term) && (
              <div className="workflow-evidence-pages">
                <span role="status">
                  {matching.length
                    ? `${start + 1}–${Math.min(start + pageSize, matching.length)} of ${matching.length}`
                    : "0"}{" "}
                  {term ? "matching loaded activities" : "loaded activities"}
                </span>
                <button
                  type="button"
                  aria-disabled={page === 0 || undefined}
                  onClick={() => {
                    if (page > 0) setStored({ ...view, page: page - 1 });
                  }}
                >
                  Previous choices
                </button>
                <button
                  type="button"
                  aria-disabled={
                    start + pageSize >= matching.length || undefined
                  }
                  onClick={() => {
                    if (start + pageSize < matching.length)
                      setStored({ ...view, page: page + 1 });
                  }}
                >
                  Next choices
                </button>
              </div>
            )}
          </>
        )}
        {children}
      </div>
    </fieldset>
  );
}
