const failureReasons: Record<string, string> = {
  STALE_SOURCE_BATCH_REVISION:
    "The application changed after this input was prepared. Prepare another import to validate it against the current model and data.",
  SOURCE_PREVIEW_STALE_OR_MISMATCHED:
    "The import preview is no longer valid. Prepare another import and review its current changes.",
  SOURCE_PREVIEW_AUTHORIZATION_STALE:
    "Access changed after this input was prepared. Check your current access before preparing another import.",
  IMPORT_EXECUTION_AUTHORIZATION_REVOKED:
    "Your import permission changed before publication. Check your current access before preparing another import.",
  PLANNING_WRITE_DENIED:
    "A planning policy prevented this import. Review the target cells and their current workflow state before preparing another import.",
};

export function ImportExecutionOutcome({
  status,
  errorCode,
  canPrepare,
  prepare,
}: {
  status: string;
  errorCode: string | null;
  canPrepare: boolean;
  prepare: () => void;
}) {
  const terminal = ["Completed", "Failed", "Cancelled"].includes(status);
  if (!terminal && !(status === "Accepted" && errorCode)) return null;
  return (
    <section className="import-execution-outcome" aria-label="Import outcome">
      {status === "Failed" ? (
        <p role="alert">
          No changes were published by this import.{" "}
          {failureReasons[errorCode || ""] ||
            "The import could not finish. Resolve the reported problem, then prepare another import."}
        </p>
      ) : status === "Cancelled" ? (
        <p>This import was cancelled. No changes were published.</p>
      ) : !terminal ? (
        <p role="status">
          The server will retry this import automatically. Keep this request and
          follow its status.
        </p>
      ) : null}
      {errorCode && (
        <details>
          <summary>Import diagnostic</summary>
          <code>{errorCode}</code>
        </details>
      )}
      {terminal && (
        <>
          <button disabled={!canPrepare} onClick={prepare}>
            Prepare another import
          </button>
          <p className="data-field-help">
            Reuse this source and destination with a new validation and preview.
          </p>
        </>
      )}
    </section>
  );
}
