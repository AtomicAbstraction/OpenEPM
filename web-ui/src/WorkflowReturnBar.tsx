import type { ApplicationCatalog, Scope } from "./types";
import type { WorkflowReference } from "./reference-handoff";
import { useWorkOrigin } from "./work-navigation";
import { recordedTimestampLabel } from "./workflow-display";
import { useWorkflowFeedback } from "./workflow-feedback";
import "./workflow-feedback.css";

export function WorkflowReturnBar({
  scope,
  catalog,
  target,
  disabled,
  onReturn,
}: {
  scope?: Scope;
  catalog: ApplicationCatalog | null;
  target: WorkflowReference;
  disabled: boolean;
  onReturn: () => void;
}) {
  const [origin] = useWorkOrigin(scope, catalog);
  const { owner, feedback, failed, retry } = useWorkflowFeedback(
    scope,
    catalog,
    target,
    disabled,
  );
  const named =
    origin.occurrenceId === target.occurrenceId &&
    origin.activityId === (target.activityId || "") &&
    origin.activityName;
  return (
    <section
      className="workflow-return workflow-origin"
      aria-label="Return to originating work"
    >
      <span className="workflow-origin-label">
        {named ? (
          <>
            <strong>{origin.activityName}</strong>
            <span>
              {origin.workflowName}
              {origin.startedAt && (
                <> · Started {recordedTimestampLabel(origin.startedAt)}</>
              )}
            </span>
          </>
        ) : (
          <span>
            {target.activityId
              ? "Opened from a workflow activity"
              : "Opened from a workflow run"}
          </span>
        )}
      </span>
      <button type="button" disabled={disabled} onClick={onReturn}>
        {target.activityId ? "Return to activity" : "Return to workflow"}
      </button>
      {feedback && (
        <details
          className="workflow-feedback"
          key={owner + feedback.operationId}
          open
        >
          <summary>
            <strong>Review feedback</strong>
            <span className="workflow-feedback-preview">
              {feedback.reason.split(/\r?\n/)[0]}
            </span>
          </summary>
          <div role="region" aria-label="Review feedback" tabIndex={0}>
            <p>{feedback.reason}</p>
          </div>
        </details>
      )}
      {failed && (
        <p className="workflow-feedback-status" role="status">
          Review feedback could not be loaded.{" "}
          <button type="button" onClick={retry}>
            Retry feedback
          </button>
        </p>
      )}
    </section>
  );
}
