import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { PythonDefinitionEditor } from "./PythonDefinitionEditor";
import { pythonDefinitionTemplates } from "./python-definition-templates";
import { ApiError, readProgram } from "./api";
import {
  definitionAvailabilityLabel,
  isDefinitionLifecycle,
  isDefinitionSourceBinding,
} from "./definition-lifecycle";
import type {
  DefinitionLifecycle,
  DefinitionSourceBinding,
} from "./definition-lifecycle";
import type { ApplicationCatalog, ApplicationSummary, Scope } from "./types";
import { outcomeAuthorityKey } from "./ReceiptInspector";
import { useViewMemory } from "./view-memory";
import "./rule-workspaces.css";

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const RESULT_KEY = /^[A-Za-z0-9._-]{8,128}$/;
const unavailableDefinition =
  "This calculated member is no longer available. Choose a current definition from the list.";

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonNegativeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0;
}

function positiveInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) > 0;
}

const OPAQUE_VALUE = /^(?:[0-9a-f]{32,}|oa1_[A-Za-z0-9_-]+)$/i;

export function readableCalculationLabel(value: string): string {
  if (!value || OPAQUE_VALUE.test(value)) return "Current calculation scope";
  const words = value
    .replace(/[_-]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .trim();
  return words ? words[0].toUpperCase() + words.slice(1) : "Current";
}

function impactCount(value: Record<string, unknown> | null, key: string) {
  const count = value?.[key];
  return nonNegativeInteger(count) ? count : null;
}

function impactWarnings(value: Record<string, unknown> | null): string[] {
  const cost = value?.cost;
  if (!object(cost) || !Array.isArray(cost.warnings)) return [];
  return cost.warnings
    .filter((item): item is string => typeof item === "string")
    .slice(0, 20)
    .map(readableCalculationLabel);
}

function exactTarget(value: unknown): value is {
  dimensionId: string;
  memberId: string;
} {
  return (
    object(value) &&
    Object.keys(value).sort().join("\u0000") ===
      ["dimensionId", "memberId"].sort().join("\u0000") &&
    typeof value.dimensionId === "string" &&
    ID.test(value.dimensionId) &&
    typeof value.memberId === "string" &&
    ID.test(value.memberId)
  );
}

function exactDependencies(
  value: unknown,
): value is Array<{ definitionId: string }> {
  if (!Array.isArray(value) || value.length > 100) return false;
  const seen = new Set<string>();
  for (const dependency of value) {
    if (
      !object(dependency) ||
      Object.keys(dependency).sort().join("\u0000") !==
        ["definitionId"].sort().join("\u0000") ||
      typeof dependency.definitionId !== "string" ||
      !ID.test(dependency.definitionId)
    )
      return false;
    const key = dependency.definitionId;
    if (seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}

type CompiledSummary = {
  programDigest: string;
  evaluation: "dynamic" | "materialized";
  dependencies: Array<{ definitionId: string }>;
  target: { dimensionId: string; memberId: string };
  resultUnit: "amount" | "ratio";
};

type Summary = DefinitionLifecycle & {
  definitionId: string;
  stateToken: string;
  metadataCurrent: boolean;
  definitionMetadataRevision: number;
} & (
    | CompiledSummary
    | {
        programDigest: null;
        evaluation?: never;
        dependencies?: never;
        target?: never;
        resultUnit?: never;
      }
  );

type CompiledProgram = {
  function: string;
  arguments: {
    evaluation: "dynamic" | "materialized";
    format: "openepm-calculated-member-v1";
    definitionId: string;
    name: string;
    sourceSelection: Record<string, unknown>;
    expression: unknown;
    dependencies: Array<{ definitionId: string }>;
    resultKey: string | null;
    target: { dimensionId: string; memberId: string };
    resultUnit: "amount" | "ratio";
    maxSourceCells: number;
    maxOutputCells: number;
  };
};

type Detail = DefinitionLifecycle & {
  source: DefinitionSourceBinding | null;
  definitionId: string;
  stateToken: string;
  definitionMetadataRevision: number;
  currentMetadataRevision: number;
  updatedAt: string;
  policyRevision: number;
} & (
    | { program: CompiledProgram; programDigest: string }
    | {
        program: null;
        programDigest: null;
      }
  );

type Target = {
  definitionId: string;
  stateToken: string;
  digest: string | null;
};

type InspectionReturn = {
  definitionId: string;
  tab: "definition" | "status";
};

type CalculationStatusRow = {
  bindingDigest: string;
  stage: string;
  partitionKey: string;
  freshness: string;
  coverage: string;
  presence: string;
  reasons: string[];
  requiredEpoch: number;
  publishedEpoch: number;
};

type CalculationStatus = {
  rows: CalculationStatusRow[];
  nextAfter: string | null;
  impactBarrier: { pending?: boolean };
};

type Page = {
  rows: unknown[];
  metadataRevision: number;
  policyRevision: number;
  hasMore: boolean;
  nextAfterDefinitionId: string | null;
};

function exactPage(value: unknown): Page {
  if (
    !object(value) ||
    !Array.isArray(value.rows) ||
    !nonNegativeInteger(value.metadataRevision) ||
    !nonNegativeInteger(value.policyRevision) ||
    typeof value.hasMore !== "boolean" ||
    !(
      value.nextAfterDefinitionId === null ||
      (typeof value.nextAfterDefinitionId === "string" &&
        ID.test(value.nextAfterDefinitionId))
    )
  )
    throw new Error("INVALID_CALCULATED_MEMBER_LIST_RESPONSE");
  return value as Page;
}

function exactSummary(value: unknown): value is Summary {
  if (!object(value) || !isDefinitionLifecycle(value)) return false;
  const item = value;
  if (
    !(
      typeof item.definitionId === "string" &&
      ID.test(item.definitionId) &&
      typeof item.stateToken === "string" &&
      DIGEST.test(item.stateToken) &&
      typeof item.metadataCurrent === "boolean" &&
      nonNegativeInteger(item.definitionMetadataRevision)
    )
  )
    return false;
  if (item.programDigest === null)
    return (
      !item.valid &&
      !item.executable &&
      (item.reason === "validation_required" ||
        item.reason === "ownership_unresolved") &&
      ["evaluation", "dependencies", "target", "resultUnit"].every(
        (field) => !Object.hasOwn(item, field),
      )
    );
  return (
    typeof item.programDigest === "string" &&
    DIGEST.test(item.programDigest) &&
    (item.evaluation === "dynamic" || item.evaluation === "materialized") &&
    exactDependencies(item.dependencies) &&
    exactTarget(item.target) &&
    (item.resultUnit === "amount" || item.resultUnit === "ratio")
  );
}

function calculatedMemberDetail(
  value: unknown,
  target: Target | string,
): Detail | null {
  const definitionId =
    typeof target === "string" ? target : target.definitionId;
  // A remembered ID requests the current object. A row or handoff still
  // requires its exact version. Both paths validate the same response shape.
  if (
    typeof target === "string" &&
    object(value) &&
    value.definitionId === definitionId &&
    ID.test(definitionId) &&
    value.defined === false &&
    value.valid === false &&
    value.active === false &&
    value.sourceCurrent === false &&
    value.executable === false &&
    value.reason === "not_defined" &&
    [
      "stateToken",
      "programDigest",
      "program",
      "source",
      "definitionMetadataRevision",
      "updatedOperationId",
      "updatedAt",
    ].every((key) => value[key] === null) &&
    nonNegativeInteger(value.currentMetadataRevision) &&
    nonNegativeInteger(value.policyRevision)
  )
    return null;
  if (!object(value) || !isDefinitionLifecycle(value))
    throw new Error("INVALID_CALCULATED_MEMBER_RESPONSE");
  const item = value;
  if (
    typeof item.definitionId !== "string" ||
    !ID.test(item.definitionId) ||
    typeof item.stateToken !== "string" ||
    !DIGEST.test(item.stateToken) ||
    item.definitionId !== definitionId ||
    (typeof target !== "string" &&
      (item.stateToken !== target.stateToken ||
        item.programDigest !== target.digest)) ||
    !(
      item.source === null ||
      (isDefinitionSourceBinding(item.source) &&
        item.sourceCurrent &&
        item.source.active === item.active)
    ) ||
    !nonNegativeInteger(item.definitionMetadataRevision) ||
    !nonNegativeInteger(item.currentMetadataRevision) ||
    typeof item.updatedAt !== "string" ||
    !Number.isFinite(Date.parse(item.updatedAt)) ||
    !nonNegativeInteger(item.policyRevision)
  )
    throw new Error("INVALID_CALCULATED_MEMBER_RESPONSE");
  if (item.program === null) {
    if (
      item.programDigest !== null ||
      item.valid ||
      item.executable ||
      (item.reason !== "validation_required" &&
        item.reason !== "ownership_unresolved")
    )
      throw new Error("INVALID_CALCULATED_MEMBER_RESPONSE");
    return item as Detail;
  }
  const program = object(item.program) ? item.program : null;
  const args = program && object(program.arguments) ? program.arguments : null;
  if (
    typeof item.programDigest !== "string" ||
    !DIGEST.test(item.programDigest) ||
    program?.function !== "calculated.member.definition" ||
    !args ||
    Object.keys(args).sort().join("\u0000") !==
      [
        "format",
        "definitionId",
        "name",
        "target",
        "evaluation",
        "sourceSelection",
        "expression",
        "dependencies",
        "resultUnit",
        "resultKey",
        "maxSourceCells",
        "maxOutputCells",
      ]
        .sort()
        .join("\u0000") ||
    args.format !== "openepm-calculated-member-v1" ||
    args.definitionId !== definitionId ||
    typeof args.name !== "string" ||
    args.name.trim().length < 1 ||
    args.name.trim().length > 200 ||
    !object(args.sourceSelection) ||
    !object(args.expression) ||
    (args.evaluation !== "dynamic" && args.evaluation !== "materialized") ||
    !exactDependencies(args.dependencies) ||
    !exactTarget(args.target) ||
    (args.resultUnit !== "amount" && args.resultUnit !== "ratio") ||
    (args.evaluation === "dynamic"
      ? args.resultKey !== null
      : typeof args.resultKey !== "string" ||
        !RESULT_KEY.test(args.resultKey)) ||
    !positiveInteger(args.maxSourceCells) ||
    Number(args.maxSourceCells) > 1_000_000 ||
    !positiveInteger(args.maxOutputCells) ||
    Number(args.maxOutputCells) > 100_000
  )
    throw new Error("INVALID_CALCULATED_MEMBER_RESPONSE");
  return item as Detail;
}

export function exactCalculatedMemberDetail(
  value: unknown,
  target: Target,
): Detail {
  const detail = calculatedMemberDetail(value, target);
  if (!detail) throw new Error("INVALID_CALCULATED_MEMBER_RESPONSE");
  return detail;
}

async function allCurrent(
  scope: Scope,
  signal: AbortSignal,
): Promise<Summary[]> {
  const rows: Summary[] = [];
  let after: string | null = null;
  let metadata: number | undefined;
  let policy: number | undefined;
  const seen = new Set<string>();
  do {
    const page: Page = exactPage(
      await readProgram<unknown>(
        scope,
        "calculated.member.list",
        {
          limit: 100,
          ...(after
            ? {
                afterDefinitionId: after,
                expectedMetadataRevision: metadata,
                expectedPolicyRevision: policy,
              }
            : {}),
        },
        signal,
      ),
    );
    metadata ??= page.metadataRevision;
    policy ??= page.policyRevision;
    if (page.metadataRevision !== metadata || page.policyRevision !== policy)
      throw new Error("CALCULATED_MEMBER_LIST_REVISION_CHANGED");
    for (const row of page.rows) {
      if (!exactSummary(row) || seen.has(row.definitionId))
        throw new Error("INVALID_CALCULATED_MEMBER_LIST_RESPONSE");
      seen.add(row.definitionId);
      rows.push(row);
    }
    after = page.nextAfterDefinitionId ?? null;
    if (page.hasMore !== Boolean(after))
      throw new Error("INVALID_CALCULATED_MEMBER_LIST_CONTINUATION");
    if (after && (!ID.test(after) || seen.has(after) === false))
      throw new Error("INVALID_CALCULATED_MEMBER_LIST_CONTINUATION");
  } while (after);
  return rows;
}

export function CalculatedMembers({
  app,
  catalog,
  target,
  onRequestTransition = (action) => action(),
  onRefreshCatalog,
  headingActions,
}: {
  app?: ApplicationSummary;
  catalog: ApplicationCatalog | null;
  target?: Target;
  onRequestTransition?: (action: () => void) => void;
  onRefreshCatalog?: () => Promise<ApplicationCatalog>;
  headingActions?: ReactNode;
}) {
  const Heading = headingActions ? "h1" : "h2";
  const [creating, setCreating] = useState(false);
  const detailTabsId = useId();
  const [rows, setRows] = useState<Summary[]>([]);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [listState, setListState] = useState<
    "unread" | "loading" | "loaded" | "error"
  >("unread");
  const [listError, setListError] = useState("");
  const [detailError, setDetailError] = useState("");
  const [calculationStatus, setCalculationStatus] =
    useState<CalculationStatus | null>(null);
  const [impactExplanation, setImpactExplanation] = useState<Record<
    string,
    unknown
  > | null>(null);
  const [readingTarget, setReadingTarget] = useState<string | null>(null);
  const viewOwner =
    app && catalog
      ? JSON.stringify([
          outcomeAuthorityKey(app, catalog),
          catalog.applicationAccess.authorizationModel,
          [
            "calculated.member.list",
            "calculated.member.read",
            "calculation.status.read",
            "python.program.read",
          ].map((functionId) => Boolean(catalog.functions[functionId])),
        ])
      : "";
  const [view, setView] = useViewMemory(viewOwner, "calculated-members", {
    query: "",
    page: 0,
    selectedId: "",
    detailTab: "definition" as "definition" | "status",
    dependencyTrail: "",
  });
  const { query, page, detailTab } = view;
  // Tab-local navigation hints only: no definition payload, grant or operation.
  const dependencyTrail: InspectionReturn[] = JSON.parse(
    view.dependencyTrail || "[]",
  );
  const inspectionParent = dependencyTrail.at(-1);
  function setQuery(query: string) {
    setView((current) => ({ ...current, query }));
  }
  function setPage(page: number) {
    setView((current) => ({ ...current, page }));
  }
  function setDetailTab(detailTab: "definition" | "status") {
    setView((current) => ({ ...current, detailTab }));
  }
  const listRequest = useRef<AbortController | null>(null);
  const detailRequest = useRef<AbortController | null>(null);
  const impactRequest = useRef<AbortController | null>(null);
  const detailHeading = useRef<HTMLHeadingElement | null>(null);
  const detailTrigger = useRef<HTMLButtonElement | null>(null);
  const detailOpeningFocus = useRef<Element | null>(null);
  const focusDetail = useRef(false);
  const returnToInventory = useRef(false);
  const inventoryReturnControl = useRef<Element | null>(null);
  const inventoryHeading = useRef<HTMLHeadingElement | null>(null);
  const librarySearch = useRef<HTMLInputElement | null>(null);
  const canRead = Boolean(catalog?.functions["calculated.member.read"]);
  const canList = Boolean(catalog?.functions["calculated.member.list"]);
  const canCreate = Boolean(
    catalog?.functions["python.program.save"] &&
      catalog.functions["python.environment.list"],
  );
  const ownerKey =
    app && catalog
      ? JSON.stringify([
          app.workspaceId,
          app.applicationId,
          catalog.applicationAccess.issuer,
          catalog.applicationAccess.subjectId,
        ])
      : "";
  const previousOwner = useRef(ownerKey);
  // Local source drafts survive this owner's context refresh. The editor
  // rechecks its environment and validation; server results remain invalidated.
  const newMemberVisible =
    creating && previousOwner.current === ownerKey && canCreate;
  const scope = app
    ? { workspaceId: app.workspaceId, applicationId: app.applicationId }
    : null;
  const contextKey = JSON.stringify([
    viewOwner,
    app?.workspaceId,
    app?.applicationId,
    catalog?.applicationAccess,
    catalog?.revisions.metadata,
    catalog?.revisions.policy,
    catalog?.revisions.security,
    catalog?.revisions.schemaEpoch,
    Object.keys(catalog?.functions || {}).sort(),
  ]);
  const activeContext = useRef(contextKey);
  activeContext.current = contextKey;
  const [stateContext, setStateContext] = useState(contextKey);
  const currentState = stateContext === contextKey;
  const isCurrent = (controller: AbortController) =>
    !controller.signal.aborted && activeContext.current === contextKey;

  async function readList(preservePage = false) {
    if (!scope || !canList) return;
    listRequest.current?.abort();
    const controller = new AbortController();
    listRequest.current = controller;
    setListState("loading");
    setListError("");
    try {
      const values = await allCurrent(scope, controller.signal);
      if (!isCurrent(controller)) return;
      setRows(values);
      setListState("loaded");
      if (!preservePage) setPage(0);
      return values;
    } catch (reason) {
      if (!isCurrent(controller)) return;
      setRows([]);
      setListState("error");
      setListError(
        reason instanceof ApiError &&
          [
            "RULE_READ_AUTHORIZATION_STALE",
            "STALE_EXPRESSION_RULE_LIST_REVISION",
          ].includes(reason.code)
          ? "Calculated-member access or definitions changed. Choose Refresh calculated members to check again."
          : reason instanceof Error
            ? reason.message
            : "Unable to read calculated members.",
      );
    }
  }

  async function readDefinition(next: Target | string, returning = false) {
    if (!scope || !canRead) return;
    const definitionId = typeof next === "string" ? next : next.definitionId;
    returnToInventory.current = false;
    detailRequest.current?.abort();
    impactRequest.current?.abort();
    const controller = new AbortController();
    detailRequest.current = controller;
    setDetail(null);
    setCalculationStatus(null);
    setImpactExplanation(null);
    setCreating(false);
    setDetailError("");
    setReadingTarget(definitionId);
    detailOpeningFocus.current = document.activeElement;
    try {
      const value = await readProgram<unknown>(
        scope,
        "calculated.member.read",
        { definitionId },
        controller.signal,
      );
      const exact = calculatedMemberDetail(value, next);
      if (isCurrent(controller)) {
        if (!exact) {
          setView((current) => ({ ...current, selectedId: "" }));
          setDetailError(unavailableDefinition);
          return { unavailable: true };
        }
        focusDetail.current = true;
        setView((current) => ({
          ...current,
          selectedId: definitionId,
          detailTab: returning ? current.detailTab : "definition",
        }));
        setDetail(exact);
        if (catalog?.functions["calculation.status.read"]) {
          const status = await readProgram<CalculationStatus>(
            scope,
            "calculation.status.read",
            {
              definitionId,
              definitionStateToken: exact.stateToken,
              limit: 500,
            },
            controller.signal,
          );
          if (isCurrent(controller)) setCalculationStatus(status);
        }
      }
    } catch (reason) {
      if (isCurrent(controller)) {
        if (
          typeof next === "string" &&
          reason instanceof ApiError &&
          reason.code === "RULE_RUN_TARGET_UNAVAILABLE"
        ) {
          setView((current) => ({ ...current, selectedId: "" }));
          setDetailError(unavailableDefinition);
          return { unavailable: true };
        }
        setDetailError(
          reason instanceof Error
            ? reason.message
            : "Unable to read calculated member.",
        );
      }
    } finally {
      if (isCurrent(controller)) setReadingTarget(null);
    }
  }

  function openDependency(definitionId: string) {
    if (!detail || readingTarget) return;
    const origin = { definitionId: detail.definitionId, tab: detailTab };
    onRequestTransition(() => {
      const earlier = dependencyTrail.findIndex(
        (item) => item.definitionId === definitionId,
      );
      setView((current) => ({
        ...current,
        dependencyTrail: JSON.stringify(
          earlier >= 0
            ? dependencyTrail.slice(0, earlier)
            : [...dependencyTrail, origin],
        ),
      }));
      void readDefinition(definitionId);
    });
  }

  function returnToCalculation() {
    if (!inspectionParent) return;
    onRequestTransition(() => {
      setView((current) => ({
        ...current,
        dependencyTrail: JSON.stringify(dependencyTrail.slice(0, -1)),
        detailTab: inspectionParent.tab,
      }));
      void readDefinition(inspectionParent.definitionId, true);
    });
  }

  function clearDetailResult() {
    detailRequest.current?.abort();
    impactRequest.current?.abort();
    setDetail(null);
    setCalculationStatus(null);
    setImpactExplanation(null);
    setReadingTarget(null);
    setDetailError("");
  }

  function closeDetail(restoreFocus = false, forgetSelection = true) {
    focusDetail.current = false;
    returnToInventory.current = restoreFocus;
    inventoryReturnControl.current = document.activeElement;
    if (forgetSelection)
      setView((current) => ({
        ...current,
        selectedId: "",
        dependencyTrail: "",
      }));
    clearDetailResult();
    setCreating(false);
    if (restoreFocus && (listState === "unread" || listState === "error"))
      void readList(true);
  }

  useLayoutEffect(() => {
    if (!detail && !creating && returnToInventory.current) {
      const trigger = detailTrigger.current;
      if (
        document.activeElement !== document.body &&
        document.activeElement !== inventoryReturnControl.current
      ) {
        returnToInventory.current = false;
      } else if (trigger?.isConnected && !trigger.closest("[hidden]")) {
        returnToInventory.current = false;
        trigger.focus();
      } else if (listState !== "loading") {
        returnToInventory.current = false;
        (librarySearch.current || inventoryHeading.current)?.focus();
      }
    }
    if ((detail || creating) && focusDetail.current) {
      focusDetail.current = false;
      if (
        document.activeElement === detailOpeningFocus.current ||
        document.activeElement === document.body
      )
        detailHeading.current?.focus();
    }
  }, [detail, creating, listState]);

  async function explainImpact(bindingDigest: string) {
    if (!scope || !catalog?.functions["calculation.impact.explain"]) return;
    impactRequest.current?.abort();
    const controller = new AbortController();
    impactRequest.current = controller;
    setDetailError("");
    try {
      const explanation = await readProgram<Record<string, unknown>>(
        scope,
        "calculation.impact.explain",
        { bindingDigest, mode: "affected" },
        controller.signal,
      );
      if (isCurrent(controller)) setImpactExplanation(explanation);
    } catch (reason) {
      if (isCurrent(controller))
        setDetailError(
          reason instanceof Error
            ? reason.message
            : "Unable to explain impact.",
        );
    }
  }

  useEffect(() => {
    setStateContext(contextKey);
    setRows([]);
    setListState("unread");
    setListError("");
    focusDetail.current = false;
    returnToInventory.current = false;
    clearDetailResult();
    if (previousOwner.current !== ownerKey || !canCreate) setCreating(false);
    previousOwner.current = ownerKey;
    if (!target && view.selectedId && canRead) {
      void readDefinition(view.selectedId, true).then((result) => {
        if (
          result?.unavailable &&
          !detailRequest.current?.signal.aborted &&
          activeContext.current === contextKey
        )
          void readList(true);
      });
    } else if (canList) void readList(true);
    return () => {
      listRequest.current?.abort();
      detailRequest.current?.abort();
      impactRequest.current?.abort();
    };
  }, [contextKey, canRead, canList]);

  useEffect(() => {
    if (target) {
      setView((current) => ({ ...current, dependencyTrail: "" }));
      void readDefinition(target);
    }
  }, [
    contextKey,
    target?.definitionId,
    target?.stateToken,
    target?.digest,
    canRead,
  ]);

  const filtered = (currentState ? rows : []).filter((row) =>
    `${row.definitionId} ${row.evaluation ?? ""} ${row.target?.dimensionId ?? ""} ${row.target?.memberId ?? ""}`
      .toLocaleLowerCase()
      .includes(query.trim().toLocaleLowerCase()),
  );
  const start = Math.min(
    page * 50,
    Math.max(0, Math.ceil(filtered.length / 50) - 1) * 50,
  );
  const visible = filtered.slice(start, start + 50);

  if (!scope)
    return (
      <p role="status">Select an application to inspect calculated members.</p>
    );
  if (!catalog)
    return <p role="status">Checking calculated-member availability…</p>;
  if (!canRead)
    return (
      <p role="status">
        Calculated-member inspection is not available in the current application
        context.
      </p>
    );
  if (!currentState && !newMemberVisible)
    return (
      <section className="panel calculated-members">
        {headingActions && (
          <div className="section-heading-row">
            <Heading>Calculated members</Heading>
            {headingActions}
          </div>
        )}
        <p role="status">Loading current calculated members…</p>
      </section>
    );
  return (
    <section
      className={`panel capability-activity calculated-members${detail || creating ? " has-calculation-detail" : ""}`}
      aria-label="Calculated members"
    >
      {(inspectionParent || readingTarget) && (
        <nav
          className="calculation-inspection-return"
          aria-label="Calculation inspection return"
        >
          {inspectionParent && (
            <button type="button" onClick={returnToCalculation}>
              Back to {inspectionParent.definitionId}
            </button>
          )}
          {!detail && (
            <button
              type="button"
              onClick={() => onRequestTransition(() => closeDetail(true))}
            >
              All calculated members
            </button>
          )}
        </nav>
      )}
      <div
        className="calculated-member-library"
        hidden={Boolean(
          detail || creating || readingTarget || inspectionParent,
        )}
      >
        <div className="section-heading-row">
          <div>
            <Heading
              id="calculated-member-heading"
              ref={inventoryHeading}
              tabIndex={-1}
            >
              Calculated members
            </Heading>
          </div>
          <button
            disabled={!canList || listState === "loading"}
            onClick={() => onRequestTransition(() => void readList())}
          >
            {listState === "loading"
              ? "Refreshing…"
              : "Refresh calculated members"}
          </button>
          {canCreate && (
            <button
              onClick={() =>
                onRequestTransition(() => {
                  closeDetail();
                  detailOpeningFocus.current = document.activeElement;
                  focusDetail.current = true;
                  setCreating(true);
                })
              }
            >
              New calculated member
            </button>
          )}
          {headingActions}
        </div>
        {listError && (
          <p className="inline-error" role="alert">
            {listError}
          </p>
        )}
        {listState === "loading" && (
          <p role="status">Loading current calculated members…</p>
        )}
        {listState === "loaded" && !rows.length && (
          <div className="workspace-empty">
            <h3>No calculated members</h3>
            <p>Current definitions will appear here for inspection.</p>
          </div>
        )}
        {!canList && (
          <p className="muted-copy">
            The calculated-member inventory is not available in the current
            application context.
          </p>
        )}
        {listState === "loaded" && rows.length > 0 && (
          <>
            <div className="workspace-list-toolbar">
              <label>
                Find a calculated member
                <input
                  ref={librarySearch}
                  aria-label="Find a calculated member"
                  value={query}
                  placeholder="Definition, target or evaluation"
                  onChange={(event) => {
                    setQuery(event.target.value);
                    setPage(0);
                  }}
                />
              </label>
              <span>
                {filtered.length} of {rows.length} definitions
              </span>
            </div>
            <div
              className="react-grid-scroll"
              role="region"
              aria-label="Calculated-member inventory"
              tabIndex={0}
            >
              <table
                className="react-cube-grid"
                aria-label="Current calculated members"
              >
                <thead>
                  <tr>
                    <th>Definition</th>
                    <th>State</th>
                    <th>Execution validity</th>
                    <th>Evaluation</th>
                    <th>Target</th>
                    <th>Metadata</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((row) => (
                    <tr key={row.definitionId}>
                      <th>
                        <button
                          aria-label={`Open current ${row.definitionId}`}
                          aria-controls="calculated-member-inspector"
                          aria-expanded={
                            detail?.definitionId === row.definitionId &&
                            detail.stateToken === row.stateToken
                          }
                          onClick={(event) => {
                            detailTrigger.current = event.currentTarget;
                            onRequestTransition(() => {
                              setView((current) => ({
                                ...current,
                                dependencyTrail: "",
                              }));
                              void readDefinition({
                                definitionId: row.definitionId,
                                stateToken: row.stateToken,
                                digest: row.programDigest,
                              });
                            });
                          }}
                        >
                          {row.definitionId}
                        </button>
                      </th>
                      <td>{row.status}</td>
                      <td>{definitionAvailabilityLabel(row)}</td>
                      <td>
                        {row.evaluation ?? "Compiled details unavailable"}
                      </td>
                      <td>
                        {row.target
                          ? `${row.target.dimensionId} / ${row.target.memberId}`
                          : "Compiled details unavailable"}
                      </td>
                      <td>{row.metadataCurrent ? "Current" : "Stale"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!visible.length && (
              <p className="muted-copy">No definitions match your search.</p>
            )}
            <div className="workspace-window-controls">
              <span>
                {filtered.length
                  ? `${start + 1}–${start + visible.length} of ${filtered.length}`
                  : "0 definitions"}
              </span>
              <button
                disabled={start === 0}
                onClick={() => setPage(start / 50 - 1)}
              >
                Previous definitions
              </button>
              <button
                disabled={start + 50 >= filtered.length}
                onClick={() => setPage(start / 50 + 1)}
              >
                Next definitions
              </button>
            </div>
          </>
        )}
      </div>
      {readingTarget && <p role="status">Loading current {readingTarget}…</p>}
      {detailError && (
        <p className="inline-error" role="alert">
          {detailError}
        </p>
      )}
      {newMemberVisible && app && catalog && (
        <article aria-label="New calculated member">
          <div className="section-heading-row">
            <Heading ref={detailHeading} tabIndex={-1}>
              New calculated member
            </Heading>
            <button
              onClick={() => onRequestTransition(() => closeDetail(true))}
            >
              All calculated members
            </button>
            {headingActions}
          </div>
          <PythonDefinitionEditor
            app={app}
            catalog={catalog}
            kind="CalculatedMember"
            sourceHeading="h3"
            template={pythonDefinitionTemplates.CalculatedMember}
            onRefreshCatalog={onRefreshCatalog}
            onChanged={async (definition) => {
              if (
                activeContext.current !== contextKey ||
                !definition?.definitionId
              )
                return;
              // The committed definition is the navigation destination. A
              // catalogue refresh may cancel the reads below; its new context
              // must still reopen this destination with current authority.
              setView((current) => ({
                ...current,
                selectedId: definition.definitionId,
                detailTab: "definition",
                dependencyTrail: "",
              }));
              const rows = await readList();
              const row = rows?.find(
                (row) => row.definitionId === definition?.definitionId,
              );
              if (row)
                await readDefinition({
                  definitionId: row.definitionId,
                  stateToken: row.stateToken,
                  digest: row.programDigest,
                });
            }}
          />
        </article>
      )}
      {currentState && detail && (
        <article
          id="calculated-member-inspector"
          className="program-inspector calculated-member-inspector"
          aria-label="Calculated member detail"
        >
          <p role="status" className="sr-only">
            Calculated-member definition loaded.
          </p>
          <div className="section-heading-row">
            <Heading ref={detailHeading} tabIndex={-1}>
              {detail.definitionId}
            </Heading>
            <button
              onClick={() => onRequestTransition(() => closeDetail(true))}
            >
              All calculated members
            </button>
            {headingActions}
          </div>
          <p>
            {detail.status} · {definitionAvailabilityLabel(detail)} ·{" "}
            {detail.definitionMetadataRevision ===
            detail.currentMetadataRevision
              ? "Metadata current"
              : "Metadata changed"}
          </p>
          {detail.program ? (
            <>
              <dl className="calculated-member-facts">
                <div>
                  <dt>Target</dt>
                  <dd>
                    <code>
                      {detail.program.arguments.target.dimensionId}:
                      {detail.program.arguments.target.memberId}
                    </code>
                  </dd>
                </div>
                <div>
                  <dt>Result unit</dt>
                  <dd>{detail.program.arguments.resultUnit}</dd>
                </div>
                <div>
                  <dt>Evaluation</dt>
                  <dd>
                    {detail.program.arguments.evaluation === "dynamic"
                      ? "Calculated when requested"
                      : "Stored calculation result"}
                  </dd>
                </div>
              </dl>
              <details className="calculation-dependencies">
                <summary>
                  Dependencies · {detail.program.arguments.dependencies.length}
                </summary>
                {detail.program.arguments.dependencies.length ? (
                  <ul>
                    {detail.program.arguments.dependencies.map((dependency) => (
                      <li key={dependency.definitionId}>
                        <button
                          type="button"
                          disabled={Boolean(readingTarget)}
                          aria-label={`Open current dependency ${dependency.definitionId}`}
                          onClick={() =>
                            openDependency(dependency.definitionId)
                          }
                        >
                          {dependency.definitionId}
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p>No calculated-member dependencies.</p>
                )}
              </details>
            </>
          ) : (
            <p>
              Current compiled details are unavailable. Target, evaluation,
              result unit and dependencies cannot be inspected from this owner
              payload.
            </p>
          )}
          <div
            className="calculation-detail-tabs"
            role="tablist"
            aria-label="Calculated member views"
          >
            {(["definition", "status"] as const).map((tab, index) => (
              <button
                key={tab}
                type="button"
                role="tab"
                id={`${detailTabsId}-${tab}-tab`}
                aria-controls={`${detailTabsId}-${tab}`}
                aria-selected={detailTab === tab}
                tabIndex={detailTab === tab ? 0 : -1}
                onClick={() => setDetailTab(tab)}
                onKeyDown={(event) => {
                  const next =
                    event.key === "ArrowRight" || event.key === "ArrowLeft"
                      ? 1 - index
                      : event.key === "Home"
                        ? 0
                        : event.key === "End"
                          ? 1
                          : null;
                  if (next === null) return;
                  event.preventDefault();
                  setDetailTab(next === 0 ? "definition" : "status");
                  event.currentTarget.parentElement
                    ?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
                    [next]?.focus();
                }}
              >
                {tab === "definition" ? "Definition" : "Calculation status"}
              </button>
            ))}
          </div>
          <section
            role="tabpanel"
            id={`${detailTabsId}-definition`}
            aria-labelledby={`${detailTabsId}-definition-tab`}
            hidden={detailTab !== "definition"}
          >
            {detail.source && app && catalog ? (
              <PythonDefinitionEditor
                key={`${detail.definitionId}:${detail.stateToken}`}
                app={app}
                catalog={catalog}
                kind="CalculatedMember"
                sourceHeading="h3"
                binding={detail.source}
                definitionId={detail.definitionId}
                onRefreshCatalog={onRefreshCatalog}
                onChanged={async (definition) => {
                  const rows = await readList();
                  const row = rows?.find(
                    (row) =>
                      row.definitionId ===
                      (definition?.definitionId ?? detail.definitionId),
                  );
                  if (row)
                    await readDefinition({
                      definitionId: row.definitionId,
                      stateToken: row.stateToken,
                      digest: row.programDigest,
                    });
                }}
              />
            ) : (
              <p>This calculation has no bound Python source.</p>
            )}
          </section>
          <section
            role="tabpanel"
            id={`${detailTabsId}-status`}
            aria-labelledby={`${detailTabsId}-status-tab`}
            hidden={detailTab !== "status"}
          >
            <h3>Calculation status</h3>
            {!catalog?.functions["calculation.status.read"] ? (
              <p>Status inspection is not available to your current client.</p>
            ) : calculationStatus === null ? (
              <p role="status">
                {readingTarget
                  ? "Loading calculation status…"
                  : "Calculation status has not been read successfully."}
              </p>
            ) : calculationStatus?.rows.length ? (
              <div className="react-grid-scroll">
                <table
                  className="react-cube-grid"
                  aria-label="Calculation status"
                >
                  <thead>
                    <tr>
                      <th>Scope</th>
                      <th>Freshness</th>
                      <th>Reason</th>
                      <th>Presence</th>
                      <th>Impact</th>
                    </tr>
                  </thead>
                  <tbody>
                    {calculationStatus.rows.map((row) => (
                      <tr
                        key={`${row.bindingDigest}:${row.stage}:${row.partitionKey}`}
                      >
                        <th>{readableCalculationLabel(row.partitionKey)}</th>
                        <td>
                          {readableCalculationLabel(row.freshness)} ·{" "}
                          {readableCalculationLabel(row.coverage)}
                        </td>
                        <td>
                          {row.reasons.length
                            ? row.reasons
                                .map(readableCalculationLabel)
                                .join(", ")
                            : "None"}
                        </td>
                        <td>{readableCalculationLabel(row.presence)}</td>
                        <td>
                          <button
                            type="button"
                            onClick={() =>
                              void explainImpact(row.bindingDigest)
                            }
                          >
                            Explain affected work
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p>
                No materialized calculation scope exists for this definition.
              </p>
            )}
            {calculationStatus?.impactBarrier.pending && (
              <p role="status">
                Impact processing is pending; currentness is conservative.
              </p>
            )}
            {impactExplanation && (
              <section
                className="calculation-impact-summary"
                aria-label="Affected-work explanation"
              >
                <h4>Affected-work explanation</h4>
                <p>
                  {impactCount(impactExplanation, "affectedUnitCount") === 0
                    ? "No calculation work is currently affected."
                    : `${impactCount(impactExplanation, "affectedUnitCount") ?? "Some"} calculation ${impactCount(impactExplanation, "affectedUnitCount") === 1 ? "scope is" : "scopes are"} affected.`}
                </p>
                {impactWarnings(impactExplanation).length > 0 && (
                  <ul>
                    {impactWarnings(impactExplanation).map((warning) => (
                      <li key={warning}>{warning}</li>
                    ))}
                  </ul>
                )}
              </section>
            )}
          </section>
        </article>
      )}
    </section>
  );
}
