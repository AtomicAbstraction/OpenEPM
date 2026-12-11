import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { readProgram } from "./api";
import { exactRuleRunRead, type RuleRunOutcome } from "./application-rule-run";
import {
  ReceiptInspector,
  outcomeAuthorityKey,
  canInspectNonPolicyReceipt,
} from "./ReceiptInspector";
import { RuleRunInputs } from "./RuleRunInputs";
import { CalculationFailure } from "./CalculationFailure";
import {
  parseReferenceHandoff,
  type ReferenceHandoff,
} from "./reference-handoff";
import { workflowStatusLabel } from "./workflow-outcome";
import { transferAction } from "./data-transfer-action";
import type { ApplicationCatalog, Scope } from "./types";
import { authoringContextKey } from "./python-authoring";
import { useViewMemory } from "./view-memory";
import { useTransferStatusObserver } from "./useTransferStatusObserver";

import { ruleStepResult, ruleStepSummary } from "./task-rule-results";

const pageSize = 20;
const pendingRun = (run: RuleRunOutcome) =>
  ["accepted", "running", "cancel_requested"].includes(run.status);
type Step = NonNullable<RuleRunOutcome["lineage"]>[number];
type StepFilter = "all" | "recorded" | "attention" | "unstarted";
const stepFilters: Array<[StepFilter, string]> = [
  ["all", "All steps"],
  ["recorded", "Recorded results"],
  ["attention", "Needs attention"],
  ["unstarted", "Not started"],
];
const needsAttention = (step: Step) =>
  Boolean(step.errorCode) ||
  ["failed", "cancelled", "needs_inspection"].includes(step.jobStatus);
function matchesFilter(step: Step, filter: StepFilter) {
  if (filter === "recorded") return step.committed;
  if (filter === "attention") return needsAttention(step);
  if (filter === "unstarted")
    return step.jobStatus === "not_admitted" && !step.errorCode;
  return true;
}
function matchingSteps(
  run: RuleRunOutcome | null,
  query: string,
  filter: StepFilter,
) {
  const text = query.trim().toLowerCase();
  const ordinal = /^#?\d+$/.test(text) ? Number(text.replace(/^#/, "")) : null;
  return (run?.lineage || []).filter(
    (step) =>
      matchesFilter(step, filter) &&
      (!text ||
        (ordinal !== null
          ? step.ordinal === ordinal
          : step.unitName.toLowerCase().includes(text) ||
            step.errorCode?.toLowerCase().includes(text))),
  );
}

/** Read the selected run only. Task visibility never broadens the run owner's access. */
export function TaskRuleRun({
  scope,
  catalog,
  workflowId,
  taskId,
  refreshGeneration = 0,
  displayedRuleId,
  onOpenReference,
  onChanged,
}: {
  scope: Scope;
  catalog: ApplicationCatalog;
  workflowId: string;
  taskId?: string;
  refreshGeneration?: number;
  displayedRuleId?: string | null;
  onOpenReference?: (reference: ReferenceHandoff) => void;
  onChanged?: () => void;
}) {
  const [snapshot, setSnapshot] = useState<{
    identity: string;
    value: RuleRunOutcome;
  } | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [reading, setReading] = useState(true);
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState("");
  const [receipt, setReceipt] = useState<string | null>(null);
  const ruleRequest = useRef<AbortController | null>(null);
  const readIdentity = JSON.stringify([
    authoringContextKey(scope, catalog),
    outcomeAuthorityKey(scope, catalog),
    workflowId,
  ]);
  const run = snapshot?.identity === readIdentity ? snapshot.value : null;
  // Remember only navigation within this exact authorized run, never its data.
  const [view, setView] = useViewMemory<{
    page: number;
    query: string;
    filter: StepFilter;
  }>(readIdentity, "task-rule-steps", {
    page: 0,
    query: "",
    filter: "all",
  });
  const query = view.query || "";
  const filter = view.filter || "all";
  const matches = useMemo(
    () => matchingSteps(run, query, filter),
    [run, query, filter],
  );
  const page = Math.min(
    view.page,
    Math.max(0, Math.ceil(matches.length / pageSize) - 1),
  );
  const setPage = (page: number) =>
    setView((current) => ({ ...current, page }));
  const filtered = Boolean(query.trim() || filter !== "all");
  const firstAttention = useMemo(
    () => run?.lineage?.find(needsAttention),
    [run],
  );
  const counts = useMemo(
    () =>
      new Map(
        stepFilters.map(([value]) => [
          value,
          run?.lineage?.filter((step) => matchesFilter(step, value)).length ||
            0,
        ]),
      ),
    [run],
  );
  const stepSummary = useMemo(() => ruleStepSummary(run?.lineage ?? []), [run]);
  const search = useRef<HTMLInputElement>(null);
  const resultsId = useId();
  const stepHeadings = useRef(new Map<number, HTMLTableCellElement>());
  const jumpFocus = useRef<{
    identity: string;
    ordinal: number;
    from: HTMLElement;
  } | null>(null);
  useLayoutEffect(() => {
    const pending = jumpFocus.current;
    if (!pending) return;
    jumpFocus.current = null;
    if (pending.identity !== readIdentity) return;
    if (
      document.activeElement === pending.from ||
      (!pending.from.isConnected && document.activeElement === document.body)
    )
      stepHeadings.current.get(pending.ordinal)?.focus();
  });
  function changeFilters(query: string, filter: StepFilter) {
    setReceipt(null);
    setView({ page: 0, query, filter });
  }
  const previous = useRef<{ identity: string; run: RuleRunOutcome } | null>(
    null,
  );
  const resultHeading = useRef<HTMLHeadingElement>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  const retryFocus = useRef<{
    identity: string;
    from: HTMLElement;
    started: boolean;
  } | null>(null);
  function acceptResult(value: RuleRunOutcome) {
    previous.current = { identity: readIdentity, run: value };
    setSnapshot({ identity: readIdentity, value });
    setView((current) => ({
      ...current,
      page: Math.min(
        current.page,
        Math.max(
          0,
          Math.ceil(
            matchingSteps(value, current.query || "", current.filter || "all")
              .length / pageSize,
          ) - 1,
        ),
      ),
    }));
  }
  async function readRun(signal: AbortSignal, prior?: RuleRunOutcome) {
    const value = await readProgram<unknown>(
      scope,
      "application.rule.run.read",
      { workflowId },
      signal,
    );
    return exactRuleRunRead(value, workflowId, prior);
  }
  function withdrawResult(reason: unknown) {
    setSnapshot(null);
    setReceipt(null);
    setError(
      reason instanceof Error
        ? reason.message
        : "Unable to read this rule run.",
    );
  }
  const observation = useTransferStatusObserver({
    contextKey: readIdentity,
    enabled: Boolean(run && pendingRun(run) && !error),
    paused: reading,
    read: async (signal) => {
      const prior = previous.current;
      if (prior?.identity !== readIdentity) return false;
      try {
        const value = await readRun(signal, prior.run);
        if (signal.aborted) return false;
        acceptResult(value);
        if (!pendingRun(value)) onChanged?.();
        return pendingRun(value);
      } catch (reason) {
        if (!signal.aborted) withdrawResult(reason);
        return false;
      }
    },
  });
  function retryRead(from: HTMLElement) {
    retryFocus.current = { identity: readIdentity, from, started: false };
    setAttempt((value) => value + 1);
  }
  useLayoutEffect(() => {
    const pending = retryFocus.current;
    if (!pending) return;
    if (pending.identity !== readIdentity) {
      retryFocus.current = null;
      return;
    }
    if (!pending.started || reading) return;
    const target = run
      ? resultHeading.current
      : error
        ? retryButton.current
        : null;
    if (!target) return;
    retryFocus.current = null;
    if (
      document.activeElement === pending.from ||
      (!pending.from.isConnected && document.activeElement === document.body)
    )
      target.focus();
  });
  useEffect(() => () => ruleRequest.current?.abort(), [readIdentity]);
  useEffect(() => {
    observation.stop();
    const controller = new AbortController();
    if (retryFocus.current?.identity === readIdentity)
      retryFocus.current.started = true;
    const prior =
      previous.current?.identity === readIdentity
        ? previous.current.run
        : undefined;
    if (!prior) {
      setSnapshot(null);
      setReceipt(null);
    }
    setReading(true);
    setError("");
    void readRun(controller.signal, prior)
      .then((value) => {
        if (!controller.signal.aborted) {
          acceptResult(value);
          observation.resume();
          if (prior && pendingRun(prior) && !pendingRun(value)) onChanged?.();
        }
      })
      .catch((reason) => {
        if (!controller.signal.aborted) {
          withdrawResult(reason);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setReading(false);
      });
    return () => controller.abort();
  }, [readIdentity, refreshGeneration, attempt]);

  async function openRule() {
    if (!run || !onOpenReference || opening) return;
    const controller = new AbortController();
    ruleRequest.current = controller;
    setOpening(true);
    setOpenError("");
    try {
      const current = await readProgram<{
        defined: boolean;
        ruleId: string;
        stateToken: string;
        programDigest: string | null;
      }>(
        scope,
        "application.rule.read",
        { ruleId: run.ruleId },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (
        !current.defined ||
        current.ruleId !== run.ruleId ||
        !current.programDigest
      )
        throw new Error("The current rule definition is unavailable.");
      const reference = parseReferenceHandoff({
        format: "openepm.reference-handoff/v1",
        scope,
        origin: taskId ? { kind: "task", taskId } : null,
        target: {
          kind: "definition",
          artifactKind: "ApplicationRule",
          artifactId: run.ruleId,
        },
        returnTo: taskId ? { kind: "task", taskId } : null,
        observed: {
          stateToken: current.stateToken,
          definitionDigest: current.programDigest,
        },
        pendingOperation: null,
      });
      onOpenReference(reference);
    } catch (reason) {
      if (!controller.signal.aborted)
        setOpenError(
          reason instanceof Error ? reason.message : "Unable to open the rule.",
        );
    } finally {
      if (!controller.signal.aborted) setOpening(false);
    }
  }

  const start = page * pageSize;
  const steps = matches.slice(start, start + pageSize);
  return (
    <section className="task-rule-run" aria-label="Rule run result">
      {reading && (
        <p role="status">
          {run ? "Updating rule result…" : "Reading rule result…"}
        </p>
      )}
      {error && (
        <div>
          <p role="status">
            {taskId
              ? "Rule details are unavailable. The task status remains above."
              : "This calculation result could not be loaded."}
          </p>
          <details>
            <summary>Read error</summary>
            <p>{error}</p>
          </details>
          <button
            ref={retryButton}
            type="button"
            onClick={(event) => retryRead(event.currentTarget)}
          >
            Retry rule details
          </button>
        </div>
      )}
      {run && (
        <>
          <div className="task-rule-heading">
            <div>
              {run.ruleId !== displayedRuleId && <span>Calculation rule</span>}
              <h3
                ref={resultHeading}
                tabIndex={-1}
                className={
                  run.ruleId === displayedRuleId ? "sr-only" : undefined
                }
              >
                {run.ruleId === displayedRuleId ? "Run details" : run.ruleId}
              </h3>
              <div className="task-rule-overview">
                {!taskId && (
                  <p className="task-rule-status">
                    {workflowStatusLabel(run.status).replace(/^./, (letter) =>
                      letter.toUpperCase(),
                    )}
                  </p>
                )}
                <p
                  className="task-rule-progress"
                  role="status"
                  aria-atomic="true"
                >
                  <span className="sr-only">
                    {workflowStatusLabel(run.status)}.{" "}
                  </span>
                  <strong>
                    {run.committedUnits} of {run.unitCount}{" "}
                    {run.unitCount === 1 ? "step" : "steps"} published
                  </strong>
                </p>
              </div>
            </div>
            {onOpenReference &&
              Boolean(catalog.functions["application.rule.read"]) && (
                <button {...transferAction(opening, () => void openRule())}>
                  {opening ? "Opening…" : "Open current rule"}
                </button>
              )}
          </div>
          {openError && (
            <p className="inline-error" role="alert">
              {openError}
            </p>
          )}
          {run.errorCode &&
            !run.lineage?.some((step) => step.errorCode === run.errorCode) && (
              <CalculationFailure code={run.errorCode} />
            )}
          {stepSummary && <p className="task-rule-count-note">{stepSummary}</p>}
          {firstAttention &&
            !steps.some((step) => step.ordinal === firstAttention.ordinal) && (
              <div className="task-step-attention">
                <span>A step needs attention.</span>
                <button
                  type="button"
                  onClick={(event) => {
                    jumpFocus.current = {
                      identity: readIdentity,
                      ordinal: firstAttention.ordinal,
                      from: event.currentTarget,
                    };
                    setReceipt(null);
                    setView({
                      query: "",
                      filter: "all",
                      page: Math.floor((firstAttention.ordinal - 1) / pageSize),
                    });
                  }}
                >
                  Go to step {firstAttention.ordinal}
                </button>
              </div>
            )}
          <RuleRunInputs key={readIdentity} run={run} identity={readIdentity} />
          {run.freshness?.staleReasons.length ? (
            <p>
              The{" "}
              {run.freshness.staleReasons.includes("publication")
                ? "rule definition or its context has"
                : "model or policy context has"}{" "}
              changed since this run.
            </p>
          ) : null}

          {run.unitCount > pageSize && (
            <div className="task-step-tools">
              <label>
                Find step
                <input
                  ref={search}
                  type="search"
                  value={query}
                  placeholder="Name, number or error code"
                  aria-describedby={resultsId}
                  onChange={(event) =>
                    changeFilters(event.target.value, filter)
                  }
                />
              </label>
              <label>
                Show steps
                <select
                  value={filter}
                  aria-describedby={resultsId}
                  onChange={(event) =>
                    changeFilters(query, event.target.value as StepFilter)
                  }
                >
                  {stepFilters.map(([value, label]) => (
                    <option key={value} value={value}>
                      {label} ({counts.get(value)})
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}
          <div className="table-wrap task-step-table">
            <table>
              <caption>Execution steps</caption>
              <thead>
                <tr>
                  <th scope="col">Step</th>
                  <th scope="col">Result</th>
                </tr>
              </thead>
              <tbody>
                {steps.map((step) => (
                  <tr
                    key={step.ordinal}
                    className={
                      needsAttention(step)
                        ? "task-step-needs-attention"
                        : undefined
                    }
                  >
                    <th
                      scope="row"
                      tabIndex={-1}
                      ref={(node) => {
                        if (node) stepHeadings.current.set(step.ordinal, node);
                        else stepHeadings.current.delete(step.ordinal);
                      }}
                    >
                      <span className="task-step-number">{step.ordinal}.</span>{" "}
                      {step.unitName}
                    </th>
                    <td>
                      <div className="task-step-result">
                        <span>{ruleStepResult(step).label}</span>
                        {step.committed &&
                          step.receiptId &&
                          canInspectNonPolicyReceipt(catalog) && (
                            <button
                              type="button"
                              className="task-result-link"
                              aria-label={`View result for step ${step.ordinal}`}
                              onClick={() => setReceipt(step.receiptId)}
                            >
                              View result
                            </button>
                          )}
                      </div>
                      {step.errorCode && (
                        <CalculationFailure code={step.errorCode} />
                      )}
                    </td>
                  </tr>
                ))}
                {!steps.length && (
                  <tr>
                    <td colSpan={2}>No steps match these filters.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          {run.unitCount > pageSize && (
            <div className="task-step-pages">
              <span role="status" id={resultsId}>
                {filtered
                  ? matches.length <= pageSize
                    ? `${matches.length} matching ${matches.length === 1 ? "step" : "steps"} · ${run.unitCount} total`
                    : `Matches ${start + 1}–${Math.min(start + pageSize, matches.length)} of ${matches.length} · ${run.unitCount} total`
                  : `Steps ${start + 1}–${Math.min(start + pageSize, run.unitCount)} of ${run.unitCount}`}
              </span>
              {filtered && (
                <button
                  type="button"
                  onClick={() => {
                    changeFilters("", "all");
                    search.current?.focus();
                  }}
                >
                  Clear step filters
                </button>
              )}
              {matches.length > pageSize && (
                <>
                  <button
                    {...transferAction(page === 0, () => {
                      setReceipt(null);
                      setPage(page - 1);
                    })}
                  >
                    Previous steps
                  </button>
                  <button
                    {...transferAction(
                      start + pageSize >= matches.length,
                      () => {
                        setReceipt(null);
                        setPage(page + 1);
                      },
                    )}
                  >
                    Next steps
                  </button>
                </>
              )}
            </div>
          )}
          {receipt && (
            <ReceiptInspector
              scope={scope}
              catalog={catalog}
              operationId={receipt}
              title="Step result"
              close={() => setReceipt(null)}
            />
          )}
        </>
      )}
    </section>
  );
}
