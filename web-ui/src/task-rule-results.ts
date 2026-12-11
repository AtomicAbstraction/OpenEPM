import type { RuleRunOutcome } from "./application-rule-run";
import { workflowStatusLabel } from "./workflow-outcome";

export type RuleRunStep = NonNullable<RuleRunOutcome["lineage"]>[number];

const progressLabels: Record<string, string> = {
  accepted: "Waiting for earlier steps",
  ready: "Queued",
  staged: "Awaiting publication",
};

/** Publication belongs to the workflow checkpoint, not just the child job.
 * An admitted child can finish before its parent records the result. */
export function ruleStepResult(step: RuleRunStep) {
  const attention =
    Boolean(step.errorCode) ||
    ["failed", "cancelled", "needs_inspection"].includes(step.jobStatus);
  if (step.committed) return { label: "Published", kind: "published" } as const;
  if (step.jobStatus === "published")
    return { label: "Awaiting workflow record", kind: "unresolved" } as const;
  if (step.jobStatus === "not_admitted")
    return step.errorCode
      ? ({ label: "Stopped before starting", kind: "attention" } as const)
      : ({ label: "Not started", kind: "unstarted" } as const);
  // A ready job is durably queued, including between processing chunks.
  // It is not evidence that execution has never started.
  return {
    label:
      progressLabels[step.jobStatus] ??
      workflowStatusLabel(step.jobStatus).replace(/^./, (letter) =>
        letter.toUpperCase(),
      ),
    kind: attention ? "attention" : "pending",
  } as const;
}

export function ruleStepSummary(steps: RuleRunStep[]) {
  const counts = new Map<string, number>();
  for (const step of steps) {
    const result = ruleStepResult(step);
    if (result.kind !== "published")
      counts.set(result.label, (counts.get(result.label) ?? 0) + 1);
  }
  return [...counts]
    .map(([label, count]) => `${count} ${label.toLowerCase()}`)
    .join(" · ");
}
