import { useMemo, useState } from "react";
import type { MemberListSummary } from "./member-list-data";
import { canonicalMemberListExpression } from "./member-selection/selection-types";
import { memberExpressionSummary } from "./member-selection/selection-summary";
import { navigation } from "./member-selection/native-selection";
import {
  canComposeExpression,
  canComposeInputs,
  expressionChildren,
  expressionHeading,
  expressionSize,
  type SavedExpression,
} from "./member-list-composition";

/** Inspect the saved contract without mounting its authoring form or reads. */
export function MemberListDefinition({
  definition,
  current,
  contextError,
}: {
  definition: Record<string, unknown>;
  current: boolean;
  contextError: string;
}) {
  const [sourceOpen, setSourceOpen] = useState(false);
  const inputs = canComposeInputs(definition.parameters)
    ? definition.parameters
    : null;
  return (
    <section
      className="member-list-definition"
      aria-label="Member-list definition"
    >
      {contextError ? (
        <p role="alert">{contextError}</p>
      ) : !current ? (
        <p role="status">Checking the saved definition…</p>
      ) : null}
      <h4>Inputs</h4>
      {inputs === null ? (
        <p>
          Input declarations are available in the complete definition below.
        </p>
      ) : inputs.length === 0 ? (
        <p>This list has no inputs.</p>
      ) : (
        <div
          className="member-list-declarations"
          role={inputs.length > 8 ? "region" : undefined}
          aria-label={inputs.length > 8 ? "Saved inputs" : undefined}
          tabIndex={inputs.length > 8 ? 0 : undefined}
        >
          <table aria-label="Saved input declarations">
            <thead>
              <tr>
                <th scope="col">Input</th>
                <th scope="col">Type</th>
                <th scope="col">Required</th>
              </tr>
            </thead>
            <tbody>
              {inputs.map((input) => (
                <tr key={input.name}>
                  <th scope="row">{input.name}</th>
                  <td>{input.type}</td>
                  <td>{input.required ? "Yes" : "No"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <details
        className="member-list-definition-source"
        open={sourceOpen}
        onToggle={(event) => setSourceOpen(event.currentTarget.open)}
      >
        <summary>Complete definition as JSON</summary>
        {sourceOpen && <pre>{JSON.stringify(definition, null, 2)}</pre>}
      </details>
    </section>
  );
}

/** Presentation only. The fixed core still validates and evaluates saved criteria. */
export function savedCriteriaSummary(value: unknown): string | null {
  let nodes = 0;
  function describe(value: unknown, depth = 0): string {
    if (++nodes > 1000 || depth > 16 || !value || typeof value !== "object")
      throw new Error("Unrecognized criteria");
    const expression = value as Record<string, unknown>;
    if (expression.kind === "parameter") {
      if (typeof expression.name !== "string" || !expression.name)
        throw new Error("Unrecognized parameter");
      return `Members supplied by parameter “${expression.name}”`;
    }
    if (expression.kind === "union" || expression.kind === "intersection") {
      if (!Array.isArray(expression.items) || !expression.items.length)
        throw new Error("Unrecognized criteria");
      return `${expression.kind === "union" ? "Union" : "Intersection"} of (${expression.items.map((item) => describe(item, depth + 1)).join(") and (")})`;
    }
    if (expression.kind === "difference")
      return `(${describe(expression.source, depth + 1)}) excluding (${describe(expression.subtract, depth + 1)})`;
    if (expression.kind === "order") {
      // Validate the ordering fields through the existing inline grammar;
      // saved parameter references are described separately, never made inline.
      const order = canonicalMemberListExpression({
        ...expression,
        source: navigation("all", null),
      });
      if (order.kind !== "order") throw new Error("Unrecognized order");
      return `${describe(expression.source, depth + 1)} · ordered by ${order.by === "attribute" ? order.attributeId : order.by.replaceAll("_", " ")} ${order.direction}`;
    }
    const parsed = canonicalMemberListExpression(value);
    if (parsed.kind === "explicit")
      return `${parsed.memberIds.length} explicitly selected ${parsed.memberIds.length === 1 ? "member" : "members"}, in saved order`;
    return memberExpressionSummary(parsed);
  }
  try {
    return describe(value);
  } catch {
    return null;
  }
}

function LiteralMembers({ ids }: { ids: string[] }) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(0);
  const start = page * 100;
  const visible = open ? ids.slice(start, start + 100) : ids.slice(0, 5);
  const members = (
    <ol className="member-list-criteria-ids" start={open ? start + 1 : 1}>
      {visible.map((id, index) => (
        <li key={id}>
          <span className="member-list-criteria-position" aria-hidden="true">
            {(open ? start : 0) + index + 1}.
          </span>
          <span>{id}</span>
        </li>
      ))}
    </ol>
  );
  if (ids.length <= 5) return members;
  return (
    <>
      {!open && members}
      <details
        open={open}
        onToggle={(event) => setOpen(event.currentTarget.open)}
      >
        <summary>
          {open
            ? "Members in saved order"
            : `Show all ${ids.length.toLocaleString("en-US")} member IDs`}
        </summary>
        {open && (
          <>
            <div
              className="member-list-criteria-id-scroll"
              role="region"
              aria-label="Saved member IDs"
              tabIndex={0}
            >
              {members}
            </div>
            {ids.length > 100 && (
              <div
                className="member-list-criteria-pages"
                role="group"
                aria-label="Saved member IDs pages"
              >
                <span>
                  {start + 1}–{Math.min(start + 100, ids.length)} of{" "}
                  {ids.length.toLocaleString("en-US")}
                </span>
                <button
                  type="button"
                  disabled={page === 0}
                  onClick={() => setPage(page - 1)}
                >
                  Previous IDs
                </button>
                <button
                  type="button"
                  disabled={start + 100 >= ids.length}
                  onClick={() => setPage(page + 1)}
                >
                  Next IDs
                </button>
              </div>
            )}
          </>
        )}
      </details>
    </>
  );
}

function criteriaHeading(value: SavedExpression) {
  return value.kind === "explicit"
    ? `Selected members · ${(value.memberIds as string[]).length.toLocaleString("en-US")}`
    : expressionChildren(value).length || value.kind === "parameter"
      ? expressionHeading(value)
      : (savedCriteriaSummary(value) ?? expressionHeading(value));
}

function CriteriaNode({
  value,
  label,
  initiallyOpen,
}: {
  value: SavedExpression;
  label?: string;
  initiallyOpen: boolean;
}) {
  const children = expressionChildren(value);
  const [open, setOpen] = useState(initiallyOpen);
  const heading = criteriaHeading(value);
  const title = (
    <>
      {label && <span className="member-list-criteria-role">{label}</span>}
      <strong>{heading}</strong>
    </>
  );
  if (children.length)
    return (
      <li className="member-list-criteria-branch">
        <details
          open={open}
          onToggle={(event) => setOpen(event.currentTarget.open)}
        >
          <summary>{title}</summary>
          {open && (
            <ul>
              {children.map((child) => (
                <CriteriaNode
                  key={JSON.stringify(child.key)}
                  value={child.value}
                  label={child.label}
                  initiallyOpen={initiallyOpen}
                />
              ))}
            </ul>
          )}
        </details>
      </li>
    );
  return (
    <li className="member-list-criteria-leaf">
      <div>{title}</div>
      {value.kind === "explicit" ? (
        <LiteralMembers ids={value.memberIds as string[]} />
      ) : null}
    </li>
  );
}

function CriteriaContent({
  expression,
  compact,
}: {
  expression: unknown;
  compact: boolean;
}) {
  const [sourceOpen, setSourceOpen] = useState(false);
  const recognized = useMemo(
    () => canComposeExpression(expression),
    [expression],
  );
  const small =
    recognized && expressionSize(expression as SavedExpression).nodes <= 12;
  const content = (
    <>
      {recognized ? (
        <ul
          className="member-list-criteria-outline"
          aria-label="Selection criteria"
        >
          <CriteriaNode
            value={expression as SavedExpression}
            initiallyOpen={small}
          />
        </ul>
      ) : (
        <p>A readable summary is unavailable for these saved criteria.</p>
      )}
      {expression !== undefined && (
        <details
          className="member-list-criteria-source"
          open={sourceOpen}
          onToggle={(event) => setSourceOpen(event.currentTarget.open)}
        >
          <summary>Full criteria</summary>
          {sourceOpen && <pre>{JSON.stringify(expression, null, 2)}</pre>}
        </details>
      )}
    </>
  );
  return compact ? (
    <details className="member-list-criteria-disclosure">
      <summary>
        Saved criteria{" "}
        {recognized && (
          <strong>{criteriaHeading(expression as SavedExpression)}</strong>
        )}
      </summary>
      {content}
    </details>
  ) : (
    content
  );
}

export function MemberListCriteria({
  selected,
  compact = false,
}: {
  selected: MemberListSummary;
  compact?: boolean;
}) {
  return (
    <section
      className="member-list-criteria"
      data-presentation={compact ? "summary" : undefined}
      aria-label="Saved selection criteria"
    >
      <div className="member-list-identity">
        <span>
          <strong>Dimension</strong> {selected.dimensionId}
        </span>
        <span>
          <strong>List ID</strong> <code>{selected.listId}</code>
        </span>
        <span className="member-list-lifecycle">{selected.status}</span>
      </div>
      <CriteriaContent
        key={`${selected.listId}:${selected.stateToken}:${selected.canonicalDigest}`}
        expression={selected.definition?.expression}
        compact={compact}
      />
    </section>
  );
}
