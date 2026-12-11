import {
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import {
  readCsvRecordPage,
  editCsvRecordField,
  type CsvRecordPage,
} from "./import-source";
import { ImportTextArea } from "./ImportTextArea";
import { MetadataTextValue } from "./metadata-text";
import { focusWhenInteractive } from "./MetadataReceiptRecovery";
import "./import-source-page.css";

const pageSize = 64;
const maxRecordViewCharacters = 256 * 1024;

function recordsFor(value: string): {
  page: CsvRecordPage | null;
  problem: string;
} {
  if (value.length > maxRecordViewCharacters)
    return {
      page: null,
      problem:
        "This page is too large for the records view. Continue editing in CSV.",
    };
  try {
    const page = readCsvRecordPage(value);
    if (
      !page.header.includes("value") ||
      !page.header.some((h) => h.startsWith("axis.") && h.length > 5) ||
      page.header.includes("axis.") ||
      page.header.some((h) => !h) ||
      new Set(page.header).size !== page.header.length
    )
      return {
        page: null,
        problem:
          "Use CSV to correct the header. Records need distinct column names, coordinate columns and a value column.",
      };
    return { page, problem: "" };
  } catch (reason) {
    return {
      page: null,
      problem: `${reason instanceof Error ? reason.message : "This page cannot be read as records."} Continue editing in CSV.`,
    };
  }
}

const typeNames: Record<string, string> = {
  AmountLiteral: "Number",
  TextLiteral: "Text",
  LineDetailLiteral: "Supporting detail",
};
const typeLabel = (kind: string | undefined) =>
  kind ? (typeNames[kind] ?? kind) : "Value";

function RecordValue({
  kind,
  value,
  label,
}: {
  kind: string | undefined;
  value: string;
  label: string;
}) {
  if (kind === "LineDetailLiteral") {
    try {
      const items: unknown = JSON.parse(value);
      if (Array.isArray(items)) return <span>{items.length} detail items</span>;
    } catch {
      /* Incomplete values remain visible and editable. */
    }
  }
  return kind === "AmountLiteral" ? (
    <span className="source-record-number">{value || "Empty value"}</span>
  ) : (
    <MetadataTextValue
      text={
        value === ""
          ? kind === "TextLiteral"
            ? "Empty text"
            : "Empty value"
          : value
      }
      label={label}
    />
  );
}

type RecordTarget = { recordIndex: number; field?: string };
type RecordSelection = { row: number; primary: number[]; focusColumn?: number };
function targetSelection(
  page: CsvRecordPage | null,
  target?: RecordTarget,
): RecordSelection | null {
  if (
    !page ||
    !target ||
    !Number.isSafeInteger(target.recordIndex) ||
    target.recordIndex < 0 ||
    !page.rows[target.recordIndex]
  )
    return null;
  const axes = page.header.flatMap((name, index) =>
    name.startsWith("axis.") ? [index] : [],
  );
  const varying = axes.filter(
    (column) =>
      page.rows.length < 2 ||
      page.rows.some((row) => row[column] !== page.rows[0][column]),
  );
  const column = target.field ? page.header.indexOf(target.field) : -1;
  return {
    row: target.recordIndex,
    primary: varying.length ? varying : axes.slice(0, 1),
    ...(column >= 0 ? { focusColumn: column } : {}),
  };
}

/** Presentation and lexical editing only; the owner retains every accepted change. */
export function ImportSourcePage({
  value,
  rawLabel,
  descriptionId,
  onChange,
  focusTarget,
  target,
}: {
  value: string;
  rawLabel: string;
  descriptionId: string;
  onChange: (value: string) => boolean;
  focusTarget: RefObject<HTMLElement | null>;
  target?: RecordTarget;
}) {
  const id = useId();
  const parsed = useMemo(() => recordsFor(value), [value]);
  const [mode, setMode] = useState<"records" | "csv">(() =>
    parsed.page ? "records" : "csv",
  );
  const [rowPage, setRowPage] = useState(0);
  const [selection, setSelection] = useState<RecordSelection | null>(() =>
    targetSelection(parsed.page, target),
  );
  const previousTarget = useRef(target);
  const focusedField = useRef<HTMLTextAreaElement>(null);
  const raw = useRef<HTMLTextAreaElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const editorHeading = useRef<HTMLHeadingElement>(null);
  const form = useRef<HTMLDivElement>(null);
  const buttons = useRef(new Map<number, HTMLButtonElement>());
  const pendingFocus = useRef<"mode" | "editor" | number | null>(null);
  const page = parsed.page;
  const recordsVisible = mode === "records" && page !== null;
  const selected =
    recordsVisible && selection && page.rows[selection.row] ? selection : null;
  const axes =
    page?.header.flatMap((name, index) =>
      name.startsWith("axis.") ? [index] : [],
    ) ?? [];
  const shared =
    page && page.rows.length > 1
      ? axes.filter((column) =>
          page.rows.every((row) => row[column] === page.rows[0][column]),
        )
      : [];
  const varying = axes.filter((column) => !shared.includes(column));
  const valueColumn = page?.header.indexOf("value") ?? -1;
  const typeColumn = page?.header.indexOf("literalType") ?? -1;
  const currentPage = Math.min(
    rowPage,
    Math.max(0, Math.ceil((page?.rows.length ?? 0) / pageSize) - 1),
  );
  const first = currentPage * pageSize;

  useLayoutEffect(() => {
    if (target !== previousTarget.current) {
      previousTarget.current = target;
      const next = targetSelection(parsed.page, target);
      if (next) {
        pendingFocus.current = "editor";
        setSelection(next);
        setMode("records");
      }
    }
  }, [target, parsed.page]);

  useLayoutEffect(() => {
    const field = selected
      ? (focusedField.current ?? form.current?.querySelector("textarea"))
      : null;
    const details = field?.closest("details");
    if (details) details.open = true;
    const target = recordsVisible
      ? selected
        ? (field ?? editorHeading.current)
        : heading.current
      : raw.current;
    focusTarget.current = target;
    const pending = pendingFocus.current;
    pendingFocus.current = null;
    const next =
      pending === "mode"
        ? target
        : pending === "editor"
          ? field
          : typeof pending === "number"
            ? buttons.current.get(pending)
            : null;
    const cancel = next ? focusWhenInteractive(next) : undefined;
    return () => {
      cancel?.();
      if (focusTarget.current === target) focusTarget.current = null;
    };
  }, [mode, selected?.row, selected?.focusColumn, recordsVisible, focusTarget]);

  function chooseMode(next: "records" | "csv") {
    if (next === "records" && !page) return;
    if (next === mode && !selected) return;
    setSelection(null);
    pendingFocus.current = "mode";
    setMode(next);
  }
  function openRow(row: number) {
    setSelection({ row, primary: varying.length ? varying : axes.slice(0, 1) });
    pendingFocus.current = "editor";
  }
  function field(column: number) {
    if (!page || !selected) return null;
    const name = page.header[column];
    const label =
      name === "value"
        ? "Value"
        : name === "literalType"
          ? "Value type"
          : name === "sourceRef"
            ? "Source reference"
            : name.startsWith("axis.")
              ? name.slice(5) + (name === "axis.Value" ? " member" : "")
              : name;
    return (
      <label key={column} title={name}>
        {label}
        <ImportTextArea
          value={page.rows[selected.row][column]}
          inputRef={selected.focusColumn === column ? focusedField : undefined}
          invalid={
            target?.recordIndex === selected.row && target.field === name
          }
          rows={
            column === valueColumn &&
            page.rows[selected.row][typeColumn] !== "AmountLiteral"
              ? 4
              : 1
          }
          className={
            column === valueColumn
              ? "source-record-value-input"
              : "source-record-field-input"
          }
          descriptionId={descriptionId}
          onChange={(next) =>
            onChange(editCsvRecordField(page, selected.row, column, next))
          }
        />
      </label>
    );
  }
  return (
    <div className="import-source-page">
      <div
        className="source-view-switch"
        role="group"
        aria-label="Source presentation"
      >
        <button
          type="button"
          aria-pressed={recordsVisible}
          disabled={!page}
          onClick={() => chooseMode("records")}
        >
          Records
        </button>
        <button
          type="button"
          aria-pressed={!recordsVisible}
          onClick={() => chooseMode("csv")}
        >
          CSV
        </button>
      </div>
      {!recordsVisible ? (
        <>
          {parsed.problem && (
            <p role="status" className="data-field-help">
              {parsed.problem}
            </p>
          )}
          <label>
            {rawLabel}
            <ImportTextArea
              value={value}
              inputRef={raw}
              descriptionId={descriptionId}
              onChange={(next) => {
                setMode("csv");
                return onChange(next);
              }}
            />
          </label>
        </>
      ) : (
        <>
          <div hidden={Boolean(selected)}>
            <h4 ref={heading} tabIndex={-1} aria-describedby={descriptionId}>
              Rows on this page
            </h4>
            {shared.length > 0 && (
              <div
                className="source-shared-context"
                role="group"
                aria-label="Shared coordinates on this page"
              >
                <strong>Shared coordinates</strong>
                <dl>
                  {shared.map((column) => (
                    <div key={column}>
                      <dt>{page.header[column].slice(5)}</dt>
                      <dd>{page.rows[0][column]}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            )}
            {page.rows.length ? (
              <div className="source-records-scroll">
                <table className="source-records-table">
                  <caption className="sr-only">Source records</caption>
                  <thead>
                    <tr>
                      <th scope="col">Page row</th>
                      <th scope="col">Coordinate</th>
                      <th scope="col">Value</th>
                      <th scope="col">
                        <span className="sr-only">Edit</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {page.rows
                      .slice(first, first + pageSize)
                      .map((row, offset) => {
                        const index = first + offset;
                        return (
                          <tr key={index}>
                            <th scope="row">{index + 1}</th>
                            <td>
                              {varying.length ? (
                                <dl>
                                  {varying.map((column) => (
                                    <div key={column}>
                                      <dt>{page.header[column].slice(5)}</dt>
                                      <dd>
                                        <MetadataTextValue
                                          text={row[column] || "Empty member"}
                                          label={`Page row ${index + 1} · ${page.header[column]}`}
                                        />
                                      </dd>
                                    </div>
                                  ))}
                                </dl>
                              ) : (
                                <span>Shared coordinates above</span>
                              )}
                            </td>
                            <td>
                              <span className="source-record-kind">
                                {typeLabel(row[typeColumn])}
                              </span>
                              <RecordValue
                                kind={row[typeColumn]}
                                value={row[valueColumn]}
                                label={`Page row ${index + 1} · Value`}
                              />
                            </td>
                            <td>
                              <button
                                type="button"
                                aria-label={`Edit page row ${index + 1}`}
                                ref={(node) => {
                                  if (node) buttons.current.set(index, node);
                                  else buttons.current.delete(index);
                                }}
                                onClick={() => openRow(index)}
                              >
                                Edit
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>
            ) : (
              <p role="status">No rows on this page. Use CSV to add rows.</p>
            )}
            {page.rows.length > pageSize && (
              <div className="source-record-pages">
                <span role="status">
                  Page rows {first + 1}–
                  {Math.min(first + pageSize, page.rows.length)} of{" "}
                  {page.rows.length}
                </span>
                <button
                  type="button"
                  disabled={currentPage === 0}
                  onClick={() => setRowPage(currentPage - 1)}
                >
                  Previous page rows
                </button>
                <button
                  type="button"
                  disabled={first + pageSize >= page.rows.length}
                  onClick={() => setRowPage(currentPage + 1)}
                >
                  Next page rows
                </button>
              </div>
            )}
          </div>
          {selected && (
            <div className="source-record-editor" ref={form}>
              <header>
                <div>
                  <h4 ref={editorHeading} tabIndex={-1}>
                    Edit page row {selected.row + 1}
                  </h4>
                  <span className="source-record-kind">
                    {typeLabel(page.rows[selected.row][typeColumn])}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    pendingFocus.current = selected.row;
                    setSelection(null);
                  }}
                >
                  Back to records
                </button>
              </header>
              <div className="source-record-fields">
                {selected.primary.map(field)}
              </div>
              {field(valueColumn)}
              {axes.some((column) => !selected.primary.includes(column)) && (
                <details>
                  <summary>Other coordinates</summary>
                  <div className="source-record-fields">
                    {axes
                      .filter((column) => !selected.primary.includes(column))
                      .map(field)}
                  </div>
                </details>
              )}
              {page.header.some(
                (_name, column) =>
                  !axes.includes(column) && column !== valueColumn,
              ) && (
                <details>
                  <summary>Value type and source fields</summary>
                  <div className="source-record-fields">
                    {page.header.flatMap((_name, column) =>
                      !axes.includes(column) && column !== valueColumn
                        ? [field(column)]
                        : [],
                    )}
                  </div>
                </details>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
