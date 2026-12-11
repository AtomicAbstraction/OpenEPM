import {
  type Occurrence,
  readWorkflowOccurrencePage,
  reviewReturnEvidence,
  currentWorkflowReturn,
} from "./workflow-occurrence";
import "./focused-workspaces.css";
import "./workflow-workspace.css";
import { taskFunctionLabel } from "./task-list";
import { recordedTimestampLabel } from "./workflow-display";
import {
  useWorkflowView,
  type WorkflowViewPresentation,
} from "./workflow-view";
import { useWorkOrigin } from "./work-navigation";
import { useViewMemory } from "./view-memory";
import { useRefreshFocusTarget } from "./refresh-focus";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ApiError,
  isApplicationAccessDenied,
  isDefiniteEffectRefusal,
  readProgram,
  prepareAdmittedProgramEffect,
  replayAdmittedEffect,
  type AdmittedEffectPacket,
} from "./api";
import type { ApplicationCatalog, ApplicationSummary, Scope } from "./types";
import { usePreservedDraft, type DraftRecoveryLease } from "./unsaved-work";
import { useStableMutationIntentKey } from "./mutation-intent";
import { focusWhenInteractive } from "./MetadataReceiptRecovery";
import {
  ActivityPagination,
  activityPageBounds,
  blockedWorkflowDetail,
  readCompleteWorkflowWorklist,
  type BlockedWorkflowWork,
} from "./MyWork";
import {
  RECEIPT_AUTHORIZATION_STALE,
  ReceiptInspector,
  copyOperationReceiptCheck,
  exactOperationReceipt,
  outcomeAuthorityKey,
  outcomeReadError,
} from "./ReceiptInspector";
import { authoringContextKey } from "./python-authoring";
import {
  LEGACY_SEQUENCE_UNSUPPORTED,
  RETIRED_FUNCTION,
} from "./sequence-availability";
import {
  WorkflowStarter,
  WORKFLOW_LIST,
  WORKFLOW_READ,
  WORKFLOW_START,
  type WorkflowStartReview,
} from "./WorkflowStarter";

import {
  WorkflowEvidencePicker,
  type WorkflowEvidenceOption as EvidenceOption,
} from "./WorkflowEvidencePicker";

type ReadyActivity = {
  occurrenceId: string;
  occurrenceStateToken: string;
  flowId: string;
  flowName?: string;
  occurrenceStartedAt?: string;
  flowStateToken: string;
  definitionDigest: string;
  activityId: string;
  activityStateToken: string;
  name: string;
  kind: "Action" | "Review";
  destination: Record<string, unknown>;
  assignmentResolution: { assignmentId: string; kind: string };
};

const workflowEventLabels: Record<string, string> = {
  OccurrenceStarted: "Workflow started",
  ActivityCompleted: "Activity completed",
  ActivityReturned: "Review returned",
  OccurrenceCompleted: "Workflow completed",
  OccurrenceCancelled: "Workflow cancelled",
};

const evidenceAssessmentFunction =
  "application.workflow.activity.evidence.read";
const workflowReceiptFunction = "application.operation.receipt.read";
const workflowAuthorityStale = "APPLICATION_WORKFLOW_AUTHORIZATION_STALE";
const workflowAuthorityChangedMessage =
  "Your access changed during this workflow read. Refresh the workflow to check current assigned work.";
const initialActionAccessRefused =
  "The workflow action was refused after an access change. Refresh the workflow before reviewing it again.";
const originalOutcomeAccessChanged =
  "Your access changed. Refresh the workflow, then check the status of this action.";
const workflowReceiptContractUnsupported =
  "APPLICATION_WORKFLOW_RECEIPT_CONTRACT_UNSUPPORTED";
const workflowViewScopeMismatch =
  "APPLICATION_WORKFLOW_EVIDENCE_VIEW_SCOPE_MISMATCH";

function workflowReadError(reason: unknown) {
  if (reason instanceof ApiError && reason.code === workflowAuthorityStale)
    return workflowAuthorityChangedMessage;
  return reason instanceof Error ? reason.message : String(reason);
}

type EvidenceAssessment = {
  message: string;
  blocksReview?: true;
  requiredBasisCheck?: "current" | "unknown";
};

const reviewRefusalMessages: Readonly<Record<string, string>> = {
  APPLICATION_WORKFLOW_REVIEW_BASIS_STALE:
    "Required evidence has changed. Return the work to replace that evidence.",
  APPLICATION_WORKFLOW_REVIEW_BASIS_UNAVAILABLE:
    "Required evidence could not be verified. Check the evidence and refresh the workflow.",
};

// These codes are emitted by the fixed workflow, authorization, or admission
// checks. A bare HTTP failure cannot establish the outcome of a sent request.
const initialWorkflowRefusalCodes = new Set([
  workflowAuthorityStale,
  workflowReceiptContractUnsupported,
  workflowViewScopeMismatch,
  LEGACY_SEQUENCE_UNSUPPORTED,
  RETIRED_FUNCTION,
  "APPLICATION_WORKFLOW_EVIDENCE_VIEW_UNSUPPORTED",
  ...Object.keys(reviewRefusalMessages),
  "APPLICATION_WORKFLOW_STALE_CONTEXT",
  "APPLICATION_WORKFLOW_CURRENT_UNAVAILABLE",
  "APPLICATION_WORKFLOW_OCCURRENCE_UNAVAILABLE",
  "APPLICATION_WORKFLOW_OCCURRENCE_DEFINITION_STALE",
  "APPLICATION_WORKFLOW_OCCURRENCE_STALE",
  "APPLICATION_WORKFLOW_ACTIVITY_STALE",
  "APPLICATION_WORKFLOW_ACTIVITY_NOT_ASSIGNED",
  "APPLICATION_WORKFLOW_SELECTION_NOT_ASSIGNED",
  "APPLICATION_WORKFLOW_ASSIGNMENT_UNAVAILABLE",
  "APPLICATION_WORKFLOW_ASSIGNMENT_NOT_EFFECTIVE",
  "APPLICATION_WORKFLOW_RETURN_UNAVAILABLE",
  "APPLICATION_WORKFLOW_RETURN_TARGET_STALE",
  "APPLICATION_WORKFLOW_EVIDENCE_INVALID",
  "APPLICATION_WORKFLOW_EVIDENCE_UNAVAILABLE",
  "APPLICATION_WORKFLOW_EVIDENCE_NOT_CURRENT",
  "APPLICATION_WORKFLOW_EVIDENCE_EFFECT_MISMATCH",
  "APPLICATION_WORKFLOW_EVIDENCE_RECEIPT_MISMATCH",
  "APPLICATION_WORKFLOW_EVIDENCE_DESTINATION_MISMATCH",
  "APPLICATION_GRANT_REQUIRED",
  "APPLICATION_UNAVAILABLE",
  "APPLICATION_NOT_WRITABLE",
  "WORKSPACE_ADMIN_REQUIRED",
  "WORKSPACE_NOT_WRITABLE",
  "PROGRAM_VALIDATION_FAILED",
  "OPERATION_ADMISSION_EXPIRED",
]);

function reviewIdentity(
  identity: string,
  occurrenceId: unknown,
  activityId: unknown,
  activityStateToken: unknown,
) {
  return JSON.stringify([
    identity,
    occurrenceId,
    activityId,
    activityStateToken,
  ]);
}

function parseEvidenceAssessment(
  value: unknown,
  occurrenceId: string,
  activityId: string,
  activityStateToken: string,
): EvidenceAssessment {
  const unavailable = { message: "Current evidence could not be assessed." };
  if (!value || typeof value !== "object") return unavailable;
  const assessment = value as Record<string, unknown>;
  if (
    assessment.occurrenceId !== occurrenceId ||
    assessment.activityId !== activityId
  )
    return unavailable;
  if (
    assessment.state === "TemporarilyUnavailable" &&
    assessment.retryable === true
  )
    return {
      message:
        "Evidence changed during the check or could not be read. Check again.",
    };
  if (
    assessment.state === "NoCompletedBasis" &&
    assessment.basis === null &&
    assessment.suitability === "NotApplicable"
  )
    return {
      message:
        "This step no longer has a recorded completion. Refresh the workflow.",
    };
  if (
    assessment.state === "UnavailableToAssess" &&
    assessment.basis === null &&
    assessment.requireCurrent === null &&
    assessment.suitability === "Unknown" &&
    assessment.retryable === false &&
    !("activityStateToken" in assessment)
  )
    return { ...unavailable, requiredBasisCheck: "unknown" };
  if (assessment.activityStateToken !== activityStateToken) return unavailable;
  if (
    assessment.state === "NotApplicable" &&
    assessment.basis === "ManualAttestation"
  )
    return { message: "Completion recorded." };
  if (
    assessment.basis !== "ExactNumericEffects" &&
    assessment.basis !== "RulePublication" &&
    assessment.basis !== "CalculationPublication"
  )
    return unavailable;
  const evidenceName =
    assessment.basis === "ExactNumericEffects"
      ? "evidence"
      : assessment.basis === "RulePublication"
        ? "rule publication"
        : "calculated result";
  const recordedName =
    assessment.basis === "ExactNumericEffects"
      ? "numeric evidence"
      : evidenceName;
  if (
    assessment.state === "Current" &&
    assessment.suitability === "SuitableUnderConfiguredEvidenceCondition"
  )
    return {
      message: `The recorded ${recordedName} is current at the time of this check.`,
      ...(assessment.requireCurrent === true
        ? { requiredBasisCheck: "current" }
        : {}),
    };
  if (assessment.state === "Stale") {
    if (
      assessment.requireCurrent === true &&
      assessment.suitability === "UnsuitableNow"
    )
      return {
        message: `This ${evidenceName} is stale. The activity requires current evidence.`,
        blocksReview: true,
      };
    if (
      assessment.requireCurrent === false &&
      assessment.suitability === "HistoricalPermitted"
    )
      return {
        message: `This ${evidenceName} is stale. The activity allows historical evidence.`,
      };
  }
  return unavailable;
}

type WorkflowDefinition = {
  flowId: string;
  stateToken: string;
  definitionDigest: string;
  definition: {
    name?: string;
    activities: Array<{
      activityId: string;
      name?: string;
      kind: "Action" | "Review";
      dependsOn: string[];
      returnTo: string | null;
      evidenceContract:
        | { kind: "ManualAttestation"; statement: string }
        | {
            kind: "OperationReceipt";
            allowedFunctions: string[];
            requireCurrent: boolean;
          };
    }>;
  };
};

export function exactWorkflowDefinition(
  value: WorkflowDefinition,
  occurrence: Occurrence,
) {
  if (
    !value ||
    value.flowId !== occurrence.flowId ||
    value.stateToken !== occurrence.flowStateToken ||
    value.definitionDigest !== occurrence.definitionDigest ||
    !Array.isArray(value.definition?.activities)
  )
    throw new Error(
      "The current workflow definition no longer matches this occurrence. Refresh its context; no action was submitted.",
    );
  for (const activity of value.definition.activities) {
    const evidence = activity?.evidenceContract;
    if (
      !activity ||
      typeof activity.activityId !== "string" ||
      !["Action", "Review"].includes(activity.kind) ||
      !Array.isArray(activity.dependsOn) ||
      activity.dependsOn.some((id) => typeof id !== "string") ||
      !(activity.returnTo === null || typeof activity.returnTo === "string") ||
      !(
        (evidence?.kind === "ManualAttestation" &&
          typeof evidence.statement === "string") ||
        (evidence?.kind === "OperationReceipt" &&
          Array.isArray(evidence.allowedFunctions) &&
          evidence.allowedFunctions.length > 0 &&
          evidence.allowedFunctions.every((name) => typeof name === "string") &&
          typeof evidence.requireCurrent === "boolean")
      )
    )
      throw new Error(
        "Workflow activity requirements are unavailable. Refresh before reviewing this occurrence.",
      );
  }
  return value;
}

type EvidenceListRequest = {
  scope: Scope;
  occurrenceId: string;
  activityId: string;
};

type EvidencePage = {
  items: EvidenceOption[];
  nextBeforeCommittedRevision: number | null;
};

type EvidenceReadFailure = { message: string; diagnostic?: string };

function evidenceReadFailure(
  reason: unknown,
  older = false,
): EvidenceReadFailure {
  return {
    message:
      reason instanceof ApiError && reason.message !== reason.code
        ? reason.message
        : older
          ? "Older completed activities could not be loaded. Try loading them again."
          : "Completed activities could not be loaded. Refresh the workflow to try again.",
    diagnostic:
      reason instanceof ApiError
        ? reason.code
        : reason instanceof Error
          ? reason.message
          : undefined,
  };
}

function EvidenceReadFailureMessage({
  failure,
}: {
  failure: EvidenceReadFailure;
}) {
  return (
    <div className="inline-error" role="alert">
      <p>{failure.message}</p>
      {failure.diagnostic && failure.diagnostic !== failure.message && (
        <details>
          <summary>Technical details</summary>
          <code>{failure.diagnostic}</code>
        </details>
      )}
    </div>
  );
}

type EvidenceListResult = { request: EvidenceListRequest } & (
  | {
      state: "ready" | "paging";
      page: EvidencePage;
      failure?: EvidenceReadFailure;
      loadedOlder?: true;
    }
  | { state: "unavailable"; failure: EvidenceReadFailure }
);

type WorkflowAttempt = {
  packet: AdmittedEffectPacket;
  kind: "start" | "complete" | "return" | "cancel";
  identity: string;
  expectedReturnTarget?: string;
  admissionExpired?: true;
};

function startReviewRefusal(kind: WorkflowAttempt["kind"], reason: unknown) {
  if (kind !== "start" || !(reason instanceof ApiError)) return;
  if (reason.code === "APPLICATION_WORKFLOW_STALE_CONTEXT")
    return {
      reloadNotice:
        "The workflow context changed. Open the first workflow page and review the current workflow before starting.",
    };
  if (reason.code === "APPLICATION_WORKFLOW_CURRENT_UNAVAILABLE")
    return {
      reloadNotice:
        "The selected workflow is unavailable for a new occurrence. Open the first workflow page to choose a current workflow.",
    };
  if (reason.code === workflowReceiptContractUnsupported)
    return {
      reloadNotice:
        "A workflow administrator must update the evidence condition before this workflow can start. Open the first workflow page to choose a current workflow.",
    };
  if (reason.code === workflowViewScopeMismatch)
    return {
      reloadNotice:
        "A workflow administrator must align the saved view and workflow selections before this workflow can start. Open the first workflow page to choose a current workflow.",
    };
  if (reason.code === LEGACY_SEQUENCE_UNSUPPORTED)
    return {
      reloadNotice:
        "A workflow administrator must replace the unavailable legacy sequence before this workflow can start. Open the first workflow page to choose a current workflow.",
    };
  if (reason.code === RETIRED_FUNCTION)
    return {
      reloadNotice:
        "A workflow administrator must replace the retired destination before this workflow can start. Open the first workflow page to choose a current workflow.",
    };
}

function confirmsWorkflowOutcome(
  attempt: WorkflowAttempt,
  outcome: Record<string, unknown>,
  receipt = false,
) {
  const { program } = attempt.packet.body;
  const args = program.arguments as Record<string, unknown>;
  if (outcome.function !== program.function) return false;
  if (attempt.kind === "start") {
    return (
      outcome.status === "Active" &&
      typeof outcome.occurrenceId === "string" &&
      /^[0-9a-f]{32}$/.test(outcome.occurrenceId) &&
      (receipt ||
        (outcome.flowId === args.flowId &&
          outcome.flowStateToken === args.expectedStateToken &&
          typeof outcome.occurrenceStateToken === "string" &&
          /^[0-9a-f]{64}$/.test(outcome.occurrenceStateToken)))
    );
  }
  if (outcome.occurrenceId !== args.occurrenceId) return false;
  if (attempt.kind === "cancel") return outcome.status === "Cancelled";
  if (outcome.activityId !== args.activityId) return false;
  if (attempt.kind === "return")
    return (
      outcome.status === "Active" &&
      Boolean(attempt.expectedReturnTarget) &&
      outcome.returnedToActivityId === attempt.expectedReturnTarget
    );
  return outcome.status === "Active" || outcome.status === "Completed";
}

type BasisCheck = {
  context: string;
  authority: string;
  occurrenceId: string;
  activityId: string;
  activityStateToken: string;
};

export function mergeWorkflowEvidence(
  current: EvidenceOption[],
  page: EvidencePage,
  before?: number,
) {
  const cursor = page.nextBeforeCommittedRevision;
  if (
    !Array.isArray(page.items) ||
    !(
      cursor === null ||
      (Number.isSafeInteger(cursor) &&
        cursor > 0 &&
        (before === undefined || cursor < before))
    )
  )
    throw new Error(
      "Workflow evidence continuation is invalid. Refresh the activity.",
    );
  const seen = new Set(current.map((item) => item.selectionKey));
  for (const item of page.items) {
    if (
      !item ||
      typeof item.selectionKey !== "string" ||
      !item.selectionKey ||
      typeof item.label !== "string" ||
      typeof item.current !== "boolean" ||
      item.outcome !== "Committed" ||
      !Number.isFinite(Date.parse(item.occurredAt)) ||
      seen.has(item.selectionKey)
    )
      throw new Error(
        "Workflow evidence response is invalid or repeated. Refresh the activity.",
      );
    seen.add(item.selectionKey);
  }
  return {
    items: [...current, ...page.items],
    nextBeforeCommittedRevision: cursor,
  };
}

export const genericWorkflowActionBody = (
  scope: Scope,
  program: Record<string, unknown>,
  idempotencyKey: string,
) => ({ ...scope, program, idempotencyKey, confirmed: true });

export function GenericWorkflow({
  app,
  catalog: confirmedCatalog,
  catalogueUnavailable: catalogueReadFailed = false,
  onRefreshCatalog,
  targetOccurrenceId,
  targetActivityId,
  openDestination,
  destinationUnavailable,
  openMyWork,
  openOccurrence,
  onRequestTransition = (action) => action(),
}: {
  app?: ApplicationSummary;
  catalog: ApplicationCatalog | null;
  catalogueUnavailable?: boolean;
  onRefreshCatalog?: () => Promise<unknown>;
  targetOccurrenceId?: string;
  targetActivityId?: string;
  onRequestTransition?: (action: () => void) => void;
  openMyWork?: () => void;
  openOccurrence?: (occurrenceId: string) => void;
  openDestination?: (
    destination: Record<string, unknown>,
    activityContext?: { occurrenceId: string; activityId: string },
    opening?: { view: WorkflowViewPresentation | null; signal: AbortSignal },
  ) => string | null | undefined | Promise<string | null | undefined>;
  destinationUnavailable?: (
    destination: Record<string, unknown>,
  ) => string | null;
}) {
  const [chosenActivity, setChosenActivity] = useState<{
    context: string;
    occurrenceId: string;
    activityId: string;
  } | null>(null);
  const [occurrenceResult, setOccurrenceResult] = useState<{
    request: { scope: Scope; occurrenceId: string };
    value: Occurrence | null;
    error?: string;
  } | null>(null);
  const [historyResult, setHistoryResult] = useState<{
    occurrence: Occurrence;
    events: Occurrence["events"];
    next: number | null;
    pending?: true;
    changed?: true;
    error?: string;
  } | null>(null);
  const historyRequest = useRef<AbortController | null>(null);
  const [definitionResult, setDefinitionResult] = useState<{
    request: { scope: Scope; occurrence: Occurrence };
    value: WorkflowDefinition | null;
    error?: string;
  } | null>(null);
  const [storedReceiptId, setReceiptId] = useState("");
  const [evidenceResult, setEvidenceResult] =
    useState<EvidenceListResult | null>(null);
  const evidenceController = useRef<AbortController | null>(null);
  const evidenceFocusOrigin = useRef<{
    request: EvidenceListRequest;
    button: HTMLButtonElement;
  } | null>(null);
  const [storedReturnReason, setReturnReason] = useState("");
  const [admitting, setAdmitting] = useState(false);
  const [settling, setSettling] = useState<"send" | "receipt" | null>(null);
  const settlementRequest = useRef<AbortController | null>(null);
  const busy = admitting || settling !== null;
  const [error, setError] = useState("");
  const [actionOutcome, setActionOutcome] = useState<{
    kind: WorkflowAttempt["kind"];
    status: string;
    occurrenceId: string;
    operationId: string;
  } | null>(null);
  const actionFocusOrigin = useRef<HTMLButtonElement | null>(null);
  const recoveryHeading = useRef<HTMLHeadingElement>(null);
  const resultStatus = useRef<HTMLParagraphElement>(null);
  const startedOccurrenceButton = useRef<HTMLButtonElement>(null);
  const [inspectReceiptId, setInspectReceiptId] = useState("");
  const [destinationError, setDestinationError] = useState("");
  const [destinationOpening, setDestinationOpening] = useState(false);
  const destinationRequest = useRef<AbortController | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [withdrawnAccess, setWithdrawnAccess] = useState<{
    authority: string;
    message: string;
  } | null>(null);
  const [checkingAccess, setCheckingAccess] = useState(false);
  const workflowPage = useRef<HTMLDivElement>(null);
  const refreshButton = useRef<HTMLButtonElement>(null);
  const activityHeading = useRef<HTMLHeadingElement>(null);
  const activityListHeading = useRef<HTMLHeadingElement>(null);
  const activitySearch = useRef<HTMLInputElement>(null);
  const activityList = useRef<HTMLDivElement>(null);
  const [activityPane, setActivityPane] = useState<"list" | "detail">(
    targetOccurrenceId ? "detail" : "list",
  );
  const [showPublished, setShowPublished] = useState(!targetOccurrenceId);
  const activityFocus = useRef<"list" | "detail" | "library" | "search" | null>(
    null,
  );
  const [basisTarget, setBasisTarget] = useState<BasisCheck | null>(null);
  const basisMessageId = useId();
  const [basisRefresh, setBasisRefresh] = useState(0);
  const [pausedBasisContext, setPausedBasisContext] = useState<string | null>(
    null,
  );
  const [basisResults, setBasisResults] = useState(
    () => new Map<string, EvidenceAssessment & { target: BasisCheck }>(),
  );
  const [reviewRefusal, setReviewRefusal] = useState<{
    identity: string;
    message: string;
    version: number;
  } | null>(null);
  const [attempt, setAttempt] = useState<WorkflowAttempt | null>(null);
  const [missingReceiptCheck, setMissingReceiptCheck] = useState<string | null>(
    null,
  );
  const [receiptHandoff, setReceiptHandoff] = useState<{
    key: string;
    message: string;
  } | null>(null);
  const workflowIntentKey = useStableMutationIntentKey("workflow-ui");
  const scope = app
    ? { workspaceId: app.workspaceId, applicationId: app.applicationId }
    : null;
  const confirmedAuthority =
    app && confirmedCatalog
      ? JSON.stringify([
          authoringContextKey(app, confirmedCatalog),
          confirmedCatalog.applicationAccess.role,
          confirmedCatalog.applicationAccess.workspaceAdministrator,
          confirmedCatalog.revisions.capability,
          refresh,
        ])
      : null;
  const currentAuthority = useRef(confirmedAuthority);
  currentAuthority.current = confirmedAuthority;
  const accessRefusal =
    withdrawnAccess?.authority === confirmedAuthority ? withdrawnAccess : null;
  const accessNeedsRefresh = accessRefusal !== null;
  const catalog = accessNeedsRefresh ? null : confirmedCatalog;
  const [, setWorkOrigin] = useWorkOrigin(app, catalog);
  const catalogueUnavailable =
    catalogueReadFailed || (accessNeedsRefresh && !checkingAccess);

  function withdrawWorkflowAccess(
    reason: unknown,
    message = workflowAuthorityChangedMessage,
  ) {
    if (
      !isApplicationAccessDenied(reason) &&
      !(
        reason instanceof ApiError &&
        [workflowAuthorityStale, RECEIPT_AUTHORIZATION_STALE].includes(
          reason.code,
        )
      )
    )
      return false;
    if (
      confirmedAuthority !== null &&
      currentAuthority.current === confirmedAuthority
    ) {
      const active = workflowPage.current?.ownerDocument.activeElement;
      if (active && workflowPage.current?.contains(active))
        refreshButton.current?.focus();
      setWithdrawnAccess({ authority: confirmedAuthority, message });
    }
    return true;
  }
  const canRead = Boolean(catalog?.functions["application.workflow.worklist"]);
  const canReadOccurrence = Boolean(
    catalog?.functions["application.workflow.occurrence.read"],
  );
  const canReadDefinition = Boolean(
    catalog?.functions["application.workflow.read"],
  );
  const authorityKey =
    app && catalog ? authoringContextKey(app, catalog) : "unavailable";
  const settlementAuthority =
    scope && catalog ? outcomeAuthorityKey(scope, catalog) : null;
  const listOwner = JSON.stringify([
    app?.workspaceId,
    app?.applicationId,
    settlementAuthority,
    catalog?.applicationAccess.authorizationModel,
    canRead,
    targetOccurrenceId ?? null,
  ]);
  // Remember navigation within the requested list, independently of the
  // selected activity. Current records and completion evidence are reread.
  const [listView, setListView] = useViewMemory(listOwner, "workflow-ready", {
    query: "",
    page: 0,
  });
  const query = listView.query;
  const workPage = listView.page;
  const setWorkPage = (page: number) =>
    setListView((current) => ({ ...current, page }));
  const canStart = Boolean(
    settlementAuthority &&
      catalog?.functions[WORKFLOW_LIST] &&
      catalog.functions[WORKFLOW_READ] &&
      catalog.functions[WORKFLOW_START],
  );
  const libraryView = canStart && showPublished && activityPane === "list";
  const canReadOriginalReceipt = Boolean(
    catalog?.functions[workflowReceiptFunction],
  );
  useLayoutEffect(() => {
    actionFocusOrigin.current = null;
    setSettling(null);
    setActionOutcome(null);
    setMissingReceiptCheck(null);
    return () => {
      // The packet remains retained. Cancelling this wait does not cancel an
      // effect that the server may already have committed.
      settlementRequest.current?.abort();
      settlementRequest.current = null;
    };
  }, [settlementAuthority, canReadOriginalReceipt]);
  useEffect(() => {
    const releaseActionFocus = (event: FocusEvent) => {
      if (
        actionFocusOrigin.current &&
        event.target !== actionFocusOrigin.current &&
        event.target !== document.body
      )
        actionFocusOrigin.current = null;
    };
    document.addEventListener("focusin", releaseActionFocus);
    return () => document.removeEventListener("focusin", releaseActionFocus);
  }, []);
  const identityKey = JSON.stringify([
    app?.workspaceId,
    app?.applicationId,
    confirmedCatalog?.applicationAccess.issuer,
    confirmedCatalog?.applicationAccess.subjectId,
  ]);
  const choiceContext = JSON.stringify([
    identityKey,
    targetOccurrenceId,
    targetActivityId,
  ]);
  useLayoutEffect(() => {
    setActivityPane(targetOccurrenceId ? "detail" : "list");
    setShowPublished(!targetOccurrenceId);
    activityFocus.current = null;
  }, [choiceContext]);
  useLayoutEffect(() => {
    const pending = activityFocus.current;
    if (!pending) return;
    activityFocus.current = null;
    if (pending === "detail") activityHeading.current?.focus();
    else if (pending === "search") activitySearch.current?.focus();
    else if (pending === "library") {
      workflowPage.current
        ?.querySelector<HTMLHeadingElement>(".workflow-starter h2")
        ?.focus();
    } else {
      const selectedButton =
        activityList.current?.querySelector<HTMLButtonElement>(
          'button[aria-pressed="true"]',
        );
      (
        selectedButton ??
        activitySearch.current ??
        activityListHeading.current
      )?.focus();
    }
  }, [activityPane, chosenActivity, libraryView]);
  const choice =
    catalog && chosenActivity?.context === choiceContext
      ? chosenActivity
      : null;
  const requestedOccurrenceId = choice?.occurrenceId ?? targetOccurrenceId;
  const requestedActivityId = choice?.activityId ?? targetActivityId;
  useEffect(() => {
    if (catalog && chosenActivity && !choice) setChosenActivity(null);
  }, [catalog, chosenActivity, choice]);
  const worklistRequest = useMemo(
    () => ({ scope, occurrenceId: targetOccurrenceId }),
    [
      app?.workspaceId,
      app?.applicationId,
      catalog,
      refresh,
      targetOccurrenceId,
      targetActivityId,
    ],
  );
  const [worklistResult, setWorklistResult] = useState<
    | {
        request: typeof worklistRequest;
        state: "ready";
        complete: boolean;
        items: ReadyActivity[];
        blockedItems: BlockedWorkflowWork[];
      }
    | { request: typeof worklistRequest; state: "error" }
    | null
  >(null);
  const currentWorklist =
    canRead && worklistResult?.request === worklistRequest
      ? worklistResult
      : null;
  const worklistRead =
    currentWorklist?.state === "ready" && currentWorklist.complete;
  const worklistLoading = Boolean(
    scope &&
      canRead &&
      (!currentWorklist ||
        (currentWorklist.state === "ready" && !currentWorklist.complete)),
  );
  const checkingWorklist = Boolean(app && !catalog && !catalogueUnavailable);
  const ready = currentWorklist?.state === "ready" ? currentWorklist.items : [];
  const blocked =
    currentWorklist?.state === "ready" ? currentWorklist.blockedItems : [];
  const blockedTarget = requestedOccurrenceId
    ? blocked.find(
        (item) =>
          item.occurrenceId === requestedOccurrenceId &&
          (!requestedActivityId || item.activityId === requestedActivityId),
      )
    : undefined;
  const selected = requestedOccurrenceId
    ? ready.find(
        (item) =>
          item.occurrenceId === requestedOccurrenceId &&
          (!requestedActivityId || item.activityId === requestedActivityId),
      )
    : libraryView
      ? undefined
      : ready[0];
  const destinationUnavailableReason = selected
    ? destinationUnavailable?.(selected.destination)
    : null;
  const searchableReady = useMemo(
    () =>
      ready.map((item) => ({
        item,
        text: `${item.name} ${item.kind} ${item.flowId} ${item.flowName || ""} ${item.occurrenceId} ${item.occurrenceStartedAt || ""} ${recordedTimestampLabel(item.occurrenceStartedAt) || ""} ${item.assignmentResolution?.assignmentId ?? ""}`.toLocaleLowerCase(),
      })),
    [ready],
  );
  const filteredReady = useMemo(
    () =>
      searchableReady
        .filter(({ text }) => text.includes(query.trim().toLocaleLowerCase()))
        .map(({ item }) => item),
    [searchableReady, query],
  );
  const workBounds = activityPageBounds(workPage, filteredReady.length);
  const visibleReady = filteredReady.slice(workBounds.start, workBounds.end);
  const currentIdentity = useRef(identityKey);
  currentIdentity.current = identityKey;
  const currentAttempt = attempt?.identity === identityKey ? attempt : null;
  const receiptCheckKey =
    currentAttempt && settlementAuthority
      ? JSON.stringify([
          settlementAuthority,
          currentAttempt.packet.body.idempotencyKey,
        ])
      : null;
  const canReplayOriginal = Boolean(
    currentAttempt &&
      settlementAuthority &&
      !currentAttempt.admissionExpired &&
      catalog?.functions[String(currentAttempt.packet.body.program.function)] &&
      (!canReadOriginalReceipt || missingReceiptCheck === receiptCheckKey),
  );
  useLayoutEffect(() => {
    const origin = actionFocusOrigin.current;
    if (!origin || busy) return;
    actionFocusOrigin.current = null;
    const document = origin.ownerDocument;
    if (
      document.activeElement !== origin &&
      document.activeElement !== document.body
    )
      return;
    if (actionOutcome)
      return focusWhenInteractive(
        actionOutcome.kind === "start"
          ? (startedOccurrenceButton.current ?? resultStatus.current)
          : resultStatus.current,
      );
    if (currentAttempt) return focusWhenInteractive(recoveryHeading.current);
  }, [busy, currentAttempt, actionOutcome]);
  const draftIdentity = useRef(identityKey);
  const ownDraft = draftIdentity.current === identityKey;
  const draftActivity = useRef<string | null>(null);
  const selectedActivity = selected
    ? reviewIdentity(
        identityKey,
        selected.occurrenceId,
        selected.activityId,
        selected.activityStateToken,
      )
    : null;
  const ownActivityDraft =
    ownDraft &&
    (selectedActivity === null || selectedActivity === draftActivity.current);
  // While recovering, the exact admitted proposal is the display owner too;
  // loading the current worklist must not blank its original reason/evidence.
  const pendingArguments = currentAttempt?.packet.body.program.arguments as
    | { reason?: unknown; evidence?: { operationId?: unknown } }
    | undefined;
  const receiptId =
    currentAttempt?.kind === "complete" &&
    typeof pendingArguments?.evidence?.operationId === "string"
      ? pendingArguments.evidence.operationId
      : ownActivityDraft
        ? storedReceiptId
        : "";
  const returnReason =
    currentAttempt?.kind === "return" &&
    typeof pendingArguments?.reason === "string"
      ? pendingArguments.reason
      : ownActivityDraft
        ? storedReturnReason
        : "";
  useEffect(() => {
    if (draftIdentity.current === identityKey) return;
    draftIdentity.current = identityKey;
    draftActivity.current = null;
    setAttempt(null);
    setReceiptId("");
    setReturnReason("");
    setInspectReceiptId("");
    setActionOutcome(null);
  }, [identityKey]);
  const proposalLocked = busy || Boolean(currentAttempt);
  const destinationIdentity = JSON.stringify(selected?.destination);
  useLayoutEffect(() => {
    destinationRequest.current?.abort();
    destinationRequest.current = null;
    setDestinationOpening(false);
    setDestinationError("");
    return () => {
      destinationRequest.current?.abort();
      destinationRequest.current = null;
    };
  }, [
    confirmedAuthority,
    selectedActivity,
    destinationIdentity,
    catalogueUnavailable,
  ]);
  useEffect(() => {
    setError("");
    if (!worklistRequest.scope || !canRead) return;
    const controller = new AbortController();
    const showWorklist = (
      {
        items,
        blockedItems,
      }: {
        items: ReadyActivity[];
        blockedItems: BlockedWorkflowWork[];
      },
      complete: boolean,
    ) => {
      if (controller.signal.aborted) return;
      setWorklistResult({
        request: worklistRequest,
        state: "ready",
        complete,
        items,
        blockedItems,
      });
    };
    void readCompleteWorkflowWorklist<ReadyActivity>(
      worklistRequest.scope,
      controller.signal,
      {
        occurrenceId: worklistRequest.occurrenceId,
        onFirstPage: (worklist) => showWorklist(worklist, false),
      },
    )
      .then((worklist) => showWorklist(worklist, true))
      .catch((reason: Error) => {
        if (!controller.signal.aborted) {
          if (withdrawWorkflowAccess(reason)) return;
          if (
            activityList.current?.contains(
              activityList.current.ownerDocument.activeElement,
            )
          )
            refreshButton.current?.focus();
          setWorklistResult({ request: worklistRequest, state: "error" });
          setError(workflowReadError(reason));
        }
      });
    return () => controller.abort();
  }, [worklistRequest, canRead]);

  const occurrenceId = selected?.occurrenceId || requestedOccurrenceId;
  const occurrenceRequest = useMemo(
    () =>
      scope && occurrenceId && canReadOccurrence
        ? { scope, occurrenceId }
        : null,
    [
      app?.workspaceId,
      app?.applicationId,
      occurrenceId,
      refresh,
      authorityKey,
      canReadOccurrence,
      catalog?.applicationAccess.role,
      catalog?.applicationAccess.workspaceAdministrator,
      catalog?.revisions.commit,
      catalog?.revisions.capability,
    ],
  );
  const currentOccurrence =
    occurrenceResult?.request === occurrenceRequest ? occurrenceResult : null;
  const occurrence = currentOccurrence?.value ?? null;
  const history =
    historyResult?.occurrence === occurrence ? historyResult : null;
  const historyEvents = history?.events ?? occurrence?.events ?? [];
  const nextHistory = history
    ? history.next
    : (occurrence?.nextEventOrdinal ?? null);
  const historyChanged = Boolean(history?.changed);
  // Only a current, authorized occurrence establishes a terminal outcome.
  // An empty worklist or an action receipt alone does not establish it.
  const terminalRun =
    occurrence?.occurrenceId === targetOccurrenceId &&
    !historyChanged &&
    (occurrence?.status === "Completed" || occurrence?.status === "Cancelled")
      ? occurrence
      : null;
  const runOverview = Boolean(
    terminalRun && (activityPane === "list" || !requestedActivityId),
  );
  const canCancelOccurrence =
    occurrence?.status === "Active" &&
    !historyChanged &&
    Boolean(catalog?.functions["application.workflow.occurrence.cancel"]);
  const occurrenceLoading = Boolean(occurrenceRequest && !currentOccurrence);
  const definitionRequest = useMemo(
    () =>
      canReadDefinition && occurrenceRequest && occurrence
        ? { scope: occurrenceRequest.scope, occurrence }
        : null,
    [canReadDefinition, occurrenceRequest, occurrence],
  );
  const currentDefinition =
    definitionResult?.request === definitionRequest ? definitionResult : null;
  const definition = currentDefinition?.value ?? null;
  const definitionLoading = Boolean(definitionRequest && !currentDefinition);
  const canRefresh =
    accessNeedsRefresh || canRead || Boolean(occurrenceRequest);
  const refreshBlocked = accessNeedsRefresh
    ? checkingAccess || busy
    : worklistLoading ||
      occurrenceLoading ||
      definitionLoading ||
      proposalLocked;
  const currentError =
    accessRefusal?.message ||
    error ||
    currentOccurrence?.error ||
    currentDefinition?.error;
  useEffect(() => {
    if (!occurrenceRequest) return;
    const controller = new AbortController();
    readWorkflowOccurrencePage(
      occurrenceRequest.scope,
      occurrenceRequest.occurrenceId,
      0,
      true,
      controller.signal,
    )
      .then((value) => {
        if (!controller.signal.aborted)
          setOccurrenceResult({ request: occurrenceRequest, value });
      })
      .catch((reason: Error) => {
        if (controller.signal.aborted || withdrawWorkflowAccess(reason)) return;
        setOccurrenceResult({
          request: occurrenceRequest,
          value: null,
          error: workflowReadError(reason),
        });
      });
    return () => controller.abort();
  }, [occurrenceRequest]);

  useLayoutEffect(() => {
    setHistoryResult(null);
    return () => {
      historyRequest.current?.abort();
      historyRequest.current = null;
    };
  }, [occurrenceRequest]);

  async function loadActivityHistory() {
    if (
      !occurrence ||
      !occurrenceRequest ||
      nextHistory === null ||
      historyRequest.current
    )
      return;
    const controller = new AbortController();
    historyRequest.current = controller;
    const original = { occurrence, events: historyEvents, next: nextHistory };
    setHistoryResult({ ...original, pending: true });
    try {
      const page = await readWorkflowOccurrencePage(
        occurrenceRequest.scope,
        occurrence.occurrenceId,
        nextHistory,
        false,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (
        page.occurrenceStateToken !== occurrence.occurrenceStateToken ||
        page.flowStateToken !== occurrence.flowStateToken ||
        page.flowId !== occurrence.flowId ||
        page.definitionDigest !== occurrence.definitionDigest ||
        page.lastEventOrdinal !== occurrence.lastEventOrdinal
      ) {
        setHistoryResult({
          ...original,
          next: null,
          changed: true,
          error:
            "The workflow occurrence changed. Refresh it before reviewing or loading more history.",
        });
        return;
      }
      setHistoryResult({
        ...original,
        events: [...historyEvents, ...page.events],
        next: page.nextEventOrdinal ?? null,
      });
    } catch (reason) {
      if (!controller.signal.aborted && !withdrawWorkflowAccess(reason))
        setHistoryResult({
          ...original,
          error: "This page of activity history could not be read. Try again.",
        });
    } finally {
      if (historyRequest.current === controller) historyRequest.current = null;
    }
  }

  useEffect(() => {
    if (!definitionRequest) return;
    const controller = new AbortController();
    const { scope, occurrence } = definitionRequest;
    readProgram<WorkflowDefinition>(
      scope,
      "application.workflow.read",
      { flowId: occurrence.flowId },
      controller.signal,
    )
      .then((value) => {
        if (!controller.signal.aborted)
          setDefinitionResult({
            request: definitionRequest,
            value: exactWorkflowDefinition(value, occurrence),
          });
      })
      .catch((reason: Error) => {
        if (!controller.signal.aborted && !withdrawWorkflowAccess(reason))
          setDefinitionResult({
            request: definitionRequest,
            value: null,
            error: reason.message,
          });
      });
    return () => controller.abort();
  }, [definitionRequest]);

  useEffect(() => {
    if (selectedActivity === null || selectedActivity === draftActivity.current)
      return;
    draftActivity.current = selectedActivity;
    setReceiptId("");
    setReturnReason("");
  }, [selectedActivity]);

  const focusedId = selected?.activityId || requestedActivityId;
  const focused = occurrence?.activities.find(
    (item) => item.activityId === focusedId,
  );
  const evidenceContract = useMemo(
    () =>
      definition?.definition.activities.find(
        (item) => item.activityId === focusedId,
      )?.evidenceContract || null,
    [definition, focusedId],
  );
  const activityDefinition = definition?.definition.activities.find(
    (item) => item.activityId === focusedId,
  );
  const currentReturn =
    !historyChanged && occurrence && focused
      ? currentWorkflowReturn(occurrence, focused.activityId)
      : undefined;
  const returnEvidence = currentReturn && reviewReturnEvidence(currentReturn);
  const currentActivity = Boolean(
    selected &&
      occurrence &&
      definition &&
      focused &&
      !historyChanged &&
      occurrence.status === "Active" &&
      focused.status === "Ready" &&
      selected.occurrenceId === occurrence.occurrenceId &&
      selected.occurrenceStateToken === occurrence.occurrenceStateToken &&
      selected.flowId === occurrence.flowId &&
      selected.flowStateToken === occurrence.flowStateToken &&
      selected.definitionDigest === occurrence.definitionDigest &&
      selected.activityStateToken === focused.activityStateToken,
  );
  const returnInputOwner =
    selectedActivity && settlementAuthority
      ? JSON.stringify([settlementAuthority, selectedActivity])
      : "";
  const destinationView = useWorkflowView(
    app,
    catalog,
    currentActivity && !destinationUnavailableReason
      ? selected?.destination
      : undefined,
  );
  const destinationViewName = destinationView?.name;
  const [returnView, setReturnView] = useViewMemory<{ open: boolean }>(
    returnInputOwner,
    "workflow-return-choice",
    { open: false },
  );
  const returnChoiceOpen =
    returnView.open ||
    Boolean(returnReason) ||
    currentAttempt?.kind === "return";
  const returnReasonInput = useRefreshFocusTarget<HTMLTextAreaElement>(
    returnInputOwner,
    JSON.stringify([
      "workflow-return-reason",
      requestedOccurrenceId,
      requestedActivityId,
    ]),
    Boolean(
      returnInputOwner &&
        returnChoiceOpen &&
        currentActivity &&
        !proposalLocked,
    ),
  );
  const canListEvidence = Boolean(
    catalog?.functions["application.workflow.activity.evidence.list"],
  );
  const evidenceRequest = useMemo<EvidenceListRequest | null>(() => {
    if (
      !occurrenceRequest ||
      !selected ||
      !currentActivity ||
      evidenceContract?.kind !== "OperationReceipt" ||
      !canListEvidence
    )
      return null;
    return {
      scope: occurrenceRequest.scope,
      occurrenceId: selected.occurrenceId,
      activityId: selected.activityId,
    };
  }, [
    occurrenceRequest,
    selected?.activityId,
    selected?.activityStateToken,
    currentActivity,
    evidenceContract?.kind,
    canListEvidence,
  ]);
  const activeEvidenceRequest = useRef(evidenceRequest);
  activeEvidenceRequest.current = evidenceRequest;
  const currentEvidence =
    evidenceResult?.request === evidenceRequest ? evidenceResult : null;
  const evidencePage =
    currentEvidence && currentEvidence.state !== "unavailable"
      ? currentEvidence.page
      : null;
  const evidenceLoading = Boolean(
    evidenceRequest && (!currentEvidence || currentEvidence.state === "paging"),
  );
  useEffect(() => {
    const release = () => {
      evidenceFocusOrigin.current = null;
    };
    const moved = (event: FocusEvent) => {
      if (
        event.target !== evidenceFocusOrigin.current?.button &&
        event.target !== document.body
      )
        release();
    };
    document.addEventListener("focusin", moved);
    document.addEventListener("pointerdown", release);
    document.addEventListener("keydown", release);
    return () => {
      document.removeEventListener("focusin", moved);
      document.removeEventListener("pointerdown", release);
      document.removeEventListener("keydown", release);
    };
  }, []);
  useLayoutEffect(() => {
    const origin = evidenceFocusOrigin.current;
    if (!origin) return;
    if (origin.request !== evidenceRequest) {
      evidenceFocusOrigin.current = null;
      return;
    }
    if (evidenceLoading || proposalLocked) return;
    evidenceFocusOrigin.current = null;
    const active = origin.button.ownerDocument.activeElement;
    if (
      origin.button.isConnected &&
      (active === origin.button || active === document.body)
    )
      return focusWhenInteractive(origin.button);
  }, [evidenceRequest, evidenceLoading, proposalLocked]);
  const evidenceChoice = evidencePage?.items.find(
    (item) => item.selectionKey === receiptId,
  );
  const evidenceReady = Boolean(
    currentActivity &&
      (evidenceContract?.kind === "ManualAttestation" ||
        (evidenceContract?.kind === "OperationReceipt" &&
          evidenceChoice &&
          (!evidenceContract.requireCurrent || evidenceChoice.current))),
  );
  const actionContextKey = JSON.stringify([
    authorityKey,
    catalog?.applicationAccess.role,
    catalog?.revisions.data,
    catalog?.revisions.commit,
    refresh,
    historyChanged,
    selected?.occurrenceId,
    selected?.activityId,
    selected?.activityStateToken,
    occurrence?.occurrenceStateToken,
    definition?.stateToken,
    receiptId,
    returnReason,
  ]);
  const startContextKey = JSON.stringify([
    authorityKey,
    settlementAuthority,
    catalog?.revisions.commit,
    refresh,
    canStart,
  ]);
  const cancelContextKey = JSON.stringify([
    settlementAuthority,
    canCancelOccurrence,
    occurrence?.occurrenceId,
    occurrence?.occurrenceStateToken,
  ]);
  const activityActionContext = currentActivity ? actionContextKey : null;
  const recovery = usePreservedDraft(
    app?.workspaceId || "",
    app?.applicationId || "",
    "workflow-action",
    currentAttempt
      ? "Workflow action with an unconfirmed outcome"
      : "Unsubmitted workflow action",
    ownDraft &&
      Boolean(currentAttempt || receiptId.trim() || returnReason.trim()),
    {
      identity: identityKey,
      activity: draftActivity.current,
      attempt: currentAttempt,
      receiptId,
      returnReason,
    },
    (saved) => {
      if (saved.identity !== identityKey) return;
      draftIdentity.current = identityKey;
      draftActivity.current = saved.activity;
      setAttempt(saved.attempt);
      setReceiptId(saved.receiptId);
      setReturnReason(saved.returnReason);
    },
  );
  const actionContexts = {
    start: startContextKey,
    cancel: cancelContextKey,
    complete: activityActionContext,
    return: activityActionContext,
  };
  const latestActionContexts = useRef(actionContexts);
  latestActionContexts.current = actionContexts;
  const activityDraft = Boolean(receiptId.trim() || returnReason.trim());
  const admission = useRef<{
    kind: WorkflowAttempt["kind"];
    context: string;
    controller: AbortController;
  } | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      admission.current?.controller.abort();
      admission.current = null;
    };
  }, []);
  useLayoutEffect(() => {
    const pending = admission.current;
    if (
      pending &&
      pending.context !== latestActionContexts.current[pending.kind]
    ) {
      admission.current = null;
      pending.controller.abort();
      setAdmitting(false);
    }
  }, [activityActionContext, startContextKey, cancelContextKey]);
  const activityName = (activityId?: string | null) =>
    definition?.definition.activities.find(
      (item) => item.activityId === activityId,
    )?.name ||
    ready.find(
      (item) =>
        item.activityId === activityId &&
        item.occurrenceId ===
          (occurrence?.occurrenceId || selected?.occurrenceId),
    )?.name ||
    "Workflow activity";
  const completed =
    occurrence?.activities.filter((item) => item.status === "Completed")
      .length || 0;
  const total = occurrence?.activities.length || 0;
  const canAssessEvidence = Boolean(
    catalog?.functions[evidenceAssessmentFunction],
  );
  const activeReviewRefusal =
    currentActivity &&
    selected?.kind === "Review" &&
    reviewRefusal?.identity ===
      reviewIdentity(
        identityKey,
        selected.occurrenceId,
        selected.activityId,
        selected.activityStateToken,
      )
      ? reviewRefusal
      : null;
  const basisAuthority = JSON.stringify([
    authorityKey,
    catalog?.applicationAccess.role,
    catalog?.applicationAccess.workspaceAdministrator,
  ]);
  const basisContext = JSON.stringify([
    basisAuthority,
    catalog?.revisions.data,
    catalog?.revisions.commit,
    selected?.occurrenceId,
    selected?.activityId,
    requestedOccurrenceId,
    requestedActivityId,
    occurrence?.occurrenceStateToken,
    refresh,
    activeReviewRefusal?.version,
    basisRefresh,
  ]);
  const visibleBasis =
    canAssessEvidence && basisTarget?.context === basisContext
      ? basisTarget
      : null;
  const pendingBasis =
    visibleBasis &&
    basisResults.get(visibleBasis.activityId)?.target !== visibleBasis
      ? visibleBasis
      : null;
  const reviewPrerequisites =
    currentActivity && selected?.kind === "Review" && activityDefinition
      ? new Set([...activityDefinition.dependsOn, activityDefinition.returnTo])
      : new Set<string | null>();
  const reviewBasis = canAssessEvidence
    ? (occurrence?.activities ?? []).filter(
        (item) =>
          item.status === "Completed" &&
          reviewPrerequisites.has(item.activityId),
      )
    : [];
  const unreadReviewBasis = reviewBasis.filter((item) => {
    const result = basisResults.get(item.activityId);
    return (
      result?.target.context !== basisContext ||
      result.target.activityStateToken !== item.activityStateToken
    );
  });
  const basisPaused = pausedBasisContext === basisContext;
  const reviewEvidenceVisible = !libraryView && activityPane === "detail";
  const loadingReviewBasis =
    unreadReviewBasis.length > 0 &&
    !basisPaused &&
    !proposalLocked &&
    reviewEvidenceVisible;
  const checkingReviewBasis =
    reviewBasis.some((item) => pendingBasis?.activityId === item.activityId) ||
    loadingReviewBasis;
  function currentBasisAssessment(item: Occurrence["activities"][number]) {
    const result = basisResults.get(item.activityId);
    if (
      result?.target.authority !== basisAuthority ||
      result.target.occurrenceId !== occurrence?.occurrenceId ||
      result.target.activityStateToken !== item.activityStateToken
    )
      return undefined;
    if (result.target.context === basisContext) return result;
    if (!result.blocksReview) return undefined;
    return {
      ...result,
      message:
        "Last confirmed check found stale required evidence. Check current evidence before accepting.",
    };
  }
  const requiredBasisStale = reviewBasis.some(
    (item) => currentBasisAssessment(item)?.blocksReview,
  );
  const requiredBasisChecks = activeReviewRefusal
    ? (definition?.definition.activities ?? [])
        .filter(
          (item) =>
            reviewPrerequisites.has(item.activityId) &&
            item.evidenceContract.kind === "OperationReceipt" &&
            item.evidenceContract.requireCurrent,
        )
        .map(({ activityId }) => {
          const basis = reviewBasis.find(
            (item) => item.activityId === activityId,
          );
          return basis && currentBasisAssessment(basis)?.requiredBasisCheck;
        })
    : [];
  const awaitingRequiredBasis = Boolean(
    activeReviewRefusal &&
      (!canAssessEvidence ||
        requiredBasisChecks.length === 0 ||
        requiredBasisChecks.includes(undefined)),
  );
  const reviewBasisBlocked = requiredBasisStale || awaitingRequiredBasis;
  useEffect(() => {
    setBasisTarget(null);
    // A refresh expires positive assessments. Keep a confirmed block for the
    // same retained completion until a new check or a replacement settles it.
    const completed =
      occurrence &&
      new Map(
        occurrence.activities
          .filter((item) => item.status === "Completed")
          .map((item) => [item.activityId, item.activityStateToken]),
      );
    setBasisResults(
      (previous) =>
        new Map(
          [...previous].filter(
            ([activityId, result]) =>
              canAssessEvidence &&
              result.blocksReview &&
              result.target.authority === basisAuthority &&
              (!occurrenceId || result.target.occurrenceId === occurrenceId) &&
              (!completed ||
                completed.get(activityId) === result.target.activityStateToken),
          ),
        ),
    );
  }, [basisContext, canAssessEvidence]);
  // Populate the current review through the same single-read controller used
  // by an explicit recheck. A failed/unknown result settles this attempt; it
  // never starts a polling loop. Stop and context changes abort that controller.
  const nextReviewBasis = unreadReviewBasis[0];
  useEffect(() => {
    if (
      !reviewEvidenceVisible ||
      basisPaused ||
      proposalLocked ||
      pendingBasis ||
      !occurrence ||
      !nextReviewBasis
    )
      return;
    setBasisTarget({
      context: basisContext,
      authority: basisAuthority,
      occurrenceId: occurrence.occurrenceId,
      activityId: nextReviewBasis.activityId,
      activityStateToken: nextReviewBasis.activityStateToken,
    });
  }, [
    reviewEvidenceVisible,
    basisPaused,
    proposalLocked,
    pendingBasis,
    occurrence?.occurrenceId,
    nextReviewBasis?.activityId,
    nextReviewBasis?.activityStateToken,
    basisContext,
    basisAuthority,
  ]);
  useEffect(() => {
    if (!visibleBasis || !app) return;
    const controller = new AbortController();
    const { occurrenceId, activityId, activityStateToken } = visibleBasis;
    const settle = (assessment: EvidenceAssessment) => {
      if (controller.signal.aborted) return;
      setBasisResults((previous) => {
        const prior = previous.get(activityId);
        const stillBlocked =
          prior?.target.authority === visibleBasis.authority &&
          prior.target.occurrenceId === occurrenceId &&
          prior.target.activityStateToken === activityStateToken &&
          prior.blocksReview &&
          !assessment.blocksReview &&
          assessment.requiredBasisCheck !== "current";
        const current: EvidenceAssessment = stillBlocked
          ? {
              ...assessment,
              blocksReview: true,
              message: `${assessment.message} Accept is still blocked by the last confirmed evidence check.`,
            }
          : assessment;
        return new Map(previous).set(activityId, {
          target: visibleBasis,
          ...current,
        });
      });
    };
    void readProgram<unknown>(
      { workspaceId: app.workspaceId, applicationId: app.applicationId },
      evidenceAssessmentFunction,
      { occurrenceId, activityId },
      controller.signal,
    )
      .then((value) => {
        settle(
          parseEvidenceAssessment(
            value,
            occurrenceId,
            activityId,
            activityStateToken,
          ),
        );
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted || withdrawWorkflowAccess(reason)) return;
        settle({ message: "Current evidence could not be read. Check again." });
      });
    return () => controller.abort();
  }, [visibleBasis, app?.workspaceId, app?.applicationId]);

  function evidenceCheck(
    item: Occurrence["activities"][number],
    forReview = false,
  ) {
    if (!occurrence || !canAssessEvidence || item.status !== "Completed")
      return null;
    const assessment = currentBasisAssessment(item);
    const message = assessment?.message ?? "";
    const label = forReview
      ? message
        ? "Check again"
        : "Load evidence"
      : "Check current evidence";
    const pending =
      pendingBasis?.activityId === item.activityId &&
      pendingBasis.activityStateToken === item.activityStateToken;
    return (
      <>
        <button
          type="button"
          className={forReview ? "workflow-evidence-recheck" : undefined}
          aria-disabled={Boolean(pendingBasis) || undefined}
          aria-label={`${label} for ${activityName(item.activityId)}`}
          aria-describedby={
            forReview ? `${basisMessageId}-${item.activityId}` : undefined
          }
          onClick={() => {
            if (pendingBasis) return;
            const pendingAction = admission.current;
            if (
              forReview &&
              pendingAction &&
              (pendingAction.kind === "complete" ||
                pendingAction.kind === "return")
            ) {
              admission.current = null;
              pendingAction.controller.abort();
              setAdmitting(false);
            }

            setBasisResults((previous) => {
              const prior = previous.get(item.activityId);
              if (!prior || prior.blocksReview) return previous;
              const remaining = new Map(previous);
              remaining.delete(item.activityId);
              return remaining;
            });
            setBasisTarget({
              context: basisContext,
              authority: basisAuthority,
              occurrenceId: occurrence.occurrenceId,
              activityId: item.activityId,
              activityStateToken: item.activityStateToken,
            });
          }}
        >
          {label}
        </button>
        {(pending || message || forReview) && (
          <small
            id={forReview ? `${basisMessageId}-${item.activityId}` : undefined}
            role={forReview ? undefined : "status"}
          >
            {pending
              ? "Checking current evidence…"
              : message ||
                (basisPaused
                  ? "Evidence not loaded."
                  : "Waiting to load evidence…")}
          </small>
        )}
        {pending && assessment?.blocksReview && <small>{message}</small>}
      </>
    );
  }

  useEffect(() => {
    setReceiptId("");
    if (!evidenceRequest) return;
    const controller = new AbortController();
    evidenceController.current = controller;
    const { scope, occurrenceId, activityId } = evidenceRequest;
    const isCurrent = () =>
      !controller.signal.aborted &&
      activeEvidenceRequest.current === evidenceRequest;
    void readProgram<EvidencePage>(
      scope,
      "application.workflow.activity.evidence.list",
      { occurrenceId, activityId, limit: 50 },
      controller.signal,
    )
      .then((value) => {
        if (!isCurrent()) return;
        setEvidenceResult({
          request: evidenceRequest,
          state: "ready",
          page: mergeWorkflowEvidence([], value),
        });
      })
      .catch((reason: unknown) => {
        if (!isCurrent() || withdrawWorkflowAccess(reason)) return;
        setEvidenceResult({
          request: evidenceRequest,
          state: "unavailable",
          failure: evidenceReadFailure(reason),
        });
      });
    return () => {
      controller.abort();
      evidenceController.current = null;
    };
  }, [evidenceRequest]);

  async function readOlderEvidence(origin: HTMLButtonElement) {
    if (currentEvidence?.state !== "ready") return;
    const { request, page } = currentEvidence;
    const cursor = page.nextBeforeCommittedRevision;
    const controller = evidenceController.current;
    if (cursor === null || !controller) return;
    evidenceFocusOrigin.current =
      origin.ownerDocument.activeElement === origin
        ? { request, button: origin }
        : null;
    const { scope, occurrenceId, activityId } = request;
    const isCurrent = () =>
      !controller.signal.aborted && activeEvidenceRequest.current === request;
    setEvidenceResult({
      ...currentEvidence,
      state: "paging",
      failure: undefined,
    });
    try {
      const value = await readProgram<EvidencePage>(
        scope,
        "application.workflow.activity.evidence.list",
        {
          occurrenceId,
          activityId,
          limit: 50,
          beforeCommittedRevision: cursor,
        },
        controller.signal,
      );
      if (!isCurrent()) return;
      setEvidenceResult({
        request,
        state: "ready",
        page: mergeWorkflowEvidence(page.items, value, cursor),
        loadedOlder: true,
      });
    } catch (reason) {
      if (!isCurrent() || withdrawWorkflowAccess(reason)) return;
      setEvidenceResult({
        ...currentEvidence,
        failure: evidenceReadFailure(reason, true),
      });
    }
  }

  async function act(
    kind: "complete" | "return" | "cancel",
    origin: HTMLButtonElement,
  ) {
    if (
      !scope ||
      !occurrence ||
      historyChanged ||
      proposalLocked ||
      occurrence.status !== "Active"
    )
      return;
    if (kind !== "cancel" && (!currentActivity || checkingReviewBasis)) return;
    const functionName =
      kind === "cancel"
        ? "application.workflow.occurrence.cancel"
        : `application.workflow.activity.${kind}`;
    if (!catalog?.functions[functionName]) return;
    if (kind === "complete" && (!evidenceReady || reviewBasisBlocked)) return;
    if (
      kind === "return" &&
      (!currentActivity ||
        selected?.kind !== "Review" ||
        !activityDefinition?.returnTo)
    )
      return;
    let program: Record<string, unknown>;
    if (kind === "cancel") {
      program = {
        languageVersion: 2,
        function: "application.workflow.occurrence.cancel",
        arguments: {
          occurrenceId: occurrence.occurrenceId,
          expectedOccurrenceStateToken: occurrence.occurrenceStateToken,
        },
      };
    } else if (!selected) return;
    else if (kind === "return") {
      if (!returnReason.trim()) return;
      program = {
        languageVersion: 2,
        function: "application.workflow.activity.return",
        arguments: {
          occurrenceId: selected.occurrenceId,
          activityId: selected.activityId,
          expectedActivityStateToken: selected.activityStateToken,
          reason: returnReason.trim(),
        },
      };
    } else {
      const evidence =
        evidenceContract?.kind === "ManualAttestation"
          ? { kind: "ManualAttestation", confirmed: true }
          : evidenceContract?.kind === "OperationReceipt" && receiptId.trim()
            ? { kind: "OperationReceipt", operationId: receiptId.trim() }
            : null;
      if (!evidence) return;
      program = {
        languageVersion: 2,
        function: "application.workflow.activity.complete",
        arguments: {
          occurrenceId: selected.occurrenceId,
          activityId: selected.activityId,
          expectedActivityStateToken: selected.activityStateToken,
          evidence,
        },
      };
    }
    if (
      kind === "cancel" &&
      !window.confirm(
        `Cancel occurrence ${occurrence.occurrenceId}? ${completed} of ${total} activities completed. Completed work remains recorded.`,
      )
    )
      return;
    trackActionFocus(origin);
    await submitAction(
      kind,
      program,
      kind === "return"
        ? (activityDefinition?.returnTo ?? undefined)
        : undefined,
    );
  }

  function trackActionFocus(origin: HTMLButtonElement) {
    actionFocusOrigin.current =
      origin.ownerDocument.activeElement === origin ? origin : null;
  }

  async function startWorkflow(
    review: WorkflowStartReview,
    origin: HTMLButtonElement,
  ) {
    if (!canStart || proposalLocked || activityDraft) return;
    trackActionFocus(origin);
    return submitAction("start", {
      languageVersion: 2,
      function: WORKFLOW_START,
      arguments: {
        flowId: review.flowId,
        expectedStateToken: review.stateToken,
        expectedMetadataRevision: review.metadataRevision,
        expectedPolicyRevision: review.policyRevision,
        expectedSchemaEpoch: review.schemaEpoch,
      },
    });
  }

  async function submitAction(
    kind: WorkflowAttempt["kind"],
    program: Record<string, unknown>,
    expectedReturnTarget?: string,
  ) {
    const context = actionContexts[kind];
    if (
      context === null ||
      !scope ||
      !settlementAuthority ||
      proposalLocked ||
      admission.current
    )
      return;
    const pending = { kind, context, controller: new AbortController() };
    admission.current = pending;
    const stillCurrent = () =>
      mounted.current &&
      admission.current === pending &&
      latestActionContexts.current[kind] === pending.context;
    setAdmitting(true);
    setError("");
    setActionOutcome(null);
    try {
      const packet = await prepareAdmittedProgramEffect(
        "/api/application-workflow-occurrence",
        { ...scope, program, confirmed: true },
        kind === "start"
          ? `workflow-start-${crypto.randomUUID()}`
          : workflowIntentKey({ scope, program }),
        pending.controller.signal,
      );
      if (!stillCurrent()) return;
      const captured = {
        packet,
        kind,
        identity: identityKey,
        expectedReturnTarget,
      };
      const lease = recovery.retain({
        identity: identityKey,
        activity: draftActivity.current,
        attempt: captured,
        receiptId,
        returnReason,
      });
      setAttempt(captured);
      return sendOriginalAttempt(captured, lease, false);
    } catch (reason) {
      if (stillCurrent()) {
        if (withdrawWorkflowAccess(reason, initialActionAccessRefused)) return;
        const refusal = startReviewRefusal(kind, reason);
        if (refusal) return refusal;
        setError(workflowReadError(reason));
      }
    } finally {
      if (admission.current === pending) {
        admission.current = null;
        setAdmitting(false);
      }
    }
  }

  function startSettlement(kind: "send" | "receipt") {
    if (!settlementAuthority || settlementRequest.current) return null;
    const controller = new AbortController();
    settlementRequest.current = controller;
    setSettling(kind);
    setError("");
    setMissingReceiptCheck(null);
    return controller;
  }

  function finishSettlement(controller: AbortController) {
    if (settlementRequest.current !== controller) return;
    settlementRequest.current = null;
    setSettling(null);
  }

  function confirmOriginalAttempt(
    captured: WorkflowAttempt,
    outcome: Record<string, unknown>,
    lease: DraftRecoveryLease,
  ) {
    recovery.release(lease, {
      identity: identityKey,
      activity: null,
      attempt: null,
      receiptId: "",
      returnReason: "",
    });
    setAttempt(null);
    setActionOutcome({
      kind: captured.kind,
      status: String(outcome.status),
      occurrenceId: String(outcome.occurrenceId),
      operationId: captured.packet.body.idempotencyKey,
    });

    setReceiptId("");
    setReturnReason("");
    setRefresh((value) => value + 1);
  }

  async function sendOriginalAttempt(
    captured: WorkflowAttempt,
    lease: DraftRecoveryLease | null,
    wasUncertain = true,
  ) {
    if (
      captured.identity !== identityKey ||
      !mounted.current ||
      (wasUncertain && !canReplayOriginal)
    )
      return;
    const controller = startSettlement("send");
    if (!controller) return;
    const settlementIsCurrent = () =>
      !controller.signal.aborted &&
      mounted.current &&
      currentIdentity.current === captured.identity;
    try {
      if (!lease)
        throw new Error(
          "The original workflow recovery record is unavailable. No new request was sent.",
        );
      lease = recovery.retain(
        {
          identity: identityKey,
          activity: draftActivity.current,
          attempt: captured,
          receiptId,
          returnReason,
        },
        lease,
      );
      const response = await replayAdmittedEffect<{
        result: Record<string, unknown>;
      }>(captured.packet, controller.signal);
      if (!settlementIsCurrent()) return;
      const result = response.result;
      if (
        !result ||
        result.operationId !== captured.packet.body.idempotencyKey ||
        !confirmsWorkflowOutcome(captured, result)
      )
        throw new Error(
          "The workflow response did not confirm the original action. Its outcome remains unknown.",
        );
      confirmOriginalAttempt(captured, result, lease);
    } catch (reason) {
      if (!settlementIsCurrent()) return;
      if (
        !wasUncertain &&
        (isDefiniteEffectRefusal(reason, initialWorkflowRefusalCodes) ||
          (reason instanceof ApiError &&
            reason.retryable !== true &&
            isApplicationAccessDenied(reason)))
      ) {
        try {
          if (lease)
            recovery.release(
              lease,
              {
                identity: identityKey,
                activity: draftActivity.current,
                attempt: null,
                receiptId,
                returnReason,
              },
              Boolean(receiptId.trim() || returnReason.trim()),
            );
          setAttempt(null);

          if (withdrawWorkflowAccess(reason, initialActionAccessRefused))
            return;
          const startRefusal = startReviewRefusal(captured.kind, reason);
          if (startRefusal) return startRefusal;
          const refusal =
            captured.kind === "complete" &&
            Object.hasOwn(reviewRefusalMessages, reason.code) &&
            reviewRefusalMessages[reason.code];
          if (refusal) {
            const args = captured.packet.body.program.arguments as Record<
              string,
              unknown
            >;
            setReviewRefusal((previous) => ({
              identity: reviewIdentity(
                captured.identity,
                args.occurrenceId,
                args.activityId,
                args.expectedActivityStateToken,
              ),
              message: refusal,
              version: (previous?.version ?? 0) + 1,
            }));
            return;
          }
        } catch (changed) {
          setError(
            changed instanceof Error ? changed.message : String(changed),
          );
          return; // A newer recovery record retains its own outcome and intent.
        }
        setError(workflowReadError(reason));
        return;
      }
      if (
        wasUncertain &&
        lease &&
        reason instanceof ApiError &&
        reason.code === "OPERATION_ADMISSION_EXPIRED"
      ) {
        const expired: WorkflowAttempt = {
          ...captured,
          admissionExpired: true,
        };
        try {
          recovery.retain(
            {
              identity: identityKey,
              activity: draftActivity.current,
              attempt: expired,
              receiptId,
              returnReason,
            },
            lease,
          );
          setAttempt(expired);
        } catch (changed) {
          setError(
            changed instanceof Error ? changed.message : String(changed),
          );
        }
        return;
      }
      // A denial after an earlier unconfirmed send is not evidence that no effect occurred.
      if (withdrawWorkflowAccess(reason, originalOutcomeAccessChanged)) return;
      setError(
        !wasUncertain && reason instanceof ApiError
          ? "The response did not confirm this action. Check its status before trying again."
          : reason instanceof Error
            ? reason.message
            : String(reason),
      );
    } finally {
      finishSettlement(controller);
    }
  }

  async function inspectOriginalReceipt() {
    if (!currentAttempt || !scope || busy || !canReadOriginalReceipt) return;
    const captured = currentAttempt;
    const lease = recovery.lease;
    const controller = startSettlement("receipt");
    if (!controller) return;
    const settlementIsCurrent = () =>
      !controller.signal.aborted &&
      mounted.current &&
      currentIdentity.current === captured.identity;
    try {
      const value = await readProgram<unknown>(
        scope,
        workflowReceiptFunction,
        { operationId: captured.packet.body.idempotencyKey },
        controller.signal,
      );
      if (!settlementIsCurrent()) return;
      const receipt = exactOperationReceipt(
        value,
        captured.packet.body.idempotencyKey,
      );
      if (!confirmsWorkflowOutcome(captured, receipt.outcome, true))
        throw new Error(
          "The recorded result does not match this action. Its status is still unconfirmed.",
        );
      if (!lease)
        throw new Error(
          "The original workflow recovery record is unavailable.",
        );
      confirmOriginalAttempt(captured, receipt.outcome, lease);
    } catch (reason) {
      if (settlementIsCurrent()) {
        if (withdrawWorkflowAccess(reason, originalOutcomeAccessChanged))
          return;
        if (
          reason instanceof ApiError &&
          reason.code === "OPERATION_RECEIPT_NOT_FOUND"
        ) {
          setMissingReceiptCheck(receiptCheckKey);
          setError(
            "No result was found for this action. You can check again or retry the original action.",
          );
        } else
          setError(
            reason instanceof ApiError
              ? outcomeReadError(reason)
              : reason instanceof Error
                ? reason.message
                : String(reason),
          );
      }
    } finally {
      finishSettlement(controller);
    }
  }

  async function copyOriginalReceiptCheck() {
    if (
      !currentAttempt ||
      !scope ||
      busy ||
      !canReadOriginalReceipt ||
      !receiptCheckKey
    )
      return;
    let message = "Receipt check copied for your MCP client.";
    try {
      await copyOperationReceiptCheck(
        scope,
        currentAttempt.packet.body.idempotencyKey,
      );
    } catch {
      message = "The workflow receipt check could not be copied.";
    }
    setReceiptHandoff({ key: receiptCheckKey, message });
  }

  async function refreshWorkflowAccess() {
    if (!onRefreshCatalog) {
      setRefresh((value) => value + 1);
      return;
    }
    setCheckingAccess(true);
    try {
      await onRefreshCatalog();
      if (mounted.current && currentAuthority.current === confirmedAuthority)
        setRefresh((value) => value + 1);
    } catch {
      // Keep the last workflow projection withdrawn while access is unconfirmed.
    } finally {
      if (mounted.current) setCheckingAccess(false);
    }
  }

  // Only factor out context shared by every currently loaded row. The
  // authoritative worklist owns this summary, so refresh/refusal withdraws it.
  const firstReady = ready[0];
  const sharedRun =
    targetOccurrenceId &&
    firstReady &&
    ready.every(
      (item) =>
        item.occurrenceId === targetOccurrenceId &&
        item.flowId === firstReady.flowId &&
        item.flowName === firstReady.flowName &&
        item.occurrenceStartedAt === firstReady.occurrenceStartedAt,
    )
      ? firstReady
      : null;
  const listRun =
    sharedRun ||
    (targetOccurrenceId &&
    (terminalRun ||
      (ready.length === 0 && currentWorklist?.state === "ready")) &&
    occurrence?.occurrenceId === targetOccurrenceId
      ? {
          flowId: occurrence.flowId,
          flowName: definition?.definition.name,
          occurrenceStartedAt: occurrence.startedAt,
        }
      : null);
  const readyActivitiesLabel = terminalRun
    ? "Run summary"
    : targetOccurrenceId
      ? "Ready in this run"
      : "Ready across workflows";
  const ActivityTitle =
    activityPane === "detail" && !currentAttempt ? "h1" : "h2";
  const RecoveryTitle = activityPane === "detail" ? "h1" : "h2";
  const ActivitySectionTitle = ActivityTitle === "h1" ? "h2" : "h3";
  function showActivityList() {
    setShowPublished(false);
    activityFocus.current =
      libraryView && !requestedOccurrenceId ? "search" : "list";
    if (activityPane === "list" && !libraryView) {
      activityFocus.current = null;
      (activitySearch.current ?? activityListHeading.current)?.focus();
    } else setActivityPane("list");
  }

  function selectActivity(occurrenceId: string, activityId: string) {
    const openActivity = () => {
      activityFocus.current = "detail";
      setActivityPane("detail");
      setChosenActivity({ context: choiceContext, occurrenceId, activityId });
    };
    if (
      (selected?.occurrenceId === occurrenceId &&
        selected.activityId === activityId) ||
      (!selected &&
        requestedOccurrenceId === occurrenceId &&
        requestedActivityId === activityId)
    )
      openActivity();
    else onRequestTransition(openActivity);
  }

  const activityRequirements = activityDefinition && occurrence && focused && (
    <>
      {activityDefinition.dependsOn.length > 0 && (
        <p>
          Prerequisites:{" "}
          {activityDefinition.dependsOn
            .map(
              (id) =>
                `${activityName(id)} (${occurrence.activities.find((item) => item.activityId === id)?.status || "Unavailable"})`,
            )
            .join(", ")}
        </p>
      )}
      {activityDefinition.returnTo && (
        <p>Return destination: {activityName(activityDefinition.returnTo)}.</p>
      )}
      {focused.returnedToActivityId && (
        <p>
          Returned work is with {activityName(focused.returnedToActivityId)}.
        </p>
      )}
    </>
  );

  const completionRequirement = activityDefinition && (
    <section
      className="workflow-completion-requirement"
      aria-label="Completion requirement"
    >
      {evidenceContract?.kind === "ManualAttestation" ? (
        <p>Completion statement: {evidenceContract.statement}</p>
      ) : evidenceContract?.kind === "OperationReceipt" ? (
        <p>
          {evidenceContract.requireCurrent
            ? "Use a current completed activity from: "
            : "Use a completed activity from: "}
          {evidenceContract.allowedFunctions
            .map((name) =>
              name === "application.rule.run"
                ? "Application rule run"
                : name === "facts.numeric.batch"
                  ? "Numeric data update"
                  : name === "facts.expression.calculate"
                    ? "Calculated result"
                    : name,
            )
            .join(", ")}
          .
          {!evidenceContract.requireCurrent &&
            " Historical completed activities are allowed."}
        </p>
      ) : (
        <p>Evidence requirement unavailable. Refresh before taking action.</p>
      )}
    </section>
  );

  return (
    <div
      className="page guided-page"
      ref={workflowPage}
      data-activity-view={
        libraryView ? "library" : runOverview ? "list" : activityPane
      }
    >
      {(activityPane === "list" || runOverview) && (
        <div className="page-heading">
          <div>
            <h1 ref={activityListHeading} tabIndex={-1}>
              {libraryView || (!catalog && showPublished)
                ? "Workflows"
                : runOverview
                  ? terminalRun?.status === "Completed"
                    ? "Workflow completed"
                    : "Workflow cancelled"
                  : readyActivitiesLabel}
            </h1>
            {!libraryView && listRun && (
              <p id="workflow-list-context" className="workflow-list-context">
                <strong>{listRun.flowName || listRun.flowId}</strong>{" "}
                {listRun.occurrenceStartedAt && (
                  <span>
                    Run started{" "}
                    <time
                      dateTime={listRun.occurrenceStartedAt}
                      title={listRun.occurrenceStartedAt}
                    >
                      {recordedTimestampLabel(listRun.occurrenceStartedAt)}
                    </time>
                  </span>
                )}
              </p>
            )}
          </div>
        </div>
      )}
      {currentError && (
        <div className="alert" role="alert">
          {currentError}
        </div>
      )}
      {currentAttempt && (
        <section className="panel" aria-label="Original workflow action">
          <RecoveryTitle ref={recoveryHeading} tabIndex={-1}>
            {settling === "send"
              ? "Submitting action…"
              : "Action not confirmed"}
          </RecoveryTitle>
          {settling === "receipt" && <p role="status">Checking status…</p>}
          <p>
            {settling === "send"
              ? "Waiting for the result of this action."
              : {
                  start:
                    "Check whether this workflow started before trying again.",
                  complete:
                    "Check whether this activity completed before trying again.",
                  return:
                    "Check whether this activity was returned for correction before trying again.",
                  cancel:
                    "Check whether this workflow was cancelled before trying again.",
                }[currentAttempt.kind]}
          </p>
          <div className="inline-actions">
            <button
              className="primary"
              disabled={busy || !canReadOriginalReceipt}
              onClick={(event) => {
                trackActionFocus(event.currentTarget);
                void inspectOriginalReceipt();
              }}
            >
              Check status
            </button>
            <button
              disabled={busy || !canReplayOriginal || !recovery.lease}
              onClick={(event) => {
                trackActionFocus(event.currentTarget);
                void sendOriginalAttempt(currentAttempt, recovery.lease);
              }}
            >
              Retry original action
            </button>
          </div>
          <p>
            {currentAttempt.admissionExpired
              ? "This request has expired and cannot be retried. Check its status to see whether it completed."
              : canReadOriginalReceipt
                ? "If no result is found, retry the original action."
                : "Status cannot be checked with your current access. Retry the original action if available."}
          </p>
          <details>
            <summary>Technical details</summary>
            <p>
              This tab retains the original request and operation identity.
              Retry uses that request and current authorization.
            </p>
            {canReadOriginalReceipt && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void copyOriginalReceiptCheck()}
              >
                Copy workflow receipt check for MCP
              </button>
            )}
            {receiptHandoff &&
              receiptHandoff.key === receiptCheckKey &&
              canReadOriginalReceipt && (
                <p role="status">{receiptHandoff.message}</p>
              )}
          </details>
        </section>
      )}
      {actionOutcome && (
        <div
          className="workflow-action-outcome"
          role="group"
          aria-label="Workflow action result"
        >
          <p ref={resultStatus} role="status" tabIndex={-1}>
            {actionOutcome.kind === "start"
              ? "Workflow start recorded."
              : actionOutcome.kind === "return"
                ? "Returned for correction."
                : actionOutcome.kind === "cancel"
                  ? "Workflow cancelled."
                  : actionOutcome.status === "Completed"
                    ? "Activity completed. Workflow complete."
                    : "Activity completed."}
          </p>
          {actionOutcome.kind === "start" &&
            canReadOccurrence &&
            openOccurrence && (
              <button
                ref={startedOccurrenceButton}
                type="button"
                onClick={() => openOccurrence(actionOutcome.occurrenceId)}
              >
                Open started occurrence
              </button>
            )}
          {canReadOriginalReceipt && (
            <button
              type="button"
              onClick={() => setInspectReceiptId(actionOutcome.operationId)}
            >
              {actionOutcome.kind === "start"
                ? "View start receipt"
                : "View action receipt"}
            </button>
          )}
        </div>
      )}
      <div
        className="workflow-context-actions"
        role="group"
        aria-label="Workflow navigation and controls"
      >
        {openMyWork && (
          <button type="button" onClick={openMyWork}>
            Open My Work
          </button>
        )}
        {((activityPane === "detail" && !runOverview) || libraryView) && (
          <button type="button" onClick={showActivityList}>
            {readyActivitiesLabel}
          </button>
        )}
        {activityPane === "list" &&
          requestedOccurrenceId &&
          (!terminalRun || requestedActivityId) && (
            <button
              type="button"
              onClick={() => {
                activityFocus.current = "detail";
                setActivityPane("detail");
              }}
            >
              {requestedActivityId
                ? "Return to activity"
                : "Return to occurrence"}
            </button>
          )}
        {canStart && !libraryView && (
          <button
            type="button"
            disabled={proposalLocked}
            onClick={() => {
              activityFocus.current = "library";
              setShowPublished(true);
              setActivityPane("list");
            }}
          >
            Published workflows
          </button>
        )}
        <button
          className="workflow-refresh"
          ref={refreshButton}
          type="button"
          disabled={!canRefresh}
          aria-disabled={canRefresh && refreshBlocked ? true : undefined}
          onClick={() => {
            if (!canRefresh || refreshBlocked) return;
            if (accessNeedsRefresh) {
              void refreshWorkflowAccess();
              return;
            }
            onRequestTransition(() => {
              if (!canAssessEvidence && activeReviewRefusal)
                setReviewRefusal(null);
              setRefresh((value) => value + 1);
            });
          }}
        >
          {checkingAccess ? "Checking workflow access…" : "Refresh workflow"}
        </button>
      </div>
      {scope && canStart && (
        <WorkflowStarter
          key={startContextKey}
          scope={scope}
          active={libraryView}
          blocked={proposalLocked}
          activityDraft={activityDraft}
          onStart={startWorkflow}
        />
      )}
      <div className="guided-layout" hidden={libraryView}>
        <section
          className="panel journey-panel"
          aria-label={
            terminalRun ? "Workflow run summary" : "Assigned activity list"
          }
          aria-describedby={listRun ? "workflow-list-context" : undefined}
          data-shared-run={sharedRun ? "true" : undefined}
        >
          {terminalRun ? (
            <div className="workflow-run-summary">
              <p className="workflow-run-outcome">
                <strong>
                  {completed} of {total} activities completed
                </strong>
                {terminalRun.status === "Cancelled" && (
                  <span>
                    Remaining activities cannot be completed in this cancelled
                    run.
                  </span>
                )}
              </p>
              <ol
                className="workflow-run-activities"
                aria-label="Activities in this run"
              >
                {terminalRun.activities.map((item, position) => (
                  <li key={item.activityId}>
                    <span className="workflow-run-position" aria-hidden="true">
                      {position + 1}
                    </span>
                    <div>
                      <button
                        type="button"
                        disabled={proposalLocked}
                        onClick={() =>
                          selectActivity(
                            terminalRun.occurrenceId,
                            item.activityId,
                          )
                        }
                      >
                        <span className="sr-only">View activity</span>{" "}
                        {definition
                          ? activityName(item.activityId)
                          : item.activityId}
                      </button>
                      <span className="workflow-run-kind">{item.kind}</span>
                    </div>
                    <div className="workflow-run-status">
                      <strong>{item.status}</strong>
                      {item.completedAt && (
                        <time
                          dateTime={item.completedAt}
                          title={item.completedAt}
                        >
                          {recordedTimestampLabel(item.completedAt)}
                        </time>
                      )}
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          ) : (
            <>
              {blocked.length > 0 && (
                <p role="status">
                  {blocked.length}
                  {worklistRead ? " " : " loaded "}
                  {blocked.length === 1
                    ? "activity needs"
                    : "activities need"}{" "}
                  administrator review.
                </p>
              )}
              {currentWorklist?.state === "ready" &&
                !currentWorklist.complete && (
                  <p role="status">
                    Loading remaining activities… Counts and search cover loaded
                    activities.
                  </p>
                )}
              <div className="workflow-list-toolbar">
                <label className="workflow-activity-filter">
                  Find an activity
                  <input
                    ref={activitySearch}
                    value={query}
                    onChange={(event) => {
                      setListView({ query: event.target.value, page: 0 });
                    }}
                    placeholder="Name, workflow or assignment"
                  />
                </label>
                <ActivityPagination
                  bounds={workBounds}
                  label="Ready"
                  complete={worklistRead}
                  hideSinglePageControls
                  empty={
                    currentWorklist?.state === "ready"
                      ? worklistRead
                        ? "0 activities"
                        : "0 loaded activities"
                      : checkingWorklist || worklistLoading
                        ? "Checking activity count…"
                        : "Activity count unavailable"
                  }
                  onPage={setWorkPage}
                />
              </div>
              <div
                ref={activityList}
                className="assignment-list"
                aria-busy={
                  checkingWorklist || (worklistLoading && !currentWorklist)
                }
              >
                {visibleReady.length > 0 && (
                  <div className="assignment-list-heading" aria-hidden="true">
                    <span>Activity</span>
                    <span>{sharedRun ? "Type" : "Type · workflow"}</span>
                    {!sharedRun && <span>Run started</span>}
                  </div>
                )}
                {visibleReady.map((item) => (
                  <button
                    disabled={proposalLocked}
                    key={`${item.occurrenceId}/${item.activityId}`}
                    className={
                      requestedOccurrenceId &&
                      selected?.occurrenceId === item.occurrenceId &&
                      selected.activityId === item.activityId
                        ? "assignment-card active"
                        : "assignment-card"
                    }
                    aria-pressed={
                      Boolean(requestedOccurrenceId) &&
                      selected?.occurrenceId === item.occurrenceId &&
                      selected.activityId === item.activityId
                    }
                    onClick={() =>
                      selectActivity(item.occurrenceId, item.activityId)
                    }
                  >
                    <span className="sr-only">Open activity</span>{" "}
                    <strong>{item.name}</strong>{" "}
                    <small>
                      {item.kind}
                      {!sharedRun && <> · {item.flowName || item.flowId}</>}
                    </small>{" "}
                    {!sharedRun && item.occurrenceStartedAt && (
                      <small>
                        <span className="assignment-run-label">
                          Run started
                        </span>{" "}
                        <time
                          dateTime={item.occurrenceStartedAt}
                          title={item.occurrenceStartedAt}
                        >
                          {recordedTimestampLabel(item.occurrenceStartedAt)}
                        </time>
                      </small>
                    )}
                  </button>
                ))}
                {!visibleReady.length && (
                  <div className="empty-state" role="status">
                    {!app
                      ? "Choose an application to see assigned activities."
                      : !catalog
                        ? catalogueUnavailable
                          ? "Access to assigned activities could not be confirmed."
                          : "Checking access to assigned activities…"
                        : !canRead
                          ? canReadOccurrence
                            ? "Assigned activities are unavailable in this application context."
                            : "Generic application workflows are unavailable in the current application context."
                          : worklistLoading
                            ? currentWorklist?.state === "ready" && query.trim()
                              ? "No matching activities loaded yet. The remaining activities are still loading."
                              : "Loading assigned activities…"
                            : currentWorklist?.state === "error"
                              ? "Assigned activities could not be loaded. Refresh to retry."
                              : ready.length
                                ? "No activities match this search."
                                : targetOccurrenceId
                                  ? "No workflow activity in this occurrence is ready for you now."
                                  : "No generic workflow activity is ready for you now."}
                  </div>
                )}
              </div>
            </>
          )}
        </section>
        <aside
          className="panel task-companion"
          aria-label="Selected workflow activity"
        >
          <div className="workflow-activity-heading">
            <ActivityTitle ref={activityHeading} tabIndex={-1}>
              {selected?.name ||
                blockedTarget?.name ||
                (focusedId
                  ? activityName(focusedId)
                  : canCancelOccurrence
                    ? "Workflow occurrence"
                    : "Choose an activity")}
            </ActivityTitle>
          </div>
          {blockedTarget && (
            <p role="status">{blockedWorkflowDetail(blockedTarget)}</p>
          )}
          {occurrence && focused ? (
            <>
              <p className="workflow-occurrence-context">
                {definition?.definition.name ||
                  selected?.flowName ||
                  blockedTarget?.flowName ||
                  "Assigned workflow"}{" "}
                · Run {occurrence.status.toLocaleLowerCase()}
                {occurrence.startedAt && (
                  <>
                    {" · Run started "}
                    <time
                      dateTime={occurrence.startedAt}
                      title={occurrence.startedAt}
                    >
                      {recordedTimestampLabel(occurrence.startedAt)}
                    </time>
                  </>
                )}
                {activityDefinition && !blockedTarget && selected && (
                  <span className="workflow-assignment-context">
                    {` · Assigned to you · ${selected.kind} activity`}
                  </span>
                )}
              </p>
              <div className="progress-label">
                <strong>
                  {completed} of {total} completed
                </strong>
              </div>
              <progress value={completed} max={Math.max(total, 1)} />
              {currentReturn && returnEvidence && (
                <section aria-label="Return instructions">
                  <ActivitySectionTitle className="workflow-section-heading">
                    Return instructions
                  </ActivitySectionTitle>
                  <p>
                    {activityName(currentReturn.activityId)} returned this
                    activity for correction.
                  </p>
                  <p className="workflow-return-reason">
                    {returnEvidence.reason}
                  </p>
                </section>
              )}
              <div className="workflow-task-brief">
                {activityDefinition &&
                  (focused.status === "Completed" ||
                    activityDefinition.dependsOn.length > 0 ||
                    Boolean(activityDefinition.returnTo) ||
                    Boolean(focused.returnedToActivityId) ||
                    (!blockedTarget && !selected)) && (
                    <section aria-label="Activity responsibility and evidence">
                      <ActivitySectionTitle className="workflow-section-heading">
                        {focused.status === "Completed"
                          ? "Activity completed"
                          : focused.status === "Returned"
                            ? "Returned for correction"
                            : occurrence.status === "Cancelled"
                              ? "Workflow cancelled"
                              : "Activity requirements"}
                      </ActivitySectionTitle>
                      {focused.status === "Completed" &&
                        focused.completedAt && (
                          <p>
                            Completed{" "}
                            <time
                              dateTime={focused.completedAt}
                              title={focused.completedAt}
                            >
                              {recordedTimestampLabel(focused.completedAt)}
                            </time>
                            .
                          </p>
                        )}
                      {!blockedTarget &&
                        !selected &&
                        focused.status !== "Completed" &&
                        focused.status !== "Returned" &&
                        occurrence.status !== "Cancelled" && (
                          <p>
                            {worklistRead
                              ? "This activity is not currently ready and assigned to you."
                              : checkingWorklist || worklistLoading
                                ? "Checking whether this activity is currently assigned to you…"
                                : "The current assignment for this activity could not be confirmed."}
                          </p>
                        )}
                      {focused.status === "Completed" ? (
                        <details className="workflow-completion-details">
                          <summary>Completion details</summary>
                          {activityRequirements}
                          {completionRequirement}
                        </details>
                      ) : (
                        activityRequirements
                      )}
                    </section>
                  )}
                {selected && currentActivity && (
                  <section
                    className="workflow-destination"
                    aria-label="Work destination"
                  >
                    <ActivitySectionTitle className="workflow-section-heading">
                      Open the work
                    </ActivitySectionTitle>
                    <p>
                      {selected.destination.kind === "CubeView"
                        ? `${destinationViewName ? "Saved view ·" : "Saved view"} ${String(selected.destination.viewId)}`
                        : selected.destination.kind === "Artifact"
                          ? `${selected.destination.artifactKind === "ApplicationRule" ? "Calculation rule" : selected.destination.artifactKind === "CalculatedMember" ? "Calculated member" : selected.destination.artifactKind === "ApplicationSchedule" ? "Schedule" : String(selected.destination.artifactKind)} · ${String(selected.destination.artifactId)}`
                          : selected.destination.kind === "Function"
                            ? taskFunctionLabel(
                                String(selected.destination.function),
                              ) === selected.destination.function
                              ? "Configured operation"
                              : taskFunctionLabel(
                                  String(selected.destination.function),
                                )
                            : "This destination type is not supported by the browser."}
                    </p>
                    <button
                      type="button"
                      disabled={
                        !openDestination ||
                        destinationOpening ||
                        proposalLocked ||
                        Boolean(destinationUnavailableReason)
                      }
                      onClick={async () => {
                        destinationRequest.current?.abort();
                        const controller = new AbortController();
                        destinationRequest.current = controller;
                        setDestinationOpening(true);
                        setDestinationError("");
                        setWorkOrigin({
                          occurrenceId: selected.occurrenceId,
                          activityId: selected.activityId,
                          activityName: activityName(selected.activityId),
                          workflowName:
                            definition?.definition.name ||
                            selected.flowName ||
                            occurrence.flowId,
                          startedAt:
                            occurrence.startedAt ||
                            selected.occurrenceStartedAt ||
                            "",
                        });
                        try {
                          const failure = await openDestination?.(
                            selected.destination,
                            {
                              occurrenceId: selected.occurrenceId,
                              activityId: selected.activityId,
                            },
                            {
                              view: destinationView,
                              signal: controller.signal,
                            },
                          );
                          if (!controller.signal.aborted)
                            setDestinationError(failure || "");
                        } catch (reason) {
                          if (!controller.signal.aborted)
                            setDestinationError(
                              reason instanceof Error
                                ? reason.message
                                : "Unable to open the work. Try again.",
                            );
                        } finally {
                          if (destinationRequest.current === controller) {
                            destinationRequest.current = null;
                            setDestinationOpening(false);
                          }
                        }
                      }}
                    >
                      {destinationOpening
                        ? "Opening work…"
                        : destinationUnavailableReason
                          ? "Work link unavailable"
                          : selected.destination.kind === "CubeView"
                            ? destinationViewName
                              ? `Open ${destinationViewName}`
                              : `Open view ${String(selected.destination.viewId)}`
                            : selected.destination.kind === "Artifact"
                              ? selected.destination.artifactKind ===
                                "ApplicationRule"
                                ? "Open calculation rule"
                                : selected.destination.artifactKind ===
                                    "CalculatedMember"
                                  ? "Open calculated member"
                                  : selected.destination.artifactKind ===
                                      "ApplicationSchedule"
                                    ? "Open schedule"
                                    : `Open ${String(selected.destination.artifactId)}`
                              : selected.destination.kind === "Function"
                                ? "Open work"
                                : "Open destination"}
                    </button>
                    {destinationUnavailableReason && (
                      <p
                        className="workflow-destination-unavailable"
                        role="status"
                      >
                        {destinationUnavailableReason}
                      </p>
                    )}
                    {selected.destination.kind === "Function" && (
                      <details className="workflow-operation-detail">
                        <summary>Operation details</summary>
                        <p>
                          <code>{String(selected.destination.function)}</code>
                        </p>
                      </details>
                    )}
                    {destinationError && (
                      <p className="inline-error" role="alert">
                        {destinationError}
                      </p>
                    )}
                  </section>
                )}
              </div>
              {!canReadDefinition && (
                <p role="status">
                  Workflow definition reads are unavailable in this application
                  context.
                </p>
              )}
              {selected && canReadDefinition && !currentActivity && (
                <p role="status">
                  {definitionLoading
                    ? "Checking the current workflow definition…"
                    : definition
                      ? "The assigned activity no longer matches the current workflow. Refresh the workflow before taking action."
                      : "The current workflow definition could not be verified. Refresh the workflow to retry."}
                </p>
              )}
              {!selected &&
                focused.status !== "Completed" &&
                completionRequirement}
              <div
                className={
                  reviewBasis.length
                    ? "workflow-decision-grid with-evidence"
                    : "workflow-decision-grid"
                }
              >
                {reviewBasis.length > 0 && (
                  <section
                    aria-label="Evidence for this review"
                    className="workflow-review-evidence"
                  >
                    <div className="workflow-evidence-heading">
                      <ActivitySectionTitle className="workflow-section-heading">
                        Evidence for this review
                      </ActivitySectionTitle>
                      <button
                        type="button"
                        disabled={proposalLocked}
                        onClick={() => {
                          if (checkingReviewBasis) {
                            setPausedBasisContext(basisContext);
                            setBasisTarget(null);
                          } else if (basisPaused && unreadReviewBasis.length) {
                            setPausedBasisContext(null);
                          } else {
                            setPausedBasisContext(null);
                            setBasisRefresh((value) => value + 1);
                          }
                        }}
                      >
                        {checkingReviewBasis
                          ? "Stop loading evidence"
                          : basisPaused && unreadReviewBasis.length
                            ? "Continue loading evidence"
                            : "Refresh evidence"}
                      </button>
                    </div>
                    <p
                      className={
                        loadingReviewBasis || basisPaused
                          ? "workflow-evidence-progress"
                          : "sr-only"
                      }
                      role="status"
                    >
                      {loadingReviewBasis
                        ? "Loading evidence…"
                        : basisPaused && unreadReviewBasis.length
                          ? "Evidence loading stopped."
                          : requiredBasisStale
                            ? "Required evidence is stale. Acceptance is unavailable."
                            : "Evidence checks finished. Read the results for each activity."}
                      {loadingReviewBasis && (
                        <span aria-hidden="true">
                          {" "}
                          · {reviewBasis.length -
                            unreadReviewBasis.length} of {reviewBasis.length}
                        </span>
                      )}
                    </p>
                    <ul className="timeline-list">
                      {reviewBasis.map((item) => (
                        <li key={item.activityId}>
                          <span>{activityName(item.activityId)}</span>
                          {evidenceCheck(item, true)}
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
                {selected && (
                  <div
                    className="workflow-actions"
                    role="group"
                    aria-label="Workflow actions"
                  >
                    <ActivitySectionTitle className="workflow-section-heading">
                      {selected.kind === "Review"
                        ? "Review decision"
                        : "Completion"}
                    </ActivitySectionTitle>
                    {completionRequirement}
                    {awaitingRequiredBasis && activeReviewRefusal && (
                      <div className="alert" role="alert">
                        <p>{activeReviewRefusal.message}</p>
                        <p>
                          {canAssessEvidence
                            ? "Check each required prerequisite before accepting this review again."
                            : "Refresh the workflow and review the activity again."}
                        </p>
                      </div>
                    )}
                    {!reviewBasisBlocked &&
                      requiredBasisChecks.includes("unknown") && (
                        <p role="status">
                          Some evidence could not be verified. Submitting the
                          review checks it again.
                        </p>
                      )}
                    {evidenceContract?.kind === "OperationReceipt" && (
                      <>
                        {evidencePage &&
                          (evidencePage.items.length > 0 ||
                            evidencePage.nextBeforeCommittedRevision !==
                              null) && (
                            <WorkflowEvidencePicker
                              context={evidenceRequest}
                              options={evidencePage?.items ?? []}
                              value={evidenceChoice?.selectionKey || ""}
                              disabled={
                                evidenceLoading ||
                                !evidencePage ||
                                proposalLocked
                              }
                              requireCurrent={evidenceContract.requireCurrent}
                              onChange={setReceiptId}
                            >
                              {currentEvidence?.failure && (
                                <EvidenceReadFailureMessage
                                  failure={currentEvidence.failure}
                                />
                              )}
                              {(evidencePage.nextBeforeCommittedRevision !==
                                null ||
                                (currentEvidence?.state === "ready" &&
                                  currentEvidence.loadedOlder)) && (
                                <button
                                  type="button"
                                  disabled={evidenceLoading || proposalLocked}
                                  aria-disabled={
                                    evidencePage.nextBeforeCommittedRevision ===
                                      null || undefined
                                  }
                                  onClick={(event) =>
                                    void readOlderEvidence(event.currentTarget)
                                  }
                                >
                                  {evidencePage.nextBeforeCommittedRevision ===
                                  null
                                    ? "All completed activities loaded"
                                    : "Load older completed activity"}
                                </button>
                              )}
                            </WorkflowEvidencePicker>
                          )}
                        {evidenceLoading && (
                          <p role="status">Loading completed activities…</p>
                        )}
                        {currentEvidence?.state === "ready" &&
                          !currentEvidence.page.items.length && (
                            <p role="status">
                              No eligible completed activity is available for
                              this workflow step.
                            </p>
                          )}
                        {!evidencePage && currentEvidence?.failure && (
                          <EvidenceReadFailureMessage
                            failure={currentEvidence.failure}
                          />
                        )}
                        {currentActivity && !canListEvidence && (
                          <p role="status">
                            The current application catalogue does not include a
                            completion evidence list for this activity.
                          </p>
                        )}
                        <button
                          type="button"
                          className="workflow-receipt-inspect"
                          disabled={!evidenceChoice}
                          onClick={() => {
                            if (evidenceChoice)
                              setInspectReceiptId(evidenceChoice.selectionKey);
                          }}
                        >
                          View receipt
                        </button>
                      </>
                    )}

                    <button
                      className="primary-action"
                      disabled={
                        proposalLocked ||
                        checkingReviewBasis ||
                        !evidenceReady ||
                        reviewBasisBlocked ||
                        !catalog?.functions[
                          "application.workflow.activity.complete"
                        ]
                      }
                      onClick={(event) =>
                        void act("complete", event.currentTarget)
                      }
                    >
                      {selected.kind === "Review"
                        ? "Accept review"
                        : "Complete activity"}
                    </button>
                    {selected.kind === "Review" && (
                      <details
                        className="workflow-return-choice"
                        open={returnChoiceOpen}
                        onToggle={(event) =>
                          setReturnView({ open: event.currentTarget.open })
                        }
                      >
                        <summary>Return for correction</summary>
                        <label>
                          <span>Return reason</span>
                          <textarea
                            ref={returnReasonInput}
                            placeholder="Explain the correction needed before this can be accepted."
                            disabled={proposalLocked}
                            value={returnReason}
                            onChange={(event) => {
                              setReturnReason(event.target.value);
                            }}
                          />
                        </label>
                        <button
                          className="secondary-action"
                          disabled={
                            proposalLocked ||
                            checkingReviewBasis ||
                            !returnReason.trim() ||
                            !currentActivity ||
                            !activityDefinition?.returnTo ||
                            !catalog?.functions[
                              "application.workflow.activity.return"
                            ]
                          }
                          onClick={(event) =>
                            void act("return", event.currentTarget)
                          }
                        >
                          Return to{" "}
                          {activityDefinition?.returnTo
                            ? activityName(activityDefinition.returnTo)
                            : "configured predecessor"}
                        </button>
                      </details>
                    )}
                  </div>
                )}
              </div>
              <details
                className="workflow-process"
                open={blockedTarget ? true : undefined}
              >
                <summary>
                  All activities in this workflow · {completed} of {total}{" "}
                  completed
                </summary>
                <p>
                  Run ID: <code>{occurrence.occurrenceId}</code>
                </p>
                <ol className="step-list">
                  {occurrence.activities.map((item, position) => (
                    <li
                      key={item.activityId}
                      className={
                        item.activityId === focusedId
                          ? "current"
                          : item.status === "Completed"
                            ? "complete"
                            : ""
                      }
                    >
                      <b>{position + 1}</b>
                      <span>
                        <strong>{activityName(item.activityId)}</strong>
                        <small>
                          {item.kind} ·{" "}
                          {blockedTarget?.activityId === item.activityId
                            ? "Blocked for review"
                            : item.status}
                          {item.status === "Completed" && item.completedAt && (
                            <>
                              {" · "}
                              <time
                                dateTime={item.completedAt}
                                title={item.completedAt}
                              >
                                {recordedTimestampLabel(item.completedAt)}
                              </time>
                            </>
                          )}
                        </small>
                        {!reviewBasis.includes(item) && evidenceCheck(item)}
                      </span>
                    </li>
                  ))}
                </ol>
              </details>
            </>
          ) : !canCancelOccurrence ? (
            <p role="status">
              {app && occurrenceId && !catalog
                ? catalogueUnavailable
                  ? "Access to this workflow occurrence could not be confirmed."
                  : "Checking access to this workflow occurrence…"
                : occurrenceId && catalog && !canReadOccurrence
                  ? "Workflow occurrence reads are unavailable in this application context."
                  : occurrenceLoading
                    ? "Loading the requested workflow occurrence…"
                    : currentOccurrence?.error
                      ? "The requested workflow occurrence could not be read. Refresh to check its current status."
                      : requestedActivityId && occurrence
                        ? "The requested activity is unavailable in this occurrence."
                        : "Select assigned work to inspect its occurrence."}
            </p>
          ) : null}
          {occurrence && canCancelOccurrence && (
            <section
              aria-label="Occurrence administration"
              className="workflow-actions workflow-administration"
            >
              <ActivitySectionTitle className="workflow-section-heading">
                Occurrence administration
              </ActivitySectionTitle>
              <p>
                {definition?.definition.name || occurrence.flowId} ·{" "}
                {occurrence.status} · {completed} of {total} activities
                completed
              </p>
              <button
                className="danger-action"
                disabled={proposalLocked}
                onClick={(event) => void act("cancel", event.currentTarget)}
              >
                Cancel occurrence
              </button>
            </section>
          )}
        </aside>
      </div>
      {occurrence && (activityPane === "detail" || runOverview) && (
        <section className="panel progress-panel" aria-label="Activity history">
          <details
            key={`${occurrence.occurrenceId}:${focused?.activityId ?? ""}:${runOverview}`}
            open={!terminalRun && focused?.status !== "Completed"}
            className="workflow-history-details"
          >
            <summary>
              <h2>Activity history</h2>{" "}
              <span>
                {historyEvents.length}{" "}
                {historyEvents.length === 1 ? "event" : "events"}
                {(nextHistory !== null || historyChanged) && " loaded"}
              </span>
            </summary>
            <ol className="timeline-list">
              {historyEvents.map((event) => {
                const returned = reviewReturnEvidence(event);
                return (
                  <li key={event.ordinal}>
                    <b>
                      {workflowEventLabels[event.eventType] || event.eventType}
                    </b>
                    <div>
                      <span>
                        {event.activityId
                          ? activityName(event.activityId)
                          : definition?.definition.name || occurrence.flowId}
                      </span>
                      {returned && (
                        <>
                          <p>
                            Returned to{" "}
                            {activityName(returned.targetActivityId)}
                          </p>
                          <p className="workflow-return-reason">
                            {returned.reason}
                          </p>
                        </>
                      )}
                    </div>
                    <small>
                      <time dateTime={event.createdAt} title={event.createdAt}>
                        {recordedTimestampLabel(event.createdAt)}
                      </time>
                    </small>
                  </li>
                );
              })}
            </ol>
            {history?.error && <p role="alert">{history.error}</p>}
            {occurrence.nextEventOrdinal != null && (
              <button
                type="button"
                aria-disabled={Boolean(
                  history?.pending || nextHistory === null,
                )}
                onClick={() => void loadActivityHistory()}
              >
                {history?.pending
                  ? "Loading activity history…"
                  : nextHistory !== null
                    ? "Load more activity history"
                    : historyChanged
                      ? "Refresh required to load more history"
                      : "All activity history loaded"}
              </button>
            )}
          </details>
        </section>
      )}
      {scope && inspectReceiptId && (
        <ReceiptInspector
          scope={scope}
          catalog={catalog}
          operationId={inspectReceiptId}
          title={
            actionOutcome?.kind === "start" &&
            inspectReceiptId === actionOutcome.operationId
              ? "Workflow start receipt"
              : undefined
          }
          close={() => setInspectReceiptId("")}
        />
      )}
    </div>
  );
}
