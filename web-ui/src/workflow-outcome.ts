export type WorkflowOutcome = {
  workflowId: string;
  planDigest: string;
  checkpoints: Array<{
    ordinal: number;
    jobId: string;
    committed: boolean;
    receiptId: string | null;
  }>;
  status: string;
  unitCount: number;
  committedUnits: number;
  remainingUnits: number;
};
export const terminalWorkflowOutcome = (value: WorkflowOutcome) =>
  ["published", "partially_published", "failed", "cancelled"].includes(
    value.status,
  );

/** Structural/status invariants of the native WorkflowRecord wire. Owner
 * identity and request/digest checks belong to each native owner's wrapper. */
export function exactWorkflowOutcome<T extends WorkflowOutcome>(
  value: T,
  prior?: T,
): T {
  const count = (n: unknown) =>
    typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
  const identifier = (id: unknown) =>
    typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(id);
  const checkpoints = value?.checkpoints;
  const exactCheckpoints =
    Array.isArray(checkpoints) &&
    checkpoints.length <= value.unitCount &&
    checkpoints.every(
      (point, index) =>
        point &&
        typeof point === "object" &&
        point.ordinal === index + 1 &&
        identifier(point.jobId) &&
        typeof point.committed === "boolean" &&
        (point.committed
          ? identifier(point.receiptId)
          : point.receiptId === null),
    ) &&
    checkpoints.filter((point) => point.committed).length ===
      value.committedUnits;
  if (
    !value ||
    typeof value.planDigest !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.planDigest) ||
    typeof value.workflowId !== "string" ||
    !/^[a-f0-9]{32}$/.test(value.workflowId) ||
    ![
      "accepted",
      "running",
      "cancel_requested",
      "published",
      "partially_published",
      "failed",
      "cancelled",
      "needs_inspection",
    ].includes(value.status) ||
    ![value.unitCount, value.committedUnits, value.remainingUnits].every(
      count,
    ) ||
    value.unitCount < 1 ||
    value.unitCount > 10_000 ||
    value.committedUnits + value.remainingUnits !== value.unitCount ||
    !exactCheckpoints ||
    (value.status === "published" && value.remainingUnits !== 0) ||
    (["failed", "cancelled"].includes(value.status) &&
      value.committedUnits !== 0) ||
    (value.status === "partially_published" && value.committedUnits < 1) ||
    (prior &&
      (value.workflowId !== prior.workflowId ||
        value.planDigest !== prior.planDigest ||
        value.unitCount !== prior.unitCount ||
        value.committedUnits < prior.committedUnits ||
        prior.checkpoints.some(
          (point, index) =>
            point.committed &&
            (!checkpoints[index]?.committed ||
              checkpoints[index].jobId !== point.jobId ||
              checkpoints[index].receiptId !== point.receiptId),
        ) ||
        (terminalWorkflowOutcome(prior) && value.status !== prior.status)))
  )
    throw new Error(
      "The server returned an invalid or inconsistent workflow outcome.",
    );
  return value;
}

/** Projection wording for native receipt-confirmed checkpoints, never a count
 * of physical effects inferred from child jobs or client history. */
export const workflowCountBasis =
  "Completed steps remain applied. A step without a recorded result may still have changed data. Check its outcome before starting another run.";

export function workflowUnitCounts(
  value: Pick<WorkflowOutcome, "committedUnits" | "remainingUnits">,
) {
  const total = value.committedUnits + value.remainingUnits;
  return `${value.committedUnits} of ${total} ${total === 1 ? "step" : "steps"} completed`;
}

export function workflowStatusLabel(status: string) {
  if (status === "published") return "completed";
  if (status === "partially_published") return "partly completed";
  return status === "cancel_requested"
    ? "cancellation requested"
    : status.replaceAll("_", " ");
}

export function workflowCountGuidance(
  value: Pick<WorkflowOutcome, "status" | "remainingUnits">,
) {
  if (["published", "accepted", "running"].includes(value.status)) return "";
  const cancellation =
    value.status === "cancel_requested"
      ? "Cancellation is still being processed."
      : "";
  // All recorded steps with a stopped final outcome have their own explanation
  // in the step-results component. Do not suggest that nonexistent steps are pending.
  return [cancellation, value.remainingUnits > 0 ? workflowCountBasis : ""]
    .filter(Boolean)
    .join(" ");
}
