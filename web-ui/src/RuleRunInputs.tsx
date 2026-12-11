import { useId } from "react";
import type { RuleRunOutcome } from "./application-rule-run";
import { selectionParameterLabel } from "./member-selection/selection-summary";
import { useViewMemory } from "./view-memory";
import "./rule-input-values.css";

const initialCount = 6;
const previewLength = 160;
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function inputText(value: unknown, listParameter: boolean) {
  if (
    listParameter &&
    (value === null || ["string", "boolean", "number"].includes(typeof value))
  )
    return selectionParameterLabel(value as string | boolean | number | null);
  if (typeof value === "string") return value || "Empty text";
  if (typeof value === "boolean") return value ? "True" : "False";
  if (value === null) return "No value (null)";
  return JSON.stringify(value, null, 2);
}

function InputValue({
  name,
  value,
  listParameter = false,
}: {
  name: string;
  value: unknown;
  listParameter?: boolean;
}) {
  const text = inputText(value, listParameter);
  if (text.length <= previewLength && text.split("\n").length <= 3)
    return <span className="run-input-value">{text}</span>;
  return (
    <details className="run-input-long">
      <summary aria-label={`Show full value for ${name}`}>
        <span className="run-input-preview">
          {text.slice(0, previewLength)}…
        </span>
        <span className="run-input-expand">Full value</span>
      </summary>
      <div className="run-input-value">{text}</div>
    </details>
  );
}

function ListInputs({
  name,
  parameters,
}: {
  name: string;
  parameters: Record<string, unknown>;
}) {
  const entries = Object.entries(parameters).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  const rows = (values: typeof entries) => (
    <dl className="run-input-list-values">
      {values.map(([parameter, input]) => (
        <div key={parameter}>
          <dt>{parameter}</dt>
          <dd>
            <InputValue
              name={`${name} / ${parameter}`}
              value={input}
              listParameter
            />
          </dd>
        </div>
      ))}
    </dl>
  );
  if (entries.length === 0)
    return <p className="run-input-members">No list inputs supplied</p>;
  return (
    <>
      {rows(entries.slice(0, 3))}
      {entries.length > 3 && (
        <details className="run-input-more">
          <summary>
            {entries.length - 3} more list{" "}
            {entries.length - 3 === 1 ? "input" : "inputs"}
          </summary>
          {rows(entries.slice(3))}
        </details>
      )}
    </>
  );
}

/** Original, validated run data only. Never resolve today's definition or list. */
export function RuleRunInputs({
  run,
  identity,
}: {
  run: RuleRunOutcome;
  identity: string;
}) {
  return (
    <RuleInputValues
      bindings={run.bindings}
      memberListPins={run.memberListPins}
      identity={identity}
    />
  );
}

/** Display supplied values without resolving or normalizing them. Execution
 * pins, when provided, must come from the caller's validated current outcome. */
export function RuleInputValues({
  bindings,
  memberListPins,
  identity,
  title = "Inputs used",
}: {
  bindings: RuleRunOutcome["bindings"];
  memberListPins?: RuleRunOutcome["memberListPins"];
  identity: string;
  title?: string;
}) {
  const [view, setView] = useViewMemory<{ expanded: boolean; query: string }>(
    identity,
    "task-rule-inputs",
    {
      expanded: false,
      query: "",
    },
  );
  const id = useId();
  const entries = Object.entries(bindings).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  const query = view.query.trim().toLowerCase();
  const matches = query
    ? entries.filter(([name]) => name.toLowerCase().includes(query))
    : entries;
  const shown =
    query || view.expanded ? matches : matches.slice(0, initialCount);
  return (
    <section className="task-run-inputs" aria-labelledby={id}>
      <header>
        <h4 id={id}>{title}</h4>
        {entries.length > 0 && (
          <span>
            {entries.length} {entries.length === 1 ? "input" : "inputs"}
          </span>
        )}
      </header>
      {entries.length > initialCount && (
        <label className="run-input-search">
          Find input
          <input
            type="search"
            value={view.query}
            placeholder="Input name"
            onChange={(event) =>
              setView((current) => ({ ...current, query: event.target.value }))
            }
          />
        </label>
      )}
      {entries.length === 0 ? (
        <p>No input parameters.</p>
      ) : (
        <>
          {query && (
            <p role="status">
              {matches.length} of {entries.length} inputs match
            </p>
          )}
          <dl className="run-input-rows">
            {shown.map(([name, value]) => {
              const list =
                record(value) &&
                typeof value.listId === "string" &&
                record(value.parameters) &&
                Object.keys(value).length === 2
                  ? { listId: value.listId, parameters: value.parameters }
                  : null;
              const pin = memberListPins?.find(
                (item) => item.parameter === name,
              );
              return (
                <div key={name} className={list ? "run-input-list" : undefined}>
                  <dt>{name}</dt>
                  <dd>
                    {list ? (
                      <>
                        <strong>{list.listId}</strong>
                        {pin && (
                          <p className="run-input-members">
                            {pin.dimensionId} · {pin.memberCount}{" "}
                            {pin.memberCount === 1 ? "member" : "members"} at
                            execution
                          </p>
                        )}
                        <ListInputs name={name} parameters={list.parameters} />
                      </>
                    ) : (
                      <InputValue name={name} value={value} />
                    )}
                  </dd>
                </div>
              );
            })}
          </dl>
          {!query && entries.length > initialCount && (
            <button
              type="button"
              aria-expanded={view.expanded}
              onClick={() =>
                setView((current) => ({
                  ...current,
                  expanded: !current.expanded,
                }))
              }
            >
              {view.expanded
                ? "Show fewer inputs"
                : `Show all ${entries.length} inputs`}
            </button>
          )}
        </>
      )}
    </section>
  );
}
