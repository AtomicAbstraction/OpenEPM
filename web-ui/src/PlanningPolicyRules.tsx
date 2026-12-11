import { useEffect, useRef, useState } from "react";
import { ExactScopeSelector } from "./ExactScopeSelector";
import type { Rule } from "./planning-policy";
import type { ApplicationCatalog, ApplicationSummary } from "./types";

function matches(values: string[], query: string) {
  return (
    Boolean(query.trim()) &&
    values.some((value) =>
      value.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
    )
  );
}
function PolicyValues({
  values,
  query = "",
  noun = "values",
}: {
  values: string[];
  query?: string;
  noun?: string;
}) {
  return (
    <>
      {values.slice(0, 3).join(", ")}
      {values.length > 3 && (
        <details open={matches(values.slice(3), query) || undefined}>
          <summary>
            {values.length - 3} more {noun}
          </summary>
          <div>{values.slice(3).join(", ")}</div>
        </details>
      )}
    </>
  );
}
export function PolicyRuleSelection({
  rule,
  query = "",
}: {
  rule: Rule;
  query?: string;
}) {
  const lines = Object.entries(rule.memberSelectors).map(([axis, members]) => ({
    label: axis,
    values: members,
  }));
  if (rule.scenarioBound)
    lines.push({
      label: rule.scenarioBound.dimensionId,
      values: rule.scenarioBound.members,
    });
  if (rule.periodBound)
    lines.push({
      label: rule.periodBound.dimensionId,
      values: [
        `${rule.periodBound.startMemberId} through ${rule.periodBound.endMemberId}`,
      ],
    });
  if (rule.levelSelector)
    lines.push({
      label: rule.levelSelector.dimensionId,
      values: [
        `under ${rule.levelSelector.rootMemberId}, depth ${rule.levelSelector.depth}`,
      ],
    });
  const renderLine = (line: (typeof lines)[number], index: number) => (
    <li key={index}>
      {line.label}:{" "}
      <PolicyValues values={line.values} query={query} noun="members" />
    </li>
  );
  return (
    <ul className="policy-selection-lines">
      {lines.length ? (
        <>
          {lines.slice(0, 3).map(renderLine)}
          {lines.length > 3 && (
            <li>
              <details
                open={
                  matches(
                    lines
                      .slice(3)
                      .flatMap((line) => [line.label, ...line.values]),
                    query,
                  ) || undefined
                }
              >
                <summary>{lines.length - 3} more conditions</summary>
                <ul className="policy-selection-lines">
                  {lines.slice(3).map(renderLine)}
                </ul>
              </details>
            </li>
          )}
        </>
      ) : (
        <li>No member restriction</li>
      )}
    </ul>
  );
}

export function PlanningPolicyRuleTable({
  rules,
  locked = false,
  onOpen,
}: {
  rules: Rule[];
  locked?: boolean;
  onOpen?: (index: number, trigger: HTMLButtonElement) => void;
}) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const filtered = rules
    .map((rule, index) => ({ rule, index }))
    .filter(({ rule, index }) =>
      `${index + 1} ${JSON.stringify(rule)}`
        .toLocaleLowerCase()
        .includes(query.trim().toLocaleLowerCase()),
    );
  const start = Math.min(
    page * 25,
    Math.max(0, Math.ceil(filtered.length / 25) - 1) * 25,
  );
  return (
    <div className="policy-rule-catalogue">
      <div className="policy-rule-toolbar">
        <label>
          Find a rule
          <input
            type="search"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setPage(0);
            }}
          />
        </label>
        <span>
          {filtered.length} of {rules.length} rules
        </span>
      </div>
      <div
        className="react-grid-scroll"
        role="region"
        aria-label="Policy rules"
        tabIndex={0}
      >
        <table className="react-cube-grid policy-rule-grid">
          <thead>
            <tr>
              <th scope="col">Rule</th>
              <th scope="col">Decision</th>
              <th scope="col">Priority</th>
              <th scope="col">Work and duties</th>
              <th scope="col">Data selection</th>
              <th scope="col">Rule dates</th>
              {onOpen && <th scope="col">Edit</th>}
            </tr>
          </thead>
          <tbody>
            {filtered.slice(start, start + 25).map(({ rule, index }) => (
              <tr key={index}>
                <th scope="row">
                  {rule.ruleId || `Unnamed rule ${index + 1}`}
                </th>
                <td>
                  <span
                    className={`policy-decision policy-decision-${rule.effect.toLowerCase()}`}
                  >
                    {rule.effect}
                  </span>
                </td>
                <td className="policy-priority">{rule.priority}</td>
                <td>
                  <div className="policy-rule-actions">
                    {rule.actions.length ? (
                      <PolicyValues
                        values={rule.actions}
                        query={query}
                        noun="actions"
                      />
                    ) : (
                      "No actions"
                    )}
                  </div>
                  <ul className="policy-selection-lines">
                    {rule.workflowRoles.slice(0, 3).map((duty, i) => (
                      <li key={i}>{duty}</li>
                    ))}
                    {!rule.workflowRoles.length && <li>No duties selected</li>}
                  </ul>
                </td>
                <td>
                  <PolicyRuleSelection rule={rule} query={query} />
                </td>
                <td>
                  {rule.effectiveFrom || rule.effectiveTo ? (
                    <>
                      <span className="policy-date">
                        {rule.effectiveFrom || "Policy start"}
                      </span>
                      <br />
                      through{" "}
                      <span className="policy-date">
                        {rule.effectiveTo || "Policy end"}
                      </span>
                    </>
                  ) : (
                    "Policy dates"
                  )}
                </td>
                {onOpen && (
                  <td>
                    <button
                      type="button"
                      disabled={locked}
                      aria-label={`Edit rule ${rule.ruleId || index + 1}`}
                      onClick={(event) => onOpen(index, event.currentTarget)}
                    >
                      Edit
                    </button>
                  </td>
                )}
              </tr>
            ))}
            {!filtered.length && (
              <tr>
                <td colSpan={onOpen ? 7 : 6}>No rules match this search.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {filtered.length > 25 && (
        <div className="workspace-window-controls">
          <span>
            {start + 1}–{Math.min(start + 25, filtered.length)} of{" "}
            {filtered.length} matching rules
          </span>
          <button
            type="button"
            disabled={start === 0}
            onClick={() => setPage(start / 25 - 1)}
          >
            Previous rules
          </button>
          <button
            type="button"
            disabled={start + 25 >= filtered.length}
            onClick={() => setPage(start / 25 + 1)}
          >
            Next rules
          </button>
        </div>
      )}
    </div>
  );
}

export function PlanningPolicyRuleEditor({
  app,
  catalog,
  rule,
  index,
  count,
  update,
  onBack,
  onRemove,
  onAdvanced,
}: {
  app: ApplicationSummary;
  catalog: ApplicationCatalog;
  rule: Rule;
  index: number;
  count: number;
  update: (change: Partial<Rule>) => void;
  onBack: () => void;
  onRemove: () => void;
  onAdvanced: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  return (
    <section
      className="policy-rule-editor"
      aria-label={`Editing rule ${index + 1}`}
    >
      <div className="section-heading-row">
        <h3 ref={heading} tabIndex={-1}>
          Rule {index + 1} of {count}
        </h3>
        <button type="button" onClick={onBack}>
          All rules
        </button>
      </div>
      <div className="policy-rule-identity">
        <label className="form-field">
          Rule ID
          <input
            value={rule.ruleId}
            onChange={(e) => update({ ruleId: e.target.value })}
          />
        </label>
        <label className="form-field">
          Effect
          <select
            aria-label="Effect"
            value={rule.effect}
            onChange={(e) =>
              update({ effect: e.target.value as Rule["effect"] })
            }
          >
            <option>Allow</option>
            <option>Deny</option>
          </select>
        </label>
        <label className="form-field">
          Priority
          <input
            type="number"
            min={0}
            max={10000}
            value={rule.priority}
            onChange={(e) => update({ priority: e.target.valueAsNumber })}
          />
        </label>
      </div>
      <p className="policy-rule-note">
        The highest matching priority applies. Conflicting Allow and Deny rules
        at that priority are invalid.
      </p>
      <div className="policy-rule-work">
        <label className="form-field">
          Write actions (comma-separated)
          <textarea
            aria-label="Write actions (comma-separated)"
            rows={2}
            value={rule.actions.join(", ")}
            onChange={(e) =>
              update({
                actions: e.target.value.split(",").map((s) => s.trim()),
              })
            }
          />
        </label>
        <label className="form-field">
          Workflow duty IDs (comma-separated)
          <textarea
            aria-label="Workflow duty IDs (comma-separated)"
            rows={2}
            value={rule.workflowRoles.join(", ")}
            onChange={(e) =>
              update({
                workflowRoles: e.target.value.split(",").map((s) => s.trim()),
              })
            }
          />
        </label>
      </div>
      <section className="policy-rule-data" aria-label="Rule data selection">
        <h4>Data selection</h4>
        <PolicyRuleSelection rule={rule} />
        {Boolean(
          catalog.functions["metadata.dimension.list"] &&
            catalog.functions["metadata.member.list"],
        ) &&
        Object.values(rule.memberSelectors).every((ids) => ids.length === 1) ? (
          <ExactScopeSelector
            app={app}
            catalog={catalog}
            value={Object.fromEntries(
              Object.entries(rule.memberSelectors).map(([k, v]) => [k, v[0]]),
            )}
            onChange={(scope) =>
              update({
                memberSelectors: Object.fromEntries(
                  Object.entries(scope).map(([k, v]) => [k, [v]]),
                ),
              })
            }
          />
        ) : null}
        {(Object.values(rule.memberSelectors).some((ids) => ids.length !== 1) ||
          rule.scenarioBound ||
          rule.periodBound ||
          rule.levelSelector) && (
          <button type="button" onClick={onAdvanced}>
            Edit full rule definitions
          </button>
        )}
      </section>
      <div className="policy-rule-work">
        <label className="form-field">
          Rule effective from
          <input
            type="date"
            value={rule.effectiveFrom ?? ""}
            onChange={(e) => update({ effectiveFrom: e.target.value || null })}
          />
        </label>
        <label className="form-field">
          Rule effective through
          <input
            type="date"
            value={rule.effectiveTo ?? ""}
            onChange={(e) => update({ effectiveTo: e.target.value || null })}
          />
        </label>
      </div>
      <p className="policy-rule-note">
        Leave rule dates empty to use the policy’s dates.
      </p>
      {count > 1 && (
        <button type="button" className="danger" onClick={onRemove}>
          Remove rule {index + 1}
        </button>
      )}
    </section>
  );
}
