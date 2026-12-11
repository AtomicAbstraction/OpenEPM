import { useId, useLayoutEffect, useRef, useState } from "react";
import { editTextareaText, textareaText } from "./metadata-text";
import { useViewMemory } from "./view-memory";
import { exceedsAttributeTextLength } from "./attribute-value";

type ValueType = "Text" | "Decimal" | "Boolean" | "MemberReference";
const keys: Record<ValueType, string[]> = {
  Text: ["allowedValues", "maximumLength"],
  Decimal: ["minimum", "maximum"],
  Boolean: [],
  MemberReference: ["referenceDimensionId"],
};
const pageSize = 20;

// This recognizes an editable representation, not a valid definition. Python
// remains authoritative. Unsupported JSON stays editable verbatim instead of
// being rounded, flattened or silently repaired by a named field edit.
function fields(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    if (!value || Array.isArray(value) || typeof value !== "object")
      return null;
    const tokens =
      text.match(/"(?:\\.|[^"\\])*"|[{}[\],:]|[^\s{}[\],:]+/g) || [];
    let depth = 0;
    const names = new Set<string>();
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (token === "{" || token === "[") depth++;
      else if (token === "}" || token === "]") depth--;
      else if (depth === 1 && tokens[i + 1] === ":") {
        const name = JSON.parse(token) as string;
        if (names.has(name)) return null;
        names.add(name);
      } else if (/^-?\d/.test(token)) {
        const number = Number(token);
        if (!Number.isSafeInteger(number) || String(number) !== token)
          return null;
      }
    }
    if (
      Object.values(value).some(
        (entry) =>
          entry !== null &&
          typeof entry !== "string" &&
          typeof entry !== "number" &&
          !(
            Array.isArray(entry) &&
            entry.every((item) => typeof item === "string")
          ),
      )
    )
      return null;
    const result = value as Record<string, unknown>;
    if (result.allowedValues != null && !Array.isArray(result.allowedValues))
      return null;
    if (
      ["maximumLength", "minimum", "maximum", "referenceDimensionId"].some(
        (key) => Array.isArray(result[key]),
      )
    )
      return null;
    if (
      ["minimum", "maximum"].some(
        (key) => key in result && typeof result[key] !== "string",
      )
    )
      return null;
    if (
      result.referenceDimensionId != null &&
      typeof result.referenceDimensionId !== "string"
    )
      return null;
    return result;
  } catch {
    return null;
  }
}

export function AttributeConstraintsEditor({
  label,
  viewOwner,
  valueType,
  value,
  dimensions,
  disabled,
  readOnly = false,
  onChange,
}: {
  label: string;
  viewOwner: string;
  valueType: ValueType;
  value: string;
  dimensions: { dimension_id: string; name: string; status: string }[];
  disabled: boolean;
  readOnly?: boolean;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const draft = fields(value);
  const [rawOpen, setRawOpen] = useState(false);
  const [navigation, setNavigation] = useViewMemory<{
    page: number;
    query: string;
    foundIndex: number | null;
  }>(viewOwner, `attribute-choices:${label}`, {
    page: 0,
    query: "",
    foundIndex: null,
  });
  const { page, query, foundIndex } = navigation;
  const setPage = (page: number) =>
    setNavigation((current) => ({ ...current, page }));
  const setQuery = (query: string) =>
    setNavigation((current) => ({ ...current, query }));
  const setFoundIndex = (
    update: number | null | ((current: number | null) => number | null),
  ) =>
    setNavigation((current) => ({
      ...current,
      foundIndex:
        typeof update === "function" ? update(current.foundIndex) : update,
    }));
  const root = useRef<HTMLDivElement>(null);
  const focusChoice = useRef<number | "add" | null>(null);
  const revealChoice = useRef(false);
  const removedConstraint = useRef(false);
  const restorePosition = useRef(true);
  const choices = Array.isArray(draft?.allowedValues)
    ? (draft.allowedValues as string[])
    : null;
  const currentPage = Math.min(
    page,
    Math.max(0, Math.ceil((choices?.length || 0) / pageSize) - 1),
  );
  const start = currentPage * pageSize;
  const overLimitIndices =
    valueType === "Text"
      ? (choices || []).flatMap((entry, index) =>
          exceedsAttributeTextLength(entry, draft?.maximumLength)
            ? [index]
            : [],
        )
      : [];
  const lengthReason = `Exceeds the ${draft?.maximumLength}-character limit.`;
  function goToOverLimitValue() {
    const index = overLimitIndices[0];
    if (disabled || index === undefined) return;
    const nextPage = Math.floor(index / pageSize);
    focusChoice.current = index;
    revealChoice.current = true;
    setPage(nextPage);
    if (nextPage === currentPage) {
      focusValue(index, true);
      focusChoice.current = null;
      revealChoice.current = false;
    }
  }
  // Search is a presentation hint over the one ordered draft. It never filters
  // the editable rows, so changing a match cannot remove the active field.
  const needle = textareaText(query).toLowerCase();
  const matches = needle
    ? (choices || []).flatMap((entry, index) =>
        textareaText(entry).toLowerCase().includes(needle) ? [index] : [],
      )
    : [];
  const matchPosition = foundIndex === null ? -1 : matches.indexOf(foundIndex);
  function focusValue(index: number | "add", showFinder: boolean) {
    const field = root.current?.querySelector<HTMLElement>(
      `[data-choice="${index}"]`,
    );
    field?.focus();
    if (field && showFinder) {
      field.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      root.current
        ?.querySelector<HTMLElement>(".attribute-choice-find")
        ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      // At high zoom the finder and value may not fit together. The focused
      // value takes priority over the surrounding context in that case.
      const bounds = field.getBoundingClientRect();
      const topInset =
        parseFloat(
          getComputedStyle(document.documentElement).scrollPaddingTop,
        ) || 0;
      if (bounds.top < topInset || bounds.bottom > window.innerHeight)
        field.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    }
  }
  function findMatch(direction: 1 | -1) {
    if (disabled || !matches.length) return;
    const next =
      direction === 1
        ? (matches.find((index) => foundIndex === null || index > foundIndex) ??
          matches[0])
        : (matches.findLast(
            (index) => foundIndex === null || index < foundIndex,
          ) ?? matches[matches.length - 1]);
    const nextPage = Math.floor(next / pageSize);
    focusChoice.current = next;
    setFoundIndex(next);
    setPage(nextPage);
    if (nextPage === currentPage) {
      focusValue(next, true);
      focusChoice.current = null;
    }
  }
  useLayoutEffect(() => {
    if (restorePosition.current && (foundIndex === null || choices !== null)) {
      const field =
        foundIndex === null
          ? null
          : root.current?.querySelector<HTMLElement>(
              `[data-choice="${foundIndex}"]`,
            );
      const list = field?.closest("ol");
      if (field && list)
        list.scrollTop +=
          field.getBoundingClientRect().top -
          list.getBoundingClientRect().top -
          8;
      restorePosition.current = false;
    }
    if (removedConstraint.current) {
      const next =
        root.current?.querySelector<HTMLElement>("[data-remove-constraint]") ||
        root.current?.querySelector<HTMLElement>(
          ".attribute-constraint-fields input, .attribute-constraint-fields select, .attribute-constraint-json > summary",
        );
      next?.focus();
      removedConstraint.current = false;
    }
    if (focusChoice.current !== null) {
      focusValue(
        focusChoice.current,
        revealChoice.current || focusChoice.current === foundIndex,
      );
      focusChoice.current = null;
      revealChoice.current = false;
    }
  }, [value, currentPage]);
  function change(key: string, entry: unknown) {
    if (!draft || disabled || readOnly) return;
    const next = { ...draft };
    if (entry === undefined) delete next[key];
    else next[key] = entry;
    onChange(JSON.stringify(next));
  }
  function textField(key: string, title: string, wholeNumber = false) {
    const entry = draft?.[key];
    return (
      <label>
        <span>{title}</span>
        <input
          aria-label={`${label} ${title.toLowerCase()}`}
          inputMode={wholeNumber ? "numeric" : "decimal"}
          value={entry == null ? "" : String(entry)}
          placeholder="No limit"
          readOnly={readOnly}
          disabled={disabled}
          onChange={(event) => {
            const text = event.target.value;
            // Keep partial input in the same preserved draft. Never turn an
            // exact decimal into a JS number or discard an unfinished number.
            change(
              key,
              text === ""
                ? undefined
                : wholeNumber &&
                    /^(0|[1-9]\d*)$/.test(text) &&
                    Number.isSafeInteger(Number(text))
                  ? Number(text)
                  : text,
            );
          }}
        />
      </label>
    );
  }
  const additional = Object.keys(draft || {}).filter(
    (key) => !keys[valueType].includes(key),
  );
  const reference =
    draft?.referenceDimensionId == null
      ? ""
      : String(draft.referenceDimensionId);
  return (
    <div
      className="attribute-constraints"
      ref={root}
      onKeyDown={(event) => {
        if (
          !event.nativeEvent.isComposing &&
          event.key === "F3" &&
          query &&
          !disabled
        ) {
          event.preventDefault();
          findMatch(event.shiftKey ? -1 : 1);
        }
      }}
    >
      {draft ? (
        <>
          <div className="attribute-constraint-fields">
            {valueType === "Text" && (
              <>
                <label>
                  <span>Allowed text</span>
                  <select
                    aria-label={`${label} allowed text`}
                    value={choices ? "listed" : "any"}
                    disabled={disabled || readOnly}
                    onChange={(event) => {
                      change(
                        "allowedValues",
                        event.target.value === "listed" ? [] : undefined,
                      );
                      setPage(0);
                      setQuery("");
                      setFoundIndex(null);
                    }}
                  >
                    <option value="any">Any text</option>
                    <option value="listed">Value list</option>
                  </select>
                </label>
                {textField("maximumLength", "Maximum length", true)}
              </>
            )}
            {valueType === "Decimal" && (
              <>
                {textField("minimum", "Minimum")}
                {textField("maximum", "Maximum")}
              </>
            )}
            {valueType === "MemberReference" && (
              <label>
                <span>Reference dimension</span>
                <select
                  aria-label={`${label} reference dimension`}
                  value={reference}
                  disabled={disabled || readOnly}
                  onChange={(event) =>
                    change("referenceDimensionId", event.target.value)
                  }
                >
                  <option value="">Choose a dimension</option>
                  {reference &&
                    !dimensions.some(
                      (dimension) => dimension.dimension_id === reference,
                    ) && (
                      <option value={reference}>
                        {reference} — unavailable
                      </option>
                    )}
                  {dimensions.map((dimension) => (
                    <option
                      key={dimension.dimension_id}
                      value={dimension.dimension_id}
                    >
                      {dimension.name === dimension.dimension_id
                        ? dimension.name
                        : `${dimension.name} (${dimension.dimension_id})`}
                      {dimension.status === "Inactive" ? " — inactive" : ""}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          {valueType === "Boolean" && (
            <p className="attribute-constraint-hint">
              Values are True or False.
            </p>
          )}
          {valueType === "Text" && choices && (
            <div className="attribute-choices">
              <p id={`${id}-choices`} className="attribute-constraint-hint">
                {choices.length
                  ? `${choices.length} listed values. Spaces and line breaks are part of each value.`
                  : "No listed values yet. Any text is allowed until the list has a value."}
              </p>
              {overLimitIndices.length > 0 && (
                <div className="attribute-choice-limit-summary">
                  <span>
                    {overLimitIndices.length} listed{" "}
                    {overLimitIndices.length === 1
                      ? "value exceeds"
                      : "values exceed"}{" "}
                    the {String(draft?.maximumLength)}-character limit and
                    cannot be selected. Shorten the{" "}
                    {overLimitIndices.length === 1 ? "value" : "values"} or
                    increase the limit to make{" "}
                    {overLimitIndices.length === 1 ? "it" : "them"} available.
                  </span>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={goToOverLimitValue}
                  >
                    Go to value {overLimitIndices[0] + 1}
                  </button>
                </div>
              )}
              {(choices.length > pageSize || query) && (
                <div className="attribute-choice-find">
                  <label>
                    <span>Find a value</span>
                    <input
                      type="search"
                      aria-label={`${label} find a value`}
                      aria-describedby={`${id}-find-help`}
                      value={query}
                      disabled={disabled}
                      onChange={(event) => {
                        setQuery(event.target.value);
                        setFoundIndex(null);
                      }}
                      onKeyDown={(event) => {
                        if (
                          !event.nativeEvent.isComposing &&
                          event.key === "Enter"
                        ) {
                          event.preventDefault();
                          findMatch(event.shiftKey ? -1 : 1);
                        }
                      }}
                    />
                  </label>
                  <div className="attribute-choice-find-actions">
                    <button
                      type="button"
                      disabled={disabled || !matches.length}
                      onClick={() => findMatch(-1)}
                    >
                      Find previous
                    </button>
                    <button
                      type="button"
                      disabled={disabled || !matches.length}
                      onClick={() => findMatch(1)}
                    >
                      Find next
                    </button>
                    <span role="status" aria-label={`${label} value matches`}>
                      {query
                        ? matches.length
                          ? matchPosition < 0
                            ? `${matches.length} match${matches.length === 1 ? "" : "es"}`
                            : `Match ${matchPosition + 1} of ${matches.length}`
                          : "No matches"
                        : ""}
                    </span>
                  </div>
                  <span
                    id={`${id}-find-help`}
                    className="attribute-choice-find-hint"
                  >
                    Find keeps list order. Enter or F3 finds next; Shift
                    reverses.
                  </span>
                </div>
              )}
              <ol start={start + 1} aria-label={`${label} listed values`}>
                {choices.slice(start, start + pageSize).map((entry, offset) => {
                  const index = start + offset;
                  return (
                    <li key={index}>
                      <textarea
                        rows={1}
                        aria-label={`${label} allowed value ${index + 1}`}
                        aria-describedby={`${id}-choices${overLimitIndices.includes(index) ? ` ${id}-limit-${index}` : ""}`}
                        data-choice={index}
                        value={textareaText(entry)}
                        readOnly={readOnly}
                        disabled={disabled}
                        onChange={(event) =>
                          change(
                            "allowedValues",
                            choices.map((item, i) =>
                              i === index
                                ? editTextareaText(item, event.target.value)
                                : item,
                            ),
                          )
                        }
                      />
                      <button
                        type="button"
                        disabled={disabled || readOnly}
                        aria-label={`${label} remove value ${index + 1}`}
                        onClick={() => {
                          const next = choices.filter((_, i) => i !== index);
                          const focus = Math.min(index, next.length - 1);
                          focusChoice.current = focus < 0 ? "add" : focus;
                          setPage(Math.max(0, Math.floor(focus / pageSize)));
                          setFoundIndex((current) =>
                            current === null || current === index
                              ? null
                              : current > index
                                ? current - 1
                                : current,
                          );
                          change("allowedValues", next);
                        }}
                      >
                        Remove
                      </button>
                      {overLimitIndices.includes(index) && (
                        <small
                          id={`${id}-limit-${index}`}
                          className="attribute-choice-limit-reason"
                        >
                          {lengthReason}
                        </small>
                      )}
                    </li>
                  );
                })}
              </ol>
              <div className="attribute-choice-actions">
                <button
                  type="button"
                  data-choice="add"
                  disabled={disabled || readOnly || choices.length >= 1000}
                  onClick={() => {
                    focusChoice.current = choices.length;
                    setPage(Math.floor(choices.length / pageSize));
                    change("allowedValues", [...choices, ""]);
                  }}
                >
                  Add value
                </button>
                {choices.length > pageSize && (
                  <>
                    <button
                      type="button"
                      disabled={currentPage === 0}
                      onClick={() => setPage(currentPage - 1)}
                    >
                      Previous values
                    </button>
                    <span aria-live="polite">
                      {start + 1}–{Math.min(start + pageSize, choices.length)}{" "}
                      of {choices.length}
                    </span>
                    <button
                      type="button"
                      disabled={start + pageSize >= choices.length}
                      onClick={() => setPage(currentPage + 1)}
                    >
                      Next values
                    </button>
                  </>
                )}
              </div>
            </div>
          )}
          {additional.length > 0 && (
            <div className="attribute-constraint-additional">
              <p>
                Additional constraints retained from this draft. Edit JSON or
                remove a constraint.
              </p>
              {additional.map((key) => (
                <div key={key}>
                  <code>
                    {key}:{" "}
                    {Array.isArray(draft[key])
                      ? `${draft[key].length} values`
                      : JSON.stringify(draft[key])}
                  </code>
                  <button
                    type="button"
                    disabled={disabled || readOnly}
                    data-remove-constraint={key}
                    onClick={() => {
                      removedConstraint.current = true;
                      change(key, undefined);
                    }}
                  >
                    Remove {key}
                  </button>
                </div>
              ))}
            </div>
          )}
        </>
      ) : (
        <p className="attribute-constraint-hint">
          Edit this draft in JSON to use the named fields. Its contents are
          retained.
        </p>
      )}
      <details
        open={rawOpen || !draft}
        onToggle={(event) => setRawOpen(event.currentTarget.open)}
        className="attribute-constraint-json"
      >
        <summary>Edit JSON</summary>
        <textarea
          rows={2}
          aria-label={`${label} constraints`}
          value={value}
          readOnly={readOnly}
          disabled={disabled}
          onChange={(event) => {
            if (disabled || readOnly) return;
            setFoundIndex(null);
            onChange(event.target.value);
          }}
        />
      </details>
    </div>
  );
}
