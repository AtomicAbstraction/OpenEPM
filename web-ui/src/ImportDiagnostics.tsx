import { useEffect, useId, useMemo, useState } from "react";
import { request } from "./api";

type Diagnostic = {
  severity: "error" | "warning";
  code: string;
  rowIndex?: number;
  field?: string;
  coordinate?: Record<string, string>;
  message: string;
};
type Messages = { diagnostics: Diagnostic[]; omittedCount: number };
type ReadState =
  | { phase: "loading" }
  | { phase: "failed"; error: string }
  | { phase: "ready"; messages: Messages };

function readMessages(value: unknown, artifactId: string): Messages {
  const result = value as {
    result?: {
      artifactId?: unknown;
      artifact?: Partial<Messages> & { contractVersion?: unknown };
    };
  } | null;
  const artifact = result?.result?.artifact;
  if (
    result?.result?.artifactId !== artifactId ||
    artifact?.contractVersion !== "openepm-source-import-diagnostics-v1" ||
    !Array.isArray(artifact.diagnostics) ||
    !Number.isSafeInteger(artifact.omittedCount) ||
    Number(artifact.omittedCount) < 0 ||
    artifact.diagnostics.some(
      (item) =>
        !item ||
        !["error", "warning"].includes(item.severity) ||
        typeof item.code !== "string" ||
        typeof item.message !== "string" ||
        (item.rowIndex !== undefined &&
          (!Number.isSafeInteger(item.rowIndex) || item.rowIndex < 1)) ||
        (item.field !== undefined && typeof item.field !== "string") ||
        (item.coordinate !== undefined &&
          (!item.coordinate ||
            Array.isArray(item.coordinate) ||
            typeof item.coordinate !== "object" ||
            Object.values(item.coordinate).some(
              (member) => typeof member !== "string",
            ))),
    )
  )
    throw new Error(
      "The validation messages do not match this import preview.",
    );
  return artifact as Messages;
}

// The owner mounts this view only for the current authorized preview and keys
// it by application context/artifact. Messages are read-only presentation, never
// a source of publication permission or a retained business draft.
export function ImportDiagnostics({
  requestBody,
  artifactId,
  automatic,
}: {
  requestBody: Record<string, unknown>;
  artifactId: string;
  automatic: boolean;
}) {
  const [opened, setOpened] = useState(automatic);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<ReadState>({ phase: "loading" });
  const [severity, setSeverity] = useState<"all" | "error" | "warning">("all");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const headingId = useId();
  useEffect(() => {
    if (!opened) return;
    const controller = new AbortController();
    setState({ phase: "loading" });
    void request<unknown>("/api/source-load", requestBody, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted)
          setState({
            phase: "ready",
            messages: readMessages(value, artifactId),
          });
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted)
          setState({
            phase: "failed",
            error:
              reason instanceof Error
                ? reason.message
                : "Unable to read validation messages.",
          });
      });
    return () => controller.abort();
  }, [opened, attempt, requestBody, artifactId]);
  const messages = state.phase === "ready" ? state.messages.diagnostics : [];
  const rows = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    return messages.filter(
      (item) =>
        (severity === "all" || item.severity === severity) &&
        (!term ||
          [
            item.message,
            item.code,
            item.rowIndex,
            item.field,
            ...Object.entries(item.coordinate || {}).flat(),
          ]
            .join(" ")
            .toLocaleLowerCase()
            .includes(term)),
    );
  }, [messages, query, severity]);
  const pageSize = 25;
  const currentPage = Math.min(
    page,
    Math.max(0, Math.ceil(rows.length / pageSize) - 1),
  );
  const start = currentPage * pageSize;
  const changeQuery = (value: string) => {
    setQuery(value);
    setPage(0);
  };
  if (!opened)
    return (
      <button onClick={() => setOpened(true)}>
        Read validation diagnostics
      </button>
    );
  return (
    <section className="import-diagnostics" aria-labelledby={headingId}>
      <div className="import-diagnostics-heading">
        <h3 id={headingId}>Validation messages</h3>
        <div className="import-diagnostics-actions">
          <button
            disabled={state.phase === "loading"}
            onClick={() => setAttempt((value) => value + 1)}
          >
            {state.phase === "failed"
              ? "Retry validation messages"
              : "Refresh validation messages"}
          </button>
        </div>
      </div>
      {state.phase === "loading" && (
        <p role="status">Reading validation messages…</p>
      )}
      {state.phase === "failed" && <p role="alert">{state.error}</p>}
      {state.phase === "ready" && (
        <>
          {state.messages.omittedCount > 0 && (
            <p className="import-diagnostics-limit">
              {state.messages.omittedCount} additional messages were omitted
              from this result. The import counts include all reported problems.
            </p>
          )}
          <div className="import-diagnostics-tools">
            <div role="group" aria-label="Filter validation messages">
              {(
                [
                  ["all", "All messages"],
                  ["error", "Errors"],
                  ["warning", "Warnings"],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  aria-pressed={severity === value}
                  onClick={() => {
                    setSeverity(value);
                    setPage(0);
                  }}
                >
                  {label} (
                  {value === "all"
                    ? messages.length
                    : messages.filter((item) => item.severity === value).length}
                  )
                </button>
              ))}
            </div>
            <label>
              Find validation messages
              <input
                type="search"
                value={query}
                onChange={(event) => changeQuery(event.target.value)}
                placeholder="Row, field, member or message"
              />
            </label>
          </div>
          {rows.length > 0 ? (
            <>
              <table className="import-diagnostics-table">
                <caption className="sr-only">
                  CSV validation diagnostics
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Source</th>
                    <th scope="col">Problem</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(start, start + pageSize).map((item, index) => (
                    <tr key={`${start + index}-${item.code}`}>
                      <th scope="row">
                        <span>
                          {item.rowIndex !== undefined
                            ? `Row ${item.rowIndex}`
                            : "Import"}
                        </span>
                        {item.field && (
                          <span className="import-diagnostics-field">
                            {item.field}
                          </span>
                        )}
                      </th>
                      <td>
                        <span
                          className={`import-diagnostic-severity ${item.severity}`}
                        >
                          {item.severity === "error" ? "Error" : "Warning"}
                        </span>
                        <p>{item.message}</p>
                        <details>
                          <summary>Message details</summary>
                          <dl>
                            <div>
                              <dt>Code</dt>
                              <dd>{item.code}</dd>
                            </div>
                            {Object.entries(item.coordinate || {}).map(
                              ([dimension, member]) => (
                                <div key={dimension}>
                                  <dt>{dimension}</dt>
                                  <dd>{member}</dd>
                                </div>
                              ),
                            )}
                          </dl>
                        </details>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="import-diagnostics-pages">
                <p role="status">
                  Messages {start + 1}–{Math.min(start + pageSize, rows.length)}{" "}
                  of {rows.length}
                  {severity !== "all" || query.trim()
                    ? " matching"
                    : " returned"}
                </p>
                {rows.length > pageSize && (
                  <div>
                    <button
                      disabled={currentPage === 0}
                      onClick={() => setPage(currentPage - 1)}
                    >
                      Previous messages
                    </button>
                    <button
                      disabled={start + pageSize >= rows.length}
                      onClick={() => setPage(currentPage + 1)}
                    >
                      Next messages
                    </button>
                  </div>
                )}
              </div>
            </>
          ) : (
            <p role="status">
              {messages.length
                ? "No messages match these filters."
                : "No validation messages were returned."}
            </p>
          )}
        </>
      )}
    </section>
  );
}
