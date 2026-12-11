import { PythonBuildOutcome } from "./PythonBuildOutcome";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { request } from "./api";
import {
  ParameterFields,
  definitionParameterSchema,
  parameterInputError,
  parameterObject,
} from "./ParameterFields";
import { usePreservedDraft } from "./unsaved-work";
import { useStableMutationIntentKey } from "./mutation-intent";
import { usePythonEvidenceBuildRequest } from "./python-evidence-build-request";
import {
  authoringContextKey,
  buildIsPending,
  pythonDiagnostics,
} from "./python-authoring";
import type { PythonBuildStatus } from "./python-authoring";
import { PythonRuleEditor } from "./PythonRuleEditor";
import { PythonImpactView } from "./PythonImpactView";
import { parsePythonTestImpact, savedTestInputs } from "./python-test-impact";
import { usePythonTestImpact } from "./usePythonTestImpact";
import { usePythonBuildObserver } from "./usePythonBuildObserver";
import type { PythonBuildObservation } from "./usePythonBuildObserver";
import type { ApplicationCatalog, ApplicationSummary } from "./types";

export type SealedPythonTest = {
  programId: string;
  sourceToken: string;
  contextKey: string;
  buildId: string;
  definition?: PythonBuildStatus["definition"];
};

export function PythonProgramTest({
  app,
  catalog,
  program,
  parameters,
  onParametersChange,
  onSealedTest,
  definitionKind,
  definitionContextKey,
  inputsUsedForRun = false,
  suspended = false,
}: {
  app: ApplicationSummary;
  catalog: ApplicationCatalog;
  program: {
    programId: string;
    sourceToken: string;
    sourceText: string;
    sourceDigest: string;
    status?: string;
    parameterSchema?: unknown;
    validation?: PythonBuildStatus | null;
    latestImpactTest?: PythonBuildStatus | null;
  };
  parameters: string;
  onParametersChange: (value: string) => void;
  onSealedTest?: (value: SealedPythonTest | null) => void;
  definitionKind?: NonNullable<PythonBuildStatus["definition"]>["kind"];
  definitionContextKey?: string;
  inputsUsedForRun?: boolean;
  suspended?: boolean;
}) {
  const contextKey = authoringContextKey(app, catalog);
  const testContextKey = JSON.stringify([
    contextKey,
    program.programId,
    program.sourceToken,
  ]);
  const ownerKey = JSON.stringify([
    app.workspaceId,
    app.applicationId,
    catalog.applicationAccess.issuer,
    catalog.applicationAccess.subjectId,
    program.programId,
  ]);
  const sourceSchema = parameterObject(program.parameterSchema);
  const typedKind =
    definitionKind ??
    program.validation?.definition?.kind ??
    program.latestImpactTest?.definition?.kind;
  const [definitionParameters, setDefinitionParameters] = useState("{}");
  const parameterKey = JSON.stringify([parameters, definitionParameters]);
  const [sealedDefinition, setSealedDefinition] = useState<{
    buildId: string;
    contextKey: string;
    sourceDigest: string;
    sourceParameters: string;
    activationCurrent: boolean;
    definition: PythonBuildStatus["definition"];
  } | null>(null);
  const [parametersEdited, setParametersEdited] = useState(false);
  const [testedParameters, setTestedParameters] = useState<string | null>(null);
  const [testedDataRevision, setTestedDataRevision] = useState<number | null>(
    null,
  );
  const [resolvedInContext, setResolvedInContext] = useState<string | null>(
    null,
  );
  const [observedBuild, setObservation] =
    useState<PythonBuildObservation | null>(
      program.latestImpactTest?.purpose === "ImpactTest"
        ? { build: program.latestImpactTest, contextKey: testContextKey }
        : null,
    );
  const [observedOwner, setObservedOwner] = useState(ownerKey);
  const observation = observedOwner === ownerKey ? observedBuild : null;
  const [error, setError] = useState("");
  const contextFocus = useRef<HTMLHeadingElement>(null);
  const recoveryControls = useRef<HTMLDivElement>(null);
  const checkOriginal = useRef<HTMLButtonElement>(null);
  const retryOriginal = useRef<HTMLButtonElement>(null);
  const impactResult = useRef<HTMLDivElement>(null);
  const mutationKey = useStableMutationIntentKey("python-test");
  const submission = usePythonEvidenceBuildRequest(
    app,
    catalog,
    program.programId,
    testContextKey,
    "ImpactTest",
    (build, baseline) => {
      if (recoveryControls.current?.contains(document.activeElement))
        contextFocus.current?.focus();
      setTestedParameters(baseline.parameterKey);
      if (baseline.parameterKey === parameterKey) setParametersEdited(false);
      setTestedDataRevision(baseline.dataRevision);
      setObservedOwner(ownerKey);
      setObservation({ build, contextKey: baseline.contextKey });
      setResolvedInContext(testContextKey);
    },
  );
  const busy = submission.busy;
  const canTest =
    Boolean(catalog.functions["python.program.test"]) &&
    !(
      catalog.applicationAccess.authorizationModel === "group_assignments" &&
      program.status !== "Inactive"
    );
  const canUseRunInputs =
    inputsUsedForRun &&
    Boolean(
      catalog.functions["python.program.build"] &&
        catalog.functions["python.program.run"],
    );
  const canEditInputs = canTest || canUseRunInputs;
  const showResult =
    submission.canRead && (canTest || resolvedInContext === testContextKey);
  const observer = usePythonBuildObserver(
    app,
    testContextKey,
    showResult && !submission.pending ? observation : null,
    "ImpactTest",
    setObservation,
  );
  const current =
    (catalog.applicationAccess.authorizationModel !== "group_assignments" ||
      testedDataRevision === null ||
      testedDataRevision === catalog.revisions.data) &&
    canTest &&
    !submission.pending &&
    observer.current &&
    (testedParameters === null
      ? !parametersEdited
      : testedParameters === parameterKey);
  const validatedDefinition =
    definitionContextKey === contextKey
      ? [program.validation, program.latestImpactTest].find(
          (build) =>
            build?.status === "sealed" &&
            build.current === true &&
            build.ownedByCaller !== false &&
            build.definition,
        )?.definition
      : undefined;
  // Declaration fields are authoring help, independent of activation eligibility.
  // Changing rule values keeps these controls; changing source inputs may produce
  // a different definition. Never discard either parameter draft on that change.
  const testedDefinition =
    sealedDefinition?.contextKey === testContextKey &&
    sealedDefinition.sourceDigest === program.sourceDigest &&
    sealedDefinition.sourceParameters === parameters &&
    sealedDefinition.buildId === observation?.build.buildId &&
    observation?.contextKey === testContextKey &&
    observation.build.status === "sealed" &&
    observation.build.current !== false &&
    (catalog.applicationAccess.authorizationModel !== "group_assignments" ||
      testedDataRevision === null ||
      testedDataRevision === catalog.revisions.data)
      ? sealedDefinition.definition
      : undefined;
  const definitionSchema = definitionParameterSchema(
    (testedDefinition ?? validatedDefinition)?.parameters,
  );
  usePreservedDraft(
    app.workspaceId,
    app.applicationId,
    `python-test-parameters:${testContextKey}`,
    inputsUsedForRun ? "Program inputs" : "Unsubmitted Python test parameters",
    // General-program values are shared by Test and Run. Accepting a Test
    // does not finish the operator's work, and a failed test has no Impact
    // artifact from which a returning operator could restore those inputs.
    inputsUsedForRun
      ? parameterKey !== JSON.stringify(["{}", "{}"])
      : parametersEdited &&
          parameterKey !== (testedParameters ?? JSON.stringify(["{}", "{}"])),
    { parameters, definitionParameters },
    (draft) => {
      onParametersChange(draft.parameters);
      setDefinitionParameters(draft.definitionParameters);
      setParametersEdited(true);
      setTestedParameters(null);
      setTestedDataRevision(null);
      setSealedDefinition(null);
    },
  );
  const impact = usePythonTestImpact(
    app,
    testContextKey,
    current && !suspended && observation?.build.status === "sealed"
      ? observation.build.buildId
      : null,
    program.sourceDigest,
  );
  const impactDocument = useMemo(
    () =>
      impact.text
        ? parsePythonTestImpact(impact.text, program.sourceDigest)
        : undefined,
    [impact.text, program.sourceDigest],
  );
  useEffect(() => {
    // A returning author has no local submission baseline. Restore only the
    // exact authorized artifact, and only while the form remains untouched.
    const inputs = savedTestInputs(impactDocument);
    if (!current || parametersEdited || testedParameters !== null || !inputs)
      return;
    const sourceValues = JSON.stringify(inputs.parameters);
    const ruleValues = JSON.stringify(inputs.definitionParameters);
    onParametersChange(sourceValues);
    setDefinitionParameters(ruleValues);
    setTestedParameters(JSON.stringify([sourceValues, ruleValues]));
    setTestedDataRevision(inputs.dataRevision);
  }, [
    current,
    parametersEdited,
    testedParameters,
    impactDocument,
    onParametersChange,
  ]);
  useLayoutEffect(() => {
    setError("");
  }, [testContextKey, canTest]);
  useEffect(() => {
    setSealedDefinition((value) =>
      value ? { ...value, activationCurrent: false } : null,
    );
    if (
      !typedKind ||
      !current ||
      testedParameters === null ||
      observation?.build.status !== "sealed"
    )
      return;
    const controller = new AbortController();
    const buildId = observation.build.buildId;
    void request<{
      result: {
        programId: string;
        sourceToken: string;
        sourceDigest: string;
        latestImpactTest?: PythonBuildStatus;
      };
    }>(
      "/api/python-program",
      {
        workspaceId: app.workspaceId,
        applicationId: app.applicationId,
        program: {
          languageVersion: 2,
          function: "python.program.read",
          arguments: { programId: program.programId },
        },
      },
      controller.signal,
    )
      .then((response) => {
        if (controller.signal.aborted) return;
        const test = response.result.latestImpactTest;
        if (
          response.result.programId !== program.programId ||
          response.result.sourceToken !== program.sourceToken ||
          response.result.sourceDigest !== program.sourceDigest ||
          test?.buildId !== buildId ||
          test.purpose !== "ImpactTest" ||
          test.status !== "sealed" ||
          test.current !== true ||
          !test.definition ||
          test.definition.kind !== typedKind
        )
          throw new Error(
            "The exact tested definition is unavailable; refresh the saved source before activation.",
          );
        setSealedDefinition({
          buildId,
          contextKey: testContextKey,
          sourceDigest: program.sourceDigest,
          sourceParameters: parameters,
          activationCurrent: true,
          definition: test.definition,
        });
      })
      .catch((reason) => {
        if (!controller.signal.aborted) {
          setSealedDefinition(null);
          setError(
            reason instanceof Error
              ? reason.message
              : "Unable to read tested definition.",
          );
        }
      });
    return () => controller.abort();
  }, [
    contextKey,
    current,
    observation?.build.status,
    observation?.build.buildId,
    program.programId,
    program.sourceToken,
    program.sourceDigest,
    typedKind,
    testedParameters,
  ]);
  useEffect(() => {
    const definition =
      sealedDefinition?.activationCurrent &&
      sealedDefinition.contextKey === testContextKey &&
      sealedDefinition.sourceDigest === program.sourceDigest &&
      sealedDefinition.buildId === observation?.build.buildId
        ? sealedDefinition.definition
        : undefined;
    onSealedTest?.(
      current &&
        testedParameters !== null &&
        observation?.build.status === "sealed" &&
        (!typedKind || definition)
        ? {
            programId: program.programId,
            sourceToken: program.sourceToken,
            contextKey,
            buildId: observation.build.buildId,
            definition,
          }
        : null,
    );
    return () => onSealedTest?.(null);
  }, [
    current,
    observation?.build.status,
    observation?.build.buildId,
    contextKey,
    program.programId,
    program.sourceToken,
    onSealedTest,
    testedParameters,
    sealedDefinition,
    program.sourceDigest,
    typedKind,
  ]);

  async function test() {
    if (
      busy ||
      submission.pending ||
      !canTest ||
      suspended ||
      catalog.revisions.schemaEpoch === undefined
    )
      return;
    // Source inputs can change a typed definition. The server validates the
    // actual Test bindings; the earlier Validation fields are authoring help.
    const inputError =
      parameterInputError(parameters, sourceSchema) ??
      (typedKind ? parameterInputError(definitionParameters) : null);
    if (inputError) {
      setError(inputError);
      return;
    }
    let values: unknown;
    let ruleValues: unknown = {};
    try {
      values = JSON.parse(parameters);
      if (!values || typeof values !== "object" || Array.isArray(values))
        throw new Error();
      ruleValues = JSON.parse(definitionParameters);
      if (
        !ruleValues ||
        typeof ruleValues !== "object" ||
        Array.isArray(ruleValues)
      )
        throw new Error();
    } catch {
      setError(
        "Test parameters must be a JSON object matching the saved parameter schema.",
      );
      return;
    }
    const arguments_ = {
      programId: program.programId,
      programSourceToken: program.sourceToken,
      parameters: values,
      ...(typedKind ? { definitionParameters: ruleValues } : {}),
      expectedMetadataRevision: catalog.revisions.metadata,
      expectedPolicyRevision: catalog.revisions.policy,
      expectedSchemaEpoch: catalog.revisions.schemaEpoch,
    };
    setError("");
    await submission.submit(
      arguments_,
      mutationKey({
        arguments: arguments_,
        dataRevision: catalog.revisions.data,
        // A deliberate test after a known result is a new request. An
        // interrupted request is recovered from its retained admitted packet.
        previousBuildId: observation?.build.buildId ?? null,
      }),
      parameterKey,
    );
  }

  if (!showResult && !submission.canRecover && !canUseRunInputs) return null;

  return (
    <section
      aria-label={
        canUseRunInputs && !canTest
          ? "Program inputs"
          : "Test saved Python source"
      }
      className="python-program-test"
    >
      <h4 ref={contextFocus} tabIndex={-1}>
        {inputsUsedForRun
          ? canTest
            ? "Program inputs and private test"
            : "Program inputs"
          : "Test this source"}
      </h4>
      {canEditInputs && (
        <p>
          {canUseRunInputs
            ? canTest
              ? "These inputs are used for both private testing and running this program. A private test leaves application data unchanged."
              : "These inputs are used when you run this program."
            : "Run the saved source in isolation and inspect its private effects before activation."}
        </p>
      )}
      {canEditInputs && (
        <ParameterFields
          label={inputsUsedForRun ? "Program parameters" : "Source parameters"}
          advancedLabel={
            inputsUsedForRun
              ? "Program parameters (JSON)"
              : "Python test parameters"
          }
          value={parameters}
          schema={sourceSchema}
          disabled={busy || suspended || submission.pending}
          onChange={(value) => {
            onParametersChange(value);
            setParametersEdited(true);
          }}
        />
      )}
      {canTest && typedKind && (
        <ParameterFields
          label="Rule parameters"
          advancedLabel="Python rule test parameters"
          value={definitionParameters}
          schema={definitionSchema}
          allowFullObject
          memberContext={{ app, catalog, ownerKey: testContextKey }}
          disabled={!canTest || busy || suspended || submission.pending}
          onChange={(value) => {
            setDefinitionParameters(value);
            setParametersEdited(true);
          }}
        />
      )}
      {canTest && (
        <button
          disabled={
            busy ||
            suspended ||
            submission.pending ||
            Boolean(
              observer.current &&
                observation &&
                buildIsPending(observation.build),
            ) ||
            catalog.revisions.schemaEpoch === undefined
          }
          onClick={() => void test()}
        >
          Test source
        </button>
      )}
      {submission.busy && !submission.pending && (
        <p role="status">Waiting for the server to confirm the test request…</p>
      )}
      {submission.canRecover && (
        <div
          ref={recoveryControls}
          role="region"
          aria-label="Original Python impact test"
        >
          <p role="status">
            {submission.status ||
              (submission.busy
                ? "Waiting for the server to confirm the original request…"
                : "The original test request has an unconfirmed outcome.")}
          </p>
          <button
            ref={checkOriginal}
            aria-disabled={busy}
            onClick={() => void submission.recover("read")}
          >
            Check original test
          </button>
          <button
            disabled={busy}
            onClick={() => void submission.copyOriginal()}
          >
            Copy original test lookup for MCP
          </button>
          {submission.canRetry && (
            <button
              ref={retryOriginal}
              aria-disabled={busy}
              onClick={async () => {
                await submission.recover("retry");
                if (document.activeElement === retryOriginal.current)
                  checkOriginal.current?.focus();
              }}
            >
              Retry original test
            </button>
          )}
          {submission.missing === "expired" && (
            <button
              onClick={() => {
                contextFocus.current?.focus();
                submission.closeExpired();
              }}
            >
              Close expired request
            </button>
          )}
        </div>
      )}
      {!submission.pending && submission.status && (
        <p role="status">{submission.status}</p>
      )}
      {(error || submission.error) && (
        <p role="alert">{error || submission.error}</p>
      )}
      {showResult && !submission.pending && observation && (
        <PythonBuildOutcome
          build={observation.build}
          label="Test"
          contextNote={
            observation.contextKey !== testContextKey || (canTest && !current)
              ? "previous test result"
              : undefined
          }
        />
      )}
      {canTest &&
        !submission.pending &&
        observation?.build.status === "expired" && (
          <p role="status">Test result expired; test again.</p>
        )}
      {canTest &&
        !submission.pending &&
        observation &&
        observation.build.status === "sealed" &&
        !parametersEdited &&
        testedParameters === null && (
          <p>
            {impact.loading
              ? "Loading saved test inputs…"
              : "Saved test inputs are unavailable. Enter inputs to test again."}
          </p>
        )}
      {showResult &&
        !submission.pending &&
        observation &&
        testedDataRevision !== null &&
        testedDataRevision !== catalog.revisions.data && (
          <p role="status">
            Application data changed since this test. The impact describes the
            earlier data snapshot.
          </p>
        )}
      {showResult && !submission.pending && observer.error && (
        <p role="alert">
          {observer.error}{" "}
          <button onClick={observer.refresh}>Refresh test status</button>
        </p>
      )}
      {current && pythonDiagnostics(observation?.build.diagnostics) && (
        <PythonRuleEditor
          ariaLabel="Tested Python source"
          sourceDisclosure="Inspect tested source"
          value={program.sourceText}
          onChange={() => undefined}
          readOnly
          diagnostics={pythonDiagnostics(observation?.build.diagnostics)}
        />
      )}
      {current && observation?.build.status === "sealed" && (
        <div
          role="region"
          aria-label="Test results"
          tabIndex={-1}
          ref={impactResult}
        >
          {impact.loading && <p role="status">Loading test results…</p>}
          {impact.error && (
            <div>
              <p role="alert">{impact.error}</p>
              <button
                onClick={() => {
                  impactResult.current?.focus();
                  impact.retry();
                }}
              >
                Retry loading test results
              </button>
            </div>
          )}
          {impact.text && (
            <PythonImpactView
              key={observation.build.buildId}
              impact={impactDocument}
            />
          )}
        </div>
      )}
    </section>
  );
}
