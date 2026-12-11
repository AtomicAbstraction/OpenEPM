import "./metadata-creation.css";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ApiError, readProgram } from "./api";
import { useTransferStatusObserver } from "./useTransferStatusObserver";
import { outcomeAuthorityKey } from "./ReceiptInspector";
import { useGovernedEffectRecovery } from "./governed-effect-recovery";
import {
  LayoutCancellation,
  layoutWorkState,
  useLayoutCancellation,
  type LayoutWorkState,
} from "./LayoutCancellation";
import { useStableMutationIntentKey } from "./mutation-intent";
import type { ApplicationCatalog, Scope } from "./types";

import {
  activationAcknowledgement,
  activationOutcome,
  activationRead,
  activationRequest,
  identifier,
  layoutReplacementRead,
  reviewReplacement,
  replacementProgress,
  type ReplacementExpectation,
  type ReplacementProgress,
  type Acknowledgement,
  type ActivationReview,
  type LayoutActivationTarget,
  type Outcome,
} from "./layout-activation-contract";

const staleReviews = new Set([
  "LAYOUT_ACTIVATION_VALIDATION_STALE",
  "LAYOUT_ACTIVATION_STALE",
  "LAYOUT_DEPENDENCY_CERTIFICATE_STALE",
  "LAYOUT_SOURCE_INVENTORY_STALE",
  "STALE_LAYOUT_DEPENDENCIES",
  "LAYOUT_DEPENDENCY_INVENTORY_MISMATCH",
]);
const definiteRefusals = new Set([
  ...staleReviews,
  "APPLICATION_PROGRAM_INVALID",
  "APPLICATION_NOT_WRITABLE",
  "METADATA_ACTION_CONFIRMATION_REQUIRED",
  "OPERATION_ADMISSION_REQUIRED",
  "OPERATION_ADMISSION_MISMATCH",
  "REQUEST_TOO_LARGE",
  "LAYOUT_ACTIVATION_REQUEST_INVALID",
  "LAYOUT_ACTIVATION_REQUEST_CONFLICT",
  "LAYOUT_ACTIVATION_AUTHORIZATION_SCOPE_CHANGED",
  "LAYOUT_ACTIVATION_IDEMPOTENCY_CONFLICT",
  "LAYOUT_ACTIVATION_CONFLICTING_WORK",
  "LAYOUT_ACTIVATION_DECISION_INVALID",
  "LAYOUT_DEPENDENCY_LIMIT",
  "LAYOUT_DEPENDENCY_CERTIFICATE_LIMIT",
  "LAYOUT_DEPENDENCY_COMPATIBILITY_UNPROVEN",
  "LAYOUT_DEPENDENCY_CERTIFICATE_REQUIRED",
]);

function disposition(message: string) {
  if (staleReviews.has(message))
    return "The model or its dependencies changed after validation. Read the replacement and obtain a fresh private validation before requesting activation.";
  if (message === "LAYOUT_ACTIVATION_REQUEST_CONFLICT")
    return "An activation conflicts with this request. Check layout activation tasks in Activity before trying again.";
  if (message === "LAYOUT_DEPENDENCY_CERTIFICATE_REQUIRED")
    return "The replacement could not be validated for activation. Prepare it again.";
  return message;
}

type Observation =
  | {
      kind: "review";
      result: ActivationReview | null;
      work: LayoutWorkState | null;
      progress: ReplacementProgress;
    }
  | { kind: "outcome"; result: Outcome }
  | { kind: "error"; message: string };

export function LayoutActivation({
  scope,
  catalog,
  target,
  replacementExpectation,
  onActivated,
}: {
  scope: Scope;
  catalog: ApplicationCatalog | null;
  target: LayoutActivationTarget;
  replacementExpectation?: ReplacementExpectation;
  onActivated?: () => void;
}) {
  const owner = JSON.stringify([
    scope.workspaceId,
    scope.applicationId,
    catalog?.applicationAccess.issuer,
    catalog?.applicationAccess.subjectId,
    target.kind,
    target.id,
  ]);
  const canReview = Boolean(
    target.kind === "replacement" &&
      catalog?.applicationAccess.subjectId &&
      catalog.functions[layoutReplacementRead] &&
      catalog.functions[activationRequest] &&
      catalog.functions[activationRead],
  );
  const canRead = Boolean(catalog?.functions[activationRead]);
  const canReadReplacement = Boolean(catalog?.functions[layoutReplacementRead]);
  const context = JSON.stringify([
    owner,
    target.kind === "replacement" ? target.generationId : null,
    catalog?.revisions,
    catalog ? outcomeAuthorityKey(scope, catalog) : null,
    replacementExpectation,
    canReview,
    canRead,
    canReadReplacement,
  ]);
  const [entry, setEntry] = useState<{ context: string; value: Observation }>();
  const [saved, setSaved] = useState<{
    owner: string;
    result: Acknowledgement;
    review: ActivationReview;
  }>();
  const [linked, setLinked] = useState<{
    owner: string;
    activationId: string;
  }>();
  const [page, setPage] = useState(0);
  const [readingContext, setReadingContext] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const keyFor = useStableMutationIntentKey("layout-activation");
  const recovery = useGovernedEffectRecovery<ActivationReview, Acknowledgement>(
    target.kind === "replacement" ? scope : undefined,
    catalog,
    context,
    {
      path: "/api/metadata-action",
      tool: "execute_v2_metadata_program",
      editor: `metadata-layout-activation:${target.id}`,
      pendingLabel: "Layout activation with an unconfirmed outcome",
      functions: [activationRequest],
      subject: "layout activation",
      closePrompt:
        "Close this unconfirmed activation? Check layout activation tasks in Activity before preparing another request.",
      initialRefusal: (reason) =>
        reason instanceof ApiError &&
        (reason.kind === "authorization" ||
          ([400, 409, 413, 422].includes(reason.status) &&
            definiteRefusals.has(reason.code))),
      result: activationAcknowledgement,
    },
    (review, result) => {
      setEntry(undefined);
      setSaved({ owner, result, review });
    },
  );
  const acknowledged = saved?.owner === owner ? saved : undefined;
  const activationId =
    target.kind === "activation"
      ? target.id
      : (acknowledged?.result.activationId ??
        (linked?.owner === owner ? linked.activationId : undefined));
  const readContext = JSON.stringify([context, activationId]);
  const observation = entry?.context === readContext ? entry.value : undefined;
  const staleActivation = staleReviews.has(recovery.message);
  const review =
    observation?.kind === "review" && !staleActivation
      ? observation.result
      : null;
  const loading = readingContext === readContext;
  const currentWork = activationId
    ? observation?.kind === "outcome"
      ? observation.result
      : null
    : observation?.kind === "review"
      ? observation.work
      : null;
  const cancellation = useLayoutCancellation({
    scope,
    catalog,
    context: readContext,
    kind: activationId ? "activation" : "replacement",
    id: activationId ?? target.id,
    state: currentWork,
    onRefreshNeeded: () => {
      setEntry(undefined);
      observer.resume();
    },
  });
  const cancelling = cancellation.pending || cancellation.busy;

  const readable = Boolean(
    identifier(target.id) && (activationId ? canRead : canReadReplacement),
  );
  const observing =
    readable && !recovery.busy && !recovery.pending && !cancelling;
  const observer = useTransferStatusObserver({
    contextKey: readContext,
    enabled: observing,
    paused: false,
    immediate: true,
    read: inspect,
  });
  useLayoutEffect(
    () => () => controller.current?.abort(),
    [readContext, observing],
  );
  useLayoutEffect(() => setPage(0), [readContext]);

  const notifiedActivation = useRef<string | null>(null);
  const completedActivation =
    readable &&
    activationId &&
    observation?.kind === "outcome" &&
    observation.result.receipt
      ? JSON.stringify([owner, activationId])
      : null;
  useEffect(() => {
    if (
      !completedActivation ||
      !onActivated ||
      notifiedActivation.current === completedActivation
    )
      return;
    // A verified publication invalidates its parent model once. Catalogue
    // refreshes and repeated reads of this receipt must not start another loop.
    notifiedActivation.current = completedActivation;
    onActivated();
  }, [completedActivation, onActivated]);

  if (!readable) return null;

  async function inspect(signal: AbortSignal) {
    if (!observing || signal.aborted) return false;
    controller.current?.abort();
    const next = new AbortController();
    controller.current = next;
    const abort = () => next.abort();
    signal.addEventListener("abort", abort, { once: true });
    setReadingContext(readContext);
    try {
      let value: Observation;
      if (activationId) {
        const reply = await readProgram<unknown>(
          scope,
          activationRead,
          { activationId },
          next.signal,
        );
        value = {
          kind: "outcome",
          result: activationOutcome(reply, activationId, target, acknowledged),
        };
      } else if (target.kind === "replacement") {
        const reply = await readProgram<unknown>(
          scope,
          layoutReplacementRead,
          { requestId: target.id },
          next.signal,
        );
        const progress = replacementProgress(
          reply,
          target,
          replacementExpectation,
        );
        const result = reviewReplacement(reply, target);
        if (result.activationId) {
          if (!next.signal.aborted) {
            setEntry(undefined);
            setLinked({ owner, activationId: result.activationId });
          }
          return false;
        }
        value = {
          kind: "review",
          progress,
          result: result.review,
          work: layoutWorkState(reply, "replacement", target.id),
        };
      } else return false;
      if (next.signal.aborted) return false;
      setEntry({ context: readContext, value });
      return value.kind === "outcome"
        ? ["Requested", "Activating"].includes(value.result.status)
        : value.progress.automaticProgressionSupported &&
            ["Accepted", "Staging", "Staged"].includes(value.progress.status) &&
            value.progress.materializationStatus !== "Failed";
    } catch (reason) {
      if (!next.signal.aborted)
        setEntry({
          context: readContext,
          value: {
            kind: "error",
            message:
              reason instanceof Error
                ? reason.message ||
                  "The server did not confirm this layout activation state."
                : "The server did not confirm this layout activation state.",
          },
        });
      return false;
    } finally {
      signal.removeEventListener("abort", abort);
      if (controller.current === next) setReadingContext(null);
    }
  }

  function submit() {
    if (
      !review ||
      !canReview ||
      loading ||
      activationId ||
      recovery.busy ||
      recovery.pending ||
      cancelling ||
      cancellation.result?.status === "Cancelled" ||
      !window.confirm(
        "Request activation of this validated layout? Activation publishes the new layout for this application.",
      )
    )
      return;
    observer.stop();
    const idempotencyKey = keyFor([owner, review]);
    heading.current?.focus();
    setEntry(undefined);
    void recovery.submit(
      {
        workspaceId: scope.workspaceId,
        applicationId: scope.applicationId,
        confirmed: true,
        idempotencyKey,
        program: {
          languageVersion: 2,
          function: activationRequest,
          arguments: { ...review, idempotencyKey },
        },
      },
      review,
    );
  }

  const pending = recovery.pending || recovery.busy;
  const outcome =
    observation?.kind === "outcome" ? observation.result : undefined;
  const progress =
    observation?.kind === "review" ? observation.progress : undefined;
  const status = outcome?.status ?? progress?.status;
  const completed = Boolean(outcome?.receipt);
  const building = !activationId && !review;
  const title = staleActivation
    ? "Replacement needs fresh validation"
    : observation?.kind === "error"
      ? "Status unavailable"
      : completed
        ? "Model updated"
        : status === "Cancelled"
          ? "Model change cancelled"
          : status === "Failed" ||
              status === "ValidationFailed" ||
              progress?.materializationStatus === "Failed"
            ? "Model change needs attention"
            : activationId
              ? outcome
                ? "Activating model"
                : "Checking activation"
              : review
                ? "Ready to activate"
                : status === "Validated"
                  ? "Replacement is not eligible for activation"
                  : progress && !progress.automaticProgressionSupported
                    ? "Replacement requires a fresh request"
                    : status === "Staging"
                      ? "Preparing coordinates"
                      : status === "Staged"
                        ? progress?.materializationStatus === "Running"
                          ? "Building model data"
                          : "Validating replacement"
                        : status === "Accepted"
                          ? "Waiting to build replacement"
                          : "Checking model change";
  const stillWorking =
    status === "Requested" ||
    status === "Activating" ||
    Boolean(
      progress?.automaticProgressionSupported &&
        ["Accepted", "Staging", "Staged"].includes(progress.status) &&
        progress.materializationStatus !== "Failed",
    );
  return (
    <section
      className="layout-activation-review"
      aria-label="Layout activation"
    >
      <h3 ref={heading} tabIndex={-1}>
        Model change progress
      </h3>
      {!cancelling &&
        (pending ? (
          <>
            <p role="status">
              {recovery.busy
                ? "Checking the activation request…"
                : recovery.message ||
                  "The original layout activation is unconfirmed."}
            </p>
            {recovery.retryReady && (
              <button
                type="button"
                disabled={recovery.busy}
                onClick={() => {
                  heading.current?.focus();
                  void recovery.retry();
                }}
              >
                Check original activation
              </button>
            )}
            {recovery.reviewedProgram && (
              <button
                type="button"
                disabled={recovery.busy}
                onClick={() => void recovery.copyOriginal()}
              >
                Copy original activation for MCP
              </button>
            )}
            {recovery.canCloseRecovery && (
              <button
                type="button"
                disabled={recovery.busy}
                onClick={() => {
                  if (recovery.closeRecovery()) heading.current?.focus();
                }}
              >
                Close unconfirmed activation
              </button>
            )}
          </>
        ) : (
          <>
            <ol
              className="layout-progress-stages"
              aria-label="Model change stages"
            >
              <li
                data-state={activationId || review ? "complete" : "current"}
                aria-current={building ? "step" : undefined}
              >
                <span aria-hidden="true">
                  {activationId || review ? "✓" : "1"}
                </span>
                Build replacement
              </li>
              <li
                data-state={
                  completed
                    ? "complete"
                    : activationId || review
                      ? "current"
                      : "waiting"
                }
                aria-current={!building && !completed ? "step" : undefined}
              >
                <span aria-hidden="true">{completed ? "✓" : "2"}</span>
                Activate model
              </li>
            </ol>
            <div className="layout-progress-overview">
              <div role="status" className="layout-progress-state">
                <h4>{title}</h4>
                {progress && (
                  <>
                    <p>
                      {progress.stagedCoordinateCount.toLocaleString()} of{" "}
                      {progress.expectedCoordinateCount.toLocaleString()}{" "}
                      coordinates prepared
                    </p>
                    {progress.expectedCoordinateCount > 0 && (
                      <progress
                        aria-label="Coordinates prepared"
                        value={progress.stagedCoordinateCount}
                        max={progress.expectedCoordinateCount}
                      />
                    )}
                    {progress.status === "Validated" && !review && (
                      <p>
                        Private validation did not produce an eligible
                        activation review.
                      </p>
                    )}
                    {!progress.automaticProgressionSupported && !review && (
                      <p>
                        This request cannot progress automatically. Create a
                        fresh replacement from the current model.
                      </p>
                    )}
                    {progress.errorCode && <p>{progress.errorCode}</p>}
                  </>
                )}
                {review && (
                  <p>
                    The replacement is built and validated. Activation makes it
                    the shared model.
                  </p>
                )}
                {outcome?.errorCode && <p>{outcome.errorCode}</p>}
                {completed && (
                  <p>
                    Layout published at revision{" "}
                    {outcome!.receipt!.committedRevision}.
                    {outcome!.receipt!.addedDimensionId && (
                      <>
                        {" "}
                        Added dimension {outcome!.receipt!.addedDimensionId}.
                      </>
                    )}
                  </p>
                )}
                {stillWorking && (
                  <p>
                    {activationId
                      ? "Publication is in progress."
                      : "The published model stays available while the replacement is prepared."}
                  </p>
                )}
                {observation?.kind === "error" && (
                  <p role="alert">{observation.message}</p>
                )}
                {observation?.kind !== "error" &&
                  recovery.message &&
                  !completed && (
                    <p role="alert">{disposition(recovery.message)}</p>
                  )}
              </div>
              {review &&
                canReview &&
                cancellation.result?.status !== "Cancelled" && (
                  <div className="layout-progress-next">
                    <button
                      type="button"
                      className="primary"
                      disabled={loading || cancelling}
                      onClick={submit}
                    >
                      Request activation
                    </button>
                    <p>
                      Publishes the shared layout. Rebuild decisions require
                      separate follow-up work.
                    </p>
                  </div>
                )}
            </div>
            <div className="layout-progress-updates">
              <span>
                {loading && (!observation || observation.kind === "error")
                  ? "Updating status…"
                  : observer.phase === "watching" && stillWorking
                    ? "Updates automatically"
                    : stillWorking
                      ? "Automatic updates paused"
                      : ""}
              </span>
              <button
                type="button"
                aria-disabled={loading || cancelling || undefined}
                onClick={() => {
                  if (!loading && !cancelling) observer.resume();
                }}
              >
                {observation?.kind === "error"
                  ? "Retry status"
                  : "Refresh status"}
              </button>
              {observer.phase === "watching" && stillWorking && (
                <button type="button" onClick={() => observer.stop()}>
                  Pause updates
                </button>
              )}
            </div>
            {activationId && (
              <details className="layout-activation-technical">
                <summary>Technical activation details</summary>
                <p>
                  Activation <code>{activationId}</code>
                </p>
                {outcome?.receipt && (
                  <p>
                    Schema epoch {outcome.receipt.schemaEpoch} · Projection
                    generation {outcome.receipt.projectionGeneration}.
                  </p>
                )}
              </details>
            )}
            {review &&
              canReview &&
              cancellation.result?.status !== "Cancelled" && (
                <>
                  <details className="layout-activation-technical">
                    <summary>Technical activation details</summary>
                    <p>
                      Request <code>{target.id}</code>
                    </p>
                    <p>
                      Validated layout <code>{review.targetGenerationId}</code>
                    </p>
                    <p>
                      Certificate <code>{review.validationDigest}</code>
                    </p>
                    <p>
                      Source revision {review.expectedPins.sourceCommitRevision}{" "}
                      · Schema epoch {review.expectedPins.schemaEpoch}.
                    </p>
                  </details>
                  {review.dependencyDecisions.length > 0 && (
                    <details>
                      <summary>
                        {review.dependencyDecisions.length} dependency decisions
                      </summary>
                      <ul>
                        {review.dependencyDecisions
                          .slice(page * 25, page * 25 + 25)
                          .map((item) => (
                            <li key={JSON.stringify([item.kind, item.id])}>
                              {item.kind} {item.id} · {item.decision}
                            </li>
                          ))}
                      </ul>
                      {review.dependencyDecisions.length > 25 && (
                        <>
                          <button
                            type="button"
                            disabled={page === 0}
                            onClick={() => setPage(page - 1)}
                          >
                            Previous decisions
                          </button>
                          <button
                            type="button"
                            disabled={
                              (page + 1) * 25 >=
                              review.dependencyDecisions.length
                            }
                            onClick={() => setPage(page + 1)}
                          >
                            Next decisions
                          </button>
                        </>
                      )}
                    </details>
                  )}
                </>
              )}
          </>
        ))}
      {!recovery.busy && !recovery.pending && (
        <LayoutCancellation
          action={cancellation}
          refreshAvailable={Boolean(currentWork) && !loading}
        />
      )}
    </section>
  );
}
