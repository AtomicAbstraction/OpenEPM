import {
  pythonBuildStatusLabel,
  type PythonBuildStatus,
} from "./python-authoring";

/** Technical preparation is distinct from a workflow that may have committed work. */
export function PythonBuildOutcome({
  build,
  label,
  contextNote,
  noExecutionStarted = false,
}: {
  build: PythonBuildStatus;
  label: string;
  contextNote?: string;
  noExecutionStarted?: boolean;
}) {
  const stopped = ["failed", "cancelled", "expired"].includes(build.status);
  return (
    <div className="python-build-outcome">
      <p role="status">
        {label}: {pythonBuildStatusLabel(build)}
        {contextNote && ` · ${contextNote}`}
      </p>
      {stopped && noExecutionStarted && build.purpose === "Plan" && (
        <p>
          No execution was started. Review the preparation result before running
          again.
        </p>
      )}
      {build.errorCode && (
        <details className="python-build-details">
          <summary>{label} technical details</summary>
          <dl>
            <dt>Code</dt>
            <dd>
              <code>{build.errorCode}</code>
            </dd>
            <dt>Build</dt>
            <dd>
              <code>{build.buildId}</code>
            </dd>
          </dl>
        </details>
      )}
    </div>
  );
}
