import { useEffect, useRef, useState } from "react";
import { ApiError, readProgram, request, requestAdmittedEffect } from "./api";
import { collectAllContinuations } from "./continuation";
import { useStableMutationIntentKey } from "./mutation-intent";
import { usePreservedDraft } from "./unsaved-work";
import { PythonProgramTest } from "./PythonProgramTest";
import { PythonEnvironmentSetup } from "./PythonEnvironmentSetup";
import { PythonSourceValidation } from "./PythonSourceValidation";
import type { SealedPythonTest } from "./PythonProgramTest";
import { PythonRuleEditor } from "./PythonRuleEditor";
import type {
  PythonCompletionDescriptor,
  PythonDiagnostics,
} from "./PythonRuleEditor";
import { EditorActions, revealEditorFocus } from "./EditorActions";
import {
  authoringCompletions,
  authoringContextKey,
  pythonDiagnostics,
  pythonBuildStatusLabel,
} from "./python-authoring";
import type { PythonBuildStatus } from "./python-authoring";
import {
  pythonEnvironmentSelection,
  pythonProgramActionBody,
  pythonProgramSaveBody,
  newDefinitionOutput,
  pythonSaveEnvironment,
  pythonSourceSaveError,
  STALE_PYTHON_SOURCE_DRAFT,
  PYTHON_ENVIRONMENT_SETUP_REQUIRED,
} from "./python-source-contract";
import { usePythonBuildObserver } from "./usePythonBuildObserver";
import { usePythonEnvironmentGuidance } from "./usePythonEnvironmentGuidance";
import type { PythonBuildObservation } from "./usePythonBuildObserver";
import type { ApplicationCatalog, ApplicationSummary } from "./types";
import {
  isRuleSourceSummary,
  type RuleSourceReference,
} from "./rule-source-directory";
import {
  DEFINITION_VALIDATION_EXPLANATION,
  definitionAvailabilityLabel,
  isDefinitionLifecycle,
  type DefinitionLifecycle,
  type DefinitionSourceBinding,
} from "./definition-lifecycle";

export type PythonSourceBinding = DefinitionSourceBinding;
export type PythonDefinitionKind =
  | "ApplicationRule"
  | "MemberList"
  | "CalculatedMember";
type Source = Partial<DefinitionLifecycle> & {
  defined: boolean;
  programId: string;
  stateToken: string;
  sourceToken: string;
  status: "Inactive" | "Active" | "Unavailable";
  sourceDigest: string;
  sourceText: string;
  entryPoint: string;
  environmentId: string;
  environmentStateToken: string;
  environmentAuthoring?: unknown;
  parameterSchema: Record<string, unknown>;
  declaredOutput?: Record<string, unknown> | null;
  validation?: PythonBuildStatus | null;
  latestImpactTest?: PythonBuildStatus | null;
};
type SourceReference = Pick<Source, "sourceToken" | "sourceDigest">;

function assertExactSource(source: Source, expected: SourceReference) {
  if (source.sourceToken !== expected.sourceToken)
    throw new Error(
      "The saved source no longer matches this definition. Refresh the definition before continuing.",
    );
  if (source.sourceDigest !== expected.sourceDigest)
    throw new Error(
      "The definition source digest does not match its immutable binding.",
    );
}

type Environment = {
  environment_id: string;
  state_token: string;
  status: string;
};
type EnvironmentPage = {
  result: {
    environments: Environment[];
    nextAfterEnvironmentId: string | null;
  };
};

/** Definition views reopen the one current Python source registry. The fixed
 * compiled definition remains an inspection/execution artifact, never a second
 * editable copy of the authored rule. */
export function PythonDefinitionEditor({
  app,
  catalog,
  kind,
  binding,
  sourceReference,
  definitionId,
  template = "",
  onRefreshCatalog,
  onChanged,
  onSourceSaved,
  onSourceCurrentness,
  sourceHeading: SourceHeading = "h4",
}: {
  app: ApplicationSummary;
  catalog: ApplicationCatalog;
  kind: PythonDefinitionKind;
  binding?: PythonSourceBinding | null;
  sourceReference?: RuleSourceReference | null;
  definitionId?: string;
  template?: string;
  onRefreshCatalog?: () => Promise<ApplicationCatalog>;
  onChanged?: (definition?: PythonBuildStatus["definition"]) => void;
  onSourceSaved?: (
    source: RuleSourceReference & { definitionId: string },
  ) => void;
  onSourceCurrentness?: (state: "checking" | "current" | "unavailable") => void;
  sourceHeading?: "h3" | "h4";
}) {
  const [sealedTest, setSealedTest] = useState<SealedPythonTest | null>(null);
  const [parameters, setParameters] = useState("{}");
  const [source, setSource] = useState<Source | null>(null);
  const [sourceContextKey, setSourceContextKey] = useState("");
  const [programId, setProgramId] = useState("");
  const [value, setValue] = useState(template);
  const [editing, setEditing] = useState(!binding && !sourceReference);
  const sourceHeading = useRef<HTMLHeadingElement>(null);
  const focusSourceAfterEdit = useRef(false);
  const [dirty, setDirty] = useState(false);
  const [draftStateToken, setDraftStateToken] = useState<string | null>(null);
  const [environment, setEnvironment] = useState("");
  const [environments, setEnvironments] = useState<Environment[]>([]);
  const [environmentRead, setEnvironmentRead] = useState<{
    contextKey: string;
    status: "loading" | "ready" | "failed";
  } | null>(null);
  const [environmentReload, setEnvironmentReload] = useState(0);
  const [entry, setEntry] = useState("build");
  const [schema, setSchema] = useState('{"type":"object"}');
  const [validation, setValidation] = useState<PythonBuildObservation | null>(
    null,
  );
  const [diagnostics, setDiagnostics] = useState<{
    contextKey: string;
    value: PythonDiagnostics;
  } | null>(null);
  const [metadata, setMetadata] = useState<{
    contextKey: string;
    values: PythonCompletionDescriptor[];
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [reload, setReload] = useState(0);
  const [definitionRefresh, setDefinitionRefresh] = useState(0);
  const generation = useRef(0);
  const mutationKey = useStableMutationIntentKey("python-definition");
  const contextKey = authoringContextKey(app, catalog);
  const environmentStatus =
    environmentRead?.contextKey === contextKey
      ? environmentRead.status
      : "loading";
  const groupDesign =
    catalog.applicationAccess.authorizationModel === "group_assignments";
  const observer = usePythonBuildObserver(
    app,
    contextKey,
    validation,
    "Validation",
    setValidation,
    groupDesign
      ? catalog.functions["python.program.read"] && programId
        ? programId
        : null
      : undefined,
  );
  const canChooseEnvironment = Boolean(
    catalog.functions["python.environment.list"],
  );
  const canWrite = Boolean(
    (!groupDesign ||
      (kind === "ApplicationRule" && source?.status !== "Active")) &&
      catalog.functions["python.program.save"] &&
      (source || canChooseEnvironment || draftStateToken),
  );
  const approvedEnvironment = pythonSaveEnvironment(
    environment,
    canChooseEnvironment ? environments : null,
    source,
  );
  const authoringGuidanceActive = editing && canWrite;
  const metadataGuidanceEnabled =
    authoringGuidanceActive &&
    Boolean(catalog.functions["metadata.authoring.context"]);
  const guidanceBinding =
    authoringGuidanceActive &&
    (environmentStatus === "ready" || !canChooseEnvironment)
      ? approvedEnvironment
      : undefined;
  const environmentCompletions = usePythonEnvironmentGuidance(
    app,
    contextKey,
    guidanceBinding,
    Boolean(catalog.functions["python.environment.authoring.read"]),
    sourceContextKey === contextKey &&
      source &&
      source.environmentId === guidanceBinding?.environmentId &&
      source.environmentStateToken === guidanceBinding.environmentStateToken
      ? source.environmentAuthoring
      : undefined,
  );
  const draftMatchesSource = draftStateToken
    ? sourceContextKey === contextKey && draftStateToken === source?.stateToken
    : !binding && !source;
  const exactValidation =
    source &&
    source.validation?.ownedByCaller !== false &&
    validation &&
    observer.current &&
    validation.build.buildId === source.validation?.buildId
      ? validation.build
      : null;
  const definition = exactValidation?.definition;
  const validationReady =
    !groupDesign &&
    exactValidation?.status === "sealed" &&
    definition?.kind === kind &&
    (!definitionId || definition.definitionId === definitionId);
  const testReady =
    sealedTest?.contextKey === contextKey &&
    sealedTest.programId === source?.programId &&
    sealedTest.sourceToken === source?.sourceToken &&
    sealedTest.definition?.kind === kind &&
    (!definitionId || sealedTest.definition.definitionId === definitionId);
  const activationBuildId = testReady
    ? sealedTest.buildId
    : validationReady
      ? validation?.build.buildId
      : undefined;
  const activationDefinition = testReady
    ? sealedTest.definition
    : validationReady
      ? definition
      : undefined;
  const validated = Boolean(activationBuildId);
  const draftTarget = JSON.stringify([
    catalog.applicationAccess.issuer,
    catalog.applicationAccess.subjectId,
    app.workspaceId,
    app.applicationId,
    kind,
    definitionId ?? null,
    binding?.programId ?? null,
    binding?.programSourceToken ?? null,
    binding?.sourceDigest ?? null,
    sourceReference?.programId ?? null,
    sourceReference?.sourceToken ?? null,
    sourceReference?.sourceDigest ?? null,
  ]);
  const restoredTarget = useRef<string | null>(null);
  const openedTarget = useRef<string | null>(null);
  const acceptedSource = useRef<
    (SourceReference & { target: string; programId: string }) | null
  >(null);
  const savedNotification = useRef<
    (RuleSourceReference & { definitionId: string; target: string }) | null
  >(null);
  usePreservedDraft(
    app.workspaceId,
    app.applicationId,
    `python-definition-${draftTarget}`,
    `Unsaved ${kind} Python source`,
    dirty,
    { programId, value, environment, entry, schema, draftStateToken },
    (draft) => {
      restoredTarget.current = draftTarget;
      setProgramId(draft.programId);
      setValue(draft.value);
      setEnvironment(draft.environment);
      setEntry(draft.entry);
      setSchema(draft.schema);
      setDraftStateToken(draft.draftStateToken ?? null);
      setEditing(true);
      setDirty(true);
      setValidation(null);
      setDiagnostics(null);
      setSealedTest(null);
    },
  );
  // The parent's saved-source view may remount this editor. Notify only after
  // the clean render has retired this editor's exact preserved draft; an
  // immediate callback would leave a ghost "unsaved source" on navigation.
  useEffect(() => {
    const saved = savedNotification.current;
    if (!saved) return;
    if (saved.target !== draftTarget) {
      savedNotification.current = null;
      return;
    }
    if (dirty || source?.sourceToken !== saved.sourceToken) return;
    savedNotification.current = null;
    onSourceSaved?.(saved);
  }, [dirty, source?.sourceToken, draftTarget, onSourceSaved]);

  function load(next: Source, key: string) {
    restoredTarget.current = null;
    setSource(next);
    setSourceContextKey(key);
    setProgramId(next.programId);
    setValue(next.sourceText);
    setEntry(next.entryPoint);
    setSchema(JSON.stringify(next.parameterSchema, null, 2));
    setEnvironment(
      JSON.stringify([next.environmentId, next.environmentStateToken]),
    );
    setEditing(false);
    setDirty(false);
    setDraftStateToken(null);
    setDiagnostics(null);
    setSealedTest(null);
    setValidation(
      next.validation?.purpose === "Validation" &&
        next.validation.ownedByCaller !== false
        ? { build: next.validation, contextKey: key }
        : null,
    );
  }
  async function readSource(program: string, signal?: AbortSignal) {
    const response = await request<{ result: Source }>(
      "/api/python-program",
      {
        workspaceId: app.workspaceId,
        applicationId: app.applicationId,
        program: {
          languageVersion: 2,
          function: "python.program.read",
          arguments: {
            programId: program,
          },
        },
      },
      signal,
    );
    if (
      !response.result.defined ||
      response.result.programId !== program ||
      !/^[a-f0-9]{64}$/.test(response.result.stateToken) ||
      !/^[a-f0-9]{64}$/.test(response.result.sourceToken) ||
      typeof response.result.sourceText !== "string" ||
      !/^[a-f0-9]{64}$/.test(response.result.sourceDigest) ||
      !(groupDesign
        ? kind === "ApplicationRule" &&
          isRuleSourceSummary(response.result) &&
          (!definitionId ||
            response.result.declaredOutput.definitionId === definitionId)
        : isDefinitionLifecycle(response.result))
    )
      throw new Error("The bound Python source is unavailable.");
    return response.result;
  }
  useEffect(() => {
    const controller = new AbortController();
    const revision = ++generation.current;
    // A changed authority invalidates every in-flight response and cached
    // source. Keep this identity's draft while current access is rechecked.
    const preserveDraft =
      restoredTarget.current === draftTarget ||
      (openedTarget.current === draftTarget && dirty);
    openedTarget.current = draftTarget;
    if (acceptedSource.current?.target !== draftTarget)
      acceptedSource.current = null;
    // A newly saved source can precede its parent's definition readback. Keep
    // only its identity/pins across this owner's context refresh, then reread
    // it under current authority just as we do an existing bound source.
    const savedSource = acceptedSource.current;
    const sourceProgramId =
      binding?.programId ??
      sourceReference?.programId ??
      savedSource?.programId;
    setBusy(Boolean(sourceProgramId));
    setError("");
    setSource(null);
    setSourceContextKey("");
    setSealedTest(null);
    setValidation(null);
    setDiagnostics(null);
    onSourceCurrentness?.(sourceProgramId ? "checking" : "unavailable");
    if (!preserveDraft) {
      setProgramId("");
      setValue(template);
      setEnvironment("");
      setDraftStateToken(null);
      setEntry("build");
      setSchema('{"type":"object"}');
      setEditing(!sourceProgramId);
      setDirty(false);
    }
    if (sourceProgramId && (binding || sourceReference || savedSource)) {
      const expectedSource = savedSource ??
        sourceReference ?? {
          sourceToken: binding!.programSourceToken,
          sourceDigest: binding!.sourceDigest,
        };
      void readSource(sourceProgramId, controller.signal)
        .then((next) => {
          if (revision !== generation.current || controller.signal.aborted)
            return;
          // The read settled under current authority. An older local draft can
          // be copied if the saved binding changed, but cannot be submitted.
          setSourceContextKey(contextKey);
          assertExactSource(next, expectedSource);
          const retainingDraft =
            preserveDraft || restoredTarget.current === draftTarget;
          if (retainingDraft) {
            setSource(next);
          } else load(next, contextKey);
          onSourceCurrentness?.(
            binding &&
              next.sourceToken === binding.programSourceToken &&
              next.sourceDigest === binding.sourceDigest &&
              (groupDesign ? next.status === "Active" : next.active) ===
                binding.active
              ? "current"
              : "unavailable",
          );
        })
        .catch((reason) => {
          if (!controller.signal.aborted && revision === generation.current) {
            onSourceCurrentness?.("unavailable");
            setError(
              reason instanceof Error
                ? reason.message
                : "Unable to reopen Python source.",
            );
          }
        })
        .finally(() => {
          if (!controller.signal.aborted && revision === generation.current)
            setBusy(false);
        });
    }
    return () => {
      generation.current += 1;
      controller.abort();
    };
  }, [draftTarget, contextKey, reload]);
  useEffect(() => {
    setMetadata(null);
    if (!metadataGuidanceEnabled) return;
    const controller = new AbortController();
    void readProgram<unknown>(
      app,
      "metadata.authoring.context",
      {},
      controller.signal,
    )
      .then((result) => {
        if (!controller.signal.aborted)
          setMetadata({
            contextKey,
            values: authoringCompletions(result, app, catalog),
          });
      })
      .catch(() => {
        if (!controller.signal.aborted) setMetadata(null);
      });
    return () => controller.abort();
  }, [contextKey, metadataGuidanceEnabled]);
  useEffect(() => {
    setEnvironments([]);
    if (!canWrite || !editing || !canChooseEnvironment) return;
    setEnvironmentRead({ contextKey, status: "loading" });
    const controller = new AbortController();
    void collectAllContinuations<EnvironmentPage, Environment>({
      label: "Python environments",
      readPage: (after) =>
        request<EnvironmentPage>(
          "/api/python-environment",
          {
            workspaceId: app.workspaceId,
            applicationId: app.applicationId,
            program: {
              languageVersion: 2,
              function: "python.environment.list",
              arguments: {
                limit: 50,
                ...(after ? { afterEnvironmentId: after } : {}),
              },
            },
          },
          controller.signal,
        ),
      rows: (page) => page.result.environments,
      nextCursor: (page) => page.result.nextAfterEnvironmentId,
      rowIdentity: (item) => `${item.environment_id}:${item.state_token}`,
    })
      .then((result) => {
        if (controller.signal.aborted) return;
        const active = result.rows.filter((item) => item.status === "Active");
        setEnvironments(active);
        setEnvironmentRead({ contextKey, status: "ready" });
        setEnvironment(
          (current) =>
            current ||
            (active[0]
              ? JSON.stringify([
                  active[0].environment_id,
                  active[0].state_token,
                ])
              : ""),
        );
      })
      .catch((reason) => {
        if (!controller.signal.aborted) {
          setEnvironmentRead({ contextKey, status: "failed" });
          setError(
            reason instanceof Error
              ? reason.message
              : "Unable to read environments.",
          );
        }
      });
    return () => controller.abort();
  }, [contextKey, editing, canWrite, canChooseEnvironment, environmentReload]);
  useEffect(() => {
    if (
      !source ||
      editing ||
      groupDesign ||
      !observer.current ||
      validation?.build.status !== "sealed" ||
      definition
    )
      return;
    const controller = new AbortController();
    void readSource(source.programId, controller.signal)
      .then((next) => {
        if (controller.signal.aborted) return;
        assertExactSource(next, source);
        if (
          next.validation?.buildId !== validation.build.buildId ||
          next.validation.purpose !== "Validation" ||
          next.validation.ownedByCaller === false ||
          next.validation.status !== "sealed" ||
          next.validation.current !== true
        )
          throw new Error("The exact saved validation is unavailable.");
        if (!next.validation.definition)
          throw new Error(
            `Return a typed ${kind} definition from this source.`,
          );
        setSource((current) =>
          current?.programId === next.programId &&
          current.sourceToken === next.sourceToken &&
          current.sourceDigest === next.sourceDigest
            ? next
            : current,
        );
        setSourceContextKey(contextKey);
        setValidation({ build: next.validation, contextKey });
      })
      .catch((reason) => {
        if (!controller.signal.aborted)
          setError(
            reason instanceof Error
              ? reason.message
              : "Unable to read the compiled definition.",
          );
      });
    return () => controller.abort();
  }, [
    source?.programId,
    source?.sourceToken,
    validation?.build.buildId,
    validation?.build.status,
    observer.current,
    editing,
    definitionRefresh,
  ]);

  async function edit() {
    if (!source || busy || !canWrite) return;
    const revision = generation.current;
    setBusy(true);
    setError("");
    try {
      const latest = await readSource(source.programId);
      if (revision !== generation.current) return;
      assertExactSource(latest, source);
      if (binding && latest.active !== binding.active)
        onSourceCurrentness?.("unavailable");
      load(latest, contextKey);
      setDraftStateToken(latest.stateToken);
      focusSourceAfterEdit.current = true;
      setEditing(true);
      setDirty(true);
      setValidation(null);
      const currentDiagnostics =
        latest.validation?.purpose === "Validation" &&
        latest.validation.current === true &&
        latest.validation.ownedByCaller !== false
          ? pythonDiagnostics(latest.validation.diagnostics)
          : undefined;
      // Keep the error available for correction without carrying validation
      // authority into the draft. The first source edit clears it.
      setDiagnostics(
        currentDiagnostics?.sourceDigest === latest.sourceDigest
          ? { contextKey, value: currentDiagnostics }
          : null,
      );
      setNotice(
        "Edit the current Python source, then save and validate the replacement.",
      );
    } catch (reason) {
      if (revision === generation.current) {
        setSource(null);
        setSourceContextKey("");
        onSourceCurrentness?.("unavailable");
        setError(
          reason instanceof Error
            ? reason.message
            : "Unable to prepare the current source.",
        );
      }
    } finally {
      if (revision === generation.current) setBusy(false);
    }
  }
  function draft() {
    const selected = approvedEnvironment;
    if (!draftMatchesSource) throw new Error(STALE_PYTHON_SOURCE_DRAFT);
    if (
      !selected ||
      !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(programId) ||
      !/^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(entry)
    )
      throw new Error(
        "Enter a source ID and entry point, and select a Python environment.",
      );
    const bytes = new TextEncoder().encode(value).length;
    if (!bytes || bytes > 1048576 || value.includes("\0"))
      throw new Error("Python source must contain 1 byte to 1 MiB of UTF-8.");
    const parameterSchema = JSON.parse(schema);
    if (
      !parameterSchema ||
      Array.isArray(parameterSchema) ||
      typeof parameterSchema !== "object"
    )
      throw new Error("Parameter schema must be a JSON object.");
    const declaredOutput =
      source?.declaredOutput ??
      (kind === "MemberList"
        ? undefined
        : newDefinitionOutput(kind, definitionId || programId));
    return {
      programId,
      entryPoint: entry,
      sourceText: value,
      parameterSchema,
      ...selected,
      ...(declaredOutput ? { declaredOutput } : {}),
      ...(draftStateToken ? { expectedStateToken: draftStateToken } : {}),
    };
  }
  async function save() {
    if (busy || !editing || !canWrite || !draftMatchesSource) return;
    const revision = generation.current;
    setBusy(true);
    setError("");
    setDiagnostics(null);
    try {
      const sourceDraft = draft();
      const response = await requestAdmittedEffect<{
        result: {
          stateToken: string;
          sourceToken: string;
          status: "Inactive";
          sourceDigest: string;
          validation: PythonBuildStatus;
          metadataRevision?: number;
          policyRevision?: number;
          schemaEpoch?: number;
        };
      }>(
        "/api/python-program",
        pythonProgramSaveBody(
          app,
          catalog,
          sourceDraft,
          mutationKey({ operation: "save", draft: sourceDraft, contextKey }),
        ),
      );
      if (revision !== generation.current) return;
      if (
        !/^[a-f0-9]{64}$/.test(response.result.sourceToken) ||
        !/^[a-f0-9]{64}$/.test(response.result.stateToken) ||
        !/^[a-f0-9]{64}$/.test(response.result.sourceDigest) ||
        response.result.validation?.purpose !== "Validation"
      )
        throw new Error("The saved source has no Validation task.");
      restoredTarget.current = null;
      acceptedSource.current = {
        target: draftTarget,
        programId: sourceDraft.programId,
        sourceToken: response.result.sourceToken,
        sourceDigest: response.result.sourceDigest,
      };
      onSourceCurrentness?.("unavailable");
      setSource({
        defined: true,
        ...sourceDraft,
        stateToken: response.result.stateToken,
        sourceToken: response.result.sourceToken,
        status: response.result.status,
        sourceDigest: response.result.sourceDigest,
        validation: response.result.validation,
      });
      setSourceContextKey(contextKey);
      setValidation({ build: response.result.validation, contextKey });
      setEditing(false);
      setDirty(false);
      setDraftStateToken(null);
      setNotice("Source saved.");
      // Saving a typed source retires its old compiled owner and advances the
      // policy revision. Reopen that committed owner, then refresh the shared
      // catalogue before the next validation, test or activation uses its pins.
      const output = sourceDraft.declaredOutput;
      const savedDefinitionId =
        output?.kind === kind && typeof output.definitionId === "string"
          ? output.definitionId
          : definitionId;
      if (savedDefinitionId) {
        savedNotification.current = {
          programId: sourceDraft.programId,
          sourceToken: response.result.sourceToken,
          sourceDigest: response.result.sourceDigest,
          definitionId: savedDefinitionId,
          target: draftTarget,
        };
        onChanged?.({ kind, definitionId: savedDefinitionId });
      }
      if (
        (response.result.metadataRevision !== undefined &&
          response.result.metadataRevision !== catalog.revisions.metadata) ||
        (response.result.policyRevision !== undefined &&
          response.result.policyRevision !== catalog.revisions.policy) ||
        (response.result.schemaEpoch !== undefined &&
          response.result.schemaEpoch !== catalog.revisions.schemaEpoch)
      )
        await onRefreshCatalog?.();
    } catch (reason) {
      if (revision !== generation.current) return;
      const payload =
        reason instanceof ApiError
          ? pythonDiagnostics(reason.details)
          : undefined;
      if (payload) setDiagnostics({ contextKey, value: payload });
      setError(pythonSourceSaveError(reason));
    } finally {
      if (revision === generation.current) setBusy(false);
    }
  }
  async function activate(action: "activate" | "deactivate") {
    if (!source || busy || editing || (action === "activate" && !validated))
      return;
    const revision = generation.current;
    setBusy(true);
    setError("");
    try {
      await requestAdmittedEffect(
        "/api/python-program",
        pythonProgramActionBody(
          app,
          catalog,
          source,
          action,
          mutationKey({
            operation: action,
            programId: source.programId,
            sourceToken: source.sourceToken,
            contextKey,
            validationBuildId:
              action === "activate" ? activationBuildId : undefined,
          }),
          action === "activate" ? activationBuildId : undefined,
        ),
      );
      if (revision !== generation.current) return;
      onSourceCurrentness?.("unavailable");
      // Notify the owning view of the committed change before a catalog
      // refresh invalidates this request's old authority context.
      const declared = source.declaredOutput;
      const changedDefinition =
        action === "deactivate" &&
        declared?.kind === kind &&
        typeof declared.definitionId === "string"
          ? { kind, definitionId: declared.definitionId }
          : (activationDefinition ?? definition);
      onChanged?.(changedDefinition);
      const refreshed = await onRefreshCatalog?.();
      if (revision !== generation.current) return;
      const next = await readSource(source.programId);
      if (revision !== generation.current) return;
      assertExactSource(next, source);
      load(next, refreshed ? authoringContextKey(app, refreshed) : contextKey);
      setNotice(
        action === "activate"
          ? "Python source activated; its compiled definition is ready."
          : "Python source deactivated.",
      );
    } catch (reason) {
      if (revision === generation.current)
        setError(
          reason instanceof Error
            ? reason.message
            : "Unable to change source activation.",
        );
    } finally {
      if (revision === generation.current) setBusy(false);
    }
  }
  const showSourceContent = Boolean(
    source ||
      !binding ||
      (editing && dirty && draftStateToken && sourceContextKey === contextKey),
  );
  useEffect(() => {
    if (
      focusSourceAfterEdit.current &&
      editing &&
      !busy &&
      sourceHeading.current
    ) {
      focusSourceAfterEdit.current = false;
      sourceHeading.current.focus({ preventScroll: true });
      sourceHeading.current.scrollIntoView?.({ block: "start" });
    }
  }, [editing, busy, showSourceContent]);
  return (
    <section aria-label={`${kind} Python source`}>
      <SourceHeading ref={sourceHeading} tabIndex={-1}>
        {editing ? "Source draft" : "Python source"}
      </SourceHeading>
      {busy && <p role="status">Working…</p>}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {(binding || sourceReference) && !source && !busy && (
        <button onClick={() => setReload((value) => value + 1)}>
          Retry bound source
        </button>
      )}
      {showSourceContent && (
        <div className="definition-source-layout">
          <div
            className="definition-source-main editor-action-scope"
            onFocusCapture={revealEditorFocus}
          >
            {source && (
              <div className="definition-source-identity">
                {programId !== definitionId && <code>{programId}</code>}
                <span
                  role="status"
                  aria-label="Current definition availability"
                >
                  {editing && isDefinitionLifecycle(source)
                    ? `Saved source: ${source.status} · `
                    : ""}
                  {isDefinitionLifecycle(source)
                    ? definitionAvailabilityLabel(source)
                    : `Saved source: ${source.status}`}
                </span>
              </div>
            )}
            {editing && canWrite && (
              <fieldset disabled={busy} className="definition-source-fields">
                <label>
                  {!binding &&
                  !sourceReference &&
                  !source &&
                  kind !== "MemberList"
                    ? kind === "ApplicationRule"
                      ? "Source and application rule ID"
                      : "Source and calculated member ID"
                    : "Source ID"}
                  <input
                    aria-label={`${kind} source ID`}
                    value={programId}
                    readOnly={Boolean(binding || sourceReference)}
                    onChange={(event) => {
                      setProgramId(event.target.value);
                      setDirty(true);
                    }}
                  />
                  {!binding &&
                    !sourceReference &&
                    !source &&
                    kind !== "MemberList" && (
                      <span>
                        Return{" "}
                        {kind === "ApplicationRule"
                          ? "an ApplicationRule"
                          : "a CalculatedMember"}{" "}
                        with this ID from your source.
                      </span>
                    )}
                </label>
                {canChooseEnvironment ? (
                  <div className="definition-source-environment">
                    <label>
                      Python environment
                      <select
                        aria-label={`${kind} source environment`}
                        value={environment}
                        disabled={!environments.length}
                        onChange={(event) => {
                          setEnvironment(event.target.value);
                          setDirty(true);
                        }}
                      >
                        <option value="">
                          {environmentStatus === "loading"
                            ? "Loading environments…"
                            : environmentStatus === "failed"
                              ? "Unable to load environments"
                              : environments.length
                                ? "Select an environment"
                                : "No active environments"}
                        </option>
                        {environments.map((item) => (
                          <option
                            key={`${item.environment_id}:${item.state_token}`}
                            value={pythonEnvironmentSelection(item)}
                          >
                            {item.environment_id}
                          </option>
                        ))}
                      </select>
                    </label>
                    {environmentStatus === "ready" && !environments.length && (
                      <p role="status">{PYTHON_ENVIRONMENT_SETUP_REQUIRED}</p>
                    )}
                    {environmentStatus !== "loading" &&
                      !environments.length && (
                        <button
                          type="button"
                          onClick={async () => {
                            const revision = generation.current;
                            setError("");
                            try {
                              await onRefreshCatalog?.();
                              if (revision === generation.current)
                                setEnvironmentReload((value) => value + 1);
                            } catch (reason) {
                              if (revision === generation.current)
                                setError(
                                  reason instanceof Error
                                    ? reason.message
                                    : "Unable to reload environments.",
                                );
                            }
                          }}
                        >
                          Check for environments
                        </button>
                      )}
                  </div>
                ) : (
                  source && <p>Python environment: {source.environmentId}</p>
                )}
                {canChooseEnvironment && (
                  <PythonEnvironmentSetup
                    app={app}
                    catalog={catalog}
                    needed={
                      environmentStatus === "ready" && !environments.length
                    }
                    onSelected={async (binding) => {
                      sourceHeading.current?.focus();
                      setEnvironment(pythonEnvironmentSelection(binding));
                      setDirty(true);
                      setError("");
                      setEnvironmentReload((value) => value + 1);
                      const revision = generation.current;
                      try {
                        await onRefreshCatalog?.();
                      } catch {
                        if (revision === generation.current)
                          setError(
                            "Environment configured. Current application details could not be refreshed; your draft is preserved.",
                          );
                      }
                    }}
                  />
                )}
                <details className="definition-source-settings">
                  <summary>Source settings</summary>
                  <label>
                    Entry point
                    <input
                      value={entry}
                      onChange={(event) => {
                        setEntry(event.target.value);
                        setDirty(true);
                      }}
                    />
                  </label>
                  <label>
                    Parameter schema
                    <textarea
                      value={schema}
                      onChange={(event) => {
                        setSchema(event.target.value);
                        setDirty(true);
                      }}
                    />
                  </label>
                </details>
              </fieldset>
            )}
            <PythonRuleEditor
              ariaLabel={`${kind} Python source editor`}
              value={value}
              onChange={(next) => {
                setValue(next);
                setDirty(true);
                setDiagnostics(null);
              }}
              readOnly={!editing || busy || !canWrite}
              diagnostics={
                diagnostics?.contextKey === contextKey
                  ? diagnostics.value
                  : observer.current
                    ? pythonDiagnostics(validation?.build.diagnostics)
                    : undefined
              }
              completions={[
                ...(metadataGuidanceEnabled &&
                metadata?.contextKey === contextKey
                  ? metadata.values
                  : []),
                ...environmentCompletions,
              ]}
            />
            {editing && !draftMatchesSource && (
              <p role="status">{STALE_PYTHON_SOURCE_DRAFT}</p>
            )}
            {editing && canWrite ? (
              <EditorActions>
                <button
                  disabled={
                    busy ||
                    !dirty ||
                    !approvedEnvironment ||
                    !draftMatchesSource
                  }
                  onClick={() => void save()}
                >
                  Save and validate source
                </button>
              </EditorActions>
            ) : (
              !editing &&
              canWrite && (
                <button disabled={busy} onClick={() => void edit()}>
                  Edit current source
                </button>
              )
            )}
          </div>
          <aside
            className="definition-source-outcome"
            aria-label="Source validation"
          >
            {validation && (
              <>
                <p role="status">
                  Validation: {pythonBuildStatusLabel(validation.build)}
                  {!observer.current ? " · application context changed" : ""}
                </p>
                <details className="workspace-help">
                  <summary>About validation records</summary>
                  <p>{DEFINITION_VALIDATION_EXPLANATION}</p>
                </details>
              </>
            )}
            {definition && definition.definitionId !== definitionId && (
              <p>Definition: {definition.definitionId}</p>
            )}
            {observer.error && (
              <p role="alert">
                {observer.error}{" "}
                <button onClick={observer.refresh}>
                  Refresh source validation
                </button>
              </p>
            )}
            {!groupDesign &&
              validation?.build.status === "sealed" &&
              !definition && (
                <button
                  onClick={() => setDefinitionRefresh((value) => value + 1)}
                >
                  Refresh compiled definition
                </button>
              )}
            {source && !editing && (
              <PythonSourceValidation
                key={source.sourceToken}
                app={app}
                catalog={catalog}
                source={source}
                contextKey={contextKey}
                suspended={busy || sourceContextKey !== contextKey}
                onAccepted={(build) => {
                  setSource((current) =>
                    current?.sourceToken === source.sourceToken
                      ? { ...current, validation: build }
                      : current,
                  );
                  setValidation({ build, contextKey });
                }}
              />
            )}
          </aside>
          {source && (
            <div className="python-test-workspace">
              {source &&
                !editing &&
                Boolean(
                  catalog.functions["python.program.test"] ||
                    catalog.functions["python.program.read"],
                ) && (
                  <PythonProgramTest
                    key={`${source.programId}:${source.sourceToken}:${source.latestImpactTest?.buildId}:${source.latestImpactTest?.status}`}
                    app={app}
                    catalog={catalog}
                    program={{
                      ...source,
                      validation: exactValidation,
                    }}
                    definitionKind={kind}
                    definitionContextKey={
                      sourceContextKey === contextKey
                        ? sourceContextKey
                        : undefined
                    }
                    parameters={parameters}
                    suspended={busy || sourceContextKey !== contextKey}
                    onParametersChange={setParameters}
                    onSealedTest={setSealedTest}
                  />
                )}
              <div className="python-test-activation">
                {source &&
                  source.status !== "Active" &&
                  Boolean(catalog.functions["python.program.activate"]) && (
                    <button
                      disabled={busy || editing || !validated}
                      onClick={() => void activate("activate")}
                    >
                      Activate source
                    </button>
                  )}
                {Boolean(catalog.functions["python.program.deactivate"]) &&
                  source &&
                  source.status === "Active" && (
                    <button
                      disabled={busy || editing}
                      onClick={() => void activate("deactivate")}
                    >
                      Deactivate source
                    </button>
                  )}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
