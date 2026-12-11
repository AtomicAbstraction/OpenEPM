import { useEffect, useState } from "react";
import { ApiError } from "./api";
import type { ApplicationSummary } from "./types";
import { readMemberDetails, type MemberDetails } from "./member-result-data";

export function MemberResultDetails({
  app,
  dimensionId,
  memberId,
  onClose,
  onInvalidated,
}: {
  app: ApplicationSummary;
  dimensionId: string;
  memberId: string;
  onClose: () => void;
  onInvalidated: (reason: unknown) => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<MemberDetails | "failed" | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    setResult(null);
    void readMemberDetails(app, dimensionId, memberId, controller.signal)
      .then((member) => {
        if (controller.signal.aborted) return;
        setResult(member);
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        if (
          reason instanceof ApiError &&
          (reason.kind === "authentication" ||
            reason.kind === "authorization" ||
            /STALE|IDENTITY_CHANGED/.test(reason.code))
        ) {
          onInvalidated(reason);
          return;
        }
        setResult("failed");
      });
    return () => controller.abort();
  }, [app.workspaceId, app.applicationId, dimensionId, memberId, attempt]);
  return (
    <section
      className="member-result-details"
      aria-label={`Details for member ${memberId}`}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="member-result-details-heading">
        <strong>Member details</strong>
        <button type="button" onClick={onClose}>
          Close member details
        </button>
      </div>
      {result === null ? (
        <p role="status">Loading member details…</p>
      ) : result === "failed" ? (
        <>
          <p role="status">Member details could not be read.</p>
          <button
            type="button"
            onClick={() => setAttempt((value) => value + 1)}
          >
            Retry member details
          </button>
        </>
      ) : (
        <>
          <p className="member-result-identity">
            <strong>{result.name}</strong>
            <span>
              {dimensionId} · <code>{memberId}</code>
            </span>
          </p>
          {result.short_description && <p>{result.short_description}</p>}
          {result.detailed_description && (
            <p className="member-result-description">
              {result.detailed_description}
            </p>
          )}
          {!result.short_description && !result.detailed_description && (
            <p>No description has been added.</p>
          )}
          {result.numeric_value_kind !== null && (
            <dl>
              <dt>Numeric type</dt>
              <dd>
                {result.numeric_value_kind === "ratio" ? "Ratio" : "Amount"}
              </dd>
            </dl>
          )}
        </>
      )}
    </section>
  );
}
