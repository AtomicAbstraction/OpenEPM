import { useId, useRef, useState, type CSSProperties } from "react";
import type { ApplicationCatalog, ApplicationSummary } from "./types";
import type { MetadataHierarchy } from "./metadata-hierarchies";
import {
  MemberListExpressionFields,
  type ListAttribute,
} from "./MemberListExpressionFields";
import {
  validEditorFields,
  expressionAt,
  expressionChildren,
  expressionHeading,
  expressionKinds,
  expressionSize,
  listInputTypes,
  newSavedExpression,
  referencesInput,
  renameInputs,
  inputNameErrors,
  replaceExpression,
  type ExpressionPath,
  type ListInput,
  type SavedExpression,
} from "./member-list-composition";

export function MemberListComposer({
  app,
  catalog,
  dimensionId,
  dimensionName,
  enabled,
  expression,
  inputs,
  hierarchies,
  attributes,
  onChange,
  onInputsChange,
  onDraftChange,
}: {
  app: ApplicationSummary;
  catalog: ApplicationCatalog;
  dimensionId: string;
  dimensionName: string;
  enabled: boolean;
  expression: SavedExpression;
  inputs: ListInput[];
  hierarchies: MetadataHierarchy[];
  attributes: ListAttribute[];
  onChange: (value: SavedExpression) => void;
  onInputsChange: (value: ListInput[]) => void;
  onDraftChange: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const inputId = useId();
  const [pendingNames, setPendingNames] = useState<string[] | null>(null);
  const names = pendingNames ?? inputs.map((input) => input.name);
  const nameErrors = inputNameErrors(names);
  function updateInputs(nextInputs: ListInput[], nextNames = names) {
    onDraftChange();
    if (inputNameErrors(nextNames).some(Boolean)) {
      setPendingNames(nextNames);
      if (nextInputs !== inputs) onInputsChange(nextInputs);
      return;
    }
    const renamed = new Map(
      nextInputs.map((input, index) => [input.name, nextNames[index]]),
    );
    setPendingNames(null);
    onChange(renameInputs(expression, renamed));
    onInputsChange(
      nextInputs.map((input, index) => ({ ...input, name: nextNames[index] })),
    );
  }
  const [path, setPath] = useState<ExpressionPath>([]);
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const [error, setError] = useState("");
  const active = expressionAt(expression, path);
  const pathKey = JSON.stringify(path);
  const parts = expressionChildren(active);
  const allParts = expressionChildren(expression);
  function replace(value: SavedExpression, nextPath = path) {
    const next = replaceExpression(expression, path, value);
    const size = expressionSize(next);
    if (size.nodes > 1000 || size.depth > 16) {
      setError(
        "This selection has reached its structure limit. Simplify a group before adding another part.",
      );
      return;
    }
    setError("");
    onChange(next);
    setPath(nextPath);
  }
  function select(next: ExpressionPath) {
    if (validEditorFields(root.current)) {
      setPath(next);
      setError("");
    }
  }
  function wrap(kind: string) {
    if (!validEditorFields(root.current)) return;
    const value = newSavedExpression(kind, active);
    const next =
      kind === "difference"
        ? [...path, "subtract"]
        : kind === "order"
          ? path
          : [...path, "items", (value.items as unknown[]).length - 1];
    replace(value, next);
  }
  function outline(
    value: SavedExpression,
    at: ExpressionPath,
    label: string,
    depth: number,
  ) {
    const key = JSON.stringify(at);
    const children = expressionChildren(value);
    const closed = collapsed.has(key);
    return (
      <li key={key}>
        <div
          className={`member-list-outline-row${key === pathKey ? " is-active" : ""}`}
          style={{ "--selection-depth": Math.min(depth, 4) } as CSSProperties}
        >
          {children.length ? (
            <button
              type="button"
              className="member-list-fold"
              aria-label={`${closed ? "Expand" : "Collapse"} ${label} ${expressionHeading(value)}`}
              aria-expanded={!closed}
              onClick={() =>
                setCollapsed((current) => {
                  const next = new Set(current);
                  if (next.has(key)) next.delete(key);
                  else next.add(key);
                  return next;
                })
              }
            >
              {closed ? "▸" : "▾"}
            </button>
          ) : (
            <span className="member-list-fold" aria-hidden="true" />
          )}
          <button
            type="button"
            className="member-list-outline-select"
            aria-current={key === pathKey ? "true" : undefined}
            onClick={() => select(at)}
          >
            {label && <span className="member-list-part-label">{label}</span>}
            <span>{expressionHeading(value)}</span>
          </button>
          {key === pathKey && (
            <span className="member-list-editing">Editing</span>
          )}
        </div>
        {!!children.length && !closed && (
          <ol>
            {children.map((child) =>
              outline(
                child.value,
                [...at, ...child.key],
                child.label,
                depth + 1,
              ),
            )}
          </ol>
        )}
      </li>
    );
  }
  function move(index: number, offset: number) {
    if (!validEditorFields(root.current)) return;
    const items = [...(active.items as SavedExpression[])];
    const destination = index + offset;
    [items[index], items[destination]] = [items[destination], items[index]];
    replace({ ...active, items });
  }
  const group = active.kind === "union" || active.kind === "intersection";
  return (
    <div ref={root} className="member-list-composer">
      {error && <p role="alert">{error}</p>}
      {!!allParts.length && (
        <nav className="member-list-outline" aria-label="Selection structure">
          <ol>{outline(expression, [], "", 0)}</ol>
        </nav>
      )}
      <section
        className={allParts.length ? "member-list-focused-part" : undefined}
        aria-label="Edit selection part"
      >
        {!!allParts.length && <h4>{expressionHeading(active)}</h4>}
        {!parts.length && (
          <label>
            Selection method
            <select
              value={String(active.kind)}
              onChange={(event) => {
                // Choosing another method explicitly replaces this part,
                // including any unfinished field within it.
                replace(newSavedExpression(event.target.value));
              }}
            >
              {expressionKinds
                .filter(
                  ([kind]) =>
                    !["union", "intersection", "difference", "order"].includes(
                      kind,
                    ),
                )
                .map(([kind, label]) => (
                  <option key={kind} value={kind}>
                    {label}
                  </option>
                ))}
            </select>
          </label>
        )}
        {group && (
          <label>
            Combine these parts
            <select
              value={String(active.kind)}
              onChange={(event) =>
                replace({ ...active, kind: event.target.value })
              }
            >
              <option value="union">Include members from any part</option>
              <option value="intersection">
                Keep members present in every part
              </option>
            </select>
          </label>
        )}
        <MemberListExpressionFields
          key={pathKey + ":" + String(active.kind)}
          app={app}
          catalog={catalog}
          dimensionId={dimensionId}
          dimensionName={dimensionName}
          enabled={enabled}
          expression={active}
          inputs={inputs}
          hierarchies={hierarchies}
          attributes={attributes}
          onChange={(value) => replace(value)}
          onDraftChange={onDraftChange}
        />
        {!!parts.length && (
          <ol className="member-list-part-actions">
            {parts.map((part, index) => (
              <li key={JSON.stringify(part.key)}>
                <button
                  type="button"
                  className="member-list-part-open"
                  onClick={() => select([...path, ...part.key])}
                >
                  {part.label} {expressionHeading(part.value)}
                </button>
                {group && (
                  <span className="member-list-part-tools">
                    <button
                      type="button"
                      disabled={index === 0}
                      aria-label={`Move part ${index + 1} up`}
                      onClick={() => move(index, -1)}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      disabled={index === parts.length - 1}
                      aria-label={`Move part ${index + 1} down`}
                      onClick={() => move(index, 1)}
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove part ${index + 1}`}
                      onClick={() => {
                        if (!validEditorFields(root.current)) return;
                        const remaining = (
                          active.items as SavedExpression[]
                        ).filter((_, i) => i !== index);
                        replace(
                          remaining.length === 1
                            ? remaining[0]
                            : { ...active, items: remaining },
                        );
                      }}
                    >
                      Remove
                    </button>
                  </span>
                )}
              </li>
            ))}
          </ol>
        )}
        {group && (
          <button
            type="button"
            disabled={parts.length >= 64}
            onClick={() => {
              if (validEditorFields(root.current))
                replace(
                  {
                    ...active,
                    items: [
                      ...(active.items as SavedExpression[]),
                      newSavedExpression("explicit"),
                    ],
                  },
                  [...path, "items", parts.length],
                );
            }}
          >
            Add selection part
          </button>
        )}
        {active.kind === "order" && (
          <button
            type="button"
            onClick={() => {
              if (validEditorFields(root.current))
                replace(active.source as SavedExpression);
            }}
          >
            Remove ordering
          </button>
        )}
        {active.kind === "difference" && (
          <button
            type="button"
            onClick={() => {
              if (validEditorFields(root.current))
                replace(active.source as SavedExpression);
            }}
          >
            Remove exclusion
          </button>
        )}
        <div
          className="member-list-compose-actions"
          aria-label="Extend this selection"
        >
          <span>With this selection</span>
          <button type="button" onClick={() => wrap("union")}>
            Combine with…
          </button>
          <button type="button" onClick={() => wrap("intersection")}>
            Keep in common with…
          </button>
          <button type="button" onClick={() => wrap("difference")}>
            Exclude…
          </button>
          <button type="button" onClick={() => wrap("order")}>
            Order…
          </button>
        </div>
      </section>
      <details
        className="member-list-inputs"
        open={inputs.length > 0 || active.kind === "parameter" || undefined}
      >
        <summary>
          Inputs{inputs.length ? ` · ${inputs.length}` : " · none"}
        </summary>
        <p>
          Inputs are supplied when someone uses this list. A Member input can be
          used as a selection part.
        </p>
        {inputs.map((input, index) => {
          const referenced = referencesInput(expression, input.name);
          return (
            <div className="member-list-input-row" key={index}>
              <label>
                Input {index + 1} name
                <input
                  value={names[index]}
                  required
                  aria-invalid={Boolean(nameErrors[index]) || undefined}
                  aria-describedby={
                    nameErrors[index] ? `${inputId}-${index}-error` : undefined
                  }
                  ref={(element) =>
                    element?.setCustomValidity(nameErrors[index])
                  }
                  onChange={(event) =>
                    updateInputs(
                      inputs,
                      names.map((name, i) =>
                        i === index ? event.target.value : name,
                      ),
                    )
                  }
                />
              </label>
              <label>
                Input {index + 1} type
                <select
                  value={input.type}
                  onChange={(event) =>
                    updateInputs(
                      inputs.map((item, i) =>
                        i === index
                          ? {
                              ...item,
                              type: event.target.value as ListInput["type"],
                            }
                          : item,
                      ),
                    )
                  }
                >
                  {listInputTypes.map((type) => (
                    <option
                      key={type}
                      disabled={referenced && type !== "Member"}
                    >
                      {type}
                    </option>
                  ))}
                </select>
              </label>
              <label className="member-list-required">
                <input
                  type="checkbox"
                  checked={input.required}
                  onChange={(event) =>
                    updateInputs(
                      inputs.map((item, i) =>
                        i === index
                          ? { ...item, required: event.target.checked }
                          : item,
                      ),
                    )
                  }
                />
                Required
              </label>
              <button
                type="button"
                disabled={referenced}
                title={
                  referenced
                    ? "Change the selection part that uses this input before removing it."
                    : undefined
                }
                onClick={() =>
                  updateInputs(
                    inputs.filter((_, i) => i !== index),
                    names.filter((_, i) => i !== index),
                  )
                }
              >
                Remove input {index + 1}
              </button>
              {nameErrors[index] && (
                <small
                  className="member-list-field-error"
                  id={`${inputId}-${index}-error`}
                >
                  {nameErrors[index]}
                </small>
              )}
              {referenced && (
                <span className="member-list-field-hint">
                  Used in selection
                </span>
              )}
            </div>
          );
        })}
        <button
          type="button"
          disabled={inputs.length >= 100}
          onClick={() => {
            let next = 1;
            while (
              inputs.some((input) => input.name === `Input${next}`) ||
              names.includes(`Input${next}`)
            )
              next++;
            updateInputs(
              [
                ...inputs,
                { name: `Input${next}`, type: "Member", required: true },
              ],
              [...names, `Input${next}`],
            );
          }}
        >
          Add input
        </button>
      </details>
    </div>
  );
}
