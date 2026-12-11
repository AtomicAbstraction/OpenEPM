import { useEffect, useRef, useState } from "react";
import { canonicalJson, readSecurityProgram } from "./api";
import { validWorkflowDuties } from "./authorization-config";
import { ResourceAssignmentSources } from "./ResourceAccessRoster";
import type { ApplicationSummary } from "./types";
import type { MetadataDimension } from "./metadata-data";
export const explainAccess = "security.application.access.explain";
type Source = {
  assignmentId: string;
  groupId: string;
  roleId: string;
  scopeId: string;
  action: string;
  assignmentRevision: number;
  scopeRevision: number;
  workflowDuties?: string[];
};
type Decision = {
  workspaceId: string;
  applicationId: string;
  subjectId: string;
  coordinate: Record<string, string>;
  action: string;
  asOf: string;
  entitlement: "granted" | "denied" | "unknown";
  operation: "allowed" | "blocked" | "unknown";
  businessState: string;
  reason: string;
  origins: Source[];
  originsComplete: boolean;
};
const businessState: Record<string, string> = {
  open: "Open for a numeric Set",
  locked: "Locked by the planning workflow",
  planning_policy_blocked: "Active planning policy blocks Set",
  workflow_role_unbound: "No matching assignment supplies a planning duty",
  not_applicable: "Read access is independent of the write lock",
  unknown: "Unverified",
};
const reasonText: Record<string, string> = {
  unavailable_or_outside_review_scope:
    "The subject or coordinate is unavailable in your review scope.",
  unsupported_authorization_model: "This model does not use group assignments.",
  application_entry_required:
    "The person's groups do not grant entry to this application.",
  no_complete_assignment:
    "No single assignment covers the requested action and coordinate.",
  scope_allows_read: "A complete assignment covers this read.",
  application_or_workspace_not_writable:
    "The application or workspace currently prevents writes.",
  intersection_locked: "The coordinate is covered by an active planning lock.",
  planning_policy_blocks_set:
    "The current planning rules block setting the numeric input.",
  planning_state_unavailable:
    "The current planning state could not be confirmed.",
  workflow_role_binding_unavailable:
    "The assigned privileges cover the coordinate. The active planning policy needs a verified workflow role on the same assignment before this person can write.",
  scope_and_planning_allow_set:
    "A complete assignment and the current planning state allow setting a numeric input.",
};

export function CoordinateAccessDecision({
  app,
  revision,
  person,
  personName,
  action,
  coordinate,
  dimensions,
}: {
  app: ApplicationSummary;
  revision: number;
  person: string;
  personName: string;
  action: string;
  coordinate: Record<string, string>;
  dimensions: MetadataDimension[];
}) {
  const [decision, setDecision] = useState<Decision | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    void inspect();
    return () => request.current?.abort();
  }, []);
  function begin() {
    request.current?.abort();
    const current = new AbortController();
    request.current = current;
    setBusy(true);
    setError("");
    setDecision(null);
    return current;
  }
  async function inspect() {
    if (
      !person ||
      !dimensions.length ||
      !dimensions.every(
        (d) =>
          Object.hasOwn(coordinate, d.dimension_id) &&
          coordinate[d.dimension_id],
      )
    )
      return;
    const current = begin();
    try {
      const result = await readSecurityProgram<Decision>(
        app,
        explainAccess,
        {
          subjectId: person,
          action,
          coordinate,
          expectedMetadataRevision: revision,
        },
        current.signal,
      );
      if (current.signal.aborted) return;
      if (
        result.workspaceId !== app.workspaceId ||
        result.applicationId !== app.applicationId ||
        result.subjectId !== person ||
        result.action !== action ||
        canonicalJson(result.coordinate) !== canonicalJson(coordinate) ||
        !Number.isFinite(Date.parse(result.asOf)) ||
        !["granted", "denied", "unknown"].includes(result.entitlement) ||
        !["allowed", "blocked", "unknown"].includes(result.operation) ||
        !Object.hasOwn(businessState, result.businessState) ||
        !Object.hasOwn(reasonText, result.reason) ||
        typeof result.originsComplete !== "boolean" ||
        !Array.isArray(result.origins) ||
        result.origins.length > 100 ||
        !result.origins.every(
          (r) =>
            r &&
            [r.assignmentId, r.groupId, r.roleId, r.scopeId, r.action].every(
              (v) => typeof v === "string",
            ) &&
            Number.isSafeInteger(r.scopeRevision) &&
            (r.workflowDuties === undefined ||
              (r.action === "facts.write" &&
                validWorkflowDuties(r.workflowDuties))) &&
            Number.isSafeInteger(r.assignmentRevision),
        )
      )
        throw new Error("Invalid report");
      setDecision(result);
    } catch {
      if (!current.signal.aborted)
        setError(
          "The access decision is unavailable or has changed. Inspect again.",
        );
    } finally {
      if (!current.signal.aborted) setBusy(false);
    }
  }

  const operationLabel =
    decision?.operation === "allowed"
      ? "Allowed"
      : decision?.operation === "blocked"
        ? "Blocked"
        : "Unknown";
  return (
    <section
      className="coordinate-decision"
      aria-label="Coordinate access decision"
    >
      <div className="coordinate-result-heading">
        <h4>{personName}</h4>
        <button type="button" disabled={busy} onClick={() => void inspect()}>
          {error ? "Retry access decision" : "Refresh access decision"}
        </button>
      </div>
      {busy && <p role="status">Reading this person’s access…</p>}
      {error && <p role="alert">{error}</p>}
      {decision && (
        <>
          <div
            className={`coordinate-decision-outcome coordinate-decision-${decision.operation}`}
          >
            <strong>
              {action === "facts.write"
                ? "Set numeric input"
                : "Read numeric input"}{" "}
              · {operationLabel}
            </strong>
            <p>{reasonText[decision.reason]}</p>
          </div>
          <dl className="coordinate-decision-facts">
            <div>
              <dt>Dimensional permission</dt>
              <dd>{decision.entitlement}</dd>
            </div>
            <div>
              <dt>Operation</dt>
              <dd>{decision.operation}</dd>
            </div>
            {action === "facts.write" && (
              <div>
                <dt>Planning state</dt>
                <dd>{businessState[decision.businessState]}</dd>
              </div>
            )}
          </dl>
          {decision.origins.length > 0 && (
            <>
              <h4>Matching assignments</h4>
              <ResourceAssignmentSources rows={decision.origins} showGroups />
            </>
          )}
          {!decision.originsComplete && (
            <p>Assignment evidence is incomplete.</p>
          )}
          <p className="resource-access-asof">
            As of{" "}
            <time dateTime={decision.asOf}>
              {new Date(decision.asOf).toLocaleString()}
            </time>
          </p>
        </>
      )}
    </section>
  );
}
