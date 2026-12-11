import { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { exceedsAttributeTextLength } from "./attribute-value";
import { useWorkspaceDialog } from "./workspace-interaction";
import "./attribute-text-choices.css";

export function allowedAttributeTextValues(definition: {
  value_type: string;
  validation_constraints?: Record<string, unknown>;
}): string[] {
  const values = definition.validation_constraints?.allowedValues;
  return definition.value_type === "Text" && Array.isArray(values)
    ? values.filter((value): value is string => typeof value === "string")
    : [];
}

const pageSize = 8;
// Accessible names collapse whitespace. Escaping it keeps visually identical
// options distinguishable for both sighted and screen-reader users.
const exactText = (value: string) =>
  JSON.stringify(value).replace(
    /\s/gu,
    (character) =>
      `\\u${character.codePointAt(0)!.toString(16).padStart(4, "0")}`,
  );
const readable = (value: string) => value.replace(/\s+/gu, " ").trim();

/** Browse definition-owned strings; only explicit selection changes the draft. */
export function AttributeTextChoices({
  choices,
  maximumLength,
  value,
  name,
  context,
  disabled,
  onChange,
}: {
  choices: string[];
  maximumLength?: unknown;
  value: string | null;
  name: string;
  context: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const [openAt, setOpenAt] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const identity = JSON.stringify([name, context, choices, maximumLength]);
  const open = !disabled && openAt === identity;
  useLayoutEffect(() => {
    setOpenAt(null);
  }, [identity, disabled]);
  if (!choices.length) return null;
  return (
    <div
      className="attribute-text-choice-entry"
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <button
        type="button"
        ref={button}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpenAt(identity)}
      >
        Choose allowed value
      </button>
      <span>{choices.length.toLocaleString()} choices</span>
      {open &&
        createPortal(
          <ChoiceDialog
            choices={choices}
            maximumLength={maximumLength}
            value={value}
            name={name}
            context={context}
            onClose={() => setOpenAt(null)}
            onChange={(next) => {
              if (exceedsAttributeTextLength(next, maximumLength)) return;
              if (!disabled && next !== value && choices.includes(next))
                onChange(next);
              setOpenAt(null);
            }}
          />,
          document.body,
        )}
    </div>
  );
}

function ChoiceDialog({
  choices,
  maximumLength,
  value,
  name,
  context,
  onClose,
  onChange,
}: {
  choices: string[];
  maximumLength?: unknown;
  value: string | null;
  name: string;
  context: string;
  onClose: () => void;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const term = readable(query).toLocaleLowerCase();
  const matching = choices.filter((item) =>
    readable(item).toLocaleLowerCase().includes(term),
  );
  const currentPage = Math.min(
    page,
    Math.max(0, Math.ceil(matching.length / pageSize) - 1),
  );
  const first = currentPage * pageSize;
  const visible = matching.slice(first, first + pageSize);
  const unavailable = choices.filter((item) =>
    exceedsAttributeTextLength(item, maximumLength),
  ).length;
  const lengthReason = `Exceeds the ${maximumLength}-character limit.`;
  const counts = new Map<string, number>();
  for (const item of choices)
    counts.set(readable(item), (counts.get(readable(item)) || 0) + 1);
  const exactLabel = (item: string) =>
    !readable(item) ||
    (counts.get(readable(item)) || 0) > 1 ||
    item.trim() !== item;
  const interactionBlocked = useWorkspaceDialog(dialog, () => {
    search.current?.focus();
  });
  return (
    <dialog
      ref={dialog}
      inert={interactionBlocked || undefined}
      className="attribute-text-choice-dialog"
      aria-labelledby={`${id}-title`}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape") {
          event.preventDefault();
          if (!event.nativeEvent.isComposing) onClose();
        }
        if (event.key !== "Tab") return;
        const controls = Array.from(
          event.currentTarget.querySelectorAll<HTMLElement>(
            'button:not(:disabled), input:not(:disabled), [tabindex="0"]',
          ),
        );
        const firstControl = controls[0];
        const lastControl = controls.at(-1);
        if (event.shiftKey && document.activeElement === firstControl) {
          event.preventDefault();
          lastControl?.focus();
        } else if (!event.shiftKey && document.activeElement === lastControl) {
          event.preventDefault();
          firstControl?.focus();
        }
      }}
    >
      <header>
        <div>
          <p>{context}</p>
          <h2 id={`${id}-title`}>Choose {name}</h2>
        </div>
        <button type="button" onClick={onClose}>
          Cancel
        </button>
      </header>
      <div className="attribute-choice-current">
        <span>Current value</span>
        <span>
          {value === null ? "Not set" : value === "" ? "Empty text" : value}
        </span>
      </div>
      {unavailable > 0 && (
        <p className="attribute-choice-limit-note">
          {unavailable === choices.length
            ? `No listed values fit the ${maximumLength}-character limit. Update the attribute definition to make a choice available.`
            : `${unavailable} listed ${unavailable === 1 ? "value exceeds" : "values exceed"} the ${maximumLength}-character limit and ${unavailable === 1 ? "is" : "are"} unavailable.`}
        </p>
      )}
      <label className="attribute-choice-search">
        Find allowed values
        <input
          ref={search}
          type="search"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setPage(0);
          }}
        />
      </label>
      <div className="attribute-choice-results" aria-label="Allowed values">
        {visible.map((item, index) => {
          const overLimit = exceedsAttributeTextLength(item, maximumLength);
          const reasonId = `${id}-limit-${index}`;
          return (
            <button
              key={item}
              type="button"
              aria-pressed={value === item}
              aria-label={
                exactLabel(item)
                  ? exactText(item)
                  : overLimit
                    ? item
                    : undefined
              }
              aria-disabled={overLimit || undefined}
              aria-describedby={overLimit ? reasonId : undefined}
              onClick={() => {
                if (!overLimit) onChange(item);
              }}
            >
              <span>{item}</span>
              {value === item && <small>Current</small>}
              {exactLabel(item) && <code>{exactText(item)}</code>}
              {overLimit && (
                <small id={reasonId} className="attribute-choice-limit-reason">
                  {lengthReason}
                </small>
              )}
            </button>
          );
        })}
        {!matching.length && (
          <p>No allowed values match. Change your search.</p>
        )}
      </div>
      <footer>
        <span role="status">
          {matching.length
            ? `${first + 1}–${first + visible.length} of ${matching.length.toLocaleString()}`
            : "0 matches"}
        </span>
        {matching.length > pageSize && (
          <div>
            <button
              type="button"
              disabled={currentPage === 0}
              onClick={() => setPage(currentPage - 1)}
            >
              Previous
            </button>
            <button
              type="button"
              disabled={first + pageSize >= matching.length}
              onClick={() => setPage(currentPage + 1)}
            >
              Next
            </button>
          </div>
        )}
      </footer>
    </dialog>
  );
}
