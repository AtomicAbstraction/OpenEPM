import { useId, useMemo, useState } from "react";
import { resultCoordinates } from "./result-coordinates";
import type { PythonTestImpact } from "./python-test-impact";

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
function bindingValue(value: unknown): string {
  if (value === undefined || value === null || value === "")
    return "Not provided";
  if (typeof value === "boolean") return value ? "True" : "False";
  if (typeof value === "string" || typeof value === "number")
    return String(value);
  if (Array.isArray(value))
    return value.length
      ? value.every(
          (item) => typeof item === "string" || typeof item === "number",
        )
        ? value.join(", ")
        : `${value.length} selected values`
      : "No selected values";
  const structured = object(value);
  if (!structured) return "Structured value";
  if (typeof structured.listId === "string" && structured.listId)
    return `Saved selection: ${structured.listId}`;
  if (
    typeof structured.dimensionId === "string" &&
    typeof structured.memberId === "string"
  )
    return `${structured.dimensionId}: ${structured.memberId}`;
  return "Structured value";
}
function ImpactCell({ value }: { value: unknown }) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(0);
  const cell = object(value);
  if (cell?.present === false) return <span>Not present</span>;
  if (cell?.present !== true) return <span>Unrecognized value</span>;
  if (cell.kind === "text" && typeof cell.text === "string")
    return (
      <span className="python-impact-text">
        Text: <q>{cell.text}</q>
      </span>
    );
  if (
    cell.kind === "line-detail" &&
    typeof cell.amount === "string" &&
    Array.isArray(cell.items)
  )
    return (
      <details
        open={open}
        onToggle={(event) => setOpen(event.currentTarget.open)}
      >
        <summary>
          Detail total: {cell.amount} ({cell.items.length} lines)
        </summary>
        {open && (
          <>
            <ul>
              {cell.items
                .slice(page * 100, (page + 1) * 100)
                .map((item, index) => {
                  const line = object(item);
                  return (
                    <li key={index}>
                      {typeof line?.description === "string"
                        ? line.description
                        : "Unrecognized detail"}
                      : {typeof line?.amount === "string" ? line.amount : "—"}
                    </li>
                  );
                })}
            </ul>
            <button
              disabled={page === 0}
              onClick={() => setPage((value) => value - 1)}
            >
              Previous detail lines
            </button>
            <button
              disabled={(page + 1) * 100 >= cell.items.length}
              onClick={() => setPage((value) => value + 1)}
            >
              Next detail lines
            </button>
          </>
        )}
      </details>
    );
  if (
    (cell.kind === undefined || cell.kind === "numeric") &&
    typeof cell.amount === "string"
  ) {
    const unit = object(cell.outputUnit);
    if (
      cell.outputUnit !== undefined &&
      (typeof unit?.dimensionId !== "string" ||
        !unit.dimensionId ||
        typeof unit.memberId !== "string" ||
        !unit.memberId ||
        cell.valueType === "RatioLiteral")
    )
      return <span>Unrecognized value</span>;
    return (
      <span>
        {cell.amount}
        {cell.valueType === "RatioLiteral" ? " (ratio)" : ""}
        {unit ? ` (${unit.dimensionId}: ${unit.memberId})` : ""}
      </span>
    );
  }
  return <span>Unrecognized value</span>;
}

function ResultContext({
  context,
  id,
}: {
  context: ReturnType<typeof resultCoordinates>;
  id: string;
}) {
  if (!context.shared.length) return null;
  return (
    <dl id={id} className="python-result-context">
      {context.shared.map(([dimension, member]) => (
        <div key={dimension}>
          <dt>{dimension}</dt>
          <dd>{member}</dd>
        </div>
      ))}
    </dl>
  );
}
type CalculatedRow = {
  members: Record<string, string>;
  value: { type: "AmountLiteral" | "RatioLiteral"; decimal: string };
};
function CalculatedValues({
  rows,
  evaluation,
  page,
  onPageChange,
}: {
  rows: CalculatedRow[];
  evaluation: string;
  page: number;
  onPageChange: (page: number) => void;
}) {
  const context = useMemo(() => resultCoordinates(rows), [rows]);
  const contextId = useId();
  return (
    <>
      <p>
        {rows.length} calculated {rows.length === 1 ? "value" : "values"} ·{" "}
        {evaluation} · no persisted result
      </p>
      {rows.length ? (
        <>
          <ResultContext context={context} id={contextId} />
          <div
            className="react-grid-scroll"
            role="region"
            aria-label="Calculated test values scroll area"
            tabIndex={0}
          >
            <table
              className="react-cube-grid python-result-grid"
              aria-describedby={context.shared.length ? contextId : undefined}
            >
              <caption>Calculated test values</caption>
              <thead>
                <tr>
                  {context.varying.map((dimension) => (
                    <th
                      key={dimension}
                      scope="col"
                      className="python-result-axis"
                    >
                      {dimension}
                    </th>
                  ))}
                  <th scope="col" className="python-result-number">
                    Value
                  </th>
                  <th scope="col" className="python-result-label">
                    Unit
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.slice(page * 50, (page + 1) * 50).map((row, index) => (
                  <tr key={page * 50 + index}>
                    {context.varying.map((dimension) => (
                      <th key={dimension} scope="row">
                        {Object.hasOwn(row.members, dimension)
                          ? row.members[dimension]
                          : "Not specified"}
                      </th>
                    ))}
                    <td className="numeric python-result-number">
                      {row.value.decimal}
                    </td>
                    <td className="python-result-label">
                      {row.value.type === "RatioLiteral" ? "ratio" : "amount"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {rows.length > 50 && (
            <nav
              aria-label="Calculated values pages"
              className="python-result-pages"
            >
              <span>
                Values {page * 50 + 1}–{Math.min((page + 1) * 50, rows.length)}{" "}
                of {rows.length}
              </span>
              <button
                disabled={page === 0}
                onClick={() => onPageChange(page - 1)}
              >
                Previous calculated values
              </button>
              <button
                disabled={(page + 1) * 50 >= rows.length}
                onClick={() => onPageChange(page + 1)}
              >
                Next calculated values
              </button>
            </nav>
          )}
        </>
      ) : (
        <p>No calculated values were returned for this selection.</p>
      )}
    </>
  );
}

function DefinitionImpact({ value }: { value: unknown }) {
  const [page, setPage] = useState(0);
  const [pagedResult, setPagedResult] = useState(value);
  if (pagedResult !== value) {
    setPagedResult(value);
    setPage(0);
  }
  const result = object(value);
  if (!result) return null;
  const kind = result.kind;
  if (
    !["ApplicationRule", "MemberList", "CalculatedMember"].includes(
      String(kind),
    ) ||
    typeof result.definitionId !== "string" ||
    !result.definitionId
  )
    return (
      <p role="alert">The definition result is unavailable for display.</p>
    );
  let content;
  if (kind === "MemberList") {
    if (
      !Array.isArray(result.memberIds) ||
      result.memberIds.length > 100000 ||
      result.memberCount !== result.memberIds.length ||
      !result.memberIds.every((id) => typeof id === "string")
    )
      return <p role="alert">The tested member selection is incomplete.</p>;
    content = (
      <>
        <p>
          {result.memberCount} selected members · {String(result.dimensionId)}
        </p>
        <ul>
          {result.memberIds.slice(page * 100, (page + 1) * 100).map((id) => (
            <li key={id}>{id}</li>
          ))}
        </ul>
        {result.memberIds.length === 0 && (
          <p>No members were returned for this selection.</p>
        )}
        {result.memberIds.length > 100 && (
          <nav
            aria-label="Tested members pages"
            className="python-result-pages"
          >
            <span>
              Members {page * 100 + 1}–
              {Math.min((page + 1) * 100, result.memberIds.length)} of{" "}
              {result.memberIds.length}
            </span>
            <button
              disabled={page === 0}
              onClick={() => setPage((value) => value - 1)}
            >
              Previous tested members
            </button>
            <button
              disabled={(page + 1) * 100 >= result.memberIds.length}
              onClick={() => setPage((value) => value + 1)}
            >
              Next tested members
            </button>
          </nav>
        )}
      </>
    );
  } else if (kind === "CalculatedMember") {
    if (
      result.persisted !== false ||
      !Array.isArray(result.rows) ||
      result.rows.length > 100000 ||
      result.rowCount !== result.rows.length ||
      !result.rows.every((value) => {
        const row = object(value),
          amount = object(row?.value);
        return (
          row &&
          object(row.members) &&
          Object.values(row.members as object).every(
            (member) => typeof member === "string",
          ) &&
          typeof amount?.decimal === "string" &&
          ["AmountLiteral", "RatioLiteral"].includes(String(amount.type))
        );
      })
    )
      return <p role="alert">The tested calculation result is incomplete.</p>;
    content = (
      <CalculatedValues
        rows={result.rows as CalculatedRow[]}
        evaluation={String(result.evaluation)}
        page={page}
        onPageChange={setPage}
      />
    );
  }
  const bindings = object(result.bindings) ?? {};
  const kindLabel =
    kind === "ApplicationRule"
      ? "Calculation rule"
      : kind === "MemberList"
        ? "Saved selection"
        : "Calculated member";
  return (
    <section aria-label="Test result">
      <h5>{kindLabel} test result</h5>
      {content}
      {Object.keys(bindings).length > 0 && (
        <section aria-label="Tested rule parameters">
          <h6>Tested rule parameters</h6>
          <table className="react-cube-grid">
            <thead>
              <tr>
                <th>Parameter</th>
                <th>Value</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(bindings).map(([name, binding]) => (
                <tr key={name}>
                  <th>{name}</th>
                  <td>{bindingValue(binding)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </section>
  );
}

export function PythonImpactView({
  impact,
}: {
  impact: PythonTestImpact | undefined;
}) {
  const [page, setPage] = useState(0);
  const [pagedImpact, setPagedImpact] = useState(impact);
  if (pagedImpact !== impact) {
    setPagedImpact(impact);
    setPage(0);
  }
  const lastPage = impact
    ? Math.max(0, Math.ceil(impact.rows.length / 50) - 1)
    : 0;
  const visiblePage = Math.min(page, lastPage);
  const counts = object(impact?.counts);
  const context = useMemo(
    () => resultCoordinates(impact?.rows ?? []),
    [impact],
  );
  const contextId = useId();
  const noEffects =
    impact?.rows.length === 0 &&
    ["selected", "changed", "created", "cleared"].every(
      (name) => counts?.[name] === 0,
    );
  return (
    <section aria-label="Python test impact" className="python-test-impact">
      {!impact && (
        <p role="alert">
          This test result is incomplete or no longer matches the current
          source. Test the current source again.
        </p>
      )}
      {impact && (
        <>
          <p>Private test completed; application data was unchanged.</p>
          <DefinitionImpact value={impact.definitionResult} />
          {impact.rows.length > 0 ? (
            <section aria-label="Cell effects">
              <p className="python-result-summary">
                {impact.rows.length}{" "}
                {impact.rows.length === 1 ? "cell" : "cells"} ·{" "}
                {String(counts?.changed ?? "—")} changed ·{" "}
                {String(counts?.created ?? "—")} created ·{" "}
                {String(counts?.cleared ?? "—")} cleared
              </p>
              <p className="muted-copy">
                Compared with the data snapshot used by this test.
              </p>
              <ResultContext context={context} id={contextId} />

              <div
                className="react-grid-scroll"
                role="region"
                aria-label="Before and after effects scroll area"
                tabIndex={0}
              >
                <table
                  className="react-cube-grid python-impact-grid python-result-grid"
                  aria-describedby={
                    context.shared.length ? contextId : undefined
                  }
                >
                  <caption>Before and after effects</caption>
                  <thead>
                    <tr>
                      {context.varying.map((dimension) => (
                        <th
                          key={dimension}
                          scope="col"
                          className="python-result-axis"
                        >
                          {dimension}
                        </th>
                      ))}
                      <th className="python-result-label">Storage / result</th>
                      <th className="python-result-number">Before</th>
                      <th className="python-result-number">After</th>
                      <th className="python-result-number">Delta</th>
                    </tr>
                  </thead>
                  <tbody>
                    {impact.rows
                      .slice(visiblePage * 50, (visiblePage + 1) * 50)
                      .map((row) => (
                        <tr
                          key={JSON.stringify([
                            row.storage ?? "raw",
                            row.resultKey ?? null,
                            row.seriesKey,
                          ])}
                        >
                          {context.varying.map((dimension) => (
                            <th key={dimension} scope="row">
                              {Object.hasOwn(row.members, dimension)
                                ? row.members[dimension]
                                : "Not specified"}
                            </th>
                          ))}
                          <td className="python-result-label">
                            {row.storage === "calculation"
                              ? "Calculation result"
                              : "Raw cell"}
                          </td>
                          <td className="python-result-number">
                            <ImpactCell value={row.before} />
                          </td>
                          <td className="python-result-number">
                            <ImpactCell value={row.after} />
                          </td>
                          <td className="python-result-number">
                            {row.delta === null ? "Not applicable" : row.delta}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
              {impact.rows.length > 50 && (
                <nav
                  aria-label="Cell effects pages"
                  className="python-result-pages"
                >
                  <span>
                    Cells {visiblePage * 50 + 1}–
                    {Math.min((visiblePage + 1) * 50, impact.rows.length)} of{" "}
                    {impact.rows.length}
                  </span>
                  <button
                    disabled={visiblePage === 0}
                    onClick={() => setPage(visiblePage - 1)}
                  >
                    Previous cells
                  </button>
                  <button
                    disabled={visiblePage >= lastPage}
                    onClick={() => setPage(visiblePage + 1)}
                  >
                    Next cells
                  </button>
                </nav>
              )}
            </section>
          ) : noEffects ? (
            <p className="muted-copy">This test has no cell effects.</p>
          ) : (
            <p role="alert">Cell effect details are incomplete.</p>
          )}
        </>
      )}
    </section>
  );
}
