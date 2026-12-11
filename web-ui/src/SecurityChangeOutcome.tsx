import type { useApplicationSecurityChange } from "./application-security-change";

export function SecurityChangeOutcome({
  securityChange,
  busy,
  onReviewAgain,
}: {
  securityChange: ReturnType<typeof useApplicationSecurityChange>;
  busy: boolean;
  onReviewAgain?: () => void;
}) {
  return securityChange.original ? (
    <section className="operation-notice" aria-label="Original security change">
      <p role="status">
        {securityChange.busy
          ? "Checking the original security change…"
          : securityChange.message ||
            (securityChange.notAppliedRequest
              ? "This access change expired before it was applied. Review it again using current access."
              : "The original security change is unconfirmed.")}
      </p>
      {securityChange.notAppliedRequest ? (
        <button disabled={busy || !onReviewAgain} onClick={onReviewAgain}>
          Review change again
        </button>
      ) : (
        <>
          {!securityChange.canReadReceipt && (
            <p>
              The current application catalogue does not offer a receipt check.
            </p>
          )}
          <button
            disabled={busy || !securityChange.canReadReceipt}
            onClick={() => void securityChange.checkReceipt()}
          >
            Check original security change
          </button>
          {securityChange.canReadReceipt && (
            <button
              disabled={busy}
              onClick={() => void securityChange.copyReceiptCheck()}
            >
              Copy receipt check for MCP
            </button>
          )}
          {securityChange.canRetry && (
            <button disabled={busy} onClick={() => void securityChange.retry()}>
              Retry original security change
            </button>
          )}
        </>
      )}
    </section>
  ) : securityChange.message ? (
    <div className="inline-error" role="alert">
      {securityChange.message}
    </div>
  ) : null;
}
