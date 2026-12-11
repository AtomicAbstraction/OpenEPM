import { csvRejectionTarget } from "./source-csv-diagnostic";
import {
  sha256,
  canonicalJson,
  object,
  exampleImportCsv,
  prepareCsvSource,
  type CsvSourceSummary,
  type CsvCorrectionDraft,
  newCsvCorrection,
} from "./import-source";
import {
  prepareImportFile,
  prepareImportPlan,
  correctImportSource,
  importSourceText,
  prepareImportSourceEditor,
} from "./import-preparation";
export {
  csvChunks,
  csvRowCount,
  stagingCsvChunks,
  correctedCsvRemainder,
  prepareCsvSource,
  exportBundleToCsv,
} from "./import-source";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ApiError,
  prepareAdmittedProgramEffect,
  replayAdmittedEffect,
  type AdmittedEffectPacket,
  readCatalog,
  readProgram,
  request,
} from "./api";
import {
  activeFactDimensions,
  collectCapabilityDimensions,
  type MetadataDimension,
} from "./metadata-data";
import { ImportCorrectionEditor } from "./ImportCorrectionEditor";
import { ImportRecovery, csvCorrectionMessage } from "./ImportRecovery";
import { ImportDiagnostics } from "./ImportDiagnostics";
import { ImportExecutionOutcome } from "./ImportExecutionOutcome";
import { ReceiptInspector } from "./ReceiptInspector";
import { focusWhenInteractive } from "./MetadataReceiptRecovery";
import type { ApplicationCatalog, ApplicationSummary } from "./types";
import { usePreservedDraft } from "./unsaved-work";
import { ExactScopeSelector, serializedExactScope } from "./ExactScopeSelector";
import { TransferScope } from "./TransferScope";
import { transferAction } from "./data-transfer-action";
import {
  ImportChangeReview,
  validateImportReview,
  type ImportReview,
} from "./ImportChangeReview";
import { useTransferStatusObserver } from "./useTransferStatusObserver";
import "./data-workspaces.css";
import "./import-workspace.css";

type PreparedInput = {
  text: string | Blob;
  bytes: number;
  digest: string;
  name: string;
  summary?: CsvSourceSummary;
  sourceLimitBytes?: number;
  emptyReplacementDimensions?: string[];
  sourceBundle?: {
    artifactId: string;
    bundleDigest: string;
    manifestDigest: string;
    payloadDigest: string;
    chunkCount: number;
  };
};

type StagingAttempt = {
  identity: string;
  context: string;
  inputDigest: string;
  mode: string;
  scopeMembers: Record<string, string>;
  scopeAll: boolean;
  metadataRevision: number;
  dataRevision: number;
  step: "begin" | "append" | "seal" | "manifest" | "ready";
  nextChunk: number;
  acknowledgedChunkRows?: number[];
  // Older drafts used raw UTF-8 sizes. Their admitted chunk boundaries still apply.
  chunkEncoding?: "json";
  batch: BatchProgress | null;
  packet: AdmittedEffectPacket | null;
  // Undefined on older restored records means the packet may already have run.
  packetDispatched?: boolean;
  inputRejection?: {
    code: string;
    packet: AdmittedEffectPacket;
    correction: CsvCorrectionDraft;
  };
};

type ImportState = {
  sourceEdit: CsvCorrectionDraft | null;
  staging: StagingAttempt | null;
  review: ImportReview | null;
  publicationUncertain: boolean;
  publicationPacket: AdmittedEffectPacket | null;
  reviewContext: string;
  batchId: string;
  contentDigest: string;
  rowCount: number;
  previewToken: string;
  setCount: number;
  clearCount: number;
  artifactId: string;
  errorCount: number;
  warningCount: number;
  requestId: string;
  status: string;
  executionErrorCode: string | null;
  committedRevision: number | null;
  receiptId: string;
};

type ImportIntentKeys = {
  begin: string;
  append?: string;
  manifest: string;
  publish: string;
};

const importActivityMessages = {
  stage: "Validating input…",
  reconcileStage: "Checking the original staging step…",
  correct: "Reviewing corrected CSV…",
  openSource: "Opening source rows…",
  prepareSource: "Preparing edited source…",
  preview: "Checking exact import changes…",
  publish: "Submitting import…",
  reconcilePublication: "Checking the original publication…",
  status: "Checking publication status…",
};
type StagingControl = "reconcile" | "continue" | "correct";

export function newImportIntentKeys(): ImportIntentKeys {
  return {
    begin: `source-load-ui-${crypto.randomUUID()}`,
    manifest: `source-manifest-ui-${crypto.randomUUID()}`,
    publish: `source-import-ui-${crypto.randomUUID()}`,
  };
}

const EMPTY_STATE: ImportState = {
  sourceEdit: null,
  staging: null,
  review: null,
  publicationUncertain: false,
  publicationPacket: null,
  reviewContext: "",
  batchId: "",
  contentDigest: "",
  rowCount: 0,
  previewToken: "",
  setCount: 0,
  clearCount: 0,
  artifactId: "",
  errorCount: 0,
  warningCount: 0,
  requestId: "",
  status: "",
  executionErrorCode: null,
  committedRevision: null,
  receiptId: "",
};

export function parseExactScope(value: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const entry of value.split(";")) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const separator = trimmed.indexOf("=");
    if (separator < 1 || separator === trimmed.length - 1)
      throw new Error("Use Dimension=Member pairs separated by semicolons.");
    const dimension = trimmed.slice(0, separator).trim();
    const member = trimmed.slice(separator + 1).trim();
    if (!dimension || !member)
      throw new Error("Every scope pair needs a dimension and member.");
    if (Object.hasOwn(result, dimension))
      throw new Error(`Scope repeats dimension ${dimension}.`);
    result[dimension] = member;
  }
  return Object.fromEntries(
    Object.entries(result).sort(([left], [right]) => left.localeCompare(right)),
  );
}

export const sourceProgramBody = (
  app: ApplicationSummary,
  functionName: string,
  args: Record<string, unknown>,
  confirmed = false,
) => ({
  workspaceId: app.workspaceId,
  applicationId: app.applicationId,
  ...(confirmed ? { confirmed: true } : {}),
  program: { languageVersion: 2, function: functionName, arguments: args },
});

const BATCH_ID = /^[0-9a-f]{32}$/;
const CONTENT_DIGEST = /^[0-9a-f]{64}$/;

function csvInputRejected(
  reason: unknown,
  operation: unknown,
): reason is ApiError {
  if (
    !(reason instanceof ApiError) ||
    reason.status !== 400 ||
    !object(operation)
  )
    return false;
  const declaration = operation.inputRejections;
  return (
    object(declaration) &&
    Object.keys(declaration).sort().join(",") ===
      "changedInput,codes,firstDispatchOnly,format,httpStatus,phase,priorUncertainty" &&
    declaration.format === "openepm-csv-input-rejections-v1" &&
    declaration.phase === "before_chunk_write" &&
    declaration.httpStatus === 400 &&
    declaration.firstDispatchOnly === true &&
    declaration.priorUncertainty === "retain_original" &&
    declaration.changedInput === "new_admission" &&
    Array.isArray(declaration.codes) &&
    declaration.codes.length > 0 &&
    declaration.codes.length <= 32 &&
    declaration.codes.every(
      (code) =>
        typeof code === "string" && /^[A-Z][A-Z0-9_]{2,127}$/.test(code),
    ) &&
    new Set(declaration.codes).size === declaration.codes.length &&
    declaration.codes.includes(reason.code)
  );
}

type BatchProgress = {
  batchId: string;
  rowCount: number;
  contentDigest: string;
  status?: string;
  chunkIndex?: number;
};

type ImportExecution = {
  requestId: string;
  batchId: string;
  status:
    | "Accepted"
    | "Claimed"
    | "Publishing"
    | "Completed"
    | "Failed"
    | "Cancelled";
  result: Record<string, unknown> | null;
  errorCode: string | null;
};

type ImportPreview = {
  review: ImportReview;
  previewToken: string;
  setCount: number;
  clearCount: number;
  diagnostics?: {
    artifactId?: string;
    errorCount?: number;
    warningCount?: number;
  };
};

function exactImportPreview(
  value: unknown,
  staged: StagingAttempt & { batch: BatchProgress },
  factDimensions: readonly string[],
): ImportPreview {
  if (
    !object(value) ||
    value.batchId !== staged.batch.batchId ||
    value.contentDigest !== staged.batch.contentDigest ||
    (value.mode !== undefined && value.mode !== staged.mode) ||
    typeof value.previewToken !== "string" ||
    !value.previewToken ||
    !Number.isSafeInteger(value.setCount) ||
    Number(value.setCount) < 0 ||
    !Number.isSafeInteger(value.clearCount) ||
    Number(value.clearCount) < 0 ||
    (value.diagnostics !== undefined &&
      (!object(value.diagnostics) ||
        (value.diagnostics.artifactId !== undefined &&
          typeof value.diagnostics.artifactId !== "string") ||
        (value.diagnostics.errorCount !== undefined &&
          (!Number.isSafeInteger(value.diagnostics.errorCount) ||
            Number(value.diagnostics.errorCount) < 0)) ||
        (value.diagnostics.warningCount !== undefined &&
          (!Number.isSafeInteger(value.diagnostics.warningCount) ||
            Number(value.diagnostics.warningCount) < 0))))
  )
    throw new Error("INVALID_SOURCE_PREVIEW_RESPONSE");
  if (value.setCount !== staged.batch.rowCount)
    throw new Error(
      "The preview set count does not match the sealed row count.",
    );
  const review = validateImportReview(
    value.review,
    staged.mode,
    { setCount: Number(value.setCount), clearCount: Number(value.clearCount) },
    factDimensions,
  );
  if (
    review.scopeAll !== staged.scopeAll ||
    canonicalJson(review.scopeMembers) !== canonicalJson(staged.scopeMembers) ||
    review.periodSelection !== null
  )
    throw new Error("SOURCE_PREVIEW_SCOPE_MISMATCH");
  // The core may preview a replacement at a newer data revision after
  // proving the replacement scope has not changed.
  if (
    review.metadataRevision !== staged.metadataRevision ||
    review.dataRevision < staged.dataRevision ||
    (staged.mode === "merge" && review.dataRevision !== staged.dataRevision)
  )
    throw new Error("The preview revisions do not match the sealed import.");
  return value as unknown as ImportPreview;
}

const IMPORT_STATUSES = new Set([
  "Accepted",
  "Claimed",
  "Publishing",
  "Completed",
  "Failed",
  "Cancelled",
]);

export function exactImportExecution(
  value: unknown,
  expected: {
    requestId?: string;
    batchId: string;
    contentDigest: string;
    mode: string;
    setCount: number;
    clearCount: number;
    committedRevision?: number | null;
    terminalStatus?: string;
  },
): ImportExecution {
  if (
    !object(value) ||
    typeof value.requestId !== "string" ||
    !BATCH_ID.test(value.requestId) ||
    (expected.requestId !== undefined &&
      value.requestId !== expected.requestId) ||
    value.batchId !== expected.batchId ||
    typeof value.status !== "string" ||
    !IMPORT_STATUSES.has(value.status) ||
    !Number.isSafeInteger(value.claimGeneration) ||
    Number(value.claimGeneration) < 0 ||
    typeof value.cancelRequested !== "boolean" ||
    (value.duplicate !== undefined && typeof value.duplicate !== "boolean") ||
    !(
      value.errorCode === null ||
      (typeof value.errorCode === "string" && value.errorCode.length <= 200)
    )
  )
    throw new Error("INVALID_IMPORT_EXECUTION_RESPONSE");

  if (
    expected.terminalStatus !== undefined &&
    value.status !== expected.terminalStatus
  )
    throw new Error("INVALID_IMPORT_EXECUTION_RESPONSE");

  const terminal = ["Completed", "Failed", "Cancelled"].includes(value.status);
  const retryPending =
    value.status === "Accepted" &&
    typeof value.errorCode === "string" &&
    value.errorCode.length > 0 &&
    value.errorCode.length <= 200;
  if (
    !terminal &&
    (value.result !== null || (!retryPending && value.errorCode !== null))
  )
    throw new Error("INVALID_IMPORT_EXECUTION_RESPONSE");

  if (value.status === "Completed") {
    const result = value.result;
    if (
      !object(result) ||
      result.batchId !== expected.batchId ||
      result.contentDigest !== expected.contentDigest ||
      result.mode !== expected.mode ||
      result.setCount !== expected.setCount ||
      result.clearCount !== expected.clearCount ||
      result.changedCount !== expected.setCount + expected.clearCount ||
      !Number.isSafeInteger(result.committedRevision) ||
      Number(result.committedRevision) < 1 ||
      (expected.committedRevision != null &&
        result.committedRevision !== expected.committedRevision) ||
      value.errorCode !== null
    )
      throw new Error("INVALID_IMPORT_COMPLETION_RESPONSE");
  } else if (terminal) {
    if (value.result !== null)
      throw new Error("INVALID_IMPORT_EXECUTION_RESPONSE");
    if (
      value.status === "Failed" &&
      (typeof value.errorCode !== "string" || !value.errorCode)
    )
      throw new Error("INVALID_IMPORT_EXECUTION_RESPONSE");
    if (value.status === "Cancelled" && !value.cancelRequested)
      throw new Error("INVALID_IMPORT_EXECUTION_RESPONSE");
  }
  return value as unknown as ImportExecution;
}

function exactBatchProgress(
  value: unknown,
  batchId?: string,
  chunkIndex?: number,
): BatchProgress {
  if (
    !object(value) ||
    typeof value.batchId !== "string" ||
    !BATCH_ID.test(value.batchId) ||
    (batchId !== undefined && value.batchId !== batchId) ||
    !Number.isSafeInteger(value.rowCount) ||
    Number(value.rowCount) < 0 ||
    Number(value.rowCount) > 100_000 ||
    typeof value.contentDigest !== "string" ||
    !CONTENT_DIGEST.test(value.contentDigest) ||
    (chunkIndex !== undefined && value.chunkIndex !== chunkIndex)
  )
    throw new Error("INVALID_SOURCE_BATCH_RESPONSE");
  return value as BatchProgress;
}

export function DataLoad({
  app,
  catalog,
}: {
  app?: ApplicationSummary;
  catalog: ApplicationCatalog | null;
}) {
  const filePreparation = useRef<AbortController | null>(null);
  const cancelFilePreparation = () => {
    filePreparation.current?.abort();
    filePreparation.current = null;
  };
  useEffect(
    () => () => {
      filePreparation.current?.abort();
    },
    [],
  );
  const [csv, setCsv] = useState("");
  const [prepared, setPrepared] = useState<PreparedInput | null>(null);
  const [sourcePreparing, setSourcePreparing] = useState<
    "file" | "paste" | null
  >(null);
  const [mode, setMode] = useState("merge");
  const [scopeText, setScopeText] = useState("");
  const [scopeAll, setScopeAll] = useState(false);
  const [allowWarnings, setAllowWarnings] = useState(false);

  const [state, setState] = useState(EMPTY_STATE);
  const [intentKeys, setIntentKeys] = useState(newImportIntentKeys);
  const [activity, setActivityState] = useState<
    keyof typeof importActivityMessages | null
  >(null);
  const activeActivity = useRef<keyof typeof importActivityMessages | null>(
    null,
  );
  const setActivity = useCallback(
    (next: keyof typeof importActivityMessages | null) => {
      activeActivity.current = next;
      setActivityState(next);
    },
    [],
  );
  const busy = activity !== null;
  const [focusedStagingControl, setFocusedStagingControl] =
    useState<StagingControl | null>(null);
  const stagingFocus = useRef<{
    pointer: boolean;
    control: StagingControl | null;
  }>({
    pointer: false,
    control: null,
  });
  function rememberStagingFocus(control: StagingControl | null) {
    stagingFocus.current.control = control;
    // Focus moves on pointer-down. Retiring the old control now would move
    // the pressed button before pointer-up and prevent its click.
    if (!stagingFocus.current.pointer) setFocusedStagingControl(control);
  }
  function settleStagingFocus() {
    stagingFocus.current.pointer = false;
    setFocusedStagingControl(stagingFocus.current.control);
  }
  function clearStagingFocus() {
    stagingFocus.current = { pointer: false, control: null };
    setFocusedStagingControl(null);
  }
  const rejectionDescriptionId = useId();
  const sourceInput = useRef<HTMLTextAreaElement>(null);
  const publicationOrigin = useRef<HTMLButtonElement | null>(null);
  const publicationStatus = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const origin = publicationOrigin.current;
    if (!origin || busy || !state.requestId) return;
    publicationOrigin.current = null;
    if (
      document.activeElement === origin ||
      (!origin.isConnected && document.activeElement === document.body)
    )
      return focusWhenInteractive(publicationStatus.current);
  }, [state.requestId, busy]);
  const preparationHeading = useRef<HTMLHeadingElement>(null);
  const focusPreparation = useRef(false);
  useEffect(() => {
    if (focusPreparation.current && !state.requestId) {
      focusPreparation.current = false;
      preparationHeading.current?.focus();
    }
  }, [state.requestId]);
  const rejectionRequest =
    state.staging?.inputRejection?.packet.body.idempotencyKey;
  const stageRunning = useRef(false);
  const automaticPreview = useRef("");
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const stagingContinuation = useRef<HTMLButtonElement>(null);
  const reviewFocusOrigin = useRef<Element | null>(null);
  const [error, setError] = useState("");
  const [fileError, setFileError] = useState("");
  const fileErrorId = useId();
  const [inspectReceipt, setInspectReceipt] = useState(false);
  const [missingStage, setMissingStage] = useState<string | null>(null);
  const [missingPublication, setMissingPublication] = useState<string | null>(
    null,
  );
  const identity = JSON.stringify([
    app?.workspaceId,
    app?.applicationId,
    catalog?.applicationAccess.issuer,
    catalog?.applicationAccess.subjectId,
  ]);
  const appendOperation = catalog?.functions["facts.source.csv.append"];
  const context = JSON.stringify([
    identity,
    catalog?.accessContext,
    catalog?.applicationAccess,
    catalog?.revisions,
    Object.keys(catalog?.functions || {}).sort(),
    object(appendOperation) ? appendOperation.inputRejections : null,
  ]);
  const live = useRef({ identity, context, generation: 0, mounted: true });
  if (live.current.context !== context) live.current.generation += 1;
  live.current.identity = identity;
  live.current.context = context;
  useEffect(() => {
    live.current.mounted = true;
    return () => {
      live.current.mounted = false;
      live.current.generation += 1;
    };
  }, []);
  const priorIdentity = useRef(identity);
  useEffect(() => {
    if (priorIdentity.current !== identity) {
      priorIdentity.current = identity;
      setCsv("");
      setPrepared(null);
      setFileError("");
      setMode("merge");
      setScopeText("");
      setScopeAll(false);
      setAllowWarnings(false);
      setInspectReceipt(false);
      clearStagingFocus();
      publicationOrigin.current = null;
      setState(EMPTY_STATE);
      setIntentKeys(newImportIntentKeys());
    } else {
      setState((current) =>
        current.reviewContext && current.reviewContext !== context
          ? {
              ...current,
              review: null,
              reviewContext: "",
              previewToken: current.publicationUncertain
                ? current.previewToken
                : "",
            }
          : current,
      );
    }

    setError("");
    cancelFilePreparation();
    setSourcePreparing(null);
    setActivity(null);
    setMissingPublication(null);
    setMissingStage(null);
  }, [context, identity]);
  function ticket() {
    const generation = ++live.current.generation;
    return () =>
      live.current.mounted &&
      live.current.context === context &&
      live.current.generation === generation;
  }
  function stagingAction(
    control: StagingControl,
    blocked: boolean,
    run: () => Promise<void>,
  ) {
    return {
      ...transferAction(blocked, run),
      onFocus: () => rememberStagingFocus(control),
      onBlur: () => rememberStagingFocus(null),
    };
  }
  const reviewCurrent = state.reviewContext === context;
  const showReview = reviewCurrent && state.review !== null;
  useEffect(() => {
    const origin = reviewFocusOrigin.current;
    if (!origin || busy || !showReview) return;
    reviewFocusOrigin.current = null;
    // Enter the completed comparison only while the initiating control still
    // owns focus. A user who moved elsewhere keeps their position.
    if (document.activeElement === origin)
      return focusWhenInteractive(reviewHeading.current);
  }, [busy, showReview, state.review]);
  const showCounts =
    showReview || state.publicationUncertain || !!state.requestId;

  const sourceGrain = useMemo(() => {
    if (!prepared) return null;
    if (prepared.emptyReplacementDimensions)
      return { dimensions: prepared.emptyReplacementDimensions, types: [] };
    return prepared.summary ?? null;
  }, [prepared]);

  useEffect(() => {
    // Retained drafts from before summaries were cached still use the same
    // source; deriving presentation must not synchronously parse during render.
    if (!prepared || prepared.summary || prepared.emptyReplacementDimensions)
      return;
    let current = true;
    const controller = new AbortController();
    void prepareImportPlan(prepared.text, [], "json", controller.signal)
      .then((plan) => {
        if (current)
          setPrepared((value) =>
            value === prepared ? { ...prepared, summary: plan.summary } : value,
          );
      })
      .catch((reason) => {
        if (current)
          setError(
            reason instanceof Error
              ? reason.message
              : "Unable to read the prepared input.",
          );
      });
    return () => {
      current = false;
      controller.abort();
    };
  }, [prepared]);

  const [example, setExample] = useState<{
    context: string;
    csv?: string;
    error?: string;
  } | null>(null);
  const [scopeDimensions, setScopeDimensions] = useState<MetadataDimension[]>(
    [],
  );
  const [scopeMetadataRevision, setScopeMetadataRevision] = useState<
    number | null
  >(null);
  const canReadDimensions = Boolean(
    catalog?.functions["metadata.dimension.list"],
  );
  const exampleContext = JSON.stringify([
    app?.workspaceId,
    app?.applicationId,
    catalog?.accessContext,
    catalog?.applicationAccess.issuer,
    catalog?.applicationAccess.subjectId,
    catalog?.revisions.metadata,
    catalog?.revisions.security,
    canReadDimensions,
  ]);
  useEffect(() => {
    setScopeDimensions([]);
    setScopeMetadataRevision(null);
    if (!app || !canReadDimensions) return;
    const controller = new AbortController();
    const context = exampleContext;
    void collectCapabilityDimensions((arguments_) =>
      readProgram(
        app,
        "metadata.dimension.list",
        arguments_,
        controller.signal,
      ),
    )
      .then(({ rows, finalPage }) => {
        if (controller.signal.aborted) return;
        const active = activeFactDimensions(rows);
        setScopeDimensions(active);
        setScopeMetadataRevision(finalPage.metadataRevision);
        const dimensions = active.map((row) => row.dimension_id);
        if (!dimensions.length)
          throw new Error("No active fact dimensions are available.");
        setExample({ context, csv: exampleImportCsv(dimensions) });
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setScopeDimensions([]);
        setScopeMetadataRevision(null);
        setExample({
          context,
          error:
            reason instanceof Error
              ? reason.message
              : "Unable to read the current dimensions.",
        });
      });
    return () => controller.abort();
  }, [exampleContext, app?.workspaceId, app?.applicationId, canReadDimensions]);
  const currentExample = example?.context === exampleContext ? example : null;

  const functions = catalog?.functions || {};
  const emptyReplacementDimensions = prepared?.emptyReplacementDimensions;
  const emptyReplacement = Boolean(emptyReplacementDimensions);
  const canStage =
    ["facts.source.begin", "facts.source.seal"].every((name) =>
      Object.hasOwn(functions, name),
    ) &&
    (emptyReplacement ||
      ["facts.source.csv.append", "facts.source.manifest.attach"].every(
        (name) => Object.hasOwn(functions, name),
      ));
  const canPreview = Object.hasOwn(functions, "facts.source.preview");
  const canPublish = Object.hasOwn(functions, "facts.transfer.import.request");
  const canRead = Object.hasOwn(functions, "facts.transfer.import.read");
  const canCheckStage = Object.hasOwn(functions, "facts.source.staging.read");
  const stagingPacket = state.staging?.packet;
  const stagingMayHaveRun = Boolean(
    stagingPacket && state.staging?.packetDispatched !== false,
  );
  const canRetryStage =
    stagingMayHaveRun &&
    canCheckStage &&
    missingStage === stagingPacket?.body.idempotencyKey;
  const canReadDiagnostics = Object.hasOwn(
    functions,
    "facts.transfer.import.diagnostics.read",
  );
  const diagnosticsBody = useMemo(
    () =>
      app
        ? sourceProgramBody(app, "facts.transfer.import.diagnostics.read", {
            artifactId: state.artifactId,
          })
        : null,
    [app?.workspaceId, app?.applicationId, state.artifactId],
  );
  const scope = useMemo(() => {
    try {
      return parseExactScope(scopeText);
    } catch {
      return null;
    }
  }, [scopeText]);
  const exactReplacementReady = Boolean(
    mode === "replace" &&
      !scopeAll &&
      currentExample?.csv &&
      scopeMetadataRevision === catalog?.revisions.metadata &&
      scope &&
      Object.keys(scope).length === scopeDimensions.length &&
      scopeDimensions.every(({ dimension_id }) =>
        Object.hasOwn(scope, dimension_id),
      ),
  );
  const scopeReady = emptyReplacementDimensions
    ? exactReplacementReady &&
      scope &&
      emptyReplacementDimensions.length === scopeDimensions.length &&
      emptyReplacementDimensions.every((dimension) =>
        Object.hasOwn(scope, dimension),
      )
    : scopeAll || Boolean(scope && Object.keys(scope).length);
  const terminalPublication = ["Completed", "Failed", "Cancelled"].includes(
    state.status,
  );
  const unresolvedPublication =
    state.publicationUncertain ||
    Boolean(state.requestId && !terminalPublication);
  const retainedStaging = Boolean(state.staging && !state.requestId);
  const inputLocked = busy || unresolvedPublication || retainedStaging;
  const stageReady = Boolean(
    app && prepared && scopeReady && canStage && !state.staging,
  );
  const publishReady = Boolean(
    !state.sourceEdit &&
      canPublish &&
      !state.requestId &&
      state.batchId &&
      (state.publicationUncertain
        ? missingPublication &&
          missingPublication === state.publicationPacket?.body.idempotencyKey
        : reviewCurrent &&
          state.previewToken &&
          state.review &&
          !state.errorCount &&
          (!state.warningCount || allowWarnings)),
  );
  const hasUnpublishedInput = Boolean(
    !state.requestId &&
      (csv ||
        prepared ||
        mode !== "merge" ||
        scopeText ||
        scopeAll ||
        allowWarnings ||
        state.batchId ||
        state.previewToken),
  );
  const draftValue = {
    csv,
    prepared,
    mode,
    scopeText,
    scopeAll,
    allowWarnings,

    state,
    intentKeys,
    identity,
  };
  const recovery = usePreservedDraft(
    app?.workspaceId || "none",
    app?.applicationId || "none",
    "data-load-publication",
    "Unpublished data load",
    hasUnpublishedInput || unresolvedPublication,
    draftValue,
    (draft) => {
      if (draft.identity !== identity) return;
      live.current.generation += 1;
      setCsv(draft.csv);
      setPrepared(draft.prepared);
      setMode(draft.mode);
      setScopeText(draft.scopeText);
      setScopeAll(draft.scopeAll);
      setAllowWarnings(draft.allowWarnings);

      // The server preview may expire while away even if cached revisions
      // are unchanged. Restore input, never an unsubmitted approval.

      setState({
        ...draft.state,
        review: null,
        reviewContext: "",
        previewToken: draft.state.publicationUncertain
          ? draft.state.previewToken
          : "",
      });
      setIntentKeys(draft.intentKeys);
    },
  );

  function resetAfterDraftChange() {
    if (unresolvedPublication || retainedStaging) return;
    cancelFilePreparation();
    live.current.generation += 1;
    setIntentKeys(newImportIntentKeys());
    setPrepared(null);
    setFileError("");
    setSourcePreparing(null);

    setState(EMPTY_STATE);
  }

  function prepareAnotherImport() {
    // Only a verified terminal result permits a new intent. Keep the exact
    // prepared source (including bundle provenance or empty replacement),
    // but never carry the prior preview, admission or warning choice forward.
    if (
      busy ||
      !canStage ||
      !prepared ||
      !state.requestId ||
      !terminalPublication ||
      unresolvedPublication ||
      recovery.lease
    )
      return;
    live.current.generation += 1;
    statusObserver.stop();
    setState(EMPTY_STATE);
    setIntentKeys(newImportIntentKeys());
    setAllowWarnings(false);
    setError("");
    setMissingPublication(null);
    setMissingStage(null);
    setInspectReceipt(false);
    clearStagingFocus();
    focusPreparation.current = true;
  }

  function invalidateTarget() {
    if (unresolvedPublication || retainedStaging) return;
    cancelFilePreparation();
    live.current.generation += 1;
    setSourcePreparing(null);
    if (emptyReplacement) setPrepared(null);
    setIntentKeys(newImportIntentKeys());

    setState(EMPTY_STATE);
  }

  async function prepareEmptyReplacement() {
    if (inputLocked || !exactReplacementReady || !scope) return;
    resetAfterDraftChange();
    setCsv("");
    setError("");
    const current = ticket();
    const dimensions = scopeDimensions.map(({ dimension_id }) => dimension_id);
    try {
      const digest = await sha256(canonicalJson({ emptyReplacement: scope }));
      if (current())
        setPrepared({
          text: "",
          bytes: 0,
          digest,
          name: "Empty replacement",
          emptyReplacementDimensions: dimensions,
        });
    } catch (reason) {
      if (current())
        setError(
          reason instanceof Error
            ? reason.message
            : "Unable to prepare the empty replacement.",
        );
    }
  }

  async function prepare() {
    if (retainedStaging || unresolvedPublication) return;
    cancelFilePreparation();
    const current = ticket();
    setError("");
    setFileError("");
    setSourcePreparing("paste");
    try {
      const bytes = new TextEncoder().encode(csv).length;
      if (!bytes) throw new Error("Paste UTF-8 CSV text first.");
      if (bytes > 8_000_000)
        throw new Error("UTF-8 CSV content is limited to 8 MB.");
      const { summary } = await prepareCsvSource(csv, [], "json", current);
      if (!current()) return;
      const digest = await sha256(csv);
      if (!current()) return;
      setPrepared({ text: csv, bytes, digest, name: "pasted.csv", summary });
    } catch (reason) {
      if (current())
        setError(
          reason instanceof Error ? reason.message : "Unable to prepare CSV",
        );
    } finally {
      if (current()) setSourcePreparing(null);
    }
  }

  async function prepareFile(file?: File) {
    if (!file || retainedStaging || unresolvedPublication) return;
    resetAfterDraftChange();
    const current = ticket();
    const controller = new AbortController();
    filePreparation.current = controller;
    setError("");
    setSourcePreparing("file");
    try {
      const input = await prepareImportFile(file, controller.signal);
      if (!current()) return;
      setCsv("");
      setPrepared(input);
    } catch (reason) {
      if (current())
        setFileError(
          reason instanceof Error
            ? reason.message
            : "Unable to read source file",
        );
    } finally {
      if (filePreparation.current === controller)
        filePreparation.current = null;
      if (current()) setSourcePreparing(null);
    }
  }

  async function stage(action: "continue" | "inspect" = "continue") {
    if (
      !app ||
      !prepared ||
      !scope ||
      busy ||
      stageRunning.current ||
      unresolvedPublication ||
      state.sourceEdit
    )
      return;
    const original = state.staging;
    if (
      original
        ? original.identity !== identity ||
          original.inputDigest !== prepared.digest ||
          Boolean(original.inputRejection) ||
          original.step === "ready"
        : !stageReady || action === "inspect"
    )
      return;
    if (
      action === "continue" &&
      original &&
      (original.context !== context ||
        !canStage ||
        (stagingMayHaveRun && !canRetryStage))
    )
      return;
    if (action === "inspect" && (!canCheckStage || !original?.packet)) return;
    const isCurrent = ticket();
    const controller = new AbortController();
    filePreparation.current = controller;
    const sameIdentity = () =>
      live.current.mounted && live.current.identity === identity;
    stageRunning.current = true;
    setMissingStage(null);
    setActivity(action === "inspect" ? "reconcileStage" : "stage");
    setError("");
    let lease = recovery.lease;
    let work = original ? structuredClone(original) : null;
    let presentedInputRefusal: ApiError | null = null;
    const baseState = {
      ...state,
      review: null,
      reviewContext: "",
      previewToken: "",
    };
    const persist = () => {
      if (!work) throw new Error("Original staging context is unavailable.");
      const next: ImportState = {
        ...baseState,
        staging: structuredClone(work),
      };
      if (work.step === "ready" && work.batch) {
        next.batchId = work.batch.batchId;
        next.contentDigest = work.batch.contentDigest;
        next.rowCount = work.batch.rowCount;
      }
      lease = recovery.retain(
        {
          ...draftValue,
          state: next,
        },
        lease,
      );
      if (sameIdentity()) {
        setState(next);
      }
    };
    try {
      if (original && !lease)
        throw new Error(
          "Original staging recovery is unavailable. No request was sent.",
        );
      if (!work) {
        const current = await readCatalog({
          workspaceId: app.workspaceId,
          applicationId: app.applicationId,
        });
        if (!isCurrent()) return;
        if (
          ![current.revisions.metadata, current.revisions.data].every(
            (value) => Number.isSafeInteger(value) && value >= 0,
          )
        )
          throw new Error("Current import revisions are unavailable.");
        if (
          emptyReplacement &&
          current.revisions.metadata !== scopeMetadataRevision
        )
          throw new Error(
            "The target dimensions changed. Refresh the application and choose the exact cell again.",
          );
        work = {
          identity,
          context,
          inputDigest: prepared.digest,
          mode,
          scopeMembers: scopeAll ? {} : { ...scope },
          scopeAll,
          metadataRevision: current.revisions.metadata,
          dataRevision: current.revisions.data,
          step: "begin",
          nextChunk: 0,
          acknowledgedChunkRows: [],
          chunkEncoding: "json",
          batch: null,
          packet: null,
        };
        persist(); // Reserve the input and original revisions before admission.
      }
      const sourcePlan = emptyReplacement
        ? { chunks: [], rowCounts: [], correctionLayout: undefined }
        : await prepareImportPlan(
            prepared.text,
            work.acknowledgedChunkRows,
            work.chunkEncoding ?? "raw",
            controller.signal,
          );
      if (!isCurrent()) return;
      if (!emptyReplacement && !sourcePlan.correctionLayout)
        throw new Error("The CSV correction layout is unavailable.");
      const chunks = sourcePlan.chunks;
      let cumulativeRows = 0;
      const expectedRowsByChunk = sourcePlan.rowCounts.map((count) => {
        cumulativeRows += count;
        return cumulativeRows;
      });
      const schemaVersion = prepared.sourceBundle
        ? "openepm.export-bundle-reimport.v1"
        : "openepm.typed-csv.v1";
      while (work.step !== "ready") {
        if (!isCurrent()) return;
        let firstDispatch = false;
        if (!work.packet) {
          if (
            action === "inspect" ||
            work.context !== live.current.context ||
            !canStage
          )
            return;
          let fn: string;
          let args: Record<string, unknown>;
          if (work.step === "begin") {
            fn = "facts.source.begin";
            args = {
              idempotencyKey: intentKeys.begin,
              mode: work.mode,
              scopeMembers: work.scopeMembers,
              scopeAll: work.scopeAll,
              expectedMetadataRevision: work.metadataRevision,
              expectedDataRevision: work.dataRevision,
            };
          } else if (work.step === "append") {
            fn = "facts.source.csv.append";
            args = {
              batchId: work.batch!.batchId,
              chunkIndex: work.nextChunk,
              csvText: await importSourceText(chunks[work.nextChunk]),
            };
          } else if (work.step === "seal") {
            fn = "facts.source.seal";
            args = {
              batchId: work.batch!.batchId,
              expectedRows: work.batch!.rowCount,
              expectedContentDigest: work.batch!.contentDigest,
            };
          } else {
            fn = "facts.source.manifest.attach";
            args = {
              batchId: work.batch!.batchId,
              requestKey: intentKeys.manifest,
              originKind: "file",
              originRef: prepared.name,
              schemaVersion,
              schema: {
                format: "text/csv",
                encoding: "UTF-8",
                coordinateColumns: "axis.<dimensionId>",
                valueColumns: ["literalType", "value", "sourceRef"],
                ...(prepared.sourceBundle
                  ? { sourceExportBundle: prepared.sourceBundle }
                  : {}),
              },
              contentDigest: work.batch!.contentDigest,
            };
          }
          if (!isCurrent()) return;
          const packet = await prepareAdmittedProgramEffect(
            "/api/source-load",
            sourceProgramBody(app, fn, args, true),
            work.step === "manifest"
              ? intentKeys.manifest
              : work.step === "append"
                ? intentKeys.append || intentKeys.begin
                : intentKeys.begin,
          );
          if (!isCurrent() || work.context !== live.current.context) return;
          work.packet = packet;
          work.packetDispatched = false;
          persist(); // Failed capacity update leaves the previous acknowledged state intact.
          firstDispatch = true;
        }
        let response: { result: unknown };
        try {
          if (action === "inspect") {
            const originalPacket = work.packet;
            const checked = await request<{ result: unknown }>(
              "/api/source-load",
              sourceProgramBody(app, "facts.source.staging.read", {
                originalProgram: originalPacket.body.program,
                operationId: originalPacket.body.idempotencyKey,
              }),
            );
            if (!isCurrent()) return;
            if (
              !object(checked.result) ||
              checked.result.originalFunction !==
                originalPacket.body.program.function
            )
              throw new Error(
                "The staging status does not match the original step.",
              );
            response = { result: checked.result.outcome };
          } else {
            work.packetDispatched = true;
            persist(); // A remount must treat a dispatched packet as possibly accepted.
            response = await replayAdmittedEffect<{ result: unknown }>(
              work.packet,
            );
          }
        } catch (reason) {
          if (
            action === "inspect" &&
            isCurrent() &&
            reason instanceof ApiError &&
            reason.code === "SOURCE_STAGING_STATUS_UNAVAILABLE"
          ) {
            setMissingStage(work.packet!.body.idempotencyKey);
            setError(
              "The recorded staging step is unavailable. Its outcome remains unconfirmed.",
            );
            return;
          }
          // Only a fresh packet's first response in the same current authorized
          // catalogue may establish this narrow owner-declared pre-write refusal.
          if (
            firstDispatch &&
            isCurrent() &&
            work.step === "append" &&
            csvInputRejected(reason, functions["facts.source.csv.append"])
          ) {
            // The layout was computed before dispatch. A declared refusal can
            // be retained immediately without reading or duplicating its source.
            work.inputRejection = {
              code: reason.code,
              packet: work.packet,
              correction: newCsvCorrection(
                sourcePlan.correctionLayout!,
                work.nextChunk,
                csvRejectionTarget(
                  reason,
                  work.nextChunk,
                  sourcePlan.correctionLayout!,
                ),
              ),
            };
            work.packet = null;
            work.packetDispatched = false;
            persist();
            // The retained correction workspace presents this refusal once.
            // A retention failure must still use the ordinary error path.
            presentedInputRefusal = reason;
          }
          throw reason;
        }
        // Acknowledged progress belongs to the captured owner even after navigation.
        // Retention rejects explicit identity/logout abandonment; no old actor is recreated.
        if (work.step === "manifest") {
          const manifest = response.result;
          if (
            !object(manifest) ||
            manifest.batchId !== work.batch!.batchId ||
            manifest.requestKey !== work.packet.body.idempotencyKey ||
            manifest.schemaVersion !== schemaVersion ||
            manifest.contentDigest !== work.batch!.contentDigest ||
            typeof manifest.manifestDigest !== "string" ||
            !CONTENT_DIGEST.test(manifest.manifestDigest)
          )
            throw new Error("INVALID_SOURCE_MANIFEST_RESPONSE");
          work.step = "ready";
        } else {
          const progress = exactBatchProgress(
            response.result,
            work.batch?.batchId,
            work.step === "append" ? work.nextChunk : undefined,
          );
          if (work.step === "begin") {
            if (progress.status !== "staging" || progress.rowCount !== 0)
              throw new Error("INVALID_SOURCE_BEGIN_RESPONSE");
            work.step = chunks.length ? "append" : "seal";
          } else if (work.step === "append") {
            if (progress.rowCount !== expectedRowsByChunk[work.nextChunk])
              throw new Error("INVALID_SOURCE_BATCH_PROGRESS");
            work.nextChunk += 1;
            work.acknowledgedChunkRows = sourcePlan.rowCounts.slice(
              0,
              work.nextChunk,
            );
            if (work.nextChunk === chunks.length) work.step = "seal";
          } else {
            if (
              progress.status !== "ready" ||
              progress.rowCount !== work.batch!.rowCount ||
              progress.contentDigest !== work.batch!.contentDigest
            )
              throw new Error("INVALID_SOURCE_SEAL_RESPONSE");
            work.step = emptyReplacement ? "ready" : "manifest";
          }
          work.batch = progress;
        }
        work.packet = null;
        work.packetDispatched = false;
        persist(); // If this fails, the stored exact packet remains the recovery witness.
        if (action === "inspect" || canRetryStage || !isCurrent()) return;
      }
    } catch (reason) {
      if (
        sameIdentity() &&
        (presentedInputRefusal === null || reason !== presentedInputRefusal)
      )
        setError(
          reason instanceof Error ? reason.message : "Unable to stage CSV",
        );
    } finally {
      if (filePreparation.current === controller)
        filePreparation.current = null;
      stageRunning.current = false;
      if (sameIdentity()) setActivity(null);
    }
  }

  function editRejectedRemainder(value: CsvCorrectionDraft): boolean {
    const work = state.staging;
    if (
      busy ||
      !work?.inputRejection ||
      work.packet ||
      work.identity !== identity ||
      work.context !== context ||
      !recovery.lease
    )
      return false;
    try {
      const next = {
        ...state,
        staging: {
          ...work,
          inputRejection: {
            ...work.inputRejection,
            correction: value,
          },
        },
      };
      recovery.retain({ ...draftValue, state: next }, recovery.lease);
      live.current.generation += 1;
      setState(next);
      setError("");
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      return false;
    }
  }

  async function reviewRejectedRemainder() {
    const work = state.staging;
    if (
      busy ||
      !prepared ||
      !canStage ||
      !work?.inputRejection ||
      work.packet ||
      work.identity !== identity ||
      work.context !== context ||
      !recovery.lease
    )
      return;
    const current = ticket();
    const lease = recovery.lease;
    const controller = new AbortController();
    filePreparation.current = controller;
    setActivity("correct");
    setError("");
    try {
      if (work.nextChunk === 0 && work.batch?.rowCount !== 0)
        throw new Error(
          "The acknowledged CSV correction boundary is unavailable.",
        );
      const corrected = await correctImportSource(
        prepared.text,
        work.nextChunk,
        work.inputRejection.correction,
        work.acknowledgedChunkRows,
        work.chunkEncoding ?? "raw",
        prepared.sourceLimitBytes ??
          (prepared.sourceBundle ? 128 * 1024 * 1024 : 8_000_000),
        controller.signal,
      );
      if (!current()) return;
      const digest = corrected.digest;
      const nextPrepared: PreparedInput = {
        text: corrected.text,
        digest,
        bytes: corrected.bytes,
        summary: corrected.summary,
        sourceLimitBytes:
          prepared.sourceLimitBytes ??
          (prepared.sourceBundle ? 128 * 1024 * 1024 : 8_000_000),
        name: prepared.name,
      }; // Edited rows no longer claim the original export-bundle provenance.
      const { inputRejection: _rejected, ...accepted } = work;
      const next = {
        ...EMPTY_STATE,
        staging: {
          ...accepted,
          inputDigest: digest,
          acknowledgedChunkRows: corrected.acknowledgedChunkRows,
          chunkEncoding: "json" as const,
          packet: null,
          packetDispatched: false,
        },
      };
      const keys = {
        ...intentKeys,
        append: `source-correction-ui-${crypto.randomUUID()}`,
        manifest: `source-manifest-ui-${crypto.randomUUID()}`,
        publish: `source-import-ui-${crypto.randomUUID()}`,
      };
      recovery.retain(
        {
          ...draftValue,
          csv: "",
          prepared: nextPrepared,
          state: next,
          intentKeys: keys,
        },
        lease,
      );
      setCsv("");
      setPrepared(nextPrepared);
      setState(next);
      setIntentKeys(keys);
    } catch (reason) {
      if (current())
        setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (filePreparation.current === controller)
        filePreparation.current = null;
      if (current()) setActivity(null);
    }
  }

  const preparedSourceEditable = Boolean(
    prepared &&
      canStage &&
      !unresolvedPublication &&
      !state.requestId &&
      state.staging?.step === "ready" &&
      state.staging.identity === identity &&
      state.staging.context === context &&
      !state.staging.packet &&
      recovery.lease,
  );
  function canEditPreparedSource() {
    return !activeActivity.current && preparedSourceEditable;
  }

  async function returnPreparedToEditor() {
    if (!canEditPreparedSource() || !prepared || state.sourceEdit) return;
    const current = ticket();
    const lease = recovery.lease!;
    const controller = new AbortController();
    filePreparation.current = controller;
    setActivity("openSource");
    setError("");
    try {
      const { source, layout } = await prepareImportSourceEditor(
        prepared.text,
        controller.signal,
      );
      if (!current()) return;
      const next = {
        ...state,
        sourceEdit: newCsvCorrection(layout, 0),
        review: null,
        reviewContext: "",
        previewToken: "",
      };
      const nextPrepared = { ...prepared, text: source };
      recovery.retain(
        { ...draftValue, csv: "", prepared: nextPrepared, state: next },
        lease,
      );
      setCsv("");
      setPrepared(nextPrepared);
      setState(next);
    } catch (reason) {
      if (current())
        setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (filePreparation.current === controller)
        filePreparation.current = null;
      if (current()) setActivity(null);
    }
  }

  function editPreparedSource(value: CsvCorrectionDraft): boolean {
    if (!canEditPreparedSource() || !state.sourceEdit) return false;
    try {
      const next = { ...state, sourceEdit: value };
      recovery.retain({ ...draftValue, state: next }, recovery.lease!);
      live.current.generation += 1;
      setState(next);
      setError("");
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      return false;
    }
  }

  async function prepareEditedSource() {
    if (!canEditPreparedSource() || !prepared || !state.sourceEdit) return;
    const current = ticket();
    const lease = recovery.lease!;
    const controller = new AbortController();
    filePreparation.current = controller;
    setActivity("prepareSource");
    setError("");
    try {
      const limit =
        prepared.sourceLimitBytes ??
        (prepared.sourceBundle ? 128 * 1024 * 1024 : 8_000_000);
      const corrected = await correctImportSource(
        prepared.text,
        0,
        state.sourceEdit,
        [],
        "json",
        limit,
        controller.signal,
      );
      if (!current()) return;
      const nextPrepared: PreparedInput = {
        text: corrected.text,
        bytes: corrected.bytes,
        digest: corrected.digest,
        summary: corrected.summary,
        name: prepared.name,
        sourceLimitBytes: limit,
      };
      const keys = newImportIntentKeys();
      // Release the old sealed batch only after the replacement is valid and
      // retained. The next explicit validation starts a new batch.
      recovery.release(
        lease,
        {
          ...draftValue,
          csv: "",
          prepared: nextPrepared,
          state: EMPTY_STATE,
          intentKeys: keys,
          allowWarnings: false,
        },
        true,
      );
      setCsv("");
      setPrepared(nextPrepared);
      setState(EMPTY_STATE);
      setIntentKeys(keys);
      setAllowWarnings(false);
      setMissingStage(null);
      clearStagingFocus();
    } catch (reason) {
      if (current())
        setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (filePreparation.current === controller)
        filePreparation.current = null;
      if (current()) setActivity(null);
    }
  }

  function keepOriginalSource() {
    // This is also the exit when the application context changes while editing.
    if (activeActivity.current || !state.sourceEdit || !recovery.lease) return;
    try {
      const next = {
        ...state,
        sourceEdit: null,
        review: null,
        reviewContext: "",
        previewToken: "",
      };
      recovery.retain({ ...draftValue, state: next }, recovery.lease);
      live.current.generation += 1;
      automaticPreview.current = "";
      setState(next);
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  function leaveStagingUnpublished() {
    if (
      busy ||
      stageRunning.current ||
      !state.staging ||
      state.staging.packet ||
      unresolvedPublication ||
      state.requestId ||
      !recovery.lease
    )
      return false;
    const nextKeys = newImportIntentKeys();
    try {
      recovery.release(
        recovery.lease,
        {
          ...draftValue,
          state: EMPTY_STATE,
          intentKeys: nextKeys,
        },
        true,
      );
      setState(EMPTY_STATE);
      setIntentKeys(nextKeys);

      setError("");
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      return false;
    }
  }

  async function preview(automatic = false) {
    if (
      !app ||
      !state.batchId ||
      state.sourceEdit ||
      state.requestId ||
      !canPreview ||
      unresolvedPublication ||
      busy
    )
      return;
    const active = document.activeElement;
    const origin =
      automatic &&
      (active?.matches(".import-stage-button") ||
        active === stagingContinuation.current)
        ? active
        : null;
    reviewFocusOrigin.current = null;
    const isCurrent = ticket();
    setActivity("preview");
    setError("");

    setState((current) => ({ ...current, previewToken: "", review: null }));
    try {
      const staged = state.staging;
      const batch = staged?.batch;
      if (
        staged?.step !== "ready" ||
        batch?.batchId !== state.batchId ||
        batch.contentDigest !== state.contentDigest ||
        staged.inputDigest !== prepared?.digest ||
        !sourceGrain?.dimensions.length
      )
        throw new Error(
          "The sealed import context could not be verified. Check the original staging before previewing.",
        );
      const response = await request<{ result: unknown }>(
        "/api/source-load",
        sourceProgramBody(app, "facts.source.preview", {
          batchId: batch.batchId,
          allowWarnings,
        }),
      );
      if (!isCurrent()) return;
      const result = exactImportPreview(
        response.result,
        { ...staged, batch },
        sourceGrain.dimensions,
      );
      if (emptyReplacement && result.clearCount > 1)
        throw new Error(
          "The replacement preview would clear more than the selected cell.",
        );
      reviewFocusOrigin.current = origin;
      setState((current) => ({
        ...current,
        review: result.review,
        reviewContext: context,
        previewToken: result.previewToken,
        setCount: result.setCount,
        clearCount: result.clearCount,
        artifactId: result.diagnostics?.artifactId || "",
        errorCount: result.diagnostics?.errorCount || 0,
        warningCount: result.diagnostics?.warningCount || 0,
      }));
    } catch (reason) {
      if (!isCurrent()) return;
      setError(
        reason instanceof Error ? reason.message : "Unable to preview CSV",
      );
    } finally {
      if (isCurrent()) setActivity(null);
    }
  }

  // Preparing the input includes reading its exact changes. This is never an
  // automatic publication or an automatic retry of a failed preview.
  useEffect(() => {
    if (
      busy ||
      !canPreview ||
      unresolvedPublication ||
      state.requestId ||
      state.sourceEdit ||
      !state.batchId ||
      state.staging?.step !== "ready" ||
      state.staging.context !== context ||
      state.staging.inputDigest !== prepared?.digest
    )
      return;
    const key = JSON.stringify([
      context,
      state.batchId,
      prepared.digest,
      allowWarnings,
    ]);
    if (automaticPreview.current === key) return;
    automaticPreview.current = key;
    if (!showReview) void preview(true);
  }, [
    busy,
    canPreview,
    unresolvedPublication,
    state.requestId,
    state.sourceEdit,
    context,
    state.batchId,
    state.staging?.step,
    state.staging?.context,
    prepared?.digest,
    allowWarnings,
  ]);

  async function publish(checkOriginal = false, origin?: HTMLButtonElement) {
    const original = state.publicationPacket;
    if (!app || busy || (checkOriginal ? !canRead || !original : !publishReady))
      return;
    const isCurrent = ticket();
    setActivity(checkOriginal ? "reconcilePublication" : "publish");
    setMissingPublication(null);
    setError("");
    const wasUncertain = state.publicationUncertain;
    let sent = false;
    let reserved = false;
    let lease = recovery.lease;
    try {
      const packet =
        original ||
        (await prepareAdmittedProgramEffect(
          "/api/source-load",
          sourceProgramBody(
            app,
            "facts.transfer.import.request",
            {
              idempotencyKey: intentKeys.publish,
              batchId: state.batchId,
              previewToken: state.previewToken,
            },
            true,
          ),
          intentKeys.publish,
        ));
      if (!isCurrent() || (!wasUncertain && live.current.context !== context))
        return;
      let response: { result: unknown };
      if (checkOriginal) {
        if (!lease)
          throw new Error("Original publication recovery is unavailable.");
        response = await request(
          "/api/source-load",
          sourceProgramBody(app, "facts.transfer.import.read", {
            operationId: packet.body.idempotencyKey,
          }),
        );
      } else {
        const pending = {
          ...state,
          publicationUncertain: true,
          publicationPacket: packet,
        };
        lease = recovery.retain({ ...draftValue, state: pending }, lease);
        reserved = true;
        setState(pending);
        sent = true;
        response = await replayAdmittedEffect(packet);
      }
      if (!isCurrent()) return;
      const execution = exactImportExecution(response.result, {
        batchId: state.batchId,
        contentDigest: state.contentDigest,
        mode,
        setCount: state.setCount,
        clearCount: state.clearCount,
        committedRevision: state.committedRevision,
        terminalStatus: ["Completed", "Failed", "Cancelled"].includes(
          state.status,
        )
          ? state.status
          : undefined,
      });
      const completion =
        execution.status === "Completed" ? execution.result : null;
      const next = {
        ...state,
        publicationUncertain: false,
        publicationPacket: null,
        previewToken: "",
        requestId: execution.requestId,
        status: execution.status,
        executionErrorCode: execution.errorCode,
        committedRevision: completion
          ? Number(completion.committedRevision)
          : null,
        receiptId: completion ? state.batchId : "",
      };
      const nextDraft = { ...draftValue, state: next };
      if (["Completed", "Failed", "Cancelled"].includes(execution.status))
        recovery.release(lease, nextDraft);
      else lease = recovery.retain(nextDraft, lease);
      if (origin && document.activeElement === origin)
        publicationOrigin.current = origin;
      setState(next);
    } catch (reason) {
      if (!isCurrent()) return;
      if (
        checkOriginal &&
        reason instanceof ApiError &&
        reason.code === "IMPORT_EXECUTION_UNAVAILABLE"
      ) {
        setMissingPublication(original!.body.idempotencyKey);
        setError(
          "The recorded publication is unavailable. The outcome remains unconfirmed.",
        );
        return;
      }
      if (!reserved) {
        setError(
          reason instanceof Error
            ? reason.message
            : checkOriginal
              ? "Unable to check the original publication."
              : "Unable to reserve publication recovery.",
        );
        return; // Failed CAS/capacity admission leaves the prior record untouched.
      }
      // A previously unknown attempt stays unknown even if current authority
      // is now denied. Retain its exact preview and request identity.
      if (
        !wasUncertain &&
        (!sent ||
          (reason instanceof ApiError &&
            [400, 401, 403, 409, 412, 422].includes(reason.status)))
      ) {
        const next = {
          ...state,
          publicationUncertain: false,
          publicationPacket: null,
          previewToken: "",
          review: null,
        };
        if (lease) {
          const nextDraft = {
            ...draftValue,
            state: next,
          };
          try {
            if (state.staging) lease = recovery.retain(nextDraft, lease);
            else recovery.release(lease, nextDraft, true);
          } catch (changed) {
            setError(
              changed instanceof Error ? changed.message : String(changed),
            );
            return; // A later replay or status read owns the current recovery record.
          }
        }
        setState(next);
      }
      setError(
        reason instanceof Error ? reason.message : "Unable to publish CSV",
      );
    } finally {
      if (isCurrent()) setActivity(null);
    }
  }

  async function readStatus(
    background = false,
    signal?: AbortSignal,
  ): Promise<"pending" | "done" | "failed"> {
    if (background && activeActivity.current !== null) return "pending";
    if (!app || !state.requestId || !canRead || busy) return "failed";
    const generation = live.current.generation;
    const isCurrent = background
      ? () =>
          live.current.mounted &&
          live.current.context === context &&
          live.current.generation === generation
      : ticket();
    let lease = recovery.lease;
    if (!background) setActivity("status");
    if (!background) setError("");
    try {
      const response = await request<{ result: unknown }>(
        "/api/source-load",
        sourceProgramBody(app, "facts.transfer.import.read", {
          requestId: state.requestId,
        }),
        signal,
      );
      if (signal?.aborted) return "failed";
      if (!isCurrent()) return background ? "pending" : "failed";
      const execution = exactImportExecution(response.result, {
        requestId: state.requestId,
        batchId: state.batchId,
        contentDigest: state.contentDigest,
        mode,
        setCount: state.setCount,
        clearCount: state.clearCount,
        committedRevision: state.committedRevision,
        terminalStatus: ["Completed", "Failed", "Cancelled"].includes(
          state.status,
        )
          ? state.status
          : undefined,
      });
      const completion =
        execution.status === "Completed" ? execution.result : null;
      const next = {
        ...state,
        status: execution.status,
        executionErrorCode: execution.errorCode,
        committedRevision: completion
          ? Number(completion.committedRevision)
          : null,
        receiptId: completion ? state.batchId : "",
      };
      if (lease) {
        const nextDraft = { ...draftValue, state: next };
        if (["Completed", "Failed", "Cancelled"].includes(execution.status))
          recovery.release(lease, nextDraft);
        else lease = recovery.retain(nextDraft, lease);
      }
      setState(next);
      return ["Completed", "Failed", "Cancelled"].includes(execution.status)
        ? "done"
        : "pending";
    } catch (reason) {
      if (signal?.aborted) return "failed";
      if (!isCurrent()) return background ? "pending" : "failed";
      setError(
        reason instanceof Error ? reason.message : "Unable to read import",
      );
      return "failed";
    } finally {
      if (!background && isCurrent()) setActivity(null);
    }
  }

  const statusObserver = useTransferStatusObserver({
    contextKey: JSON.stringify([context, state.requestId]),
    enabled: Boolean(
      canRead &&
        state.requestId &&
        !terminalPublication &&
        !state.publicationUncertain,
    ),
    paused: busy,
    read: async (signal) => (await readStatus(true, signal)) === "pending",
  });

  const progress = [
    {
      label: "Source and destination",
      shortLabel: "Input",
      complete: Boolean(state.batchId) && !state.sourceEdit,
    },
    {
      label: "Review changes",
      shortLabel: "Review",
      complete: Boolean(state.requestId),
    },
    {
      label: "Import result",
      shortLabel: "Result",
      complete:
        state.status === "Completed" &&
        state.committedRevision !== null &&
        Boolean(state.receiptId),
    },
  ];
  const currentStep = progress.findIndex((step) => !step.complete);
  const editingSource = Boolean(
    state.sourceEdit || state.staging?.inputRejection,
  );
  const statusMessage = activity
    ? importActivityMessages[activity]
    : state.sourceEdit
      ? "Editing source"
      : state.publicationUncertain
        ? "Publication outcome unknown"
        : state.status
          ? state.status === "Accepted" && state.executionErrorCode
            ? "Import retry pending"
            : `Import ${state.status.toLowerCase()}`
          : state.staging?.inputRejection
            ? "CSV correction required"
            : state.staging?.packet
              ? "Staging outcome unknown"
              : reviewCurrent && state.review
                ? state.errorCount
                  ? `Preview has ${state.errorCount} validation errors`
                  : "Exact changes ready for review"
                : state.staging?.step === "ready"
                  ? "Staging complete"
                  : state.staging
                    ? "Staging ready to continue"
                    : "Choose your source and destination";

  return (
    <section
      className={`panel data-load-journey${editingSource ? " import-editing" : ""}`}
      aria-labelledby="data-load-heading"
      onPointerDownCapture={() => {
        stagingFocus.current.pointer = true;
      }}
      onPointerUpCapture={() => {
        stagingFocus.current.pointer = false;
      }}
      onPointerCancelCapture={settleStagingFocus}
      onClickCapture={settleStagingFocus}
      onKeyDownCapture={settleStagingFocus}
    >
      <div className="import-journey-heading">
        <div className="section-heading-row">
          <div>
            <h2 id="data-load-heading" tabIndex={-1}>
              Import CSV data
            </h2>
            {!editingSource && (
              <p>Choose the input, compare the changes, then import.</p>
            )}
          </div>
          <span
            className={`task-state ${state.status === "Completed" ? "active" : "neutral"}`}
            role="status"
          >
            {statusMessage}
          </span>
        </div>
        <ol className="journey-steps" aria-label="CSV load progress">
          {progress.map(({ label, shortLabel, complete }, index) => (
            <li
              className={
                complete ? "complete" : index === currentStep ? "current" : ""
              }
              key={label}
              aria-current={index === currentStep ? "step" : undefined}
              aria-label={`${label}: ${complete ? "complete" : index === currentStep ? "current" : "pending"}`}
            >
              <span aria-hidden="true">{complete ? "✓" : index + 1}</span>
              {shortLabel}
            </li>
          ))}
        </ol>
      </div>
      {!canStage && catalog && (
        <div className="inline-error" role="status">
          Import preparation is not available in the current application
          context.
        </div>
      )}
      <div className="import-inspection">
        <details
          className={`transfer-setup${prepared && state.staging ? " import-context-disclosure" : ""}`}
          open={
            !state.sourceEdit &&
            (!reviewCurrent || !state.review) &&
            !state.staging?.inputRejection
          }
        >
          <summary>
            {prepared && state.staging ? (
              <span
                className="import-context"
                role="group"
                aria-label="Current import"
              >
                <span className="import-context-source">
                  <span className="import-context-label">Source</span>
                  <span className="import-context-value">
                    {prepared.name || "Pasted CSV"}
                  </span>
                </span>
                <span className="import-context-target">
                  <span className="import-context-label">Destination</span>
                  <span className="import-context-value">
                    {app?.name || app?.applicationId}
                    <span>
                      {scopeAll
                        ? "Whole application"
                        : Object.entries(scope || {})
                            .map(([axis, member]) => `${axis}: ${member}`)
                            .join("; ") || "Choose a data selection"}
                    </span>
                  </span>
                </span>
                <span className="import-context-handling">
                  <span className="import-context-label">Handling</span>
                  <span className="import-context-value">
                    {mode === "replace"
                      ? "Replace selected data"
                      : "Merge supplied cells"}
                    <span>
                      {mode === "replace"
                        ? "Omitted values may be cleared"
                        : "Other cells stay unchanged"}
                    </span>
                  </span>
                </span>
              </span>
            ) : state.batchId ? (
              "Inspect source and destination"
            ) : (
              "Source and destination"
            )}
          </summary>
          <div
            className="data-load-layout"
            role="group"
            aria-busy={busy}
            aria-label="Import input and target"
          >
            <div className="data-load-form">
              <div className="data-section-heading">
                <span>01</span>
                <div>
                  <h3 ref={preparationHeading} tabIndex={-1}>
                    Prepare your source
                  </h3>
                  <p>Upload a CSV or a complete Open EPM export bundle.</p>
                </div>
              </div>
              <label>
                Choose CSV or Open EPM export bundle
                <input
                  type="file"
                  disabled={inputLocked}
                  aria-invalid={fileError ? true : undefined}
                  aria-describedby={fileError ? fileErrorId : undefined}
                  accept=".csv,.json,text/csv,application/json"
                  onChange={(event) =>
                    void prepareFile(event.currentTarget.files?.[0])
                  }
                />
              </label>
              {fileError && (
                <div id={fileErrorId} className="inline-error" role="alert">
                  {fileError}
                </div>
              )}
              {sourcePreparing === "file" && (
                <p role="status">Preparing input…</p>
              )}
              <div className="data-load-separator" aria-hidden="true">
                or paste
              </div>
              <label>
                UTF-8 CSV text
                <textarea
                  ref={sourceInput}
                  rows={5}
                  spellCheck={false}
                  disabled={inputLocked}
                  value={csv}
                  placeholder="axis.Account,axis.Department,…,literalType,value,sourceRef"
                  onChange={(event) => {
                    setCsv(event.target.value);
                    resetAfterDraftChange();
                  }}
                />
              </label>
              <button {...transferAction(inputLocked || !csv, prepare)}>
                Prepare pasted CSV
              </button>
              {sourcePreparing === "paste" && (
                <p role="status">Preparing input…</p>
              )}
              {emptyReplacement ? (
                <p role="status">
                  Prepared an empty source. The replacement can clear the
                  selected cell.
                </p>
              ) : (
                prepared && (
                  <p role="status">
                    Prepared {prepared.bytes} bytes for validation.
                  </p>
                )
              )}
              {sourceGrain && (
                <div aria-label="Prepared input mapping">
                  <p>
                    Dimension columns (exact IDs):{" "}
                    {sourceGrain.dimensions.join(", ") || "none"}.
                  </p>
                  {sourceGrain.types.length > 0 && (
                    <p>
                      Value types:{" "}
                      {sourceGrain.types
                        .slice(0, 10)
                        .map(([kind, count]) => `${kind}: ${count} rows`)
                        .join("; ")}
                      {sourceGrain.types.length > 10
                        ? "; additional types require correction during validation"
                        : ""}
                      .
                    </p>
                  )}
                </div>
              )}
              <details>
                <summary>Required columns</summary>
                <p>
                  One <code>axis.&lt;dimensionId&gt;</code> column per active
                  dimension, followed by <code>literalType</code>,{" "}
                  <code>value</code> and <code>sourceRef</code>.
                </p>
                <p>
                  The example demonstrates an amount, an explicit numeric zero
                  and an explicit empty text value. Its columns use this
                  application's active fact dimensions. Replace every example
                  member ID with the exact IDs shown in Metadata before staging.
                </p>
                {currentExample?.csv ? (
                  <a
                    href={`data:text/csv;charset=utf-8,${encodeURIComponent(currentExample.csv)}`}
                    download="openepm-import-example.csv"
                  >
                    Download example CSV
                  </a>
                ) : (
                  <p role="status">
                    {!app
                      ? "Choose an application to prepare an example CSV."
                      : !canReadDimensions
                        ? "Current metadata read access is required for an example CSV."
                        : currentExample?.error ||
                          "Reading the current dimensions for the example CSV…"}
                  </p>
                )}
              </details>
            </div>
            <div className="data-load-form">
              <div className="data-section-heading">
                <span>02</span>
                <div>
                  <h3>Choose the target</h3>
                  <p>Define which cells this import is allowed to change.</p>
                </div>
              </div>
              <label>
                Target handling
                <select
                  value={mode}
                  disabled={inputLocked}
                  onChange={(event) => {
                    setMode(event.target.value);
                    invalidateTarget();
                  }}
                >
                  <option value="merge">Merge supplied cells</option>
                  <option value="replace">Replace exact selected scope</option>
                </select>
              </label>
              <TransferScope
                wholeApplication={scopeAll}
                wholeLabel="Whole application scope"
                disabled={inputLocked}
                onChange={(wholeApplication) => {
                  setScopeAll(wholeApplication);
                  invalidateTarget();
                }}
              >
                <ExactScopeSelector
                  app={app}
                  catalog={catalog}
                  value={scope || {}}
                  dimensions={scopeDimensions}
                  metadataRevision={scopeMetadataRevision}
                  disabled={inputLocked || scopeAll}
                  onChange={(next) => {
                    setScopeText(serializedExactScope(next));
                    invalidateTarget();
                  }}
                />
              </TransferScope>
              <p className="data-field-help">
                {mode === "replace"
                  ? "Replace can clear values inside this scope that are absent from the source. Review the clear count before publishing."
                  : "Merge updates the supplied cells. Other cells in the selected scope remain unchanged."}
              </p>
              {mode === "replace" && !scopeAll && (
                <>
                  <button
                    {...transferAction(
                      inputLocked || !exactReplacementReady,
                      prepareEmptyReplacement,
                    )}
                  >
                    Prepare empty replacement
                  </button>
                  <p className="data-field-help">
                    Choose one member for every fact dimension to review
                    clearing that cell.
                  </p>
                </>
              )}

              <button
                className="import-stage-button primary"
                {...transferAction(inputLocked || !stageReady, () => stage())}
              >
                {emptyReplacement
                  ? "Validate empty replacement"
                  : "Validate input"}
              </button>
            </div>
          </div>
        </details>
        {state.sourceEdit && prepared && (
          <section
            className="import-recovery import-correction-workspace"
            aria-label="Edit prepared source"
          >
            <h3>Edit source</h3>
            <p id={rejectionDescriptionId}>
              Edit the source rows, then prepare and validate the changed input.
            </p>
            <fieldset
              disabled={busy || state.staging?.context !== context || !canStage}
            >
              <legend className="sr-only">Source rows</legend>
              <ImportCorrectionEditor
                key={`source:${context}`}
                purpose="source"
                source={prepared.text}
                correction={state.sourceEdit}
                descriptionId={rejectionDescriptionId}
                onChange={editPreparedSource}
              />
              <button
                className="primary"
                disabled={
                  state.sourceEdit.replacement === undefined &&
                  !Object.keys(state.sourceEdit.edits).length
                }
                onClick={() => void prepareEditedSource()}
              >
                Prepare edited source
              </button>
            </fieldset>
            {state.staging?.context !== context && (
              <p>
                The application context changed. Keep the original source to
                leave this edit.
              </p>
            )}
            <button disabled={busy} onClick={keepOriginalSource}>
              Keep original source
            </button>
          </section>
        )}
        {retainedStaging && state.staging && !state.sourceEdit && (
          <ImportRecovery
            correcting={Boolean(state.staging.inputRejection)}
            open={
              state.staging.step !== "ready" ||
              Boolean(
                state.staging.packet ||
                  state.staging.inputRejection ||
                  focusedStagingControl,
              )
            }
            summary={
              state.staging.step === "ready"
                ? "Prepared input and recovery"
                : "Resume this import"
            }
          >
            <section aria-label="Original CSV staging recovery">
              <h3>
                {state.staging.inputRejection
                  ? "Correct source data"
                  : state.staging.step === "ready"
                    ? "Prepared input"
                    : "Continue from the last confirmed step"}
              </h3>
              <p
                role={state.staging.inputRejection ? "alert" : undefined}
                id={
                  state.staging.inputRejection
                    ? rejectionDescriptionId
                    : undefined
                }
              >
                {state.staging.inputRejection
                  ? csvCorrectionMessage(state.staging.inputRejection.code)
                  : state.staging.packet && !busy
                    ? "The current staging step has no confirmed result. Check its status before continuing."
                    : state.staging.step === "ready"
                      ? "The staged input is ready to review."
                      : busy
                        ? "Preparing the input…"
                        : "Continue preparing this import from the last completed step."}
              </p>
              {state.staging.inputRejection && (
                <fieldset
                  disabled={
                    busy || state.staging.context !== context || !canStage
                  }
                >
                  <legend className="sr-only">Correct rejected input</legend>
                  {state.staging.nextChunk > 0 && (
                    <p className="import-prefix-context">
                      {state.staging.batch?.rowCount || 0} earlier rows are
                      retained. Edit only the remaining rows; keep the header
                      and coordinate columns.
                    </p>
                  )}
                  {prepared && (
                    <ImportCorrectionEditor
                      key={`${rejectionRequest}:${context}`}
                      source={prepared.text}
                      correction={state.staging.inputRejection.correction}
                      descriptionId={rejectionDescriptionId}
                      onChange={editRejectedRemainder}
                    />
                  )}
                </fieldset>
              )}
              <div className="import-recovery-actions">
                {(state.staging.inputRejection ||
                  focusedStagingControl === "correct") && (
                  <button
                    className="primary"
                    {...stagingAction(
                      "correct",
                      busy ||
                        !state.staging.inputRejection ||
                        state.staging.context !== context ||
                        !canStage,
                      reviewRejectedRemainder,
                    )}
                  >
                    Review corrected remainder
                  </button>
                )}
                {state.staging.context !== context &&
                  state.staging.step !== "ready" && (
                    <p>
                      The application context changed. No later staging step
                      will start automatically.
                      {state.staging.packet
                        ? " Check the original request before leaving this input unpublished."
                        : " Leave this input unpublished, or restore its original context to continue."}
                    </p>
                  )}
                {(state.staging.packet ||
                  focusedStagingControl === "reconcile") && (
                  <button
                    {...stagingAction(
                      "reconcile",
                      busy || !state.staging.packet || !canCheckStage,
                      () => stage("inspect"),
                    )}
                  >
                    Check original staging status
                  </button>
                )}
                {((state.staging.step !== "ready" &&
                  !state.staging.inputRejection) ||
                  focusedStagingControl === "continue") && (
                  <button
                    ref={stagingContinuation}
                    {...stagingAction(
                      "continue",
                      busy ||
                        !canStage ||
                        (stagingMayHaveRun && !canRetryStage) ||
                        state.staging.context !== context ||
                        state.staging.step === "ready" ||
                        Boolean(state.staging.inputRejection),
                      () => stage(),
                    )}
                  >
                    {canRetryStage
                      ? "Retry original staging step"
                      : "Continue original staging"}
                  </button>
                )}
                {!state.staging.packet && (
                  <>
                    <button disabled={busy} onClick={leaveStagingUnpublished}>
                      Leave staged input unpublished
                    </button>
                  </>
                )}
              </div>
              {state.staging.batch && (
                <details className="import-technical-details">
                  <summary>Technical details</summary>
                  <dl>
                    <div>
                      <dt>Original batch</dt>
                      <dd>{state.staging.batch.batchId}</dd>
                    </div>
                    {state.staging.inputRejection && (
                      <div>
                        <dt>Diagnostic code</dt>
                        <dd>{state.staging.inputRejection.code}</dd>
                      </div>
                    )}
                  </dl>
                </details>
              )}
            </section>
          </ImportRecovery>
        )}
      </div>
      {state.batchId && !state.sourceEdit && (
        <div className="data-load-review">
          <div className="data-section-heading import-review-heading">
            <span>03</span>
            <div>
              <h3 ref={reviewHeading} tabIndex={-1}>
                {state.requestId
                  ? "Import result"
                  : showReview && state.errorCount > 0
                    ? "Resolve validation problems"
                    : "Review changes"}
              </h3>
              <p>
                {state.requestId
                  ? "Check the outcome of this import."
                  : showReview && state.errorCount > 0
                    ? "Correct the source and validate it again before importing."
                    : "Compare the existing and incoming values before importing."}
              </p>
            </div>
            {preparedSourceEditable && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void returnPreparedToEditor()}
              >
                Edit source
              </button>
            )}
          </div>
          <dl className="receipt-facts" hidden={!state.requestId}>
            <dt>Import</dt>
            <dd>{state.requestId ? "Submitted" : "Prepared"}</dd>
            {state.requestId && (
              <>
                {!terminalPublication && (
                  <>
                    <dt>Updates</dt>
                    <dd>
                      {statusObserver.phase === "watching"
                        ? "Checking for completion automatically"
                        : "Automatic checks paused. Check status to continue."}
                    </dd>
                  </>
                )}
                <dt>Status</dt>
                <dd>
                  {state.status || "Accepted"}{" "}
                  <button
                    ref={publicationStatus}
                    {...transferAction(busy || !canRead, async () => {
                      statusObserver.stop();
                      if ((await readStatus()) !== "failed")
                        statusObserver.resume();
                    })}
                  >
                    Check status
                  </button>
                </dd>
                {state.committedRevision !== null && (
                  <>
                    <dt>Publication outcome</dt>
                    <dd>
                      <button onClick={() => setInspectReceipt(true)}>
                        View publication outcome
                      </button>
                    </dd>
                  </>
                )}
              </>
            )}
          </dl>
          {state.requestId && (
            <ImportExecutionOutcome
              status={state.status}
              errorCode={state.executionErrorCode ?? null}
              canPrepare={
                !busy && canStage && Boolean(prepared) && !recovery.lease
              }
              prepare={prepareAnotherImport}
            />
          )}
          <div className="kpi-strip compact" aria-label="Import counts">
            <article>
              <span>Rows</span>
              <strong>{state.rowCount}</strong>
            </article>
            <article>
              <span>Sets</span>
              <strong>{showCounts ? state.setCount : "—"}</strong>
            </article>
            <article>
              <span>Clears</span>
              <strong>{showCounts ? state.clearCount : "—"}</strong>
            </article>
            <article>
              <span>Errors</span>
              <strong>{showReview ? state.errorCount : "—"}</strong>
            </article>
            <article>
              <span>Warnings</span>
              <strong>{showReview ? state.warningCount : "—"}</strong>
            </article>
          </div>
          {showReview &&
            canReadDiagnostics &&
            state.artifactId &&
            diagnosticsBody && (
              <ImportDiagnostics
                key={JSON.stringify([context, state.artifactId])}
                requestBody={diagnosticsBody}
                artifactId={state.artifactId}
                automatic={state.errorCount > 0 || state.warningCount > 0}
              />
            )}
          <ImportChangeReview
            review={reviewCurrent ? state.review : null}
            showTarget={false}
          />
          {state.publicationUncertain && !busy && (
            <p>
              The publication outcome is unconfirmed. Check the original
              publication before retrying.
            </p>
          )}
          {!state.requestId && (
            <div
              className="reviewed-inline-action data-review-actions"
              role="group"
              aria-label="Import review and publication"
            >
              <label className="review-check">
                <input
                  type="checkbox"
                  checked={allowWarnings}
                  disabled={busy || state.publicationUncertain}
                  onChange={(event) => {
                    setAllowWarnings(event.target.checked);

                    setState((current) => ({
                      ...current,
                      previewToken: "",
                      review: null,
                    }));
                  }}
                />
                Allow import warnings
              </label>
              <button
                {...transferAction(
                  busy || !canPreview || unresolvedPublication,
                  () => preview(),
                )}
              >
                Preview exact changes
              </button>

              <button
                {...transferAction(
                  busy ||
                    (state.publicationUncertain ? !canRead : !publishReady),
                  (origin) => publish(state.publicationUncertain, origin),
                )}
              >
                {state.publicationUncertain && activity !== "publish"
                  ? "Check original publication status"
                  : "Import changes"}
              </button>
              {state.publicationUncertain && publishReady && (
                <button
                  {...transferAction(busy, (origin) => publish(false, origin))}
                >
                  Retry original publication
                </button>
              )}
            </div>
          )}
        </div>
      )}
      {inspectReceipt && app && state.receiptId && (
        <ReceiptInspector
          scope={{
            workspaceId: app.workspaceId,
            applicationId: app.applicationId,
          }}
          catalog={catalog}
          operationId={state.receiptId}
          close={() => setInspectReceipt(false)}
        />
      )}
      {error && (
        <div className="inline-error" role="alert">
          {error}
        </div>
      )}
    </section>
  );
}
