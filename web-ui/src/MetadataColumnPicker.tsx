import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type SetStateAction,
} from "react";

type Column = { attribute_id: string; display_name: string };

/** Search only the authorized catalogue; display choices never change model data. */
export function MetadataColumnPicker({
  attributes,
  selected,
  maximum,
  onChange,
  onReveal,
  searchable,
  status,
  children,
}: {
  attributes: readonly Column[];
  selected: string[];
  maximum: number;
  onChange: (update: SetStateAction<string[]>) => void;
  onReveal?: (attributeId: string) => void;
  searchable: boolean;
  status: ReactNode;
  children?: ReactNode;
}) {
  const id = useId();
  const disclosure = useRef<HTMLDetailsElement>(null);
  const summary = useRef<HTMLElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const choices = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  useLayoutEffect(() => {
    if (choices.current) choices.current.scrollTop = 0;
  }, [query]);
  const term = query.trim().toLocaleLowerCase();
  const matches = (column: Column) =>
    `${column.display_name}\n${column.attribute_id}`
      .toLocaleLowerCase()
      .includes(term);
  const matching = attributes.filter(matches);
  const shownElsewhere = term
    ? attributes.filter(
        (column) => selected.includes(column.attribute_id) && !matches(column),
      )
    : [];
  const names = new Map<string, number>();
  for (const column of attributes) {
    const name = column.display_name.replace(/\s+/gu, " ").trim();
    names.set(name, (names.get(name) || 0) + 1);
  }
  const close = () => {
    if (disclosure.current) disclosure.current.open = false;
    summary.current?.focus();
  };
  const choice = (column: Column, outsideSearch = false) => {
    const checked = selected.includes(column.attribute_id);
    const disabled = !checked && selected.length >= maximum;
    const key = `${id}-${encodeURIComponent(column.attribute_id)}`;
    const duplicate =
      (names.get(column.display_name.replace(/\s+/gu, " ").trim()) || 0) > 1;
    const showId = duplicate || column.attribute_id !== column.display_name;
    return (
      <div key={column.attribute_id} className="metadata-column-choice">
        <label className="metadata-attribute-column-choice">
          <input
            type="checkbox"
            checked={checked}
            disabled={disabled}
            aria-labelledby={`${key}-name${duplicate ? ` ${key}-id` : ""}`}
            aria-describedby={
              [
                showId && !duplicate ? `${key}-id` : "",
                disabled ? `${id}-limit` : "",
              ]
                .filter(Boolean)
                .join(" ") || undefined
            }
            onChange={(event) => {
              const show = event.target.checked;
              if (!show && outsideSearch) {
                if (choices.current) choices.current.scrollTop = 0;
                search.current?.focus();
              }
              onChange((current) =>
                show
                  ? current.includes(column.attribute_id) ||
                    current.length >= maximum
                    ? current
                    : [...current, column.attribute_id]
                  : current.filter((value) => value !== column.attribute_id),
              );
            }}
          />
          <span>
            <span id={`${key}-name`}>{column.display_name}</span>
            {showId && <code id={`${key}-id`}>{column.attribute_id}</code>}
          </span>
        </label>
        {term && checked && !outsideSearch && onReveal && (
          <button
            type="button"
            aria-label={`Go to column: ${column.display_name} (${column.attribute_id})`}
            onClick={() => {
              if (disclosure.current) disclosure.current.open = false;
              onReveal(column.attribute_id);
            }}
          >
            Go to column
          </button>
        )}
      </div>
    );
  };
  return (
    <details
      className="metadata-column-disclosure"
      ref={disclosure}
      onKeyDown={(event) => {
        if (
          event.key === "Escape" &&
          !event.nativeEvent.isComposing &&
          disclosure.current?.open
        ) {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
      }}
    >
      <summary ref={summary}>Columns</summary>
      <div className="metadata-column-picker metadata-attribute-columns">
        {children && <div className="metadata-fixed-columns">{children}</div>}
        {searchable && (
          <>
            <div className="metadata-column-search">
              <label htmlFor={`${id}-search`}>Find attribute columns</label>
              <input
                id={`${id}-search`}
                ref={search}
                type="search"
                placeholder="Name or ID"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
              {query && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery("");
                    search.current?.focus();
                  }}
                >
                  Clear search
                </button>
              )}
            </div>
            {attributes.length > 0 && (
              <div className="metadata-column-count" aria-live="polite">
                <span>
                  {term
                    ? `${matching.length} ${matching.length === 1 ? "match" : "matches"} · `
                    : ""}
                  {selected.length} of {attributes.length} shown · maximum{" "}
                  {maximum}
                </span>
                {selected.length >= maximum && (
                  <span id={`${id}-limit`}>
                    Hide an attribute column to show another.
                  </span>
                )}
              </div>
            )}
          </>
        )}
        {status}
        {attributes.length > 0 && (
          <div className="metadata-column-choices" ref={choices}>
            {term && matching.length === 0 && (
              <p>No matching attributes. Try another name or ID.</p>
            )}
            <div
              className="metadata-column-choice-group"
              role="group"
              aria-label={
                term ? "Matching attribute columns" : "Attribute columns"
              }
            >
              {matching.map((column) => choice(column))}
            </div>
            {shownElsewhere.length > 0 && (
              <div
                className="metadata-column-choice-group metadata-columns-shown"
                role="group"
                aria-labelledby={`${id}-shown`}
              >
                <strong id={`${id}-shown`}>
                  Shown columns outside this search
                </strong>
                {shownElsewhere.map((column) => choice(column, true))}
              </div>
            )}
          </div>
        )}
      </div>
    </details>
  );
}
