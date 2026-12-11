import { useId, useLayoutEffect, useRef, useState } from "react";
import { authoringContextKey } from "./python-authoring";
import { TaskJob } from "./TaskJob";
import {
  canInspectNonPolicyReceipt,
  ReceiptInspector,
} from "./ReceiptInspector";
import { transferAction } from "./data-transfer-action";
import type { ApplicationCatalog, Scope } from "./types";
import type { WorkflowOutcome } from "./workflow-outcome";
import { ruleStepResult, type RuleRunStep } from "./task-rule-results";

import "./workflow-results.css";

const pageSize = 20;

type Props = {
  workflow: WorkflowOutcome;
  scope: Scope;
  catalog: ApplicationCatalog;
  lineage?: ReadonlyArray<RuleRunStep>;
};

export function WorkflowCheckpointEvidence(props: Props) {
  // An inspection belongs to this exact workflow and current read authority.
  // Retire it before rendering a replacement scope, user or permission cut.
  const key = JSON.stringify([
    authoringContextKey(props.scope, props.catalog),
    props.workflow.workflowId,
    canInspectJob(props.catalog),
    canInspectNonPolicyReceipt(props.catalog),
  ]);
  return <WorkflowSteps key={key} {...props} />;
}

function canInspectJob(catalog: ApplicationCatalog) {
  // Group-assigned generic job reads cover ordinary numeric input jobs only.
  // Workflow children use their parent lineage, not that unrelated capability.
  return catalog.applicationAccess.authorizationModel !== "group_assignments";
}

function WorkflowSteps({ workflow, scope, catalog, lineage }: Props) {
  const headingId = useId();
  const [page, setPage] = useState(0);
  const [selection, setSelection] = useState<{
    ordinal: number;
    receiptId: string;
  } | null>(null);
  const [selectedJob, setSelectedJob] = useState<{
    jobId: string;
    ordinal: number;
  } | null>(null);
  const origin = useRef<HTMLButtonElement | null>(null);
  const stepHeading = useRef<HTMLHeadingElement | null>(null);
  const resultHeadings = useRef(new Map<number, HTMLElement>());
  const focusStep = useRef(false);
  const point = selectedJob && workflow.checkpoints[selectedJob.ordinal - 1];
  const step =
    canInspectJob(catalog) &&
    selectedJob &&
    point &&
    !point.committed &&
    point.jobId === selectedJob.jobId
      ? selectedJob
      : null;
  useLayoutEffect(() => {
    if (selectedJob && !step) {
      // A completed checkpoint replaces the inspected unconfirmed step. If
      // removal dropped focus, leave it on that step instead of the page body.
      if (document.activeElement === document.body)
        resultHeadings.current.get(selectedJob.ordinal)?.focus();
      setSelectedJob(null);
      focusStep.current = false;
    }
    if (
      step &&
      focusStep.current &&
      stepHeading.current &&
      !stepHeading.current.closest("[inert]")
    ) {
      focusStep.current = false;
      if (
        document.activeElement === origin.current ||
        document.activeElement === document.body
      )
        stepHeading.current.focus();
    }
  });
  if (!workflow.checkpoints.length && !lineage?.length) return null;

  const start = page * pageSize;
  const end = Math.min(start + pageSize, workflow.unitCount);
  const canReadReceipt = canInspectNonPolicyReceipt(catalog);
  const selected = selection && workflow.checkpoints[selection.ordinal - 1];
  const receipt =
    canReadReceipt &&
    selection &&
    selected?.committed &&
    selected.receiptId === selection.receiptId
      ? selection
      : null;

  function movePage(page: number) {
    setSelection(null);
    setSelectedJob(null);
    setPage(page);
  }

  return (
    <section className="workflow-step-results" aria-labelledby={headingId}>
      {workflow.status === "partially_published" &&
        workflow.remainingUnits === 0 && (
          <p className="workflow-result-exception">
            All steps have confirmed results, but the run stopped before
            recording its final outcome.
          </p>
        )}
      <h4 id={headingId}>Step results</h4>
      <ol start={start + 1}>
        {Array.from({ length: end - start }, (_, index) => {
          const slot = start + index;
          const ordinal = slot + 1;
          const checkpoint = workflow.checkpoints[slot];
          const ruleStep = lineage?.[slot];
          const name = ruleStep?.unitName;
          const result = ruleStep && ruleStepResult(ruleStep);
          const receiptId = checkpoint?.committed ? checkpoint.receiptId : null;
          return (
            <li key={ordinal}>
              <div className="workflow-step-row">
                <strong
                  tabIndex={-1}
                  ref={(node) => {
                    if (node) resultHeadings.current.set(ordinal, node);
                    else resultHeadings.current.delete(ordinal);
                  }}
                >
                  {name || `Step ${ordinal}`}
                </strong>
                <span
                  className={
                    receiptId
                      ? "workflow-step-completed"
                      : "workflow-step-unconfirmed"
                  }
                >
                  {result
                    ? result.label
                    : receiptId
                      ? "Completed"
                      : checkpoint
                        ? "Result not confirmed"
                        : "No recorded result"}
                </span>
                {!receiptId &&
                  checkpoint &&
                  /^[a-f0-9]{32}$/.test(checkpoint.jobId) &&
                  canInspectJob(catalog) && (
                    <button
                      type="button"
                      onClick={(event) => {
                        origin.current = event.currentTarget;
                        focusStep.current = true;
                        setSelection(null);
                        setSelectedJob({ jobId: checkpoint.jobId, ordinal });
                      }}
                    >
                      Inspect step {ordinal}
                    </button>
                  )}
                {receiptId && canReadReceipt && (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedJob(null);
                      setSelection({ ordinal, receiptId });
                    }}
                    aria-label={`View outcome for step ${ordinal}${name ? ` (${name})` : ""}`}
                  >
                    View outcome
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {workflow.unitCount > pageSize && (
        <div className="inline-actions">
          <span role="status">
            Steps {start + 1}–{end} of {workflow.unitCount}
          </span>
          <button {...transferAction(page === 0, () => movePage(page - 1))}>
            Previous steps
          </button>
          <button
            {...transferAction(end === workflow.unitCount, () =>
              movePage(page + 1),
            )}
          >
            Next steps
          </button>
        </div>
      )}
      {step && (
        <section
          className="workflow-step-inspection"
          aria-label={`Step ${step.ordinal} inspection`}
        >
          <div className="section-heading-row">
            <h5 ref={stepHeading} tabIndex={-1}>
              Step {step.ordinal}
            </h5>
            <button
              type="button"
              onClick={() => {
                setSelectedJob(null);
                if (
                  origin.current?.isConnected &&
                  !origin.current.closest("[inert], [hidden]")
                )
                  origin.current.focus();
              }}
            >
              Close step inspection
            </button>
          </div>
          <TaskJob
            key={step.jobId}
            scope={scope}
            catalog={catalog}
            jobId={step.jobId}
            readOnly
          />
        </section>
      )}
      {receipt && (
        <ReceiptInspector
          title={`Step ${receipt.ordinal} outcome`}
          scope={scope}
          catalog={catalog}
          operationId={receipt.receiptId}
          close={() => setSelection(null)}
        />
      )}
    </section>
  );
}
