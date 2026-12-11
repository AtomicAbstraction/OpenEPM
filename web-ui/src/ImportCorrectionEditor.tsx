import { useEffect, useId, useMemo, useRef, useState } from "react";
import { type CsvCorrectionDraft } from "./import-source";
import { ImportTextArea } from "./ImportTextArea";
import { ImportSourcePage } from "./ImportSourcePage";
import { focusWhenInteractive } from "./MetadataReceiptRecovery";

/** One visible source range; edits remain owned by the synchronous recovery lease. */
export function ImportCorrectionEditor({
  source,
  correction,
  descriptionId,
  onChange,
  purpose = "rejected",
}: {
  source: string | Blob;
  correction: CsvCorrectionDraft;
  descriptionId: string;
  onChange: (value: CsvCorrectionDraft) => boolean;
  purpose?: "rejected" | "source";
}) {
  const rangeId = useId();
  const input = useRef<HTMLElement>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  const focusOrigin = useRef<{ element: Element | null } | null>(null);
  const encoded = useMemo(
    () =>
      typeof source === "string" ? new TextEncoder().encode(source) : source,
    [source],
  );
  const page = correction.layout.pages[correction.page];
  const [loaded, setLoaded] = useState<{
    source: typeof encoded;
    start: number;
    end: number;
    text?: string;
    error?: string;
    reading?: boolean;
  } | null>(null);
  const [readAttempt, setReadAttempt] = useState(0);
  const [jump, setJump] = useState("");
  const [jumpError, setJumpError] = useState("");
  const replacing = correction.replacement !== undefined;
  const edited = correction.edits[correction.page];
  const hasEdit = edited !== undefined;
  const target = useMemo(() => {
    const location = correction.target;
    if (
      !location ||
      hasEdit ||
      replacing ||
      !Number.isSafeInteger(location.originalRow) ||
      location.originalRow < page.firstRow ||
      location.originalRow > page.lastRow
    )
      return undefined;
    return {
      recordIndex: location.originalRow - page.firstRow,
      field: location.field,
    };
  }, [correction.target, hasEdit, replacing, page.firstRow, page.lastRow]);
  const retainEdit = (next: CsvCorrectionDraft) => {
    const { target: _target, ...value } = next;
    return onChange(value);
  };
  useEffect(() => {
    if (replacing) return;
    let current = true;
    focusOrigin.current = { element: document.activeElement };
    if (hasEdit)
      return () => {
        focusOrigin.current = null;
      };
    setLoaded((previous) => ({
      source: encoded,
      start: page.start,
      end: page.end,
      reading: true,
      error:
        previous?.source === encoded &&
        previous.start === page.start &&
        previous.end === page.end
          ? previous.error
          : undefined,
    }));
    // Capture synchronous slicing/decoding failures and rejected Blob reads
    // through the same recovery path. Neither reading nor retrying edits state.
    void Promise.resolve()
      .then(() => {
        if (!current) return undefined;
        const range = encoded.slice(page.start, page.end);
        return ArrayBuffer.isView(range)
          ? new TextDecoder("utf-8", { fatal: true }).decode(range)
          : range.text();
      })
      .then(
        (text) => {
          if (!current || text === undefined) return;
          setLoaded({
            source: encoded,
            start: page.start,
            end: page.end,
            text,
          });
        },
        () => {
          if (current)
            setLoaded({
              source: encoded,
              start: page.start,
              end: page.end,
              error: "Unable to read these source rows.",
            });
        },
      );
    return () => {
      current = false;
      focusOrigin.current = null;
    };
  }, [encoded, page.start, page.end, replacing, hasEdit, readAttempt]);
  const current =
    loaded?.source === encoded &&
    loaded.start === page.start &&
    loaded.end === page.end
      ? loaded
      : null;
  const pageText =
    edited ??
    (current?.text !== undefined
      ? correction.layout.header + "\n" + current.text
      : undefined);
  useEffect(() => {
    const origin = focusOrigin.current;
    if (!origin || replacing) return;
    const target =
      pageText !== undefined
        ? input.current
        : current?.error && !current.reading
          ? retryButton.current
          : null;
    if (!target) return;
    focusOrigin.current = null;
    if (
      document.activeElement === origin.element ||
      document.activeElement === document.body
    )
      return focusWhenInteractive(target);
  }, [current, pageText, replacing]);
  const selectPage = (next: number) => {
    if (retainEdit({ ...correction, page: next })) {
      setJump("");
      setJumpError("");
    }
  };
  return (
    <div className="import-correction-editor">
      {replacing ? (
        <>
          <p>
            {purpose === "source"
              ? "Replace the whole source, including its CSV header."
              : "Replace all remaining rows, including their CSV header. Already staged rows stay fixed."}
          </p>
          <label>
            Replacement CSV file
            <input
              type="file"
              accept=".csv,text/csv"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) retainEdit({ ...correction, replacement: file });
                event.target.value = "";
              }}
            />
          </label>
          {typeof correction.replacement === "string" ? (
            <label>
              Paste replacement CSV
              <ImportTextArea
                value={correction.replacement}
                descriptionId={descriptionId}
                onChange={(replacement) =>
                  retainEdit({ ...correction, replacement })
                }
              />
            </label>
          ) : (
            <p role="status">
              Replacement file selected ·{" "}
              {correction.replacement!.size.toLocaleString()} bytes
            </p>
          )}
          <button
            type="button"
            onClick={() => {
              const { replacement: _replacement, ...pages } = correction;
              retainEdit(pages);
            }}
          >
            Use page edits
          </button>
        </>
      ) : (
        <>
          <div className="import-correction-toolbar">
            <p id={rangeId} role="status">
              Original rows {page.firstRow.toLocaleString()}–
              {page.lastRow.toLocaleString()} of{" "}
              {correction.layout.rowCount.toLocaleString()} · Page{" "}
              {correction.page + 1} of {correction.layout.pages.length}
            </p>
            {correction.layout.pages.length > 1 && (
              <div className="import-correction-navigation">
                <button
                  type="button"
                  disabled={correction.page === 0}
                  onClick={() => selectPage(correction.page - 1)}
                >
                  Previous rows
                </button>
                <button
                  type="button"
                  disabled={
                    correction.page === correction.layout.pages.length - 1
                  }
                  onClick={() => selectPage(correction.page + 1)}
                >
                  Next rows
                </button>
                <label>
                  Original row
                  <input
                    type="number"
                    min={correction.layout.pages[0].firstRow}
                    max={correction.layout.rowCount}
                    value={jump}
                    onChange={(event) => setJump(event.target.value)}
                  />
                </label>
                <button
                  type="button"
                  onClick={() => {
                    const row = Number(jump);
                    const index = Number.isSafeInteger(row)
                      ? correction.layout.pages.findIndex(
                          (item) => row >= item.firstRow && row <= item.lastRow,
                        )
                      : -1;
                    if (index < 0)
                      setJumpError(
                        `Choose an original row from ${correction.layout.pages[0].firstRow} to ${correction.layout.rowCount}.`,
                      );
                    else selectPage(index);
                  }}
                >
                  Go to row
                </button>
              </div>
            )}
          </div>
          {target && (
            <p className="data-field-help" id={`${rangeId}-location`}>
              Original source row{" "}
              {correction.target!.originalRow.toLocaleString()}
              {target.field
                ? ` · ${target.field.startsWith("axis.") ? target.field.slice(5) : target.field === "value" ? "Value" : target.field === "sourceRef" ? "Source reference" : "Value type"}`
                : ""}
            </p>
          )}
          {jumpError && <p role="alert">{jumpError}</p>}
          {pageText !== undefined ? (
            <ImportSourcePage
              key={`${page.start}:${page.end}`}
              value={pageText}
              target={target}
              focusTarget={input}
              rawLabel={
                purpose === "source"
                  ? "Source CSV"
                  : "Rejected and remaining CSV"
              }
              descriptionId={`${descriptionId} ${rangeId}${target ? ` ${rangeId}-location` : ""}`}
              onChange={(text) =>
                retainEdit({
                  ...correction,
                  edits: { ...correction.edits, [correction.page]: text },
                })
              }
            />
          ) : current?.error ? (
            <div>
              <p role="alert">{current.error}</p>
              <button
                ref={retryButton}
                type="button"
                disabled={current.reading}
                onClick={() => {
                  if (!current.reading)
                    setReadAttempt((attempt) => attempt + 1);
                }}
              >
                {current.reading ? "Reading source rows…" : "Retry source rows"}
              </button>
            </div>
          ) : (
            <p role="status">Loading source rows…</p>
          )}
          {correction.layout.pages.length > 1 && (
            <p className="data-field-help">
              Edit the displayed rows. Other pages remain unchanged. Row numbers
              refer to the original source; inserted and deleted rows are
              counted when you review.
            </p>
          )}
          <button
            type="button"
            onClick={() => retainEdit({ ...correction, replacement: "" })}
          >
            {purpose === "source"
              ? "Replace source CSV"
              : "Replace all remaining rows"}
          </button>
        </>
      )}
    </div>
  );
}
