import {
  dataViewNavigationOwner,
  useDataViewNavigation,
} from "./data-view-navigation";
import { SavedViewLibrary } from "./SavedViewLibrary";
import { acceptCursorPage, cursorPageRequest } from "./grid-pagination";
import type { CursorPageRequest, CursorPaging } from "./grid-pagination";
import { canonicalProgramDigest } from "./canonical-program-digest";
import { RawCellEntry } from "./RawCellEntry";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type SetStateAction,
} from "react";
import {
  ApiError,
  canonicalJson,
  isApplicationAccessDenied,
  isDefiniteEffectRefusal,
  prepareAdmittedProgramEffect,
  readProgram,
  replayAdmittedEffect,
  type AdmittedEffectPacket,
} from "./api";
import {
  canCopyScenario,
  ScenarioPromotion,
  type ScenarioPromotionControl,
} from "./ScenarioPromotion";
import {
  isComparisonUnit,
  SCENARIO_COMPARISON,
  ScenarioComparison,
} from "./ScenarioComparison";
import {
  ExactMutationOutcome,
  useExactCellMutation,
} from "./exact-cell-mutation";
import type { ApplicationCatalog, ApplicationSummary, Scope } from "./types";
import type { AnalyticalRead, SavedViewContext } from "./reference-handoff";
import {
  usePreservedDraft,
  useUnsavedWork,
  type DraftRecoveryLease,
} from "./unsaved-work";
import { useStableMutationIntentKey } from "./mutation-intent";
import { gridCoordinateKey, useGridFocus } from "./grid-focus";
import { collectAllContinuations } from "./continuation";
import { activeFactDimensions } from "./metadata-data";
import { CellAccessReview } from "./CellAccessReview";
import { SupportingDetail } from "./SupportingDetail";
import { MemberSelectionDialog } from "./member-selection/MemberSelectionDialog";
import {
  canonicalCubeSelection,
  explicitMemberIds,
  type CubeSelection,
  type CubeSelector,
} from "./member-selection/selection-types";
import { selectorSummary } from "./member-selection/selection-summary";
import { GridMemberListRecovery } from "./GridMemberListRecovery";
import {
  readGridMemberNames,
  supportsMemberIdFilter,
  type GridMemberNames,
} from "./grid-member-labels";
import { useSavedViewDeleteRecovery } from "./saved-view-delete-recovery";
import { focusWhenInteractive } from "./MetadataReceiptRecovery";
import { scalarPovFromCubeSelection } from "./member-selection/selection-adapter";
import {
  canonicalGridReadLabel,
  defaultSavedViewReadSemantics,
  gridLayoutSummary,
  gridReadPlan,
  gridReadFailure,
  gridMemberListReferences,
  type GridMemberListReference,
  type GridReadPlan,
  type GridReadSemantics,
} from "./grid-read-contract";
import "./data-workspaces.css";

type Dimension = {
  dimension_id: string;
  name: string;
  model_role: string;
  status: string;
};

type Member = { member_id: string; name: string; status: string };

type ResolvedCubeRow = {
  members: Record<string, string>;
  present: boolean;
  value: string | null;
  resultUnit: string;
  origin: string;
  currentness: string;
  resultStateToken: string | null;
  lineage: unknown[];
};

type ResolvedCubePage = {
  rows: ResolvedCubeRow[];
  snapshot: { commitRevision: number };
  stages: Array<{
    stage: "input" | "materialized";
    sourceDigest: string;
    resolutionDigest?: string;
    currentness: "current" | "stale";
    definitions?: Array<{
      stageId: string;
      resultStateToken: string;
      presence: "empty" | "present";
      definitionStatus: string;
    }>;
  }>;
  presentation: {
    pageSize: number;
    suppression: { missing: boolean; zero: boolean };
    rowCount: number;
    memberOrder: Record<string, string[]>;
  };
};

type ResolvedReadStatus = "current" | "current-empty";
type CubeLayerValue = {
  present: boolean;
  value: string | null;
  unit: string | Record<string, unknown> | null;
  origin: string;
  currentness: string;
  resultStateToken: string | null;
};
type CubeViewReadPage = {
  format: "openepm-cube-view-read-v1" | "openepm-saved-view-read-v1";
  viewDigest?: string;
  requestDigest?: string;
  savedView?: { gridId: string; stateToken: string; canonicalDigest: string };
  dataSource: SavedGridDefinition["dataSource"];
  readPolicy: { semantics: "stored" | "own" };
  rows: Array<{
    members: Record<string, string>;
    values: Partial<Record<"raw" | "calculated", CubeLayerValue[]>>;
  }>;
  snapshot: {
    commitRevision: number;
    metadataRevision?: number;
    policyRevision?: number;
    securityRevision?: number;
  };
  complete: boolean;
  presentation: {
    pageSize: number;
    rowCount: number;
    memberOrder: Record<string, string[]>;
  };
  calculation?: {
    resultKey: string;
    resultStateToken: string;
    inputRevisionStatus: { matchesAtRead: boolean };
  };
};

export function layerValueText(value: CubeLayerValue) {
  if (!value.present) return "Missing";
  const unit =
    typeof value.unit === "object" && value.unit
      ? value.unit.memberId || value.unit.type || ""
      : "";
  return `${value.unit === "text" && value.value === "" ? "Empty text" : value.value}${unit ? ` ${unit}` : ""}`;
}

export function cubeViewRowsToCells(page: CubeViewReadPage): CubeCell[] {
  return page.rows.map((row) => {
    const layers = Object.entries(row.values) as Array<
      ["raw" | "calculated", CubeLayerValue[]]
    >;
    const single =
      layers.length === 1 && layers[0][1].length === 1 ? layers[0][1][0] : null;
    const text = single?.unit === "text" || !single;
    return {
      members: row.members,
      kind: text ? "text" : "numeric",
      ...(text
        ? {
            text: single
              ? single.value
              : layers
                  .map(
                    ([layer, values]) =>
                      `${layer === "raw" ? "Raw" : "Calculated"}: ${values.map(layerValueText).join(" / ")}`,
                  )
                  .join(" · "),
          }
        : { amount: single?.value }),
      lastRevision: page.snapshot.commitRevision,
      resultUnit: typeof single?.unit === "string" ? single.unit : undefined,
      origin: single?.origin,
      currentness: single?.currentness,
      resultStateToken: single?.resultStateToken,
      layerValues: row.values,
    };
  });
}

export function resolvedReadStatus(page: ResolvedCubePage): ResolvedReadStatus {
  const materializedDefinitions = page.stages.flatMap((stage) =>
    stage.stage === "materialized" ? stage.definitions || [] : [],
  );
  const certifiedEmpty =
    page.stages.length > 0 &&
    page.stages.every((stage) => stage.currentness === "current") &&
    materializedDefinitions.length > 0 &&
    materializedDefinitions.every(
      (definition) => definition.presence === "empty",
    ) &&
    page.rows.every((row) => !row.present);
  return certifiedEmpty ? "current-empty" : "current";
}

export function resolvedRowsToCells(page: ResolvedCubePage): CubeCell[] {
  return page.rows.map((row) => ({
    members: row.members,
    ...(row.resultUnit === "text"
      ? { kind: "text" as const, text: row.present ? row.value : null }
      : { kind: "numeric" as const, amount: row.present ? row.value : null }),
    lastRevision: page.snapshot.commitRevision,
    resultUnit: row.resultUnit,
    origin: row.origin,
    currentness: row.currentness,
    resultStateToken: row.resultStateToken,
    lineage: row.lineage,
  }));
}

function gridMemberComparator(
  dimensions: readonly string[],
  members: Record<string, Member[]>,
  selectorFor: (dimensionId: string) => CubeSelector | null,
  memberOrder?: Record<string, string[]>,
) {
  const ranks = dimensions.map((dimension) => {
    const selected = explicitMemberIds(selectorFor(dimension));
    const order =
      memberOrder?.[dimension] ??
      (selected.length
        ? selected
        : (members[dimension] || []).map((member) => member.member_id));
    return new Map(order.map((id, index) => [id, index]));
  });
  return (left: readonly string[], right: readonly string[]) => {
    for (let index = 0; index < dimensions.length; index += 1) {
      const a = ranks[index].get(left[index]) ?? Number.MAX_SAFE_INTEGER;
      const b = ranks[index].get(right[index]) ?? Number.MAX_SAFE_INTEGER;
      if (a !== b) return a - b;
      const fallback = String(left[index]).localeCompare(String(right[index]));
      if (fallback) return fallback;
    }
    return 0;
  };
}

export function resolvedPageCells(
  cells: CubeCell[],
  pageSize: number,
  offset: number,
): CubeCell[] {
  return cells.slice(offset, offset + pageSize);
}

export function hasResolvedNextPage(
  cells: CubeCell[],
  pageSize: number,
  offset: number,
): boolean {
  return offset + pageSize < cells.length;
}

type ResolvedBinding = {
  bindingId: string;
  stateToken: string;
  bindingDigest: string;
  stages: Array<{ stageId: string; kind: string }>;
};

export type CubeCell = {
  members: Record<string, string>;
  kind: "numeric" | "text";
  amount?: string | null;
  text?: string | null;
  changeId?: string;
  numericChangeId?: string;
  textChangeId?: string;
  lastRevision?: number;
  resultUnit?: string;
  origin?: string;
  currentness?: string;
  resultStateToken?: string | null;
  lineage?: unknown[];
  layerValues?: Partial<Record<"raw" | "calculated", CubeLayerValue[]>>;
};

type CubePage = {
  rows: CubeCell[];
  nextCursor?: string | null;
  snapshotRevision?: number;
  source?: string;
  resultKey?: string;
  resultStateToken?: string;
  inputRevisionStatus?: { matchesAtRead?: boolean };
  aggregateContext?: { accountingPolicyStatus?: string };
  contributionContext?: { accountingPolicyStatus?: string };
};

type CellEditability = {
  editable: boolean;
  reasonCode: string;
  message: string;
  policy?: unknown;
};

type SavedGridDefinition = {
  format: "openepm-cube-view-v1";
  viewId: string;
  name: string;
  selection: CubeSelection;
  layout: {
    pages: string[];
    rows: string[];
    columns: string[];
    filters: string[];
  };
  dataSource: {
    kind: "raw" | "calculated" | "combined";
    resultKey: string | null;
  };
  suppression: { missing: boolean; zero: boolean };
  pageSize: number;
};

const layoutRoles = ["rows", "columns", "pages", "filters"] as const;
type LayoutRole = (typeof layoutRoles)[number];
const layoutRoleLabels: Record<LayoutRole, string> = {
  rows: "Rows",
  columns: "Columns",
  pages: "Pages",
  filters: "Filters",
};

function swapPrimaryAxis(
  layout: SavedGridDefinition["layout"],
  role: "rows" | "columns",
  dimensionId: string,
) {
  const origin = layoutRoles.find((key) => layout[key].includes(dimensionId));
  if (!origin || !layout[role].length || layout[role][0] === dimensionId)
    return layout;
  const next = structuredClone(layout);
  const index = next[origin].indexOf(dimensionId);
  next[origin][index] = next[role][0];
  next[role][0] = dimensionId;
  return next;
}

type SavedGrid = {
  gridId: string;
  stateToken: string;
  name: string;
  definition: SavedGridDefinition;
  metadataRevision: number;
  canonicalDigest: string;
};

type PendingViewSave = {
  owner: string;
  packet: AdmittedEffectPacket;
  gridId: string;
  name: string;
  catalogueContext: string;
  componentInstance: string;
  identityGeneration: number;
  authoringVersion: number;
};

const definiteViewSaveRefusals = new Set([
  "APPLICATION_GRANT_REQUIRED",
  "APPLICATION_UNAVAILABLE",
  "APPLICATION_NOT_WRITABLE",
  "WORKSPACE_NOT_WRITABLE",
  "OPERATION_ADMISSION_EXPIRED",
  "SAVED_GRID_SCOPE_UNAVAILABLE",
  "SAVED_GRID_METADATA_STALE",
  "SAVED_GRID_METADATA_REVISION_MISMATCH",
  "SAVED_GRID_STATE_CONFLICT",
  "SAVED_GRID_STATE_TOKEN_REQUIRED",
  "SAVED_GRID_NOT_FOUND",
]);

type DimensionPage = {
  rows: Dimension[];
  nextAfterDimensionId: string | null;
  metadataRevision: number;
};

type MemberPage = {
  rows: Member[];
  nextAfterMemberId: string | null;
  metadataRevision: number;
};

export function gridDensityStorageKey(
  subject: string,
  workspaceId: string,
  applicationId: string,
) {
  return `openepm:grid-density:${encodeURIComponent(subject)}:${encodeURIComponent(workspaceId)}:${encodeURIComponent(applicationId)}`;
}

function readGridDensity(key: string): "comfortable" | "compact" {
  if (!key) return "comfortable";
  try {
    return localStorage.getItem(key) === "compact" ? "compact" : "comfortable";
  } catch {
    return "comfortable";
  }
}

function newViewId() {
  return `view-${globalThis.crypto.randomUUID()}`;
}

export function buildScanArguments(
  members: Record<string, string>,
  limit: number,
  cursor?: string | null,
  suppression: { missing: boolean; zero: boolean } = {
    missing: true,
    zero: false,
  },
) {
  return cursor
    ? { cursor }
    : {
        members,
        limit,
        includeMissing: !suppression.missing,
        includeZero: !suppression.zero,
      };
}

export function resolvedGridProgram(
  dimensions: Dimension[],
  members: Record<string, Member[]>,
  pov: Record<string, string>,
  metadataRevision: number,
  source:
    | { semantics: "own" }
    | {
        semantics: "effective";
        bindingId: string;
        bindingStateToken: string;
        hierarchies: never[];
      },
  savedSelection?: unknown,
  presentation: {
    pageSize: number;
    suppression: { missing: boolean; zero: boolean };
  } = { pageSize: 100, suppression: { missing: false, zero: false } },
  dimensionSelectors: Record<string, CubeSelector> = {},
) {
  const selection: CubeSelection = savedSelection
    ? (canonicalCubeSelection(savedSelection), savedSelection as CubeSelection)
    : {
        format: "openepm-cube-selection-v1",
        metadataRevision,
        dimensions: dimensions.map((dimension) => ({
          dimensionId: dimension.dimension_id,
          include:
            dimensionSelectors[dimension.dimension_id] ||
            (pov[dimension.dimension_id]
              ? { kind: "member", memberId: pov[dimension.dimension_id] }
              : {
                  kind: "members",
                  memberIds: (members[dimension.dimension_id] || []).map(
                    (member) => member.member_id,
                  ),
                }),
          exclude: null,
        })),
      };
  return {
    languageVersion: 2,
    function: "facts.cube.resolved.read",
    arguments: {
      format: "openepm-resolved-cube-read-v1",
      selection,
      source,
      outputGrain: dimensions.map((dimension) => dimension.dimension_id),
      freshness: "current",
      // A normal current read must never silently substitute a dynamic
      // calculation for a stale governed result. The server returns
      // CALCULATION_REQUIRED and the user can run the declared workflow.
      dynamicFallback: false,
      delivery: "direct",
      presentation,
      limits: { maxRows: 500, maxSourceRows: 100_000, timeoutMs: 30_000 },
    },
  };
}

export function savedGridListArguments(
  afterGridId?: string | null,
  expectedCollectionToken?: string,
) {
  return afterGridId
    ? { limit: 100, afterGridId, expectedCollectionToken }
    : { limit: 100 };
}

export function collectAnalyzeDimensions(
  readPage: (
    cursor: string | null,
    revision?: number,
  ) => Promise<DimensionPage>,
) {
  let revision: number | undefined;
  return collectAllContinuations<DimensionPage, Dimension>({
    label: "Analyze dimensions",
    readPage: async (cursor) => {
      const page = await readPage(cursor, revision);
      revision = page.metadataRevision;
      return page;
    },
    rows: (page) => page.rows,
    nextCursor: (page) => page.nextAfterDimensionId,
    rowIdentity: (row) => row.dimension_id,
    consistencyIdentity: (page) => page.metadataRevision,
  });
}

export function collectAnalyzeMembers(
  readPage: (cursor: string | null, revision?: number) => Promise<MemberPage>,
) {
  let revision: number | undefined;
  return collectAllContinuations<MemberPage, Member>({
    label: "Analyze members",
    readPage: async (cursor) => {
      const page = await readPage(cursor, revision);
      revision = page.metadataRevision;
      return page;
    },
    rows: (page) => page.rows,
    nextCursor: (page) => page.nextAfterMemberId,
    rowIdentity: (row) => row.member_id,
    consistencyIdentity: (page) => page.metadataRevision,
  });
}

type SavedGridPage = {
  grids: SavedGrid[];
  nextAfterGridId: string | null;
  collectionToken: string;
};

export function collectSavedGrids(
  readPage: (cursor: string | null) => Promise<SavedGridPage>,
) {
  return collectAllContinuations<SavedGridPage, SavedGrid>({
    label: "Saved grids",
    readPage,
    rows: (page) => page.grids,
    nextCursor: (page) => page.nextAfterGridId,
    rowIdentity: (row) => row.gridId,
    consistencyIdentity: (page) => page.collectionToken,
  });
}

export function savedGridSaveProgram(
  gridId: string,
  definition: SavedGridDefinition,
  expectedMetadataRevision: number,
  expectedStateToken?: string,
) {
  return {
    languageVersion: 2,
    function: "grid.definition.save",
    arguments: {
      gridId,
      definition,
      expectedMetadataRevision,
      ...(expectedStateToken ? { expectedStateToken } : {}),
    },
  };
}

export function savedGridDeleteProgram(
  gridId: string,
  expectedStateToken: string,
) {
  return {
    languageVersion: 2,
    function: "grid.definition.delete",
    arguments: { gridId, expectedStateToken },
  };
}

export function canOpenSavedGrid(grid: SavedGrid) {
  const definition = grid.definition;
  if (
    !definition ||
    !definition.layout ||
    !definition.selection ||
    !definition.dataSource ||
    !definition.suppression ||
    !Array.isArray(definition.layout.pages) ||
    !Array.isArray(definition.layout.rows) ||
    !Array.isArray(definition.layout.columns) ||
    !Array.isArray(definition.layout.filters) ||
    !Array.isArray(definition.selection.dimensions) ||
    definition.selection.dimensions.some(
      (item) =>
        !item ||
        typeof item.dimensionId !== "string" ||
        !item.dimensionId ||
        !item.include ||
        typeof item.include.kind !== "string",
    ) ||
    typeof definition.suppression.missing !== "boolean" ||
    typeof definition.suppression.zero !== "boolean"
  )
    return false;
  const placed = [
    ...definition.layout.pages,
    ...definition.layout.rows,
    ...definition.layout.columns,
    ...definition.layout.filters,
  ];
  const selected = definition.selection.dimensions.map(
    (item) => item.dimensionId,
  );
  try {
    canonicalCubeSelection(definition.selection, selected);
  } catch {
    return false;
  }
  return Boolean(
    definition.format === "openepm-cube-view-v1" &&
      ["raw", "calculated", "combined"].includes(definition.dataSource.kind) &&
      definition.viewId === grid.gridId &&
      definition.name === grid.name &&
      definition.selection.format === "openepm-cube-selection-v1" &&
      definition.selection.metadataRevision === grid.metadataRevision &&
      definition.layout.rows.length &&
      definition.layout.columns.length &&
      placed.length === selected.length &&
      new Set(placed).size === placed.length &&
      new Set(selected).size === selected.length &&
      placed.every((dimension) => selected.includes(dimension)) &&
      Number.isInteger(definition.pageSize) &&
      definition.pageSize >= 1 &&
      definition.pageSize <= 500 &&
      (definition.dataSource.kind === "raw"
        ? definition.dataSource.resultKey === null
        : Boolean(definition.dataSource.resultKey?.trim())),
  );
}

function savedGridPointOfView(definition: SavedGridDefinition) {
  return scalarPovFromCubeSelection(definition.selection, [
    ...definition.layout.pages,
    ...definition.layout.filters,
  ]);
}

export function currentSavedGridDefinition(
  gridId: string,
  name: string,
  dimensions: Dimension[],
  members: Record<string, Member[]>,
  metadataRevision: number,
  rows: string[],
  columns: string[],
  pov: Record<string, string>,
  dimensionSelectors: Record<string, CubeSelector> = {},
): SavedGridDefinition {
  return {
    format: "openepm-cube-view-v1",
    viewId: gridId,
    name,
    selection: {
      format: "openepm-cube-selection-v1",
      metadataRevision,
      dimensions: dimensions.map((dimension) => ({
        dimensionId: dimension.dimension_id,
        include:
          dimensionSelectors[dimension.dimension_id] ||
          (pov[dimension.dimension_id]
            ? { kind: "member", memberId: pov[dimension.dimension_id] }
            : {
                kind: "members",
                memberIds: (members[dimension.dimension_id] || []).map(
                  (member) => member.member_id,
                ),
              }),
        exclude: null,
      })),
    },
    layout: {
      pages: [],
      rows: [...rows],
      columns: [...columns],
      filters: dimensions
        .map((dimension) => dimension.dimension_id)
        .filter(
          (dimension) =>
            !rows.includes(dimension) && !columns.includes(dimension),
        ),
    },
    dataSource: { kind: "raw", resultKey: null },
    suppression: { missing: false, zero: false },
    pageSize: 100,
  };
}

export function buildWritebackProgram(
  kind: "numeric" | "text",
  operation: "set" | "add" | "clear",
  coordinate: Record<string, string>,
  value: string,
  expectedChangeId: string,
) {
  const mutation: Record<string, unknown> = {
    coordinate,
    op: operation,
    expectedChangeId,
  };
  if (operation !== "clear")
    mutation.value =
      kind === "numeric"
        ? { type: "AmountLiteral", decimal: value }
        : { type: "TextLiteral", text: value };
  return {
    languageVersion: 2,
    function: kind === "numeric" ? "facts.numeric.batch" : "facts.text.batch",
    arguments: { mutations: [mutation] },
  };
}

export function gridKeyTarget(
  key: string,
  row: number,
  column: number,
  rowCount: number,
  columnCount: number,
) {
  const next = { row, column };
  if (key === "ArrowUp") next.row = Math.max(0, row - 1);
  else if (key === "ArrowDown") next.row = Math.min(rowCount - 1, row + 1);
  else if (key === "ArrowLeft") next.column = Math.max(0, column - 1);
  else if (key === "ArrowRight")
    next.column = Math.min(columnCount - 1, column + 1);
  else if (key === "Home") next.column = 0;
  else if (key === "End") next.column = Math.max(0, columnCount - 1);
  else return null;
  return next;
}

function moveGridFocus(
  event: KeyboardEvent<HTMLButtonElement>,
  row: number,
  column: number,
  rowCount: number,
  columnCount: number,
  announce: (label: string) => void,
) {
  const target = gridKeyTarget(event.key, row, column, rowCount, columnCount);
  if (!target) return;
  event.preventDefault();
  const next = event.currentTarget
    .closest("table")
    ?.querySelector<HTMLButtonElement>(
      `[data-grid-row="${target.row}"][data-grid-column="${target.column}"]`,
    );
  if (!next || next === event.currentTarget) return;
  next.focus();
  const label = next.getAttribute("aria-label");
  if (label && document.activeElement === next) announce(label);
}

async function readAllDimensions(scope: Scope, signal: AbortSignal) {
  const collected = await collectAnalyzeDimensions(
    (afterDimensionId, expectedMetadataRevision) =>
      readProgram(
        scope,
        "metadata.dimension.list",
        {
          limit: 100,
          ...(afterDimensionId
            ? { afterDimensionId, expectedMetadataRevision }
            : {}),
        },
        signal,
      ),
  );
  return {
    rows: activeFactDimensions(collected.rows),
    metadataRevision: collected.finalPage.metadataRevision,
  };
}

async function readAllMembers(
  scope: Scope,
  dimension: string,
  revision: number,
  signal?: AbortSignal,
) {
  const collected = await collectAnalyzeMembers(
    (afterMemberId, expectedMetadataRevision) => {
      if (signal?.aborted)
        throw new DOMException("Member read cancelled", "AbortError");
      return readProgram(
        scope,
        "metadata.member.list",
        {
          dimension,
          limit: 100,
          expectedMetadataRevision: expectedMetadataRevision ?? revision,
          ...(afterMemberId ? { afterMemberId } : {}),
        },
        signal,
      );
    },
  );
  if (collected.finalPage.metadataRevision !== revision)
    throw new Error("Member metadata changed. Refresh the grid and try again.");
  return collected.rows.filter((item) => item.status === "Active");
}

export function cellValue(cell?: CubeCell) {
  if (!cell) return "—";
  if (cell.kind === "numeric") return cell.amount ?? "—";
  if (cell.text === null || cell.text === undefined) return "—";
  return cell.text === "" ? "“”" : cell.text;
}

// Spacing belongs to presentation. The text nodes retain every original digit,
// sign and decimal place for selection, accessibility and exact inspection.
export function ExactGridNumber({ value }: { value: string }) {
  const parts = /^([+-]?)(\d+)(\.\d+)?$/.exec(value);
  if (!parts) return <>{value}</>;
  const groups: string[] = [];
  let offset = parts[2].length % 3 || 3;
  groups.push(parts[2].slice(0, offset));
  for (; offset < parts[2].length; offset += 3)
    groups.push(parts[2].slice(offset, offset + 3));
  return (
    <span className="grid-exact-number">
      {parts[1]}
      {groups.map((group, index) => (
        <span className="grid-digit-group" key={index}>
          {group}
        </span>
      ))}
      {parts[3] || ""}
    </span>
  );
}

export function GridCellValue({ cell }: { cell?: CubeCell }) {
  if (cell?.layerValues && cellPresence(cell) === "Separate source values") {
    return (
      <span className="grid-source-values">
        {Object.entries(cell.layerValues).map(([layer, values]) => (
          <span className="grid-source-layer" key={layer}>
            <span className="grid-source-name">
              {layer === "raw" ? "Raw" : "Calculated"}:{" "}
            </span>
            <span className="grid-source-value">
              {values?.map((value, index) => {
                const numeric =
                  value.present &&
                  value.unit !== "text" &&
                  typeof value.value === "string";
                const text = layerValueText(value);
                return (
                  <span
                    className="grid-layer-item"
                    data-kind={numeric ? "numeric" : "text"}
                    key={index}
                  >
                    {numeric ? (
                      <>
                        <ExactGridNumber value={value.value!} />
                        {text.slice(value.value!.length)}
                      </>
                    ) : (
                      text
                    )}
                  </span>
                );
              })}
            </span>
          </span>
        ))}
      </span>
    );
  }
  return cell?.kind === "numeric" && typeof cell.amount === "string" ? (
    <ExactGridNumber value={cell.amount} />
  ) : cell?.kind === "text" ? (
    <span className="grid-text-preview">{cellValue(cell)}</span>
  ) : (
    <>{cellValue(cell)}</>
  );
}

export function cellClass(cell?: CubeCell) {
  if (!cell) return "missing";
  if (cell.kind === "text" && cell.text === "") return "empty-text";
  if (cell.kind === "numeric" && /^[-+]?0(?:\.0+)?$/.test(cell.amount || ""))
    return "zero";
  return cell.kind === "text" ? "text" : "numeric";
}

export function cellPresence(cell: CubeCell) {
  if (
    cell.layerValues &&
    (Object.keys(cell.layerValues).length > 1 ||
      Object.values(cell.layerValues).some(
        (values) => (values?.length || 0) > 1,
      ))
  )
    return "Separate source values";
  if (cell.kind === "text") {
    if (typeof cell.text !== "string") return "Missing";
    return cell.text === "" ? "Present empty text" : "Present text";
  }
  if (typeof cell.amount !== "string" || cell.amount === "") return "Missing";
  return /^[-+]?0(?:\.0+)?$/.test(cell.amount)
    ? "Present numeric zero"
    : "Present numeric";
}

function cellAccessibleName(members: Record<string, string>, cell?: CubeCell) {
  const coordinate = Object.entries(members)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([dimension, member]) => `${dimension} ${member}`)
    .join(", ");
  const presence = cell ? cellPresence(cell) : "Missing";
  const value =
    presence === "Missing" || presence === "Present empty text"
      ? presence
      : presence === "Present text"
        ? `Text ${cellValue(cell)}`
        : cellValue(cell);
  return `${coordinate}. ${value}`;
}

export function Analyze({
  app,
  catalog,
  index,
  subject,
  targetViewId,
  targetViewDigest,
  targetAnalyticalRead,
  interactionBlocked = false,
  onViewContextChange,
  onOpenSavedView,
  onLeaveSavedView,
  onSavedView,
  onRefreshCatalog,
  onOpenMemberLists,
  onRequestTransition = (action) => action(),
}: {
  app?: ApplicationSummary;
  catalog: ApplicationCatalog | null;
  index: number;
  subject: string;
  targetViewId?: string;
  targetViewDigest?: string;
  targetAnalyticalRead?: AnalyticalRead;
  interactionBlocked?: boolean;
  onViewContextChange?: (context: SavedViewContext | null) => void;
  onOpenSavedView?: (
    view: Pick<SavedViewContext, "viewId" | "analyticalRead">,
  ) => void;
  onLeaveSavedView?: () => void;
  onSavedView?: (
    view: Pick<SavedViewContext, "viewId" | "analyticalRead">,
  ) => boolean;
  onOpenMemberLists?: (
    reference?: GridMemberListReference,
    returnView?: SavedViewContext,
  ) => void;
  onRefreshCatalog?: (
    signal?: AbortSignal,
    background?: boolean,
  ) => Promise<ApplicationCatalog>;
  onRequestTransition?: (action: () => void) => void;
}) {
  const scope = app
    ? { workspaceId: app.workspaceId, applicationId: app.applicationId }
    : null;
  const catalogueContext = dataViewNavigationOwner(app, catalog, subject);
  const viewPrincipalContext = JSON.stringify([
    app?.workspaceId,
    app?.applicationId,
    subject,
    catalog?.applicationAccess.issuer,
  ]);
  const currentCatalogueContext = useRef(catalogueContext);
  currentCatalogueContext.current = catalogueContext;
  const scenarioCopyControl = useRef<ScenarioPromotionControl>(null);
  const [metadataSnapshot, setMetadataSnapshot] = useState<{
    context: string;
    rows: Dimension[];
    metadataRevision: number;
  } | null>(null);
  const dimensions =
    metadataSnapshot?.context === catalogueContext ? metadataSnapshot.rows : [];
  const metadataRevision =
    metadataSnapshot?.context === catalogueContext
      ? metadataSnapshot.metadataRevision
      : null;
  const [rowDimension, setRowDimension] = useState("");
  const [columnDimension, setColumnDimension] = useState("");
  const [layoutOpen, setLayoutOpen] = useState(false);
  const layoutHeading = useRef<HTMLHeadingElement | null>(null);
  useLayoutEffect(() => {
    if (layoutOpen) layoutHeading.current?.focus();
  }, [layoutOpen]);
  const [pov, setPov] = useState<Record<string, string>>({});
  const [povDialogDimensionId, setPovDialogDimensionId] = useState("");
  const [axisDialogDimensionId, setAxisDialogDimensionId] = useState("");
  const [axisSelections, setAxisSelections] = useState<
    Record<string, CubeSelector>
  >({});
  const [axisSelectionSummaries, setAxisSelectionSummaries] = useState<
    Record<string, string>
  >({});
  const memberContext = JSON.stringify([
    catalogueContext,
    app?.workspaceId,
    app?.applicationId,
    subject,
    metadataRevision,
    catalog?.revisions.metadata,
    catalog?.revisions.policy,
    catalog?.revisions.security,
    catalog?.applicationAccess.role,
  ]);
  const memberContextRef = useRef(memberContext);
  memberContextRef.current = memberContext;
  const [memberCache, setMemberCache] = useState<{
    context: string;
    rows: Record<string, Member[]>;
    names?: GridMemberNames;
  } | null>(null);
  const memberCatalog = useMemo(
    () => (memberCache?.context === memberContext ? memberCache.rows : {}),
    [memberCache, memberContext],
  );
  const [rows, setRows] = useState<CubeCell[]>([]);
  const [cursorPaging, setCursorPaging] = useState<CursorPaging | null>(null);
  // Failed reads discard values and signed cursors. Only a page ordinal may
  // survive for a retry within the same read intent and authority context.
  const gridPageRetry = useRef<{ context: string; index: number } | null>(null);
  const [resolvedPage, setResolvedPage] = useState<{
    cells: CubeCell[];
    pageSize: number;
    offset: number;
    memberOrder: Record<string, string[]>;
  } | null>(null);
  const [source, setSource] = useState("");
  const [resolvedStatus, setResolvedStatus] =
    useState<ResolvedReadStatus | null>(null);
  // A loading catalogue is not evidence that the resolved read is unavailable.
  // Initialize once per application when discovery arrives; later refreshes
  // must preserve the selected policy, including an explicit unavailable one.
  const [selectedReadSemantics, setReadSemantics] =
    useState<GridReadSemantics | null>(null);
  const groupAssignedGrid =
    catalog?.applicationAccess.authorizationModel === "group_assignments";
  const defaultReadSemantics: GridReadSemantics = groupAssignedGrid
    ? "stored"
    : catalog?.functions["facts.cube.resolved.read"]
      ? "own"
      : "stored";
  const readSemantics = groupAssignedGrid
    ? "stored"
    : (selectedReadSemantics ?? defaultReadSemantics);
  const [completedRead, setCompletedRead] = useState<{
    context: string;
    plan: GridReadPlan;
  } | null>(null);
  const gridReadController = useRef<{
    context: string;
    controller: AbortController;
    pending: boolean;
  } | null>(null);
  const gridReadVersion = useRef(0);
  const layoutSuggestionController = useRef<{
    context: string;
    controller: AbortController;
  } | null>(null);
  const layoutSuggestionVersion = useRef(0);
  const [resolvedBindingId, setResolvedBindingId] = useState("");
  const [resolvedBindingStateToken, setResolvedBindingStateToken] =
    useState("");
  const [resolvedBindings, setResolvedBindings] = useState<ResolvedBinding[]>(
    [],
  );
  const [bindingReadPending, setBindingReadPending] = useState(false);
  const [gridBusy, setBusy] = useState(false);
  const [readInProgress, setReadInProgress] = useState(false);
  const [cellReadBusy, setCellReadBusy] = useState(false);
  const busy = gridBusy || cellReadBusy;
  const [errorRecord, setErrorRecord] = useState<{
    context: string;
    value: string;
    readContext?: string;
    code?: string;
  } | null>(null);
  const error =
    errorRecord?.context === catalogueContext ? errorRecord.value : "";
  const setError = (value: string) =>
    setErrorRecord({ context: catalogueContext, value });
  const modelUpdateFocus = useRef<{
    definition: string;
    owner: string;
    trigger: HTMLElement;
  } | null>(null);
  const [selectedCell, setSelectedCell] = useState<CubeCell | null>(null);
  const [detailTarget, setDetailTarget] = useState<{
    context: string;
    coordinate: Record<string, string>;
    origin: HTMLButtonElement;
  } | null>(null);
  const detailReturn = useRef<{
    origin: HTMLButtonElement;
    from: Element | null;
  } | null>(null);
  const [cellInspectorOpening, setCellInspectorOpening] = useState(0);
  const cellInspectorHeading = useRef<HTMLHeadingElement | null>(null);
  const cellTrigger = useRef<HTMLButtonElement | null>(null);
  const cellReturn = useRef<HTMLButtonElement | null>(null);
  const copyReturn = useRef(false);
  const cellReadVersion = useRef(0);
  const cellReadController = useRef<AbortController | null>(null);
  const activeScopeKey = `${app?.workspaceId || ""}:${app?.applicationId || ""}`;
  const activeScope = useRef(activeScopeKey);
  activeScope.current = activeScopeKey;
  useEffect(() => {
    cellInspectorHeading.current?.focus({
      preventScroll: window.innerWidth > 1240,
    });
  }, [cellInspectorOpening]);
  useEffect(() => {
    if (!selectedCell) return;
    const compact = window.matchMedia("(max-width: 1240px)");
    const changed = () => {
      const heading = cellInspectorHeading.current;
      const active = document.activeElement;
      if (
        compact.matches &&
        heading &&
        (active === document.body ||
          heading.closest(".analyze-page")?.contains(active)) &&
        !heading.closest(".cell-inspection-column")?.contains(active)
      )
        heading.focus();
    };
    compact.addEventListener("change", changed);
    return () => compact.removeEventListener("change", changed);
  }, [Boolean(selectedCell)]);
  useEffect(
    () => () => {
      cellReadVersion.current += 1;
      cellReadController.current?.abort();
    },
    [activeScopeKey],
  );
  const [writeKind, setWriteKind] = useState<"numeric" | "text">("numeric");
  const [writeOperation, setWriteOperation] = useState<"set" | "add" | "clear">(
    "set",
  );
  const [writeValue, setWriteValue] = useState("");
  const [writeTouched, setWriteTouched] = useState(false);
  const [resolvedChangeIds, setResolvedChangeIds] = useState({
    numeric: "",
    text: "",
  });
  const expectedChangeId = resolvedChangeIds[writeKind];
  const [cellResolved, setCellResolved] = useState(false);
  const [cellEditability, setCellEditability] =
    useState<CellEditability | null>(null);

  const [inspectorSnapshot, setInspectorSnapshot] = useState<number | null>(
    null,
  );
  const [savedGrids, setSavedGrids] = useState<SavedGrid[]>([]);
  const [savedGridsRead, setSavedGridsRead] = useState(false);
  const [savedGridsLoading, setSavedGridsLoading] = useState(false);
  const [savedGridsError, setSavedGridsError] = useState("");
  const [savedGridsAccessFailed, setSavedGridsAccessFailed] = useState(false);
  const [savedGridsContext, setSavedGridsContext] = useState("");
  const canReadSavedGrids = Boolean(catalog?.functions["grid.definition.list"]);
  const savedGridReadKey = catalogueContext;
  const currentSavedGridReadKey = useRef(savedGridReadKey);
  currentSavedGridReadKey.current = savedGridReadKey;
  const savedGridReadController = useRef<AbortController | null>(null);
  const savedGridReadVersion = useRef(0);
  const currentSavedGrids =
    savedGridsContext === savedGridReadKey ? savedGrids : [];
  const currentSavedGridsRead =
    savedGridsContext === savedGridReadKey && savedGridsRead;
  const currentSavedGridsError =
    savedGridsContext === savedGridReadKey ? savedGridsError : "";
  const readingSavedGrids =
    canReadSavedGrids &&
    (savedGridsLoading || savedGridsContext !== savedGridReadKey);
  const [navigationMemory, setNavigationMemory] =
    useDataViewNavigation(catalogueContext);
  const selectedSavedGrid = navigationMemory.selectedId;
  const setSelectedSavedGrid = (update: SetStateAction<string>) =>
    setNavigationMemory((current) => ({
      ...current,
      selectedId:
        typeof update === "function" ? update(current.selectedId) : update,
    }));
  // Retain only a navigation reference. Current catalogue and data reads own
  // the result; never keep cells, definitions, drafts or execution state here.
  const navigationReturn = useRef({
    owner: catalogueContext,
    value: navigationMemory,
    done: false,
  });
  if (navigationReturn.current.owner !== catalogueContext)
    navigationReturn.current = {
      owner: catalogueContext,
      value: navigationMemory,
      done: false,
    };
  const [viewLibraryOpen, setViewLibraryOpen] = useState(true);
  const [memberLabelMode, setMemberLabelMode] = useState<"name" | "code">(
    "name",
  );
  const memberNames = useMemo(() => {
    const names =
      memberCache?.context === memberContext ? memberCache.names : {};
    return {
      ...names,
      ...Object.fromEntries(
        Object.entries(memberCatalog).map(([dimensionId, members]) => [
          dimensionId,
          Object.fromEntries(
            members.map((member) => [member.member_id, member.name]),
          ),
        ]),
      ),
    };
  }, [memberCatalog, memberCache, memberContext]);
  const gridMemberName = (dimensionId: string, memberId: string) =>
    memberNames[dimensionId]?.[memberId] || memberId;
  const gridMemberLabel = (dimensionId: string, memberId: string) =>
    memberLabelMode === "name"
      ? gridMemberName(dimensionId, memberId)
      : memberId;
  const [savedGridId, setSavedGridId] = useState("");
  const [savedGridName, setSavedGridName] = useState("");
  const [savedGridBaseline, setSavedGridBaseline] = useState<{
    gridId: string;
    stateToken: string;
  } | null>(null);
  const currentSavedGridBaseline = useRef(savedGridBaseline);
  currentSavedGridBaseline.current = savedGridBaseline;
  const [viewComponentInstance] = useState(() => crypto.randomUUID());
  const currentSavedGridId = useRef(savedGridId);
  currentSavedGridId.current = savedGridId;
  const viewIdentityGeneration = useRef(0);
  const [savedGridTouched, setSavedGridTouched] = useState(false);
  const [viewNamingOpen, setViewNamingOpen] = useState(false);
  const [savedGridResult, setSavedGridResult] = useState("");
  const [pendingViewSave, setPendingViewSave] =
    useState<PendingViewSave | null>(null);
  const viewSaveOwner = JSON.stringify([
    catalog?.applicationAccess.issuer,
    subject,
  ]);
  const currentPendingViewSave =
    pendingViewSave?.owner === viewSaveOwner &&
    pendingViewSave.packet.body.workspaceId === scope?.workspaceId &&
    pendingViewSave.packet.body.applicationId === scope?.applicationId
      ? pendingViewSave
      : null;
  const viewSaveRecovery = usePreservedDraft(
    scope?.workspaceId || "none",
    scope?.applicationId || "none",
    "grid-view-save-recovery",
    "Unconfirmed saved view",
    Boolean(currentPendingViewSave),
    { pending: currentPendingViewSave },
    (draft) => setPendingViewSave(draft.pending),
  );
  const viewLibraryButton = useRef<HTMLButtonElement | null>(null);
  const saveViewDetails = useRef<HTMLDetailsElement | null>(null);
  const saveViewNameInput = useRef<HTMLInputElement | null>(null);
  const viewMutationSequence = useRef(0);
  const pendingViewMutation = useRef<number | null>(null);
  useEffect(() => {
    // The departed authority's effect can still finish on the server. Release
    // its presentation lock without letting that callback settle a new request.
    if (pendingViewMutation.current !== null) {
      pendingViewMutation.current = null;
      setBusy(false);
    }
  }, [catalogueContext]);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      gridReadController.current?.controller.abort();
      gridReadController.current = null;
      layoutSuggestionController.current?.controller.abort();
      layoutSuggestionController.current = null;
    };
  }, []);
  const [openedGridDefinition, setOpenedGridDefinition] =
    useState<SavedGridDefinition | null>(null);
  const layoutControls = useRef(new Map<string, HTMLSelectElement>());
  const layoutFocus = useRef<{
    dimensionId: string;
    previous: Element | null;
  } | null>(null);
  useEffect(() => {
    const pending = layoutFocus.current;
    layoutFocus.current = null;
    if (
      pending &&
      (document.activeElement === document.body ||
        document.activeElement === pending.previous)
    )
      layoutControls.current.get(pending.dimensionId)?.focus();
  }, [openedGridDefinition?.layout]);
  const requestedViewContext = JSON.stringify({
    targetViewId,
    targetViewDigest,
    targetAnalyticalRead,
  });
  const linkedViewRead = useRef<AbortController | null>(null);
  const previousLinkedView = useRef<{
    request: string;
    principal: string;
  } | null>(null);
  const [changedLinkedView, setChangedLinkedView] = useState<{
    request: string;
    authority: string;
    grid: SavedGrid;
  } | null>(null);
  const [openedGridReference, setOpenedGridReference] = useState<{
    viewId: string;
    viewDigest: string;
    stateToken: string;
    owner: string;
    definition: string;
    authority: string;
    requestedContext: string;
  } | null>(null);
  const [pendingGridRead, setPendingGridRead] = useState<{
    sequence: number;
    kind: "open" | "apply" | "selection" | "access";
    intent?: string;
    catalogueContext: string;
    gridId?: string;
    digest?: string;
    definition?: string;
  } | null>(null);
  const accessRetry = useRef<{
    intent: string;
    controller: AbortController;
  } | null>(null);
  const [checkingAccessIntent, setCheckingAccessIntent] = useState<
    string | null
  >(null);
  const [accessCheckResult, setAccessCheckResult] = useState<{
    intent: string;
    message: string;
  } | null>(null);
  const gridReadSequence = useRef(0);
  const consumedGridRead = useRef(0);
  const [calculationContext, setCalculationContext] = useState<{
    resultKey: string;
    resultStateToken: string;
    inputsMatch: boolean;
    accountingStatus?: string;
  } | null>(null);
  const densityStorageKey =
    app && subject
      ? gridDensityStorageKey(subject, app.workspaceId, app.applicationId)
      : "";
  const [gridDensity, setGridDensity] = useState<"comfortable" | "compact">(
    () => readGridDensity(densityStorageKey),
  );
  const mutationIntentKey = useStableMutationIntentKey("grid-ui");
  useUnsavedWork(
    `analyze:${app?.workspaceId || "none"}:${app?.applicationId || "none"}`,
    "Unsaved grid writeback or definition",
    Boolean((selectedCell && writeTouched) || savedGridTouched),
  );
  useEffect(() => {
    setGridDensity(readGridDensity(densityStorageKey));
  }, [densityStorageKey]);

  function toggleGridDensity() {
    const next = gridDensity === "compact" ? "comfortable" : "compact";
    setGridDensity(next);
    if (!densityStorageKey) return;
    try {
      localStorage.setItem(densityStorageKey, next);
    } catch {
      // A display preference must never block the governed grid.
    }
  }

  useEffect(() => {
    setMetadataSnapshot(null);
    setRows([]);
    setRowDimension("");
    setColumnDimension("");
    setMemberCache(null);
    setSource("");
    setResolvedStatus(null);
    setReadSemantics(null);
    setResolvedBindingId("");
    setResolvedBindingStateToken("");
    setResolvedBindings([]);
    setBindingReadPending(false);
    setCursorPaging(null);
    setResolvedPage(null);
    setSelectedCell(null);
    setWriteValue("");
    setWriteTouched(false);

    setResolvedChangeIds({ numeric: "", text: "" });
    setCellResolved(false);
    setCellEditability(null);
    setCellReadBusy(false);
    setBusy(false);
    setReadInProgress(false);
    setError("");
    setPov({});
    setPovDialogDimensionId("");
    setAxisDialogDimensionId("");
    setAxisSelections({});
    setAxisSelectionSummaries({});
    setSavedGrids([]);
    setViewLibraryOpen(true);
    setMemberLabelMode("name");
    setSavedGridsRead(false);
    setSavedGridId("");
    setSavedGridName("");
    setSavedGridBaseline(null);
    setSavedGridTouched(false);
    setSavedGridResult("");
    setPendingViewSave(null);
    setOpenedGridDefinition(null);
    setPendingGridRead(null);
    viewIdentityGeneration.current += 1;
    setCalculationContext(null);
  }, [app?.workspaceId, app?.applicationId]);

  useEffect(() => {
    if (catalog) setReadSemantics((current) => current ?? defaultReadSemantics);
  }, [app?.workspaceId, app?.applicationId, catalog, defaultReadSemantics]);

  useEffect(() => {
    if (!scope || !catalog?.functions["metadata.dimension.list"]) return;
    const controller = new AbortController();
    readAllDimensions(scope, controller.signal)
      .then(async (result) => {
        if (
          controller.signal.aborted ||
          currentCatalogueContext.current !== catalogueContext
        )
          return;
        if (
          onRefreshCatalog &&
          result.metadataRevision !== catalog.revisions.metadata
        ) {
          // A model edit can precede the shell's periodic catalogue read.
          // Synchronize through the server before exposing layout or pickers;
          // never splice a newer revision into an older authority snapshot.
          await onRefreshCatalog(controller.signal, true);
          return;
        }
        setMetadataSnapshot({ context: catalogueContext, ...result });
      })
      .catch((reason: Error) => {
        if (
          controller.signal.aborted ||
          currentCatalogueContext.current !== catalogueContext
        )
          return;
        if (reason.name !== "AbortError") setError(reason.message);
      });
    return () => controller.abort();
  }, [catalogueContext]);

  useEffect(() => {
    if (
      !scope ||
      readSemantics !== "effective" ||
      openedGridDefinition !== null ||
      !catalog?.functions["facts.cube.resolved.binding.list"]
    ) {
      setBindingReadPending(false);
      return;
    }
    const controller = new AbortController();
    setBindingReadPending(true);
    setResolvedBindings([]);
    setResolvedBindingId("");
    setResolvedBindingStateToken("");
    collectAllContinuations<
      { bindings: ResolvedBinding[]; nextAfterBindingId: string | null },
      ResolvedBinding
    >({
      label: "Effective bindings",
      readPage: async (cursor) => {
        controller.signal.throwIfAborted();
        const page = await readProgram<{
          bindings: ResolvedBinding[];
          nextAfterBindingId: string | null;
        }>(
          scope,
          "facts.cube.resolved.binding.list",
          { limit: 100, ...(cursor ? { afterBindingId: cursor } : {}) },
          controller.signal,
        );
        controller.signal.throwIfAborted();
        return page;
      },
      rows: (page) => page.bindings,
      nextCursor: (page) => page.nextAfterBindingId,
      rowIdentity: (binding) => binding.bindingId,
    })
      .then((value) => {
        if (controller.signal.aborted) return;
        setResolvedBindings(value.rows);
        if (value.rows[0]) {
          setResolvedBindingId(value.rows[0].bindingId);
          setResolvedBindingStateToken(value.rows[0].stateToken);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setResolvedBindings([]);
      })
      .finally(() => {
        if (!controller.signal.aborted) setBindingReadPending(false);
      });
    return () => controller.abort();
  }, [
    catalogueContext,
    readSemantics,
    Boolean(openedGridDefinition),
    Boolean(catalog?.functions["facts.cube.resolved.binding.list"]),
  ]);

  const activeRowDimensions = openedGridDefinition
    ? openedGridDefinition.layout.rows
    : rowDimension
      ? [rowDimension]
      : [];
  const activeColumnDimensions = openedGridDefinition
    ? openedGridDefinition.layout.columns
    : columnDimension
      ? [columnDimension]
      : [];
  const calculatedGrid = Boolean(
    openedGridDefinition && openedGridDefinition.dataSource.kind !== "raw",
  );
  const axisIds = useMemo(
    () => new Set([...activeRowDimensions, ...activeColumnDimensions]),
    [activeRowDimensions.join("\u0000"), activeColumnDimensions.join("\u0000")],
  );
  const povDimensions = dimensions.filter(
    (item) => !axisIds.has(item.dimension_id),
  );
  function axisSelectorFor(dimensionId: string): CubeSelector | null {
    return (
      openedGridDefinition?.selection.dimensions.find(
        (dimension) => dimension.dimensionId === dimensionId,
      )?.include ||
      axisSelections[dimensionId] ||
      null
    );
  }
  function semanticAxisSummary(dimensionId: string) {
    if (axisSelectionSummaries[dimensionId])
      return axisSelectionSummaries[dimensionId];
    const selector = axisSelectorFor(dimensionId);
    if (!selector) return "All current authorized members";
    if (selector.kind === "member") return "1 selected member";
    if (selector.kind === "members")
      return `${selector.memberIds.length} selected ${selector.memberIds.length === 1 ? "member" : "members"}`;
    if (selector.kind === "hierarchy")
      return `${selector.operator.replace("_", " ")} hierarchy selection`;
    if (selector.kind === "member_list") return "Saved member list";
    if (selector.kind === "attribute") return "Attribute-based selection";
    return "Dynamic member expression";
  }
  const currentAxisSelections = Object.fromEntries(
    [...axisIds].flatMap((dimensionId) => {
      const selector = axisSelectorFor(dimensionId);
      return selector ? [[dimensionId, selector]] : [];
    }),
  );
  const hasCustomAxisSelection = Object.keys(currentAxisSelections).length > 0;
  // Count every rendered authoring transition, including A -> B -> A. Exact
  // value equality alone cannot let an earlier acknowledgement settle a later edit.
  const viewAuthoringContext = JSON.stringify([
    catalogueContext,
    requestedViewContext,
    selectedSavedGrid,
    savedGridId,
    savedGridName,
    openedGridDefinition,
    rowDimension,
    columnDimension,
    pov,
    currentAxisSelections,
  ]);
  const viewAuthoring = useRef({ context: viewAuthoringContext, version: 0 });
  if (viewAuthoring.current.context !== viewAuthoringContext) {
    viewAuthoring.current = {
      context: viewAuthoringContext,
      version: viewAuthoring.current.version + 1,
    };
  }

  function currentViewDraft(
    definition: SavedGridDefinition,
  ): SavedGridDefinition {
    // A deliberate edit starts a new pinned intent in the editor's metadata
    // context. Opening/reading a saved view never rewrites its authored revision.
    return {
      ...definition,
      selection: {
        ...definition.selection,
        metadataRevision:
          metadataRevision ?? definition.selection.metadataRevision,
      },
    };
  }

  function applyCanonicalLayout(
    layout: SavedGridDefinition["layout"],
    focusDimension?: string,
  ) {
    if (!openedGridDefinition || layout === openedGridDefinition.layout) return;
    const version = viewAuthoring.current.version;
    const apply = () => {
      if (
        !mounted.current ||
        currentCatalogueContext.current !== catalogueContext ||
        viewAuthoring.current.version !== version
      )
        return;
      const definition = currentViewDraft({ ...openedGridDefinition, layout });
      if (focusDimension)
        layoutFocus.current = {
          dimensionId: focusDimension,
          previous: document.activeElement,
        };
      setOpenedGridDefinition(definition);
      setRowDimension(layout.rows[0]);
      setColumnDimension(layout.columns[0]);
      setPov(savedGridPointOfView(definition));
      setSavedGridTouched(true);
      setSavedGridResult("");
      setWriteTouched(false);
    };
    if (writeTouched) onRequestTransition(apply);
    else apply();
  }

  function choosePrimaryAxis(role: "rows" | "columns", dimensionId: string) {
    if (openedGridDefinition) {
      applyCanonicalLayout(
        swapPrimaryAxis(openedGridDefinition.layout, role, dimensionId),
      );
      return;
    }
    setCalculationContext(null);
    if (role === "rows") setRowDimension(dimensionId);
    else setColumnDimension(dimensionId);
    setPov((current) => {
      const next = { ...current };
      delete next[dimensionId];
      return next;
    });
  }

  function moveCanonicalAxis(
    dimensionId: string,
    source: LayoutRole,
    target: LayoutRole,
  ) {
    if (!openedGridDefinition || source === target) return;
    if (!layoutRoles.includes(target)) return;
    const layout = structuredClone(openedGridDefinition.layout);
    if (
      !layout[source].includes(dimensionId) ||
      ((source === "rows" || source === "columns") &&
        layout[source].length === 1)
    )
      return;
    layout[source] = layout[source].filter((id) => id !== dimensionId);
    layout[target].push(dimensionId);
    applyCanonicalLayout(layout, dimensionId);
  }

  function reorderCanonicalAxis(
    role: LayoutRole,
    index: number,
    direction: -1 | 1,
  ) {
    if (!openedGridDefinition) return;
    const layout = structuredClone(openedGridDefinition.layout);
    const destination = index + direction;
    if (destination < 0 || destination >= layout[role].length) return;
    [layout[role][index], layout[role][destination]] = [
      layout[role][destination],
      layout[role][index],
    ];
    applyCanonicalLayout(layout, layout[role][destination]);
  }
  // A retry may adopt fresh permissions, but never a different user, view or
  // selection. Count A → B → A edits too; equality cannot revive an old retry.
  const readSelection = JSON.stringify([
    activeScopeKey,
    subject,
    catalog?.applicationAccess.issuer,
    viewIdentityGeneration.current,
    openedGridDefinition,
    savedGridBaseline,
    rowDimension,
    columnDimension,
    pov,
    currentAxisSelections,
    readSemantics,
    resolvedBindingId,
    resolvedBindingStateToken,
  ]);
  const readIntent = useRef({ selection: readSelection, version: 0 });
  if (readIntent.current.selection !== readSelection)
    readIntent.current = {
      selection: readSelection,
      version: readIntent.current.version + 1,
    };
  const gridReadIntent = JSON.stringify([
    readIntent.current.version,
    readSelection,
  ]);
  const currentGridReadIntent = useRef(gridReadIntent);
  currentGridReadIntent.current = gridReadIntent;
  const gridReadContext = JSON.stringify([
    catalogueContext,
    metadataRevision,
    gridReadIntent,
  ]);
  useEffect(
    () => () => {
      if (accessRetry.current?.intent === gridReadIntent) {
        accessRetry.current.controller.abort();
        accessRetry.current = null;
      }
    },
    [gridReadIntent],
  );
  const activeGridReadContext = useRef(gridReadContext);
  activeGridReadContext.current = gridReadContext;
  const responseReadFailure =
    error && errorRecord?.readContext === gridReadContext
      ? gridReadFailure(errorRecord.code, error)
      : null;
  const canOpenMemberLists = Boolean(
    onOpenMemberLists && catalog?.functions["metadata.member_list.list"],
  );
  const layoutSuggestionContext = JSON.stringify([
    gridReadContext,
    dimensions.map(({ dimension_id, name, model_role, status }) => [
      dimension_id,
      name,
      model_role,
      status,
    ]),
  ]);
  const activeLayoutSuggestionContext = useRef(layoutSuggestionContext);
  activeLayoutSuggestionContext.current = layoutSuggestionContext;
  const loadedRead =
    completedRead?.context === gridReadContext ? completedRead : null;
  const readingGrid =
    gridReadController.current?.pending &&
    gridReadController.current.context === gridReadContext;
  let plannedRead: GridReadPlan | null = null;
  const currentSavedViewRead =
    (
      catalog?.functions["facts.cube.resolved.read"] as
        | { currentSavedViewRead?: string }
        | undefined
    )?.currentSavedViewRead === "openepm-saved-view-read-v1";
  const exactSavedView =
    openedGridReference &&
    openedGridDefinition &&
    savedGridBaseline &&
    openedGridReference.owner === viewPrincipalContext &&
    openedGridReference.requestedContext === requestedViewContext &&
    openedGridReference.definition === JSON.stringify(openedGridDefinition) &&
    savedGridBaseline.gridId === openedGridReference.viewId &&
    savedGridBaseline.stateToken === openedGridReference.stateToken
      ? {
          gridId: savedGridBaseline.gridId,
          stateToken: savedGridBaseline.stateToken,
          canonicalDigest: openedGridReference.viewDigest,
        }
      : undefined;
  let readUnavailable = "";
  // Group-assigned saved views require the canonical read. Its absence from
  // authorized discovery is an access restriction, not an older wire format.
  let readAccessUnavailable = Boolean(
    catalog &&
      groupAssignedGrid &&
      openedGridDefinition &&
      !catalog.functions["facts.cube.resolved.read"],
  );
  if (!readAccessUnavailable)
    try {
      plannedRead = gridReadPlan({
        view: openedGridDefinition,
        semantics: readSemantics,
        pov,
        hasNativeSelection: hasCustomAxisSelection,
        bindingId: resolvedBindingId,
        bindingStateToken: resolvedBindingStateToken,
        currentSavedViewRead,
        savedView: exactSavedView,
        canonicalViewRead:
          (
            catalog?.functions["facts.cube.resolved.read"] as
              | { canonicalViewRead?: string }
              | undefined
          )?.canonicalViewRead === "openepm-cube-view-read-v1",
      });
      if (catalog && !catalog.functions[plannedRead.function])
        readUnavailable =
          "This read is not available in the current application context.";
    } catch (reason) {
      readUnavailable =
        reason instanceof Error
          ? reason.message
          : "This view cannot be read exactly.";
    }
  if (!catalog) readUnavailable = "Checking grid availability…";
  else if (
    bindingReadPending &&
    readSemantics === "effective" &&
    !openedGridDefinition
  )
    readUnavailable = "Loading effective bindings…";
  else if (!catalog.functions["metadata.dimension.list"]) {
    readUnavailable =
      "Model metadata is not available in the current application context.";
    readAccessUnavailable = Boolean(groupAssignedGrid && openedGridDefinition);
  } else if (
    groupAssignedGrid &&
    openedGridDefinition &&
    openedGridDefinition.dataSource.kind !== "raw"
  ) {
    readAccessUnavailable = false;
    readUnavailable =
      "This application can read saved views from stored raw values only.";
  }
  if (readAccessUnavailable) readUnavailable = "View access unavailable";
  const checkingAccess =
    checkingAccessIntent === gridReadIntent ||
    (pendingGridRead?.kind === "access" &&
      pendingGridRead.intent === gridReadIntent);
  const savedViewModelChanged = Boolean(
    openedGridDefinition &&
      metadataRevision !== null &&
      openedGridDefinition.selection.metadataRevision !== metadataRevision,
  );
  const readFailure =
    readAccessUnavailable || checkingAccess
      ? gridReadFailure("APPLICATION_ACTION_REQUIRED", "")
      : responseReadFailure ||
        (savedViewModelChanged &&
        !loadedRead &&
        !(plannedRead?.kind === "canonical" && plannedRead.savedView)
          ? gridReadFailure("CUBE_SELECTION_METADATA_STALE", "")
          : null);
  const accessCheckMessage =
    accessCheckResult?.intent === gridReadIntent
      ? accessCheckResult.message
      : "";

  async function retryViewAccess() {
    if (
      !app ||
      !onRefreshCatalog ||
      interactionBlocked ||
      checkingAccess ||
      busy ||
      readInProgress ||
      accessRetry.current
    )
      return;
    const intent = gridReadIntent;
    const attempt = { intent, controller: new AbortController() };
    accessRetry.current = attempt;
    setCheckingAccessIntent(intent);
    setAccessCheckResult(null);
    const current = () =>
      mounted.current &&
      !attempt.controller.signal.aborted &&
      accessRetry.current === attempt &&
      currentGridReadIntent.current === intent;
    try {
      const fresh = await onRefreshCatalog(attempt.controller.signal, true);
      if (!current()) return;
      // The normal read effect waits for this catalogue and its metadata. Do
      // not call scan() with the old closure after refreshing permissions.
      setPendingGridRead({
        sequence: ++gridReadSequence.current,
        kind: "access",
        intent,
        catalogueContext: dataViewNavigationOwner(app, fresh, subject),
      });
    } catch (reason) {
      if (current())
        setAccessCheckResult({
          intent,
          message: `Unable to check access. ${reason instanceof Error ? reason.message : "Try again."}`,
        });
    } finally {
      if (accessRetry.current === attempt) {
        accessRetry.current = null;
        setCheckingAccessIntent(null);
      }
    }
  }
  function cancelLayoutSuggestion(expectedContext: string) {
    const pending = layoutSuggestionController.current;
    if (pending?.context !== expectedContext) return;
    layoutSuggestionVersion.current += 1;
    pending.controller.abort();
    layoutSuggestionController.current = null;
    if (mounted.current) setBusy(false);
  }
  useEffect(() => {
    const pending = layoutSuggestionController.current;
    if (
      activeLayoutSuggestionContext.current === layoutSuggestionContext &&
      pending &&
      pending.context !== layoutSuggestionContext
    )
      cancelLayoutSuggestion(pending.context);
    return () => cancelLayoutSuggestion(layoutSuggestionContext);
  }, [layoutSuggestionContext]);
  function cancelGridRead(expectedContext: string) {
    const read = gridReadController.current;
    if (read?.context !== expectedContext) return;
    gridReadVersion.current += 1;
    read.controller.abort();
    gridReadController.current = null;
    if (read.pending && mounted.current) setReadInProgress(false);
  }
  function cancelCellRead() {
    cellReadVersion.current += 1;
    cellReadController.current?.abort();
    cellReadController.current = null;
    setCellReadBusy(false);
  }
  function clearGridSnapshot() {
    cancelCellRead();
    gridPageRetry.current = null;
    setRows([]);
    setCursorPaging(null);
    setResolvedPage(null);
    setSource("");
    setResolvedStatus(null);
    setCalculationContext(null);
    setCompletedRead(null);
    setSelectedCell(null);
  }
  useEffect(() => {
    // A new-context request may already have started (or completed) at the
    // first actionable commit. Only a departed owner may be cancelled/reset.
    const read = gridReadController.current;
    if (
      activeGridReadContext.current === gridReadContext &&
      read?.context !== gridReadContext
    ) {
      if (read) cancelGridRead(read.context);
      clearGridSnapshot();
    }
    return () => cancelGridRead(gridReadContext);
  }, [gridReadContext]);
  const axisDialogInitialSelection = axisDialogDimensionId
    ? axisSelectorFor(axisDialogDimensionId)
    : null;
  const povDialogSelector = openedGridDefinition?.selection.dimensions.find(
    (dimension) => dimension.dimensionId === povDialogDimensionId,
  )?.include;
  const povDialogInitialMemberId =
    povDialogSelector?.kind === "member"
      ? povDialogSelector.memberId
      : pov[povDialogDimensionId] || "";

  async function ensureMembers(dimensionId: string, signal?: AbortSignal) {
    if (signal?.aborted)
      throw new DOMException("Member read cancelled", "AbortError");
    if (!scope || metadataRevision === null)
      throw new Error(
        "Load the current application metadata before choosing members.",
      );
    if (memberCatalog[dimensionId]) return memberCatalog[dimensionId];
    const members = await readAllMembers(
      scope,
      dimensionId,
      metadataRevision,
      signal,
    );
    if (signal?.aborted)
      throw new DOMException("Member read cancelled", "AbortError");
    if (memberContextRef.current !== memberContext)
      throw new Error(
        "The application or access changed while loading members.",
      );
    setMemberCache((current) => ({
      context: memberContext,
      names: current?.context === memberContext ? current.names : undefined,
      rows: {
        ...(current?.context === memberContext ? current.rows : {}),
        [dimensionId]: members,
      },
    }));
    return members;
  }

  async function openPovSelector(dimensionId: string) {
    setError("");
    try {
      await ensureMembers(dimensionId);
      setPovDialogDimensionId(dimensionId);
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Unable to read members for this point of view.",
      );
    }
  }

  async function openAxisSelector(dimensionId: string) {
    setError("");
    try {
      const available = await ensureMembers(dimensionId);
      if (!available.some((member) => member.status === "Active"))
        throw new Error(
          "No active authorized members are available for this axis.",
        );
      setAxisDialogDimensionId(dimensionId);
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Unable to read members for this axis.",
      );
    }
  }

  function applyAxisSelection(
    dimensionId: string,
    selector: CubeSelector,
    displaySummary: string,
  ) {
    changeGridContext(() => {
      setAxisSelections((current) => ({ ...current, [dimensionId]: selector }));
      setAxisSelectionSummaries((current) => ({
        ...current,
        [dimensionId]: displaySummary,
      }));
      setOpenedGridDefinition((current) =>
        current
          ? currentViewDraft({
              ...current,
              selection: {
                ...current.selection,
                dimensions: current.selection.dimensions.map((dimension) =>
                  dimension.dimensionId === dimensionId
                    ? { ...dimension, include: selector }
                    : dimension,
                ),
              },
            })
          : current,
      );
      setCalculationContext(null);
      if (openedGridDefinition) setSavedGridTouched(true);
      setRows([]);
      setResolvedPage(null);
      setAxisDialogDimensionId("");
      if (!layoutOpen) queueGridRead("selection");
    });
  }

  function applyPovMember(dimensionId: string, memberId: string) {
    changeGridContext(() => {
      setPov((current) => ({ ...current, [dimensionId]: memberId }));
      setOpenedGridDefinition((current) =>
        current
          ? currentViewDraft({
              ...current,
              selection: {
                ...current.selection,
                dimensions: current.selection.dimensions.map((dimension) =>
                  dimension.dimensionId === dimensionId
                    ? {
                        ...dimension,
                        include: { kind: "member", memberId },
                        exclude: null,
                      }
                    : dimension,
                ),
              },
            })
          : current,
      );
      setCalculationContext(null);
      if (openedGridDefinition) setSavedGridTouched(true);
      setPovDialogDimensionId("");
      if (!layoutOpen) queueGridRead("selection");
    });
  }

  async function suggestLayout() {
    if (!scope || dimensions.length < 2) return;
    const version = ++layoutSuggestionVersion.current;
    layoutSuggestionController.current?.controller.abort();
    const controller = new AbortController();
    const pending = { context: layoutSuggestionContext, controller };
    layoutSuggestionController.current = pending;
    const current = () =>
      mounted.current &&
      layoutSuggestionController.current === pending &&
      !controller.signal.aborted &&
      layoutSuggestionVersion.current === version &&
      activeLayoutSuggestionContext.current === layoutSuggestionContext;
    setBusy(true);
    setError("");
    try {
      const primary =
        dimensions.find((item) =>
          ["Account", "Entity"].includes(item.model_role),
        ) ||
        dimensions.find(
          (item) => !["Period", "Year", "Scenario"].includes(item.model_role),
        ) ||
        dimensions[0];
      const column =
        dimensions.find(
          (item) => item.model_role === "Period" && item !== primary,
        ) || dimensions.find((item) => item !== primary);
      if (!column)
        throw new Error("No distinct column dimension is available.");
      if (openedGridDefinition) {
        applyCanonicalLayout(
          swapPrimaryAxis(
            swapPrimaryAxis(
              openedGridDefinition.layout,
              "rows",
              primary.dimension_id,
            ),
            "columns",
            column.dimension_id,
          ),
        );
        return;
      }
      const fixed: Record<string, string> = {};
      for (const dimension of dimensions) {
        if (
          [primary.dimension_id, column.dimension_id].includes(
            dimension.dimension_id,
          )
        )
          continue;
        const members = await ensureMembers(
          dimension.dimension_id,
          controller.signal,
        );
        if (!current()) return;
        if (members[0]) fixed[dimension.dimension_id] = members[0].member_id;
      }
      if (!current()) return;
      setOpenedGridDefinition(null);
      setCalculationContext(null);
      setRowDimension(primary.dimension_id);
      setColumnDimension(column.dimension_id);
      setPov(fixed);
    } catch (reason) {
      if (!current()) return;
      setError(
        reason instanceof Error ? reason.message : "Unable to build layout",
      );
    } finally {
      if (current()) {
        layoutSuggestionController.current = null;
        setBusy(false);
      }
    }
  }

  const readSavedGrids = useCallback(
    async (preserveSelection = false) => {
      if (
        !app?.workspaceId ||
        !app.applicationId ||
        !canReadSavedGrids ||
        currentSavedGridReadKey.current !== savedGridReadKey
      )
        return;
      savedGridReadController.current?.abort();
      const controller = new AbortController();
      savedGridReadController.current = controller;
      const requestVersion = ++savedGridReadVersion.current;
      const isCurrent = () =>
        !controller.signal.aborted &&
        requestVersion === savedGridReadVersion.current &&
        currentSavedGridReadKey.current === savedGridReadKey;
      setSavedGridsContext(savedGridReadKey);
      setSavedGridsLoading(true);
      setSavedGridsError("");
      try {
        let collectionToken: string | undefined;
        const collected = await collectSavedGrids(async (afterGridId) => {
          if (!isCurrent())
            throw new DOMException("Saved view read cancelled", "AbortError");
          const page = await readProgram<SavedGridPage>(
            { workspaceId: app.workspaceId, applicationId: app.applicationId },
            "grid.definition.list",
            savedGridListArguments(afterGridId, collectionToken),
            controller.signal,
          );
          collectionToken = page.collectionToken;
          return page;
        });
        if (!isCurrent()) return;
        const grids = collected.rows;
        setSavedGrids(grids);
        setSavedGridsRead(true);
        setSavedGridsAccessFailed(false);
        if (!preserveSelection)
          setSelectedSavedGrid((current) =>
            grids.some((grid) => grid.gridId === current)
              ? current
              : grids[0]
                ? grids[0].gridId
                : "",
          );
        return grids;
      } catch (reason) {
        if (!isCurrent()) return;
        if (
          reason instanceof ApiError &&
          (reason.kind === "authorization" ||
            reason.kind === "authentication" ||
            [
              "SAVED_GRID_AUTHORIZATION_STALE",
              "SAVED_GRID_LIST_STALE",
            ].includes(reason.code))
        ) {
          setSavedGrids([]);
          setSavedGridsRead(false);
          setSelectedSavedGrid("");
          setSavedGridsAccessFailed(true);
        }
        setSavedGridsError(
          reason instanceof Error
            ? reason.message
            : "Unable to load saved views",
        );
      } finally {
        if (isCurrent()) setSavedGridsLoading(false);
      }
    },
    [app?.workspaceId, app?.applicationId, canReadSavedGrids, savedGridReadKey],
  );

  useEffect(() => {
    setSavedGrids([]);
    setSavedGridsRead(false);
    setSavedGridsError("");
    setSavedGridsLoading(false);
    setSavedGridsAccessFailed(false);
    setSavedGridsContext(savedGridReadKey);
    if (canReadSavedGrids) void readSavedGrids();
    return () => {
      savedGridReadVersion.current += 1;
      savedGridReadController.current?.abort();
    };
  }, [readSavedGrids, savedGridReadKey, canReadSavedGrids]);

  useEffect(() => {
    if (!openedGridReference || savedGridsContext !== savedGridReadKey) return;
    const unavailable =
      savedGridsAccessFailed ||
      (savedGridsRead &&
        !savedGrids.some((grid) => grid.gridId === openedGridReference.viewId));
    if (!unavailable) return;
    const read = gridReadController.current;
    if (read) cancelGridRead(read.context);
    clearGridSnapshot();
    setOpenedGridReference(null);
    setOpenedGridDefinition(null);
    setPendingGridRead(null);
    viewIdentityGeneration.current += 1;
    setReadSemantics(null);
    setResolvedBindingId("");
    setResolvedBindingStateToken("");
    setRowDimension("");
    setColumnDimension("");
    setPov({});
    setAxisSelections({});
    setAxisSelectionSummaries({});
    setSavedGridId("");
    setSavedGridName("");
    setSavedGridBaseline(null);
    setSavedGridTouched(false);
    setSavedGridResult("");
  }, [
    openedGridReference,
    savedGrids,
    savedGridsRead,
    savedGridsAccessFailed,
    savedGridsContext,
    savedGridReadKey,
  ]);

  function openSavedGrid(
    grid: SavedGrid,
    analyticalRead?: AnalyticalRead,
    navigateToCurrent = false,
  ) {
    if (!canOpenSavedGrid(grid)) {
      setError(
        "This saved definition is invalid or cannot be represented without changing its declared semantics.",
      );
      return;
    }
    if (
      groupAssignedGrid &&
      analyticalRead?.semantics !== undefined &&
      analyticalRead.semantics !== "stored"
    )
      throw new Error(
        "This application can read saved views from stored raw values only.",
      );
    const semantics =
      analyticalRead?.semantics ||
      defaultSavedViewReadSemantics(
        grid.definition.dataSource,
        Boolean(catalog?.functions["facts.cube.resolved.read"]),
        groupAssignedGrid,
      );
    if (semantics === "effective")
      throw new Error(
        "This saved-view reference cannot restore an effective binding without changing its declared source layer. Request a compatible reference.",
      );
    if (analyticalRead) {
      const restored = gridReadPlan({
        view: grid.definition,
        semantics,
        pov: {},
        hasNativeSelection: true,
        bindingId: "",
        bindingStateToken: "",
        canonicalViewRead:
          (
            catalog?.functions["facts.cube.resolved.read"] as
              | { canonicalViewRead?: string }
              | undefined
          )?.canonicalViewRead === "openepm-cube-view-read-v1",
      });
      if (!catalog?.functions[restored.function])
        throw new Error(
          "The referenced read policy is unavailable in the current application context. Request a supported reference.",
        );
    }
    const sameCurrentLocation =
      targetViewId === grid.gridId &&
      !targetViewDigest &&
      targetAnalyticalRead?.semantics === semantics;
    if (navigateToCurrent && onOpenSavedView && !sameCurrentLocation) {
      onOpenSavedView({ viewId: grid.gridId, analyticalRead: { semantics } });
      return;
    }
    if (navigateToCurrent) linkedViewRead.current?.abort();
    setChangedLinkedView(null);
    setError("");
    const fixed = savedGridPointOfView(grid.definition);
    setViewLibraryOpen(false);
    viewIdentityGeneration.current += 1;
    setOpenedGridDefinition(structuredClone(grid.definition));
    setOpenedGridReference({
      viewId: grid.gridId,
      viewDigest: grid.canonicalDigest,
      stateToken: grid.stateToken,
      owner: viewPrincipalContext,
      definition: JSON.stringify(grid.definition),
      authority: savedGridReadKey,
      requestedContext: requestedViewContext,
    });
    // Read policy is session context, not a field in the saved-view contract.
    // The visible selector is reset explicitly; no stale binding is restored.
    setReadSemantics(semantics);
    setResolvedBindingId("");
    setResolvedBindingStateToken("");
    setCalculationContext(null);
    setRowDimension(grid.definition.layout.rows[0] || "");
    setColumnDimension(grid.definition.layout.columns[0] || "");
    const savedAxes = new Set([
      ...grid.definition.layout.rows,
      ...grid.definition.layout.columns,
    ]);
    setAxisSelections(
      Object.fromEntries(
        grid.definition.selection.dimensions.flatMap((dimension) =>
          savedAxes.has(dimension.dimensionId)
            ? [[dimension.dimensionId, dimension.include]]
            : [],
        ),
      ),
    );
    setAxisSelectionSummaries({});
    setPov(fixed);
    setSavedGridId(grid.gridId);
    setSelectedSavedGrid(grid.gridId);
    setSavedGridName(grid.name);
    setSavedGridBaseline({ gridId: grid.gridId, stateToken: grid.stateToken });
    setSavedGridTouched(false);
    setPendingGridRead({
      sequence: ++gridReadSequence.current,
      kind: "open",
      catalogueContext,
      gridId: grid.gridId,
      digest: grid.canonicalDigest,
    });
    setRows([]);
    setResolvedStatus(null);
    setCursorPaging(null);
    setResolvedPage(null);
    setSelectedCell(null);
    setSavedGridResult("");
  }

  function beginNewView() {
    changeGridContext(() => {
      onLeaveSavedView?.();
      setChangedLinkedView(null);
      setError("");
      navigationReturn.current.done = true;
      setViewLibraryOpen(false);
      viewIdentityGeneration.current += 1;
      const id = newViewId();
      setOpenedGridDefinition(null);
      setPendingGridRead(null);
      setOpenedGridReference(null);
      setSavedGridBaseline(null);
      setSelectedSavedGrid("");
      setSavedGridId(id);
      setSavedGridName("");
      setSavedGridTouched(false);
      setSavedGridResult("");
      setRowDimension("");
      setColumnDimension("");
      setPov({});
      setAxisSelections({});
      setAxisSelectionSummaries({});
      setReadSemantics(defaultReadSemantics);
      clearGridSnapshot();
      saveViewDetails.current?.removeAttribute("open");
      setLayoutOpen(true);
    }, true);
  }

  function beginSaveAs() {
    if (!openedGridDefinition) return;
    changeGridContext(() => {
      onLeaveSavedView?.();
      setChangedLinkedView(null);
      setError("");
      setViewLibraryOpen(false);
      viewIdentityGeneration.current += 1;
      const id = newViewId();
      const name = `${savedGridName} copy`;
      setOpenedGridDefinition(
        currentViewDraft({
          ...structuredClone(openedGridDefinition),
          viewId: id,
          name,
        }),
      );
      setOpenedGridReference(null);
      setPendingGridRead(null);
      setSavedGridBaseline(null);
      setSelectedSavedGrid("");
      setSavedGridId(id);
      setSavedGridName(name);
      setSavedGridTouched(true);
      setSavedGridResult("");
      saveViewDetails.current?.setAttribute("open", "");
      saveViewNameInput.current?.focus();
    });
  }

  useEffect(() => {
    const prior = previousLinkedView.current;
    previousLinkedView.current = {
      request: requestedViewContext,
      principal: viewPrincipalContext,
    };
    if (!scope || !targetViewId || !catalog?.functions["grid.definition.read"])
      return;
    // A catalogue update withdraws stale read results through their existing
    // context guards. It must not replace the user's local layout/cell draft
    // or an unresolved save with another copy of the saved definition.
    if (
      prior?.request === requestedViewContext &&
      prior.principal === viewPrincipalContext &&
      (savedGridTouched ||
        writeTouched ||
        currentPendingViewSave ||
        cellMutation.pending)
    )
      return;
    // A confirmed save has already adopted this definition under current
    // authority. Canonicalizing its address must not reopen the editor and
    // overwrite a subsequent keystroke or issue a second grid read.
    if (
      prior?.request !== requestedViewContext &&
      prior?.principal === viewPrincipalContext &&
      openedGridReference?.requestedContext === requestedViewContext &&
      openedGridReference.owner === viewPrincipalContext &&
      openedGridReference.authority === savedGridReadKey &&
      openedGridReference.viewId === targetViewId &&
      !targetViewDigest &&
      openedGridReference.definition === JSON.stringify(openedGridDefinition)
    )
      return;
    const controller = new AbortController();
    linkedViewRead.current = controller;
    setChangedLinkedView(null);
    setOpenedGridReference(null);
    setOpenedGridDefinition(null);
    setRowDimension("");
    setColumnDimension("");
    setPov({});
    setAxisSelections({});
    setError("");
    readProgram<SavedGrid>(
      scope,
      "grid.definition.read",
      { gridId: targetViewId },
      controller.signal,
    )
      .then((grid) => {
        if (controller.signal.aborted) return;
        if (grid.gridId !== targetViewId)
          throw new Error(
            "The saved-view response does not match the requested view.",
          );
        if (targetViewDigest && grid.canonicalDigest !== targetViewDigest) {
          if (
            canOpenSavedGrid(grid) &&
            /^[0-9a-f]{64}$/.test(grid.canonicalDigest)
          )
            setChangedLinkedView({
              request: requestedViewContext,
              authority: savedGridReadKey,
              grid,
            });
          throw new Error(
            "This saved view has changed since it was opened. Choose its current definition from Views.",
          );
        }
        openSavedGrid(grid, targetAnalyticalRead);
      })
      .catch((reason: Error) => {
        if (!controller.signal.aborted && reason.name !== "AbortError")
          setError(reason.message);
      });
    return () => {
      controller.abort();
      if (linkedViewRead.current === controller) linkedViewRead.current = null;
    };
  }, [
    app?.workspaceId,
    app?.applicationId,
    targetViewId,
    targetViewDigest,
    JSON.stringify(targetAnalyticalRead),
    savedGridReadKey,
    Boolean(catalog?.functions["grid.definition.read"]),
  ]);

  const currentChangedLinkedView =
    changedLinkedView?.request === requestedViewContext &&
    changedLinkedView.authority === savedGridReadKey &&
    catalog?.functions["grid.definition.read"]
      ? changedLinkedView.grid
      : null;

  function openChosenView(grid: SavedGrid, analyticalRead?: AnalyticalRead) {
    changeGridContext(() => {
      try {
        openSavedGrid(grid, analyticalRead, true);
      } catch (reason) {
        setChangedLinkedView(null);
        setError(
          reason instanceof Error
            ? reason.message
            : "Unable to open this view.",
        );
      }
    }, true);
  }

  const selectedGrid = currentSavedGrids.find(
    (grid) => grid.gridId === selectedSavedGrid,
  );
  const saveBaselineToken =
    savedGridBaseline?.gridId === savedGridId
      ? savedGridBaseline.stateToken
      : undefined;
  const savedGridDefinition = openedGridDefinition
    ? {
        ...structuredClone(openedGridDefinition),
        viewId: savedGridId,
        name: savedGridName,
      }
    : currentSavedGridDefinition(
        savedGridId,
        savedGridName,
        dimensions,
        memberCatalog,
        metadataRevision || 0,
        rowDimension ? [rowDimension] : [],
        columnDimension ? [columnDimension] : [],
        pov,
        currentAxisSelections,
      );
  const configuredLayout = gridLayoutSummary(
    savedGridDefinition.layout,
    dimensions,
  );
  const shareableViewContext: SavedViewContext | null =
    openedGridReference &&
    openedGridDefinition &&
    !savedGridTouched &&
    openedGridReference.authority === savedGridReadKey &&
    openedGridReference.requestedContext === requestedViewContext &&
    openedGridReference.definition === JSON.stringify(openedGridDefinition) &&
    (openedGridDefinition.selection.metadataRevision === metadataRevision ||
      (plannedRead?.kind === "canonical" && plannedRead.savedView)) &&
    /^[0-9a-f]{64}$/.test(openedGridReference.viewDigest) &&
    plannedRead &&
    !readUnavailable &&
    readSemantics !== "effective"
      ? {
          viewId: openedGridReference.viewId,
          viewDigest: openedGridReference.viewDigest,
          analyticalRead: { semantics: readSemantics },
        }
      : null;
  const shareableViewContextKey = JSON.stringify(shareableViewContext);
  useEffect(() => {
    const returning = navigationReturn.current;
    if (returning.done) return;
    if (targetViewId || !canReadSavedGrids) {
      returning.done = true;
      return;
    }
    if (!currentSavedGridsRead && !currentSavedGridsError) return;
    returning.done = true;
    const remembered = returning.value;
    const grid = currentSavedGrids.find(
      (item) => item.gridId === remembered.viewId,
    );
    if (
      !grid ||
      grid.canonicalDigest !== remembered.viewDigest ||
      !canOpenSavedGrid(grid) ||
      (remembered.semantics !== "own" && remembered.semantics !== "stored")
    )
      return;
    try {
      openSavedGrid(grid, { semantics: remembered.semantics });
      setViewLibraryOpen(remembered.libraryOpen);
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Unable to reopen this view.",
      );
    }
  }, [
    catalogueContext,
    targetViewId,
    canReadSavedGrids,
    currentSavedGridsRead,
    currentSavedGridsError,
  ]);
  useEffect(() => {
    if (!navigationReturn.current.done) return;
    const context: SavedViewContext | null = JSON.parse(
      shareableViewContextKey,
    );
    setNavigationMemory((current) => ({
      ...current,
      viewId: context?.viewId || "",
      viewName: context ? openedGridDefinition?.name || context.viewId : "",
      viewDigest: context?.viewDigest || "",
      semantics: context?.analyticalRead.semantics || "",
      libraryOpen: viewLibraryOpen,
    }));
  }, [
    catalogueContext,
    shareableViewContextKey,
    openedGridDefinition?.name,
    viewLibraryOpen,
    currentSavedGridsRead,
    currentSavedGridsError,
  ]);
  useEffect(() => {
    onViewContextChange?.(JSON.parse(shareableViewContextKey));
  }, [shareableViewContextKey, onViewContextChange]);
  useEffect(() => () => onViewContextChange?.(null), [onViewContextChange]);
  const savedGridIdValid = /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/.test(
    savedGridId,
  );
  const savedGridNameValid = Boolean(
    savedGridName &&
      savedGridName === savedGridName.trim() &&
      savedGridName.length <= 200 &&
      ![...savedGridName].some((character) => character.charCodeAt(0) < 32),
  );
  const savedGridReady = Boolean(
    catalog?.functions["grid.definition.save"] &&
      metadataRevision &&
      savedGridIdValid &&
      savedGridNameValid &&
      savedGridDefinition.layout.rows.length &&
      savedGridDefinition.layout.columns.length,
  );

  async function adoptConfirmedViewSave(
    saved: SavedGrid,
    pending: PendingViewSave,
    sameContext: () => boolean,
    updateTrigger: HTMLElement | null = null,
  ) {
    if (
      pending.componentInstance !== viewComponentInstance ||
      pending.catalogueContext !== catalogueContext ||
      viewIdentityGeneration.current !== pending.identityGeneration
    ) {
      setSavedGridResult(`Saved ${saved.name}. Reopen it to continue editing.`);
      await readSavedGrids(true);
      return;
    }
    if (
      currentSavedGridId.current === pending.gridId &&
      saved.gridId === pending.gridId
    ) {
      setSavedGridBaseline({
        gridId: pending.gridId,
        stateToken: saved.stateToken,
      });
    }
    setSavedGridResult(`Saved ${saved.name}.`);
    // Refresh discovery without letting its default selection rewrite the
    // editor. Adopt the saved definition, reference and read together only
    // while the initiating draft and current authority still own this save.
    const refreshed = await readSavedGrids(true);
    if (
      !sameContext() ||
      viewIdentityGeneration.current !== pending.identityGeneration
    )
      return;
    if (viewAuthoring.current.version !== pending.authoringVersion) {
      setSavedGridResult(
        `Saved ${saved.name}. Your newer view edits are still unsaved.`,
      );
      return;
    }
    const current = refreshed?.find((grid) => grid.gridId === pending.gridId);
    if (!current) return;
    if (
      current.stateToken !== saved.stateToken ||
      current.canonicalDigest !== saved.canonicalDigest
    ) {
      setSavedGridResult(
        `Saved ${saved.name}, but it changed again. Reopen the current view before saving more changes.`,
      );
      return;
    }
    const savedDefinition = JSON.stringify(saved.definition);
    if (updateTrigger)
      modelUpdateFocus.current = {
        definition: savedDefinition,
        owner: catalogueContext,
        trigger: updateTrigger,
      };
    // Effective bindings stay session-only; their address cannot promise
    // restoration. Own/stored saves canonicalize the confirmed saved object.
    const analyticalRead =
      readSemantics === "effective" ? undefined : { semantics: readSemantics };
    const movedLocation =
      analyticalRead &&
      onSavedView?.({ viewId: pending.gridId, analyticalRead });
    const savedLocation = movedLocation
      ? JSON.stringify({
          targetViewId: pending.gridId,
          targetViewDigest: undefined,
          targetAnalyticalRead: analyticalRead,
        })
      : requestedViewContext;
    setSelectedSavedGrid(pending.gridId);
    setOpenedGridDefinition(structuredClone(saved.definition));
    setOpenedGridReference({
      viewId: pending.gridId,
      viewDigest: saved.canonicalDigest,
      stateToken: saved.stateToken,
      owner: viewPrincipalContext,
      definition: savedDefinition,
      authority: savedGridReadKey,
      requestedContext: savedLocation,
    });
    setSavedGridTouched(false);
    setPendingGridRead({
      sequence: ++gridReadSequence.current,
      kind: "open",
      catalogueContext,
      gridId: pending.gridId,
      digest: saved.canonicalDigest,
      definition: savedDefinition,
    });
  }

  async function saveSharedGrid(useCurrentModel = false) {
    if (
      !scope ||
      !metadataRevision ||
      !savedGridReady ||
      currentPendingViewSave ||
      viewDeleteRecovery.pending ||
      viewDeleteRecovery.busy
    )
      return;
    if (
      useCurrentModel &&
      (!openedGridDefinition || !saveBaselineToken || !savedViewModelChanged)
    )
      return;
    const version = viewAuthoring.current.version;
    const updateTrigger =
      useCurrentModel && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const identityGeneration = viewIdentityGeneration.current;
    let lease: DraftRecoveryLease | null = null;
    const requestVersion = ++viewMutationSequence.current;
    pendingViewMutation.current = requestVersion;
    const sameContext = () =>
      mounted.current &&
      currentCatalogueContext.current === catalogueContext &&
      pendingViewMutation.current === requestVersion;
    setBusy(true);
    setError("");
    setSavedGridResult("");
    try {
      const definition = openedGridDefinition
        ? currentViewDraft(savedGridDefinition)
        : currentSavedGridDefinition(
            savedGridId,
            savedGridName,
            dimensions,
            Object.fromEntries(
              await Promise.all(
                dimensions.map(async (dimension) => [
                  dimension.dimension_id,
                  await ensureMembers(dimension.dimension_id),
                ]),
              ),
            ),
            metadataRevision,
            rowDimension ? [rowDimension] : [],
            columnDimension ? [columnDimension] : [],
            pov,
            currentAxisSelections,
          );
      if (!sameContext() || viewAuthoring.current.version !== version) return;
      if (
        !canOpenSavedGrid({
          gridId: savedGridId,
          stateToken: saveBaselineToken || "a".repeat(64),
          name: savedGridName,
          definition,
          metadataRevision,
          canonicalDigest: "candidate",
        })
      )
        throw new Error(
          "The current grid selection is incomplete or invalid. Choose current members before saving this view.",
        );
      const packet = await prepareAdmittedProgramEffect(
        "/api/metadata-action",
        {
          ...scope,
          program: savedGridSaveProgram(
            savedGridId,
            definition,
            metadataRevision,
            saveBaselineToken,
          ),
          confirmed: true,
        },
        mutationIntentKey({
          scope,
          function: "grid.definition.save",
          gridId: savedGridId,
          stateToken: saveBaselineToken,
          definition,
          metadataRevision,
        }),
      );
      if (!sameContext() || viewAuthoring.current.version !== version) return;
      const pending: PendingViewSave = {
        owner: viewSaveOwner,
        packet,
        gridId: savedGridId,
        name: savedGridName,
        catalogueContext,
        componentInstance: viewComponentInstance,
        identityGeneration,
        authoringVersion: version,
      };
      // Retain the admitted operation before dispatch. An uncertain response
      // must be retried with this packet, never with a newly admitted effect.
      lease = viewSaveRecovery.retain({ pending }, null);
      setPendingViewSave(pending);
      const response = await replayAdmittedEffect<{ result: SavedGrid }>(
        packet,
      );
      if (
        response.result?.gridId !== savedGridId ||
        response.result.definition?.viewId !== savedGridId ||
        response.result.name !== savedGridName
      )
        throw new Error(
          "The saved view response did not match the requested view.",
        );
      viewSaveRecovery.release(lease, { pending: null });
      lease = null;
      if (mounted.current)
        setPendingViewSave((current) =>
          current?.packet.body.idempotencyKey === packet.body.idempotencyKey
            ? null
            : current,
        );
      if (!sameContext()) return;
      await adoptConfirmedViewSave(
        response.result,
        pending,
        sameContext,
        updateTrigger,
      );
    } catch (reason) {
      if (lease && isDefiniteEffectRefusal(reason, definiteViewSaveRefusals)) {
        viewSaveRecovery.release(lease, { pending: null });
        lease = null;
        if (mounted.current) setPendingViewSave(null);
      }
      if (!sameContext()) return;
      setError(
        lease
          ? "Unable to confirm the view save. Retry the same request to check its outcome."
          : reason instanceof ApiError &&
              reason.code === "SAVED_GRID_STATE_CONFLICT"
            ? "Someone updated this saved view. Your edits are still here. Save as a new view, or copy them before reopening the latest view."
            : reason instanceof Error
              ? reason.message
              : "Unable to save view",
      );
    } finally {
      if (sameContext()) {
        pendingViewMutation.current = null;
        setBusy(false);
      }
    }
  }

  async function retryViewSave() {
    if (!scope || !currentPendingViewSave || !viewSaveRecovery.lease) return;
    const pending = currentPendingViewSave;
    const lease = viewSaveRecovery.lease;
    const requestVersion = ++viewMutationSequence.current;
    pendingViewMutation.current = requestVersion;
    const sameContext = () =>
      mounted.current &&
      currentCatalogueContext.current === catalogueContext &&
      pendingViewMutation.current === requestVersion;
    setBusy(true);
    setError("");
    try {
      const response = await replayAdmittedEffect<{ result: SavedGrid }>(
        pending.packet,
      );
      if (!sameContext()) return;
      if (
        response.result?.gridId !== pending.gridId ||
        response.result.definition?.viewId !== pending.gridId ||
        response.result.name !== pending.name
      )
        throw new Error(
          "The saved view response did not match the original request.",
        );
      viewSaveRecovery.release(lease, { pending: null });
      setPendingViewSave(null);
      await adoptConfirmedViewSave(response.result, pending, sameContext);
    } catch {
      if (sameContext())
        setError(
          "The original view save is still unconfirmed. Check it again before saving another view.",
        );
    } finally {
      if (sameContext()) {
        pendingViewMutation.current = null;
        setBusy(false);
      }
    }
  }

  const viewDeleteRecovery = useSavedViewDeleteRecovery(
    scope ?? undefined,
    catalog,
    catalogueContext,
    subject,
    (deleted) => {
      setSavedGridResult(`Original deletion of ${deleted.name} completed.`);
      const baseline = currentSavedGridBaseline.current;
      // A historical receipt cannot detach a recreated view with a newer token.
      if (
        baseline?.gridId === deleted.gridId &&
        baseline.stateToken === deleted.stateToken
      ) {
        setOpenedGridReference((current) =>
          current?.viewId === deleted.gridId ? null : current,
        );
        if (
          deleted.componentInstance === viewComponentInstance &&
          deleted.viewGeneration === viewIdentityGeneration.current &&
          deleted.authoringVersion === viewAuthoring.current.version &&
          currentSavedGridId.current === deleted.gridId
        ) {
          viewIdentityGeneration.current += 1;
          setSelectedSavedGrid("");
          setSavedGridId("");
          setSavedGridName("");
          setSavedGridBaseline(null);
          setOpenedGridDefinition(null);
          setSavedGridTouched(false);
        }
      }
      void readSavedGrids();
    },
  );
  const viewDeletionHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (viewDeleteRecovery.pending && !viewDeleteRecovery.busy)
      return focusWhenInteractive(viewDeletionHeading.current);
  }, [viewDeleteRecovery.pending, viewDeleteRecovery.busy]);

  async function deleteSharedGrid() {
    if (
      !scope ||
      !selectedGrid ||
      !catalog?.applicationAccess.issuer ||
      !subject ||
      busy ||
      currentPendingViewSave ||
      viewDeleteRecovery.pending ||
      viewDeleteRecovery.busy ||
      !catalog?.functions["grid.definition.delete"]
    )
      return;
    setError("");
    setSavedGridResult("");
    await viewDeleteRecovery.submit(
      {
        ...scope,
        program: savedGridDeleteProgram(
          selectedGrid.gridId,
          selectedGrid.stateToken,
        ),
        idempotencyKey: mutationIntentKey({
          scope,
          function: "grid.definition.delete",
          gridId: selectedGrid.gridId,
          stateToken: selectedGrid.stateToken,
        }),
        confirmed: true,
      },
      {
        gridId: selectedGrid.gridId,
        stateToken: selectedGrid.stateToken,
        name: selectedGrid.name,
        issuer: catalog.applicationAccess.issuer,
        actorId: subject,
        previousCommit: catalog.revisions.commit,
        authoringVersion: viewAuthoring.current.version,
        viewGeneration: viewIdentityGeneration.current,
        componentInstance: viewComponentInstance,
      },
    );
  }

  async function scan(
    navigation?: CursorPageRequest,
    background = false,
    retainPage = false,
  ) {
    if (!scope || !plannedRead || readUnavailable) return;
    if (navigation && (busy || readInProgress || !loadedRead)) return;
    const cursor = navigation?.cursor;
    const focusRequest = background ? null : gridFocus.begin();
    const plan = plannedRead;
    const context = gridReadContext;
    const targetPageIndex =
      retainPage && !navigation
        ? loadedRead
          ? resolvedPage
            ? Math.floor(resolvedPage.offset / resolvedPage.pageSize)
            : (cursorPaging?.starts.length || 1) - 1
          : gridPageRetry.current?.context === context
            ? gridPageRetry.current.index
            : 0
        : 0;
    const version = ++gridReadVersion.current;
    const prior = gridReadController.current;
    prior?.controller.abort();
    if (prior?.context !== context) clearGridSnapshot();
    const controller = new AbortController();
    const pending = { context, controller, pending: true };
    gridReadController.current = pending;
    const current = () =>
      mounted.current &&
      gridReadController.current === pending &&
      !controller.signal.aborted &&
      version === gridReadVersion.current &&
      activeGridReadContext.current === context;
    setReadInProgress(true);
    setError("");
    try {
      const boundedMemberReads =
        app && catalog && supportsMemberIdFilter(catalog);
      const requiredDimensions = [
        ...new Set(
          plan.kind === "resolved"
            ? dimensions.map((dimension) => dimension.dimension_id)
            : [...activeRowDimensions, ...activeColumnDimensions],
        ),
      ];
      const resolvedMemberCatalog = { ...memberCatalog };
      const loadMemberLabels = async () => {
        const loaded = await Promise.all(
          requiredDimensions.map(
            async (dimension) =>
              [
                dimension,
                await ensureMembers(dimension, controller.signal),
              ] as const,
          ),
        );
        for (const [dimension, members] of loaded)
          resolvedMemberCatalog[dimension] = members;
      };
      // A persisted reference resolves on the server before reading its labels.
      // An older local metadata cache must not veto that current value read.
      if (
        !cursor &&
        !(plan.kind === "canonical" && (plan.savedView || boundedMemberReads))
      )
        await loadMemberLabels();
      if (!current()) return;
      const orderCells = (
        cells: CubeCell[],
        memberOrder: Record<string, string[]>,
      ) => {
        const axes = [...activeRowDimensions, ...activeColumnDimensions];
        const compare = gridMemberComparator(
          axes,
          resolvedMemberCatalog,
          axisSelectorFor,
          memberOrder,
        );
        const members = (cell: CubeCell) =>
          axes.map((dimension) => cell.members[dimension]);
        cells.sort((left, right) => compare(members(left), members(right)));
        return cells;
      };
      if (!cursor && plan.kind === "canonical") {
        const arguments_ = {
          ...(plan.savedView
            ? {
                format: "openepm-saved-view-read-v1",
                gridId: plan.savedView.gridId,
                expectedStateToken: plan.savedView.stateToken,
              }
            : { format: "openepm-cube-view-read-v1", view: plan.view }),
          readPolicy: plan.readPolicy,
          limits: { maxRows: 500, maxSourceRows: 100_000, timeoutMs: 30_000 },
        };
        const requestDigest = plan.savedView
          ? await canonicalProgramDigest(arguments_, true)
          : null;
        if (!current()) return;
        const page = await readProgram<CubeViewReadPage>(
          scope,
          plan.function,
          arguments_,
          controller.signal,
        );
        if (!current()) return;
        if (
          page.format !== arguments_.format ||
          (plan.savedView &&
            (page.viewDigest !== plan.savedView.canonicalDigest ||
              page.requestDigest !== requestDigest ||
              page.savedView?.gridId !== plan.savedView.gridId ||
              page.savedView?.stateToken !== plan.savedView.stateToken ||
              page.savedView?.canonicalDigest !==
                plan.savedView.canonicalDigest ||
              !Number.isSafeInteger(page.snapshot.metadataRevision) ||
              (page.snapshot.metadataRevision ?? 0) <
                Math.max(
                  metadataRevision ?? 0,
                  plan.view.selection.metadataRevision,
                ))) ||
          !page.complete ||
          page.dataSource.kind !== plan.view.dataSource.kind ||
          page.dataSource.resultKey !== plan.view.dataSource.resultKey ||
          page.readPolicy.semantics !== plan.readPolicy.semantics ||
          page.presentation.rowCount !== page.rows.length ||
          !Number.isInteger(page.presentation.pageSize) ||
          page.presentation.pageSize < 1 ||
          page.presentation.pageSize > 500
        )
          throw new Error(
            "The returned read does not match the requested view and read policy.",
          );
        if (plan.savedView) {
          const readRevisions = [
            ["metadata", page.snapshot.metadataRevision],
            ["policy", page.snapshot.policyRevision],
            ["security", page.snapshot.securityRevision],
          ] as const;
          if (
            onRefreshCatalog &&
            app &&
            readRevisions.some(
              ([key, revision]) =>
                revision !== undefined &&
                revision !==
                  (key === "metadata"
                    ? metadataRevision
                    : catalog?.revisions[key]),
            )
          ) {
            const intent = gridReadIntent;
            const fresh = await onRefreshCatalog(controller.signal, true);
            if (!mounted.current || currentGridReadIntent.current !== intent)
              return;
            const freshContext = dataViewNavigationOwner(app, fresh, subject);
            if (
              freshContext === catalogueContext ||
              readRevisions.some(
                ([key, revision]) =>
                  revision !== undefined && fresh.revisions[key] < revision,
              )
            )
              throw new Error(
                "The model or access changed while reading this view. Refresh data to read its current values.",
              );
            // Re-enter through the ordinary metadata and read effects with the
            // same object token. Values and labels must use the updated model
            // and access context; a successful value read can precede discovery.
            setPendingGridRead({
              sequence: ++gridReadSequence.current,
              kind: "open",
              catalogueContext: freshContext,
              gridId: plan.savedView.gridId,
              digest: plan.savedView.canonicalDigest,
              definition: JSON.stringify(plan.view),
            });
            return;
          }
          setOpenedGridReference((reference) =>
            reference &&
            reference.viewId === plan.savedView?.gridId &&
            reference.stateToken === plan.savedView.stateToken &&
            reference.authority !== catalogueContext
              ? { ...reference, authority: catalogueContext }
              : reference,
          );
        }
        if (app && catalog && boundedMemberReads) {
          const names = await readGridMemberNames(
            app,
            metadataRevision!,
            plan.view.selection,
            page.rows,
            controller.signal,
            catalog.metadataReadContext,
          );
          if (!current() || memberContextRef.current !== memberContext) return;
          setMemberCache((cache) => ({
            context: memberContext,
            rows: cache?.context === memberContext ? cache.rows : {},
            names,
          }));
        } else if (plan.savedView) {
          await loadMemberLabels();
          if (!current()) return;
        }
        const memberOrder = page.presentation.memberOrder;
        const cells = orderCells(cubeViewRowsToCells(page), memberOrder);
        const pageSize = page.presentation.pageSize;
        const offset = retainPage
          ? Math.min(
              targetPageIndex * pageSize,
              Math.max(0, Math.ceil(cells.length / pageSize) - 1) * pageSize,
            )
          : 0;
        setResolvedPage({ cells, pageSize, offset, memberOrder });
        setRows(resolvedPageCells(cells, pageSize, offset));
        setCursorPaging(null);
        setSource(
          canonicalGridReadLabel(page.dataSource, page.readPolicy.semantics),
        );
        setResolvedStatus(cells.length ? "current" : "current-empty");
        setCalculationContext(
          page.calculation
            ? {
                resultKey: page.calculation.resultKey,
                resultStateToken: page.calculation.resultStateToken,
                inputsMatch: page.calculation.inputRevisionStatus.matchesAtRead,
              }
            : null,
        );
        setCompletedRead({ context, plan });
        gridPageRetry.current = null;
        return;
      }
      if (!cursor && plan.kind === "resolved") {
        const page = await readProgram<ResolvedCubePage>(
          scope,
          "facts.cube.resolved.read",
          resolvedGridProgram(
            dimensions,
            resolvedMemberCatalog,
            pov,
            metadataRevision || 0,
            plan.source,
            openedGridDefinition?.selection,
            {
              pageSize: openedGridDefinition?.pageSize || 100,
              suppression: openedGridDefinition?.suppression || {
                missing: false,
                zero: false,
              },
            },
            currentAxisSelections,
          ).arguments,
          controller.signal,
        );
        if (!current()) return;
        const memberOrder = page.presentation.memberOrder;
        const cells = orderCells(resolvedRowsToCells(page), memberOrder);
        const pageSize = page.presentation.pageSize;
        const offset = retainPage
          ? Math.min(
              targetPageIndex * pageSize,
              Math.max(0, Math.ceil(cells.length / pageSize) - 1) * pageSize,
            )
          : 0;
        setResolvedPage({ cells, pageSize, offset, memberOrder });
        setRows(resolvedPageCells(cells, pageSize, offset));
        setCursorPaging(null);
        const readStatus = resolvedReadStatus(page);
        setResolvedStatus(readStatus);
        const origins = [...new Set(page.rows.map((row) => row.origin))].sort();
        const currentness = [
          ...new Set(page.rows.map((row) => row.currentness)),
        ].sort();
        setSource(
          `${plan.label} · ${origins.join(", ") || "no rows"} · ${
            currentness.join(", ") || "currentness unavailable"
          }`,
        );
        setCalculationContext(null);
        setCompletedRead({ context, plan });
        gridPageRetry.current = null;
        return;
      }
      setResolvedStatus(null);
      setResolvedPage(null);
      const pageSize = openedGridDefinition?.pageSize || 100;
      if (plan.kind === "resolved" || plan.kind === "canonical") return;
      let page = await readProgram<CubePage>(
        scope,
        plan.function,
        cursor
          ? { cursor }
          : plan.kind === "calculated"
            ? {
                members: plan.members,
                limit: pageSize,
                includeZero: !(openedGridDefinition?.suppression.zero ?? false),
                resultKey: plan.resultKey,
              }
            : buildScanArguments(
                plan.members,
                pageSize,
                undefined,
                openedGridDefinition?.suppression,
              ),
        controller.signal,
      );
      if (!current()) return;
      let refreshedPaging: CursorPaging | null = null;
      if (retainPage && !navigation) {
        // A prior signed cursor belongs to the old fact snapshot. Rebuild only
        // the visited prefix from this new first page, retaining one page of
        // values and opaque addresses. Never decode/rebase a cursor or splice
        // a new point value into an older grid snapshot.
        refreshedPaging = acceptCursorPage(
          null,
          undefined,
          page.nextCursor || null,
        );
        const snapshot = page.snapshotRevision;
        const resultKey = page.resultKey;
        const resultStateToken = page.resultStateToken;
        while (
          refreshedPaging.starts.length - 1 < targetPageIndex &&
          refreshedPaging.nextCursor
        ) {
          const next = cursorPageRequest(refreshedPaging, 1)!;
          page = await readProgram<CubePage>(
            scope,
            plan.function,
            { cursor: next.cursor },
            controller.signal,
          );
          if (!current()) return;
          if (
            page.snapshotRevision !== snapshot ||
            (plan.kind === "calculated" &&
              (page.resultKey !== resultKey ||
                page.resultStateToken !== resultStateToken))
          )
            throw new Error(
              "The refreshed grid pages did not share one snapshot.",
            );
          refreshedPaging = acceptCursorPage(
            refreshedPaging,
            next,
            page.nextCursor || null,
          );
        }
      }
      setRows(
        plan.kind === "calculated"
          ? page.rows.map((cell) => ({ ...cell, kind: "numeric" as const }))
          : page.rows,
      );
      setCursorPaging(
        refreshedPaging ??
          acceptCursorPage(cursorPaging, navigation, page.nextCursor || null),
      );
      setSource(plan.label);
      setCompletedRead({ context, plan });
      gridPageRetry.current = null;
      setCalculationContext(
        plan.kind === "calculated"
          ? {
              resultKey: page.resultKey || plan.resultKey || "",
              resultStateToken: page.resultStateToken || "",
              inputsMatch: page.inputRevisionStatus?.matchesAtRead === true,
              accountingStatus:
                page.aggregateContext?.accountingPolicyStatus ||
                page.contributionContext?.accountingPolicyStatus,
            }
          : null,
      );
    } catch (reason) {
      if (!current()) return;
      // A failed authorization, stale pin or unavailable read invalidates the
      // displayed snapshot. Never leave values from an earlier authority cut
      // visible beside the new failure.
      clearGridSnapshot();
      if (retainPage && !navigation)
        gridPageRetry.current = { context, index: targetPageIndex };
      setErrorRecord({
        context: catalogueContext,
        readContext: context,
        value: reason instanceof Error ? reason.message : "Unable to read grid",
        code: reason instanceof ApiError ? reason.code : undefined,
      });
    } finally {
      if (current()) {
        pending.pending = false;
        setReadInProgress(false);
        if (focusRequest) gridFocus.finish(focusRequest);
      }
    }
  }

  function queueGridRead(kind: "apply" | "selection") {
    setPendingGridRead({
      sequence: ++gridReadSequence.current,
      kind,
      catalogueContext,
    });
  }

  useEffect(() => {
    if (
      pendingGridRead?.kind === "access" &&
      pendingGridRead.intent !== gridReadIntent
    ) {
      setPendingGridRead(null);
      return;
    }
    if (
      !pendingGridRead ||
      consumedGridRead.current === pendingGridRead.sequence ||
      pendingGridRead.catalogueContext !== catalogueContext
    )
      return;
    if (readAccessUnavailable) {
      consumedGridRead.current = pendingGridRead.sequence;
      setPendingGridRead(null);
      if (pendingGridRead.kind === "access")
        setAccessCheckResult({
          intent: gridReadIntent,
          message:
            "Access is still unavailable. Ask an application administrator to check your permissions.",
        });
      return;
    }
    if (
      pendingGridRead.definition !== undefined &&
      (savedGridTouched ||
        JSON.stringify(openedGridDefinition) !== pendingGridRead.definition)
    ) {
      consumedGridRead.current = pendingGridRead.sequence;
      setPendingGridRead(null);
      return;
    }
    if (bindingReadPending || !metadataRevision || !dimensions.length) return;
    if (
      pendingGridRead.kind === "open" &&
      (openedGridReference?.viewId !== pendingGridRead.gridId ||
        openedGridReference?.viewDigest !== pendingGridRead.digest ||
        !openedGridDefinition)
    )
      return;
    if (
      readUnavailable ||
      !plannedRead ||
      !catalog?.functions[plannedRead.function]
    ) {
      if (
        readUnavailable &&
        readUnavailable !== "Checking grid availability…"
      ) {
        consumedGridRead.current = pendingGridRead.sequence;
        setPendingGridRead(null);
        setError(readUnavailable);
      }
      return;
    }
    consumedGridRead.current = pendingGridRead.sequence;
    setPendingGridRead(null);
    void scan();
  }, [
    pendingGridRead,
    savedGridTouched,
    gridReadContext,
    gridReadIntent,
    readAccessUnavailable,
    readUnavailable,
    metadataRevision,
    dimensions.length,
    openedGridReference,
    catalogueContext,
    bindingReadPending,
  ]);

  function withdrawGridSnapshot(message: string) {
    if (!mounted.current || activeGridReadContext.current !== gridReadContext)
      return;
    cellReturn.current = cellTrigger.current;
    cellTrigger.current = null;
    cancelGridRead(gridReadContext);
    clearGridSnapshot();
    setError(message);
    void onRefreshCatalog?.().catch(() => undefined);
  }

  function withdrawGridAfterAuthorityFailure(reason: unknown) {
    const invalidated =
      isApplicationAccessDenied(reason) ||
      (reason instanceof ApiError &&
        [
          "CUBE_READ_AUTHORIZATION_STALE",
          "DIMENSIONAL_SECURITY_REVISION_CHANGED",
          "IDENTITY_INACTIVE",
          "IDENTITY_SESSION_REVOKED",
          "STALE_SECURITY_REVISION",
          "STALE_METADATA_REVISION",
        ].includes(reason.code));
    if (invalidated)
      withdrawGridSnapshot(
        "Current access to this cell could not be confirmed. The grid has been cleared.",
      );
    return invalidated;
  }

  function reportCellReadFailure(reason: unknown, fallback: string) {
    if (!withdrawGridAfterAuthorityFailure(reason))
      setError(reason instanceof Error ? reason.message : fallback);
  }

  function applyCellEditability(editability: CellEditability) {
    if (editability.reasonCode === "CELL_UNAVAILABLE") {
      withdrawGridSnapshot(
        "The selected cell is unavailable. Refresh data to check what is available.",
      );
      return false;
    }
    setCellEditability(editability);
    return true;
  }

  async function selectCell(cell: CubeCell, preserveDraft = false) {
    if (!scope || !loadedRead) return;
    const version = ++cellReadVersion.current;
    const selectionScope = activeScopeKey;
    cellReadController.current?.abort();
    const controller = new AbortController();
    cellReadController.current = controller;
    const current = () =>
      version === cellReadVersion.current &&
      activeScope.current === selectionScope &&
      activeGridReadContext.current === gridReadContext &&
      !controller.signal.aborted;
    setSelectedCell(cell);
    if (!preserveDraft) {
      setWriteKind(cell.kind || "numeric");
      setWriteOperation("set");
      setWriteValue(
        cell.kind === "text" ? (cell.text ?? "") : (cell.amount ?? ""),
      );
      setWriteTouched(false);
    }
    setInspectorSnapshot(null);
    setResolvedChangeIds({ numeric: "", text: "" });
    setCellResolved(false);
    setCellEditability(null);
    setCellReadBusy(true);
    setError("");
    try {
      const page = await readProgram<CubePage>(
        scope,
        "facts.cube.scan",
        {
          members: cell.members,
          limit: 2,
          includeMissing: true,
        },
        controller.signal,
      );
      if (!current()) return;
      const exact = page.rows.find(
        (candidate) =>
          Object.keys(candidate.members || {}).length ===
            Object.keys(cell.members).length &&
          Object.entries(cell.members).every(
            ([dimension, member]) => candidate.members?.[dimension] === member,
          ),
      );
      setResolvedChangeIds({
        numeric: exact?.numericChangeId || "",
        text: exact?.textChangeId || "",
      });
      const currentCell: CubeCell = {
        members: cell.members,
        kind: exact?.kind === "text" ? "text" : "numeric",
        ...(exact?.kind === "text"
          ? { text: exact.text ?? null }
          : { amount: exact?.amount ?? null }),
        numericChangeId: exact?.numericChangeId,
        textChangeId: exact?.textChangeId,
        lastRevision: exact?.lastRevision,
      };
      setSelectedCell(currentCell);
      setInspectorSnapshot(page.snapshotRevision ?? null);
      if (!preserveDraft) {
        setWriteKind(currentCell.kind);
        setWriteValue(
          currentCell.kind === "text"
            ? (currentCell.text ?? "")
            : (currentCell.amount ?? ""),
        );
      }
      const editability = await readProgram<CellEditability>(
        scope,
        "facts.cell.editability.read",
        {
          coordinate: cell.members,
          source: "raw",
          action: preserveDraft ? writeOperation : "set",
          kind: preserveDraft ? writeKind : currentCell.kind,
        },
        controller.signal,
      );
      if (!current()) return;
      if (applyCellEditability(editability)) setCellResolved(true);
    } catch (reason) {
      if (!current()) return;
      reportCellReadFailure(reason, "Unable to resolve cell");
    } finally {
      if (current()) setCellReadBusy(false);
    }
  }

  async function inspectCalculatedCell(cell: CubeCell) {
    if (!scope || !loadedRead) return;
    const version = ++cellReadVersion.current;
    const selectionScope = activeScopeKey;
    cellReadController.current?.abort();
    const controller = new AbortController();
    cellReadController.current = controller;
    const current = () =>
      version === cellReadVersion.current &&
      activeScope.current === selectionScope &&
      activeGridReadContext.current === gridReadContext &&
      !controller.signal.aborted;
    setSelectedCell(cell);

    setResolvedChangeIds({ numeric: "", text: "" });
    setCellResolved(false);
    setCellEditability(null);
    setCellReadBusy(true);
    setError("");
    try {
      const editability = await readProgram<CellEditability>(
        scope,
        "facts.cell.editability.read",
        {
          coordinate: cell.members,
          source: "calculated",
          action: "set",
          kind: "numeric",
        },
        controller.signal,
      );
      if (current()) applyCellEditability(editability);
    } catch (reason) {
      if (current())
        reportCellReadFailure(reason, "Unable to inspect cell editability");
    } finally {
      if (current()) setCellReadBusy(false);
    }
  }

  async function refreshRawCellEditability(
    cell: CubeCell,
    action: "set" | "add" | "clear",
    kind: "numeric" | "text" = writeKind,
  ) {
    if (!scope) return;
    const version = ++cellReadVersion.current;
    const selectionScope = activeScopeKey;
    cellReadController.current?.abort();
    const controller = new AbortController();
    cellReadController.current = controller;
    const current = () =>
      version === cellReadVersion.current &&
      activeScope.current === selectionScope &&
      activeGridReadContext.current === gridReadContext &&
      !controller.signal.aborted;
    setCellEditability(null);
    setCellReadBusy(true);
    setError("");
    try {
      const editability = await readProgram<CellEditability>(
        scope,
        "facts.cell.editability.read",
        { coordinate: cell.members, source: "raw", action, kind },
        controller.signal,
      );
      if (current()) applyCellEditability(editability);
    } catch (reason) {
      if (current())
        reportCellReadFailure(reason, "Unable to inspect cell editability");
    } finally {
      if (current()) setCellReadBusy(false);
    }
  }

  const coordinateComplete = Boolean(
    selectedCell &&
      dimensions.length &&
      Object.keys(selectedCell.members).length === dimensions.length &&
      dimensions.every(
        (dimension) => selectedCell.members[dimension.dimension_id],
      ),
  );
  const exactDecimal = /^[+-]?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/;
  const writeFunction =
    writeKind === "numeric" ? "facts.numeric.batch" : "facts.text.batch";
  const writeAuthorized = Boolean(catalog?.functions[writeFunction]);
  const anyCellWriteAvailable = Boolean(
    catalog?.functions["facts.numeric.batch"] ||
      catalog?.functions["facts.text.batch"],
  );
  const writeReady = Boolean(
    coordinateComplete &&
      cellResolved &&
      cellEditability?.editable === true &&
      writeAuthorized &&
      !(writeKind === "text" && writeOperation === "add") &&
      (writeOperation === "clear" ||
        writeKind === "text" ||
        exactDecimal.test(writeValue)),
  );
  const editHint =
    writeOperation === "clear"
      ? "Clear removes presence. It does not set numeric zero or empty text."
      : writeOperation === "add"
        ? "Add applies this exact decimal to the current numeric input once."
        : writeKind === "text"
          ? "Set replaces the text. An empty string remains a present text value."
          : "Set replaces the numeric input. Zero remains a present value.";
  const exactWriteProgram =
    selectedCell && writeReady
      ? buildWritebackProgram(
          writeKind,
          writeOperation,
          selectedCell.members,
          writeValue,
          expectedChangeId,
        )
      : null;
  const cellMutation = useExactCellMutation(
    scope,
    JSON.stringify([
      activeScopeKey,
      subject,
      catalog?.applicationAccess.issuer,
      catalog?.applicationAccess.role,
      catalog?.applicationAccess.workspaceAdministrator,
      catalog?.revisions,
    ]),
    "grid-cell-mutation",
    exactWriteProgram,
    JSON.stringify([catalog?.applicationAccess.issuer, subject]),
  );

  const savedCellProgram = cellMutation.pending?.packet.body.program;
  const savedCellArguments = savedCellProgram?.arguments as
    | {
        mutations?: {
          coordinate: Record<string, string>;
          expectedChangeId: string;
        }[];
      }
    | undefined;
  const savedCellMutation =
    savedCellArguments?.mutations?.length === 1
      ? savedCellArguments.mutations[0]
      : undefined;
  const savedCellCommitted =
    !cellMutation.pending?.uncertain &&
    cellMutation.pending?.outcome?.committedRevision != null;
  const matchingCurrentSave = Boolean(
    exactWriteProgram &&
      savedCellProgram &&
      canonicalJson(exactWriteProgram) === canonicalJson(savedCellProgram),
  );
  // A committed edit rereads its concurrency token. Recognize the untouched
  // submitted intent for display only; the actual save still uses the current
  // exact program and token. In particular, Add retains its delta, not its sum.
  const displayingSavedIntent = Boolean(
    savedCellCommitted &&
      !writeTouched &&
      selectedCell &&
      savedCellMutation &&
      canonicalJson(
        buildWritebackProgram(
          writeKind,
          writeOperation,
          selectedCell.members,
          writeValue,
          savedCellMutation.expectedChangeId,
        ),
      ) === canonicalJson(savedCellProgram),
  );
  // Core formatting can change a numeric literal. An untouched read of the same
  // cell at the exact committed snapshot identifies it without parsing numbers
  // or interpreting opaque change IDs in the browser.
  const displayingCommittedCell = Boolean(
    savedCellCommitted &&
      !writeTouched &&
      selectedCell &&
      savedCellMutation &&
      savedCellProgram?.function === writeFunction &&
      canonicalJson(selectedCell.members) ===
        canonicalJson(savedCellMutation.coordinate) &&
      inspectorSnapshot === cellMutation.pending?.outcome?.committedRevision,
  );
  const previousCellSave = Boolean(
    cellMutation.pending &&
      !cellMutation.pending.uncertain &&
      !cellMutation.frozen &&
      !matchingCurrentSave &&
      !displayingSavedIntent &&
      !displayingCommittedCell,
  );
  // Use only labels available under the current metadata authority, never old
  // packet IDs as a substitute for labels that are no longer available.
  const previousCellLabels =
    previousCellSave && savedCellMutation
      ? dimensions.flatMap((dimension) => {
          const member = savedCellMutation.coordinate[dimension.dimension_id];
          const name = memberNames[dimension.dimension_id]?.[member];
          return name
            ? [{ dimension: dimension.name, name, id: dimension.dimension_id }]
            : [];
        })
      : [];

  const [publishedCopy, setPublishedCopy] = useState<{
    owner: string;
    sequence: number;
  } | null>(null);
  const refreshedCopy = useRef<typeof publishedCopy>(null);
  useEffect(() => {
    if (
      !publishedCopy ||
      publishedCopy === refreshedCopy.current ||
      publishedCopy.owner !== catalogueContext ||
      !loadedRead ||
      busy ||
      readInProgress ||
      cellReadBusy ||
      interactionBlocked ||
      cellMutation.busy ||
      writeTouched
    )
      return;
    refreshedCopy.current = publishedCopy;
    // Re-read through the existing authority and navigation fences. An edit
    // already in progress keeps its original value and concurrency token until
    // the user resolves it; publication never silently rebases that draft.
    if (selectedCell && !calculatedGrid) void selectCell(selectedCell);
    void scan(undefined, true, true);
  }, [
    publishedCopy,
    catalogueContext,
    loadedRead,
    busy,
    readInProgress,
    cellReadBusy,
    interactionBlocked,
    cellMutation.busy,
    writeTouched,
    gridReadContext,
  ]);

  const refreshedSave = useRef("");
  const committedSave =
    !cellMutation.pending?.uncertain &&
    cellMutation.pending?.outcome?.committedRevision != null
      ? JSON.stringify([
          activeScopeKey,
          cellMutation.pending.outcome.jobId,
          cellMutation.pending.outcome.committedRevision,
        ])
      : "";
  useEffect(() => {
    if (
      !committedSave ||
      refreshedSave.current === committedSave ||
      !loadedRead ||
      busy ||
      readInProgress ||
      interactionBlocked ||
      cellMutation.busy
    )
      return;
    // Refresh the current read plan once, regardless of its transport format,
    // without changing its semantics, replaying an effect or moving focus.
    // Only the exact saved edit becomes clean and gets a new cell snapshot;
    // a later draft keeps its value and original concurrency fence.
    refreshedSave.current = committedSave;
    if (
      selectedCell &&
      exactWriteProgram &&
      canonicalJson(cellMutation.pending?.packet.body.program) ===
        canonicalJson(exactWriteProgram)
    ) {
      setWriteTouched(false);
      void selectCell(selectedCell, true);
    }
    void scan(undefined, true, true);
  }, [
    committedSave,
    loadedRead,
    busy,
    readInProgress,
    interactionBlocked,
    cellMutation.busy,
    gridReadContext,
  ]);

  async function submitWriteback() {
    if (!writeReady) return;
    await runFocusedMutation(cellMutation.save);
  }

  async function runFocusedMutation(action: () => Promise<void>) {
    const focusRequest = gridFocus.begin("mutation");
    try {
      await action();
    } finally {
      gridFocus.finish(focusRequest);
    }
  }

  const visibleRows = loadedRead ? rows : [];
  const hasMoreGridPages = Boolean(
    loadedRead &&
      (resolvedPage
        ? hasResolvedNextPage(
            resolvedPage.cells,
            resolvedPage.pageSize,
            resolvedPage.offset,
          )
        : cursorPaging?.nextCursor),
  );
  const hasPreviousGridPage = Boolean(
    loadedRead &&
      (resolvedPage
        ? resolvedPage.offset > 0
        : cursorPaging && cursorPaging.starts.length > 1),
  );
  const hasGridPages = hasPreviousGridPage || hasMoreGridPages;
  const gridPagePosition =
    resolvedPage && hasGridPages
      ? `Cells ${(resolvedPage.offset + 1).toLocaleString()}–${Math.min(
          resolvedPage.offset + resolvedPage.pageSize,
          resolvedPage.cells.length,
        ).toLocaleString()} of ${resolvedPage.cells.length.toLocaleString()}`
      : cursorPaging && hasGridPages
        ? `Page ${cursorPaging.starts.length.toLocaleString()} · ${visibleRows.length} loaded cells`
        : `${visibleRows.length} loaded cells`;

  function changeGridPage(direction: -1 | 1) {
    if (busy || readInProgress || !loadedRead) return;
    if (resolvedPage) {
      const offset = resolvedPage.offset + direction * resolvedPage.pageSize;
      if (offset < 0 || offset >= resolvedPage.cells.length) return;
      const focusRequest = gridFocus.begin();
      setRows(
        resolvedPageCells(resolvedPage.cells, resolvedPage.pageSize, offset),
      );
      setResolvedPage({ ...resolvedPage, offset });
      gridFocus.finish(focusRequest);
    } else {
      const request = cursorPageRequest(cursorPaging, direction);
      if (request) void scan(request);
    }
  }
  const matrix = useMemo(() => {
    if (!activeRowDimensions.length || !activeColumnDimensions.length)
      return null;
    const compareRows = gridMemberComparator(
      activeRowDimensions,
      memberCatalog,
      axisSelectorFor,
      resolvedPage?.memberOrder,
    );
    const compareColumns = gridMemberComparator(
      activeColumnDimensions,
      memberCatalog,
      axisSelectorFor,
      resolvedPage?.memberOrder,
    );
    const key = (values: string[]) => JSON.stringify(values);
    const columnTuples = new Map<string, string[]>();
    const rowTuples = new Map<string, string[]>();
    const cells = new Map<string, CubeCell>();
    for (const cell of visibleRows) {
      const row = activeRowDimensions.map(
        (dimension) => cell.members[dimension],
      );
      const column = activeColumnDimensions.map(
        (dimension) => cell.members[dimension],
      );
      if (row.some((value) => !value) || column.some((value) => !value))
        return null;
      const rowKey = key(row);
      const columnKey = key(column);
      const cellKey = `${rowKey}\u0000${columnKey}`;
      if (cells.has(cellKey)) return null;
      rowTuples.set(rowKey, row);
      columnTuples.set(columnKey, column);
      cells.set(cellKey, cell);
    }
    if (!rowTuples.size || !columnTuples.size) return null;
    return {
      rowTuples: [...rowTuples.entries()].sort((left, right) =>
        compareRows(left[1], right[1]),
      ),
      columnTuples: [...columnTuples.entries()].sort((left, right) =>
        compareColumns(left[1], right[1]),
      ),
      cells,
    };
  }, [
    visibleRows,
    activeRowDimensions.join("\u0000"),
    activeColumnDimensions.join("\u0000"),
    memberCatalog,
    axisSelections,
    openedGridDefinition?.selection,
    resolvedPage?.memberOrder,
  ]);

  const matrixCoordinate = (row: string[], column: string[]) => ({
    ...pov,
    ...Object.fromEntries(activeRowDimensions.map((id, i) => [id, row[i]])),
    ...Object.fromEntries(
      activeColumnDimensions.map((id, i) => [id, column[i]]),
    ),
  });
  const gridFocus = useGridFocus(
    gridReadContext,
    matrix
      ? matrix.rowTuples.map(([rowKey, row]) =>
          matrix.columnTuples.map(([columnKey, column]) =>
            gridCoordinateKey(
              matrix.cells.get(`${rowKey}\u0000${columnKey}`)?.members ||
                matrixCoordinate(row, column),
              matrix.cells.get(`${rowKey}\u0000${columnKey}`)?.kind ||
                "numeric",
            ),
          ),
        )
      : visibleRows.map((cell) => [gridCoordinateKey(cell.members, cell.kind)]),
    busy || readInProgress || cellMutation.busy,
    Boolean(cellMutation.pending),
    interactionBlocked,
  );
  const gridRoot = gridFocus.root;
  useLayoutEffect(() => {
    const pending = modelUpdateFocus.current;
    if (!pending) return;
    if (
      pending.owner !== catalogueContext ||
      pending.definition !== JSON.stringify(openedGridDefinition)
    ) {
      modelUpdateFocus.current = null;
      return;
    }
    if (busy || interactionBlocked) return;
    modelUpdateFocus.current = null;
    if (
      document.activeElement === document.body ||
      document.activeElement === pending.trigger
    )
      gridRoot.current
        ?.querySelector<HTMLElement>("[data-grid-focus-status]")
        ?.focus();
  }, [
    openedGridDefinition,
    catalogueContext,
    busy,
    interactionBlocked,
    gridRoot,
  ]);
  useLayoutEffect(() => {
    if (!selectedCell && copyReturn.current && !interactionBlocked) {
      copyReturn.current = false;
      gridRoot.current
        ?.querySelector<HTMLElement>(".scenario-copy-workspace > summary")
        ?.focus();
    }
    if (interactionBlocked) {
      cellReturn.current = null;
      copyReturn.current = false;
    }
    if (selectedCell || busy || !cellReturn.current) return;
    const origin = cellReturn.current;
    cellReturn.current = null;
    const root = gridRoot.current;
    if (root?.contains(origin) && !origin.disabled) origin.focus();
    else
      root
        ?.querySelector<HTMLElement>(
          "button[data-grid-row][tabindex='0']:not(:disabled), [data-grid-focus-status]",
        )
        ?.focus();
  }, [selectedCell, busy, interactionBlocked, gridRoot]);

  function changeGridContext(action: () => void, replaceView = false) {
    const apply = () => {
      setWriteTouched(false);

      if (replaceView && savedGridTouched) {
        setSavedGridId("");
        setSavedGridName("");
        setSavedGridBaseline(null);
        setSavedGridTouched(false);
      }
      action();
    };
    if (writeTouched || (replaceView && savedGridTouched))
      onRequestTransition(apply);
    else apply();
  }

  function openCellInspector(
    cell: CubeCell,
    trigger: HTMLButtonElement,
    accepted?: () => void,
  ) {
    changeGridContext(() => {
      accepted?.();
      cellTrigger.current = trigger;
      setCellInspectorOpening((opening) => opening + 1);
      if (calculatedGrid) void inspectCalculatedCell(cell);
      else void selectCell(cell);
    });
  }

  const inspectorCloseBlocked = gridBusy || cellMutation.busy;
  const detailOpen = detailTarget?.context === gridReadContext;
  const canOpenSupportingDetail = Boolean(
    !calculatedGrid &&
      coordinateComplete &&
      selectedCell?.kind === "numeric" &&
      cellPresence(selectedCell) !== "Missing" &&
      catalog?.functions["facts.export.page"] &&
      catalog.functions["facts.cube.scan"],
  );
  function returnFromSupportingDetail(published: boolean) {
    if (!detailTarget || detailTarget.context !== gridReadContext) return;
    detailReturn.current = {
      origin: detailTarget.origin,
      from: document.activeElement,
    };
    setDetailTarget(null);
    // A retained raw-cell proposal keeps its original optimistic concurrency
    // identity. A detail save must never silently rebase that separate edit.
    if (selectedCell && !writeTouched) void selectCell(selectedCell);
    if (published) void scan(undefined, true, true);
  }
  useLayoutEffect(() => {
    if (detailOpen || !detailReturn.current) return;
    if (interactionBlocked) {
      detailReturn.current = null;
      return;
    }
    if (busy || readInProgress) return;
    const { origin, from } = detailReturn.current;
    detailReturn.current = null;
    if (
      document.activeElement !== document.body &&
      document.activeElement !== from
    )
      return;
    if (origin.isConnected && !origin.disabled) origin.focus();
    else cellInspectorHeading.current?.focus();
  }, [detailOpen, interactionBlocked, busy, readInProgress]);
  function closeCellInspector() {
    if (inspectorCloseBlocked) return;
    changeGridContext(() => {
      cancelCellRead();
      cellReturn.current = cellTrigger.current;
      cellTrigger.current = null;
      setSelectedCell(null);
    });
  }

  const selectedCoordinate = selectedCell
    ? JSON.stringify(Object.entries(selectedCell.members).sort())
    : "";
  const isSelected = (cell: CubeCell) =>
    selectedCoordinate === JSON.stringify(Object.entries(cell.members).sort());
  const scenarioAxis = dimensions.find(
    (axis) => axis.status === "Active" && axis.model_role === "Scenario",
  );
  // Like the other Grid pickers, the modal sits above the sticky cell drawer.
  const comparisonDialogHost = gridFocus.root.current;
  const comparisonCapability = catalog?.functions[SCENARIO_COMPARISON] as
    | { calculatedScenarioComparison?: boolean }
    | undefined;
  const comparisonUnits =
    selectedCell?.layerValues?.calculated?.flatMap((value) =>
      value.present &&
      value.currentness === "current" &&
      value.resultStateToken === calculationContext?.resultStateToken &&
      isComparisonUnit(value.unit)
        ? [value.unit]
        : [],
    ) ?? [];
  const publishedComparison =
    comparisonCapability?.calculatedScenarioComparison === true &&
    calculationContext?.inputsMatch &&
    calculationContext.resultKey ===
      openedGridDefinition?.dataSource.resultKey &&
    comparisonUnits.length
      ? {
          resultKey: calculationContext.resultKey,
          resultStateToken: calculationContext.resultStateToken,
          units: comparisonUnits,
        }
      : undefined;

  const primaryRowControl = (
    <label className="layout-primary-control">
      Rows
      <select
        aria-label="Rows"
        value={rowDimension}
        onChange={(event) => choosePrimaryAxis("rows", event.target.value)}
      >
        <option value="" disabled={Boolean(openedGridDefinition)}>
          Choose dimension
        </option>
        {dimensions.map((dimension) => (
          <option
            key={dimension.dimension_id}
            value={dimension.dimension_id}
            disabled={
              !openedGridDefinition &&
              dimension.dimension_id === columnDimension
            }
          >
            {dimension.name}
          </option>
        ))}
      </select>
    </label>
  );
  const primaryColumnControl = (
    <label className="layout-primary-control">
      Columns
      <select
        aria-label="Columns"
        value={columnDimension}
        onChange={(event) => choosePrimaryAxis("columns", event.target.value)}
      >
        <option value="" disabled={Boolean(openedGridDefinition)}>
          Choose dimension
        </option>
        {dimensions.map((dimension) => (
          <option
            key={dimension.dimension_id}
            value={dimension.dimension_id}
            disabled={
              !openedGridDefinition && dimension.dimension_id === rowDimension
            }
          >
            {dimension.name}
          </option>
        ))}
      </select>
    </label>
  );
  const rowMemberControl = rowDimension && (
    <div className="axis-member-selection">
      <span>Members of the first row axis</span>
      <strong>{semanticAxisSummary(rowDimension)}</strong>
      <button
        type="button"
        disabled={
          calculatedGrid || !catalog?.functions["facts.cube.resolved.read"]
        }
        onClick={() => void openAxisSelector(rowDimension)}
      >
        Choose row members
      </button>
    </div>
  );
  const columnMemberControl = columnDimension && (
    <div className="axis-member-selection">
      <span>Members of the first column axis</span>
      <strong>{semanticAxisSummary(columnDimension)}</strong>
      <button
        type="button"
        disabled={
          calculatedGrid || !catalog?.functions["facts.cube.resolved.read"]
        }
        onClick={() => void openAxisSelector(columnDimension)}
      >
        Choose column members
      </button>
    </div>
  );

  const gridStarted = Boolean(
    openedGridDefinition ||
      rowDimension ||
      columnDimension ||
      layoutOpen ||
      savedGridId ||
      savedGridTouched ||
      selectedCell ||
      loadedRead,
  );

  const viewLibraryVisible =
    !gridStarted || viewLibraryOpen || Boolean(currentPendingViewSave);

  const rawCellEntry =
    app &&
    catalog &&
    metadataRevision !== null &&
    loadedRead?.plan.kind === "stored" &&
    writeAuthorized &&
    catalog.functions["facts.cell.editability.read"] ? (
      <RawCellEntry
        key={gridReadContext}
        app={app}
        catalog={catalog}
        dimensions={dimensions}
        metadataRevision={metadataRevision}
        fixedMembers={loadedRead.plan.members}
        disabled={busy || interactionBlocked || cellMutation.frozen}
        loadMembers={ensureMembers}
        onOpen={(coordinate, trigger, accepted) =>
          openCellInspector(
            {
              members: coordinate,
              kind: "numeric",
              amount: "",
              changeId: "",
            },
            trigger,
            accepted,
          )
        }
      />
    ) : null;

  const valueSettingsAvailable =
    Boolean(catalog?.functions["facts.cube.resolved.read"]) &&
    !groupAssignedGrid;
  const gridReadSummary = (
    <>
      {plannedRead && !readUnavailable && !loadedRead && (
        <span
          className="context-note"
          role="note"
          aria-label="Configured read policy"
        >
          <strong>{readingGrid ? "Loading:" : "Selected:"}</strong>{" "}
          {plannedRead.label}
        </span>
      )}
      {loadedRead && (
        <span
          className="context-note"
          role="note"
          aria-label="Loaded grid read"
        >
          <strong>Showing:</strong> {source}
          {hasMoreGridPages && " · More pages available"}
        </span>
      )}
      {!loadedRead && (!plannedRead || readUnavailable) && (
        <span>Value settings</span>
      )}
    </>
  );

  return (
    <>
      <div
        className="page analyze-page"
        hidden={detailOpen}
        data-grid-stage={gridStarted ? "working" : "entry"}
        data-cell-open={Boolean(loadedRead && selectedCell)}
        ref={gridFocus.root}
      >
        <div className="page-heading data-workspace-header">
          <div>
            <h1>{openedGridDefinition?.name || "Data views"}</h1>
          </div>
          <div
            className="data-stage-summary"
            role="group"
            aria-label="Grid snapshot status"
          >
            <span className={`task-state ${loadedRead ? "active" : "neutral"}`}>
              {currentChangedLinkedView
                ? "View changed"
                : readingGrid
                  ? "Reading grid…"
                  : readFailure
                    ? "Values unavailable"
                    : !loadedRead
                      ? activeRowDimensions.length &&
                        activeColumnDimensions.length
                        ? "Values not loaded"
                        : "Ready to configure"
                      : resolvedStatus === "current-empty"
                        ? "Current · Empty"
                        : `${visibleRows.length} loaded cells`}
            </span>
            {calculatedGrid && (
              <span className="task-state neutral">
                {openedGridDefinition?.dataSource.kind === "combined"
                  ? "Combined"
                  : "Calculated"}{" "}
                · read only
              </span>
            )}
          </div>
          <div className="grid-heading-actions">
            {(gridStarted || currentChangedLinkedView) &&
              Boolean(
                catalog?.functions["grid.definition.list"] ||
                  catalog?.functions["grid.definition.save"],
              ) && (
                <button
                  type="button"
                  ref={viewLibraryButton}
                  aria-controls="grid-view-library"
                  aria-expanded={
                    !currentChangedLinkedView && viewLibraryVisible
                  }
                  onClick={() => {
                    if (currentChangedLinkedView) {
                      setChangedLinkedView(null);
                      setViewLibraryOpen(true);
                    } else setViewLibraryOpen((current) => !current);
                  }}
                >
                  Views
                </button>
              )}
            {!currentChangedLinkedView &&
              (gridStarted ? (
                <button
                  type="button"
                  aria-controls="grid-layout-drawer"
                  aria-expanded={layoutOpen}
                  onClick={() => setLayoutOpen((current) => !current)}
                >
                  {layoutOpen ? "Close layout" : "Edit layout"}
                </button>
              ) : (
                <button
                  type="button"
                  className="saved-view-open"
                  onClick={beginNewView}
                  disabled={busy}
                >
                  New view
                </button>
              ))}
          </div>
        </div>

        {currentChangedLinkedView && (
          <div
            className="inline-error"
            role="alert"
            tabIndex={-1}
            data-grid-focus-error="read"
          >
            <strong>{currentChangedLinkedView.name}</strong>
            <p>This saved view has changed since it was opened.</p>
            <div className="actions">
              <button
                type="button"
                className="primary"
                disabled={interactionBlocked || busy}
                onClick={() =>
                  openChosenView(currentChangedLinkedView, targetAnalyticalRead)
                }
              >
                Open current view
              </button>
            </div>
          </div>
        )}
        <div
          className="grid-view-controls"
          hidden={Boolean(currentChangedLinkedView)}
        >
          {!gridStarted && (
            <p className="grid-entry-intro">
              {canReadSavedGrids
                ? "Open a saved view, or start a new view with your own layout."
                : "Start a new view to choose dimensions and members."}
            </p>
          )}
          <div
            className="analysis-tools"
            id="grid-view-library"
            hidden={!viewLibraryVisible}
          >
            {Boolean(
              catalog?.functions["grid.definition.list"] ||
                catalog?.functions["grid.definition.save"],
            ) && (
              <section
                className="shared-grid-definitions saved-grid-browser"
                aria-label="Saved views"
                aria-busy={readingSavedGrids}
              >
                {canReadSavedGrids && (
                  <>
                    <div className="shared-grid-row">
                      <SavedViewLibrary
                        key={savedGridReadKey}
                        owner={catalogueContext}
                        grids={currentSavedGrids}
                        selected={selectedSavedGrid}
                        onSelect={setSelectedSavedGrid}
                        onOpen={openChosenView}
                        openDisabled={busy || readingSavedGrids}
                        disabled={readingSavedGrids}
                        dimensions={dimensions}
                        canOpen={canOpenSavedGrid}
                      />
                      <div className="saved-grid-selection" role="status">
                        <span>Selected view</span>
                        {selectedGrid ? (
                          <>
                            <strong>{selectedGrid.name}</strong>
                            <code>{selectedGrid.gridId}</code>
                          </>
                        ) : (
                          <span>None selected</span>
                        )}
                      </div>
                      <button
                        type="button"
                        className="saved-view-open"
                        onClick={() =>
                          selectedGrid && openChosenView(selectedGrid)
                        }
                        disabled={
                          busy ||
                          readingSavedGrids ||
                          !selectedGrid ||
                          !canOpenSavedGrid(selectedGrid)
                        }
                      >
                        Open view
                      </button>
                      <button
                        type="button"
                        onClick={() => void readSavedGrids()}
                        disabled={readingSavedGrids}
                      >
                        Refresh list
                      </button>
                      {Boolean(catalog?.functions["grid.definition.save"]) && (
                        <>
                          {gridStarted && (
                            <button
                              type="button"
                              onClick={beginNewView}
                              disabled={busy}
                            >
                              New view
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={beginSaveAs}
                            disabled={busy || !openedGridDefinition}
                          >
                            Save as
                          </button>
                        </>
                      )}
                      {Boolean(
                        catalog?.functions["grid.definition.delete"],
                      ) && (
                        <button
                          type="button"
                          onClick={() => void deleteSharedGrid()}
                          disabled={
                            busy ||
                            Boolean(currentPendingViewSave) ||
                            viewDeleteRecovery.pending ||
                            viewDeleteRecovery.busy ||
                            readingSavedGrids ||
                            !selectedGrid
                          }
                        >
                          Delete view
                        </button>
                      )}
                    </div>
                    <p className="saved-grid-list-status" aria-live="polite">
                      {readingSavedGrids
                        ? "Loading saved views…"
                        : currentSavedGridsError
                          ? "Saved views could not be loaded. Refresh to retry."
                          : currentSavedGridsRead
                            ? `${currentSavedGrids.length} saved view${currentSavedGrids.length === 1 ? "" : "s"}`
                            : "Saved views not loaded."}
                    </p>
                    {currentSavedGridsError && (
                      <p role="alert">{currentSavedGridsError}</p>
                    )}
                  </>
                )}
                {openedGridDefinition && (
                  <details className="saved-view-context">
                    <summary>Opened view layout</summary>
                    <dl
                      className="saved-grid-open-context"
                      aria-label="Opened grid layout"
                    >
                      {configuredLayout.map((axis) => (
                        <div key={axis.key}>
                          <dt>{axis.label}</dt>
                          <dd>{axis.text}</dd>
                        </div>
                      ))}
                      <div>
                        <dt>Layer</dt>
                        <dd>{openedGridDefinition.dataSource.kind}</dd>
                      </div>
                    </dl>
                  </details>
                )}
              </section>
            )}
          </div>

          {Boolean(catalog?.functions["grid.definition.save"]) && (
            <details
              className="saved-grid-save"
              ref={saveViewDetails}
              onToggle={(event) => {
                const open = event.currentTarget.open;
                if (
                  !open &&
                  savedGridBaseline &&
                  !savedGridTouched &&
                  !viewLibraryVisible &&
                  !layoutOpen &&
                  !currentPendingViewSave &&
                  event.currentTarget.contains(document.activeElement)
                )
                  viewLibraryButton.current?.focus();
                setViewNamingOpen(open);
              }}
              hidden={
                !currentPendingViewSave &&
                (!gridStarted ||
                  Boolean(
                    savedGridBaseline &&
                      !savedGridTouched &&
                      !viewLibraryVisible &&
                      !layoutOpen &&
                      !viewNamingOpen,
                  ))
              }
            >
              <summary>Name and save view</summary>
              <div className="shared-grid-authoring">
                <input
                  type="hidden"
                  data-testid="saved-view-id"
                  value={savedGridId}
                  readOnly
                />
                <label>
                  Display name
                  <input
                    ref={saveViewNameInput}
                    value={savedGridName}
                    maxLength={200}
                    onChange={(event) => {
                      setSavedGridName(event.target.value);
                      setSavedGridTouched(true);
                    }}
                  />
                </label>
                <button
                  type="button"
                  onClick={() => void saveSharedGrid()}
                  disabled={
                    !savedGridReady ||
                    busy ||
                    Boolean(currentPendingViewSave) ||
                    viewDeleteRecovery.pending ||
                    viewDeleteRecovery.busy
                  }
                >
                  Save view
                </button>
              </div>
            </details>
          )}
          {currentPendingViewSave && (
            <div className="saved-grid-recovery" role="status">
              <p>
                The save of {currentPendingViewSave.name} is unconfirmed. Check
                the original request before saving or deleting a view.
              </p>
              <button
                type="button"
                disabled={busy || !viewSaveRecovery.lease}
                onClick={() => void retryViewSave()}
              >
                Check original view save
              </button>
            </div>
          )}

          {savedGridResult && (
            <p className="context-note" role="status">
              {savedGridResult}
            </p>
          )}

          {viewDeleteRecovery.message && (
            <p role="alert" className="alert">
              {viewDeleteRecovery.message}
            </p>
          )}
          {viewDeleteRecovery.pending && (
            <section
              className="saved-grid-recovery"
              aria-label="Unconfirmed view deletion"
            >
              <h3 ref={viewDeletionHeading} tabIndex={-1}>
                Deletion not confirmed
              </h3>
              <p>
                {viewDeleteRecovery.review
                  ? `The deletion of ${viewDeleteRecovery.review.name} is unconfirmed. `
                  : ""}
                Check its outcome before saving or deleting another view.
              </p>
              <button
                type="button"
                disabled={
                  viewDeleteRecovery.busy ||
                  !(
                    viewDeleteRecovery.canCheckReceipt ||
                    viewDeleteRecovery.retryReady
                  )
                }
                onClick={() =>
                  void (viewDeleteRecovery.canCheckReceipt
                    ? viewDeleteRecovery.checkReceipt()
                    : viewDeleteRecovery.retry())
                }
              >
                Check deletion outcome
              </button>
              {viewDeleteRecovery.canCheckReceipt &&
                viewDeleteRecovery.retryReady && (
                  <button
                    type="button"
                    disabled={viewDeleteRecovery.busy}
                    onClick={() => void viewDeleteRecovery.retry()}
                  >
                    Retry original deletion
                  </button>
                )}
              {viewDeleteRecovery.canCloseRecovery && (
                <button
                  type="button"
                  disabled={viewDeleteRecovery.busy}
                  onClick={() => {
                    if (viewDeleteRecovery.closeRecovery())
                      void readSavedGrids();
                  }}
                >
                  Close unconfirmed deletion
                </button>
              )}
            </section>
          )}

          <aside
            id="grid-layout-drawer"
            className={layoutOpen ? "layout-drawer open" : "layout-drawer"}
            aria-label="Pages, rows, columns and filters"
            hidden={!layoutOpen}
          >
            <div className="drawer-heading">
              <div>
                <span>View layout</span>
                <h2 ref={layoutHeading} tabIndex={-1}>
                  Pages, rows, columns and filters
                </h2>
              </div>
              <button
                type="button"
                aria-label="Close grid layout"
                onClick={() => setLayoutOpen(false)}
              >
                ×
              </button>
            </div>
            <div className="layout-editor-toolbar">
              <p>
                {openedGridDefinition
                  ? "Move dimensions between areas, or use Earlier and Later to change their order."
                  : "Choose rows and columns, then select the remaining members below."}
              </p>
              <button
                onClick={suggestLayout}
                disabled={busy || dimensions.length < 2}
              >
                Suggest layout
              </button>
            </div>
            <section
              className="layout-axis-areas"
              aria-label={
                openedGridDefinition ? "Ordered view layout" : "Grid layout"
              }
            >
              {layoutRoles
                .filter(
                  (role) =>
                    openedGridDefinition ||
                    role === "rows" ||
                    role === "columns",
                )
                .map((role) => (
                  <fieldset
                    key={role}
                    className="layout-axis-area"
                    data-axis-role={role}
                  >
                    <legend>{layoutRoleLabels[role]}</legend>
                    {openedGridDefinition ? (
                      <>
                        {openedGridDefinition.layout[role].length === 0 && (
                          <p>No axes</p>
                        )}
                        {openedGridDefinition.layout[role].map(
                          (dimensionId, position) => {
                            const name =
                              dimensions.find(
                                (item) => item.dimension_id === dimensionId,
                              )?.name || dimensionId;
                            const requiredLast =
                              (role === "rows" || role === "columns") &&
                              openedGridDefinition.layout[role].length === 1;
                            return (
                              <div
                                className="layout-axis-item"
                                key={dimensionId}
                              >
                                <label>
                                  <span className="layout-axis-name">
                                    {position + 1}. {name}
                                  </span>
                                  <select
                                    aria-label={`${name} axis location`}
                                    ref={(node) => {
                                      if (node)
                                        layoutControls.current.set(
                                          dimensionId,
                                          node,
                                        );
                                      else
                                        layoutControls.current.delete(
                                          dimensionId,
                                        );
                                    }}
                                    value={role}
                                    onChange={(event) =>
                                      moveCanonicalAxis(
                                        dimensionId,
                                        role,
                                        event.target.value as LayoutRole,
                                      )
                                    }
                                  >
                                    {layoutRoles.map((target) => (
                                      <option
                                        key={target}
                                        value={target}
                                        disabled={
                                          requiredLast && target !== role
                                        }
                                      >
                                        {layoutRoleLabels[target]}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                                <button
                                  type="button"
                                  aria-label={`Move ${name} earlier in ${layoutRoleLabels[role]}`}
                                  disabled={position === 0}
                                  onClick={() =>
                                    reorderCanonicalAxis(role, position, -1)
                                  }
                                >
                                  Earlier
                                </button>
                                <button
                                  type="button"
                                  aria-label={`Move ${name} later in ${layoutRoleLabels[role]}`}
                                  disabled={
                                    position ===
                                    openedGridDefinition.layout[role].length - 1
                                  }
                                  onClick={() =>
                                    reorderCanonicalAxis(role, position, 1)
                                  }
                                >
                                  Later
                                </button>
                              </div>
                            );
                          },
                        )}

                        {(role === "rows" || role === "columns") && (
                          <details className="layout-primary-swap">
                            <summary>
                              {role === "rows"
                                ? "Swap first row axis"
                                : "Swap first column axis"}
                            </summary>
                            <p>
                              The chosen dimension exchanges places with the
                              first axis.
                            </p>
                            {role === "rows"
                              ? primaryRowControl
                              : primaryColumnControl}
                          </details>
                        )}
                      </>
                    ) : role === "rows" ? (
                      primaryRowControl
                    ) : (
                      primaryColumnControl
                    )}
                    {role === "rows" && rowMemberControl}
                    {role === "columns" && columnMemberControl}
                  </fieldset>
                ))}
            </section>
          </aside>
          <div
            className="pov-bar"
            role="group"
            aria-label="Point of view"
            hidden={Boolean(currentChangedLinkedView) || !gridStarted}
          >
            {povDimensions.map((dimension) => {
              const savedDimension =
                openedGridDefinition?.selection.dimensions.find(
                  (item) => item.dimensionId === dimension.dimension_id,
                );
              const savedSelector = savedDimension?.include;
              const selectedMemberId =
                savedSelector?.kind === "member"
                  ? savedSelector.memberId
                  : pov[dimension.dimension_id] || "";
              const memberLabels = memberNames[dimension.dimension_id] || {};
              const summary: CubeSelector | null =
                savedSelector ||
                (selectedMemberId
                  ? { kind: "member", memberId: selectedMemberId }
                  : null);
              const labels = { members: memberLabels };
              const memberSummary = summary
                ? `${selectorSummary(summary, labels)}${savedDimension?.exclude ? ` · excluding ${selectorSummary(savedDimension.exclude, labels)}` : ""}`
                : readSemantics === "stored"
                  ? "All members"
                  : "All active members";
              return (
                <div
                  className="pov-selector-control"
                  key={dimension.dimension_id}
                >
                  <button
                    type="button"
                    aria-label={`${dimension.name} ${memberSummary}, point of view`}
                    aria-haspopup="dialog"
                    onClick={() => void openPovSelector(dimension.dimension_id)}
                  >
                    <span className="pov-dimension-name">{dimension.name}</span>{" "}
                    <strong>{memberSummary}</strong>
                    <span aria-hidden="true">▾</span>
                  </button>
                </div>
              );
            })}
            <span className="pov-spacer" />
            <button
              hidden={layoutOpen || readFailure?.access || readFailure?.model}
              onClick={() => scan(undefined, false, true)}
              disabled={
                busy ||
                readInProgress ||
                !dimensions.length ||
                !activeRowDimensions.length ||
                !activeColumnDimensions.length ||
                Boolean(readUnavailable)
              }
            >
              {busy || readInProgress ? "Refreshing…" : "Refresh data"}
            </button>
          </div>

          <div className="grid-options">
            {valueSettingsAvailable ? (
              <details className="grid-value-settings">
                <summary title="Value settings">{gridReadSummary}</summary>
                <div
                  className="grid-read-context"
                  data-grid-stage={gridStarted ? "working" : "entry"}
                >
                  <section
                    className="context-note"
                    aria-label="Grid value semantics"
                  >
                    <label>
                      Values to show
                      <select
                        value={readSemantics}
                        onChange={(event) => {
                          const semantics = event.target
                            .value as GridReadSemantics;
                          changeGridContext(() => {
                            setReadSemantics(semantics);
                            setBindingReadPending(
                              Boolean(
                                semantics === "effective" &&
                                  !openedGridDefinition &&
                                  catalog?.functions[
                                    "facts.cube.resolved.binding.list"
                                  ],
                              ),
                            );
                            if (
                              !layoutOpen &&
                              activeRowDimensions.length &&
                              activeColumnDimensions.length
                            )
                              queueGridRead("selection");
                          });
                        }}
                      >
                        <option value="stored">Stored values</option>
                        <option value="own">Own input at each member</option>
                        <option value="effective">Effective value</option>
                      </select>
                    </label>
                    {readSemantics === "effective" && (
                      <>
                        <label>
                          Effective binding
                          <select
                            value={`${resolvedBindingId}:${resolvedBindingStateToken}`}
                            disabled={bindingReadPending}
                            onChange={(event) => {
                              const binding = resolvedBindings.find(
                                (item) =>
                                  `${item.bindingId}:${item.stateToken}` ===
                                  event.target.value,
                              );
                              if (binding) {
                                changeGridContext(() => {
                                  setResolvedBindingId(binding.bindingId);
                                  setResolvedBindingStateToken(
                                    binding.stateToken,
                                  );
                                  if (
                                    !layoutOpen &&
                                    activeRowDimensions.length &&
                                    activeColumnDimensions.length
                                  )
                                    queueGridRead("selection");
                                });
                              }
                            }}
                          >
                            <option value=":">Choose an active binding</option>
                            {resolvedBindings.map((binding) => (
                              <option
                                key={`${binding.bindingId}:${binding.stateToken}`}
                                value={`${binding.bindingId}:${binding.stateToken}`}
                              >
                                {binding.bindingId} · {binding.stages.length}{" "}
                                stages
                              </option>
                            ))}
                          </select>
                        </label>
                      </>
                    )}
                  </section>
                  <details className="grid-value-help">
                    <summary>About these values</summary>
                    <p
                      className="context-note"
                      role="note"
                      aria-label="Configured grid source"
                    >
                      Source layer:{" "}
                      {savedGridDefinition.dataSource.kind === "combined"
                        ? "Raw and calculated"
                        : savedGridDefinition.dataSource.kind === "calculated"
                          ? "Calculated result"
                          : "Raw"}
                      .
                    </p>
                    <dl>
                      <div>
                        <dt>Stored values</dt>
                        <dd>
                          Read the stored raw values or the named calculation
                          result. Combined views show raw and calculated values
                          separately.
                        </dd>
                      </div>
                      <div>
                        <dt>Own input at each member</dt>
                        <dd>
                          Read direct input, including input entered at parent
                          members.
                        </dd>
                      </div>
                      <div>
                        <dt>Effective value</dt>
                        <dd>
                          Read through the selected active calculation and
                          hierarchy binding. This read does not publish values.
                        </dd>
                      </div>
                    </dl>
                    <p>
                      Saved views retain their source layer. Opening a view uses
                      its supported default read option. View links restore
                      their stated read option or refuse the read.
                    </p>
                    <p>
                      Effective bindings are session-only; saved views and links
                      do not restore them.
                    </p>
                  </details>
                </div>
              </details>
            ) : (
              <div
                className="grid-read-context"
                data-grid-stage={gridStarted ? "working" : "entry"}
              >
                {gridReadSummary}
                <p
                  className="context-note"
                  role="note"
                  aria-label="Configured grid source"
                >
                  Source:{" "}
                  {savedGridDefinition.dataSource.kind === "combined"
                    ? "Raw and calculated"
                    : savedGridDefinition.dataSource.kind === "calculated"
                      ? "Calculated result"
                      : "Raw"}
                </p>
              </div>
            )}
            {readUnavailable && !readAccessUnavailable && (
              <p
                className="context-note"
                role="status"
                aria-label="Grid read unavailable"
              >
                {readUnavailable}
              </p>
            )}
            <div className="grid-apply-layout" hidden={!layoutOpen}>
              <button
                type="button"
                className="primary"
                onClick={() =>
                  changeGridContext(() => {
                    setLayoutOpen(false);
                    queueGridRead("apply");
                  })
                }
                disabled={
                  busy ||
                  !plannedRead ||
                  Boolean(readUnavailable) ||
                  !rowDimension ||
                  !columnDimension ||
                  rowDimension === columnDimension
                }
              >
                Apply layout
              </button>
            </div>

            {app &&
              catalog &&
              metadataRevision === catalog.revisions.metadata && (
                <ScenarioPromotion
                  app={app}
                  catalog={catalog}
                  dimensions={dimensions}
                  memberCatalog={memberCatalog}
                  loadMembers={ensureMembers}
                  onRefreshCatalog={onRefreshCatalog}
                  onPublished={() =>
                    setPublishedCopy((previous) => ({
                      owner: catalogueContext,
                      sequence: (previous?.sequence ?? 0) + 1,
                    }))
                  }
                  comparisonControl={scenarioCopyControl}
                />
              )}
          </div>
        </div>
        {axisDialogDimensionId &&
          app &&
          catalog &&
          metadataRevision !== null && (
            <MemberSelectionDialog
              app={app}
              catalog={catalog}
              request={{
                dimensionId: axisDialogDimensionId,
                dimensionName:
                  dimensions.find(
                    (dimension) =>
                      dimension.dimension_id === axisDialogDimensionId,
                  )?.name || axisDialogDimensionId,
                metadataRevision,
                title: `Choose ${
                  axisDialogDimensionId === rowDimension ? "row" : "column"
                } members`,
                cardinality: { kind: "one-or-more", maximum: 10_000 },
                capability: {
                  allowExplicitMembers: true,
                  allowHierarchySelector: true,
                  allowNamedMemberList: true,
                  allowAttributeSelector: false,
                  allowInlineExpression: true,
                  allowExclusion: false,
                  orderMatters: true,
                },
                initial: axisDialogInitialSelection,
                initialExclude:
                  openedGridDefinition?.selection.dimensions.find(
                    (dimension) =>
                      dimension.dimensionId === axisDialogDimensionId,
                  )?.exclude ?? null,
              }}
              members={memberCatalog[axisDialogDimensionId] || []}
              onCancel={() => setAxisDialogDimensionId("")}
              onApply={(result) =>
                applyAxisSelection(
                  axisDialogDimensionId,
                  result.include,
                  result.displaySummary,
                )
              }
            />
          )}

        {povDialogDimensionId &&
          app &&
          catalog &&
          metadataRevision !== null && (
            <MemberSelectionDialog
              app={app}
              catalog={catalog}
              request={{
                dimensionId: povDialogDimensionId,
                dimensionName:
                  dimensions.find(
                    (dimension) =>
                      dimension.dimension_id === povDialogDimensionId,
                  )?.name || povDialogDimensionId,
                metadataRevision,
                cardinality: { kind: "exactly-one" },
                capability: {
                  allowExplicitMembers: true,
                  allowHierarchySelector: false,
                  allowNamedMemberList: false,
                  allowAttributeSelector: false,
                  allowInlineExpression: false,
                  allowExclusion: false,
                  orderMatters: false,
                },
                initial: povDialogInitialMemberId
                  ? { kind: "member", memberId: povDialogInitialMemberId }
                  : null,
              }}
              members={memberCatalog[povDialogDimensionId] || []}
              onCancel={() => setPovDialogDimensionId("")}
              onApply={(result) => {
                if (result.include.kind === "member")
                  applyPovMember(povDialogDimensionId, result.include.memberId);
              }}
            />
          )}

        {error &&
          !currentChangedLinkedView &&
          (!readFailure || readFailure.model) &&
          !errorRecord?.readContext && (
            <div
              className="inline-error"
              role="alert"
              tabIndex={-1}
              data-grid-focus-error="read"
            >
              {error}
            </div>
          )}
        <div
          className={`analysis-data-layout${selectedCell ? " has-cell-inspector" : ""}`}
          hidden={
            currentChangedLinkedView
              ? !cellMutation.pending || previousCellSave
              : !gridStarted && !cellMutation.pending
          }
        >
          <section
            className={`grid-panel grid-density-${gridDensity}`}
            aria-label="Grid results"
            hidden={Boolean(currentChangedLinkedView) || !gridStarted}
          >
            <div className="grid-keyboard-announcement" role="status">
              {gridFocus.keyboardAnnouncement}
            </div>
            <div className="grid-toolbar">
              <div
                className="grid-member-labels"
                role="group"
                aria-label="Member labels"
              >
                <span>Labels</span>
                <button
                  type="button"
                  aria-pressed={memberLabelMode === "name"}
                  onClick={() => setMemberLabelMode("name")}
                >
                  Names
                </button>
                <button
                  type="button"
                  aria-pressed={memberLabelMode === "code"}
                  onClick={() => setMemberLabelMode("code")}
                >
                  Codes
                </button>
              </div>
              <div className="grid-toolbar-display">
                <button
                  type="button"
                  aria-pressed={gridDensity === "compact"}
                  onClick={toggleGridDensity}
                >
                  {gridDensity === "compact"
                    ? "Use comfortable grid"
                    : "Use compact grid"}
                </button>
              </div>
            </div>
            {visibleRows.length > 0 && rawCellEntry}
            {matrix ? (
              <div className="react-grid-scroll analytical-grid-scroll">
                <table
                  className="react-cube-grid"
                  data-member-labels={memberLabelMode}
                  role="grid"
                  aria-label="Pivot results"
                >
                  <thead>
                    <tr>
                      {activeRowDimensions.map((dimension) => (
                        <th
                          key={dimension}
                          scope="col"
                          className="grid-row-dimension"
                        >
                          <span className="grid-axis-label">
                            {dimensions.find(
                              (item) => item.dimension_id === dimension,
                            )?.name || dimension}
                          </span>
                        </th>
                      ))}
                      {matrix.columnTuples.map(([columnKey, values]) => (
                        <th key={columnKey} scope="col">
                          <span className="grid-axis-label">
                            {values
                              .map((value, index) =>
                                gridMemberLabel(
                                  activeColumnDimensions[index],
                                  value,
                                ),
                              )
                              .join(" / ")}
                          </span>
                          <small>
                            {activeColumnDimensions
                              .map(
                                (id) =>
                                  dimensions.find(
                                    (item) => item.dimension_id === id,
                                  )?.name || id,
                              )
                              .join(" / ")}
                          </small>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {matrix.rowTuples.map(([rowKey, rowValues], rowIndex) => (
                      <tr key={rowKey}>
                        {rowValues.map((value, valueIndex) => (
                          <th
                            scope="row"
                            className="grid-row-member"
                            key={`${activeRowDimensions[valueIndex]}:${value}`}
                          >
                            <span
                              className="grid-axis-label"
                              title={`${gridMemberName(activeRowDimensions[valueIndex], value)} · ${value}`}
                            >
                              {gridMemberLabel(
                                activeRowDimensions[valueIndex],
                                value,
                              )}
                            </span>
                          </th>
                        ))}
                        {matrix.columnTuples.map(
                          ([columnKey, columnValues], columnIndex) => {
                            const cell = matrix.cells.get(
                              `${rowKey}\u0000${columnKey}`,
                            );
                            const coordinate = matrixCoordinate(
                              rowValues,
                              columnValues,
                            );
                            const selectable = cell || {
                              members: coordinate,
                              kind: "numeric" as const,
                              amount: "",
                              changeId: "",
                            };
                            return (
                              <td
                                className={`${cellClass(cell)}${isSelected(selectable) ? " selected-cell" : ""}`}
                                key={columnKey}
                                title={cell ? `${cell.kind} value` : "Missing"}
                              >
                                <button
                                  className="cell-button"
                                  disabled={busy}
                                  data-grid-row={rowIndex}
                                  data-grid-column={columnIndex}
                                  aria-pressed={isSelected(selectable)}
                                  tabIndex={gridFocus.tabIndex(
                                    rowIndex,
                                    columnIndex,
                                  )}
                                  onFocus={(event) =>
                                    gridFocus.onCellFocus(
                                      event.currentTarget,
                                      rowIndex,
                                      columnIndex,
                                    )
                                  }
                                  aria-label={cellAccessibleName(
                                    selectable.members,
                                    cell,
                                  )}
                                  onKeyDown={(event) =>
                                    moveGridFocus(
                                      event,
                                      rowIndex,
                                      columnIndex,
                                      matrix.rowTuples.length,
                                      matrix.columnTuples.length,
                                      gridFocus.announceKeyboardPosition,
                                    )
                                  }
                                  onClick={(event) =>
                                    openCellInspector(
                                      selectable,
                                      event.currentTarget,
                                    )
                                  }
                                >
                                  <GridCellValue cell={cell} />
                                </button>
                              </td>
                            );
                          },
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : visibleRows.length ? (
              <div className="react-grid-scroll analytical-grid-scroll">
                <table
                  className="react-cube-grid flat-grid"
                  role="grid"
                  aria-label="Coordinate results"
                >
                  <thead>
                    <tr>
                      <th scope="col">Coordinate</th>
                      <th scope="col">Type</th>
                      <th scope="col">Value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleRows.map((cell, rowIndex) => (
                      <tr key={`${rowIndex}-${cell.changeId || "cell"}`}>
                        <th scope="row">
                          <span className="grid-axis-label">
                            {Object.entries(cell.members)
                              .map(
                                ([dimension, member]) =>
                                  `${dimension}: ${member}`,
                              )
                              .join(" · ")}
                          </span>
                        </th>
                        <td>{cell.kind}</td>
                        <td
                          className={`${cellClass(cell)}${isSelected(cell) ? " selected-cell" : ""}`}
                        >
                          <button
                            className="cell-button"
                            disabled={busy}
                            data-grid-row={rowIndex}
                            data-grid-column={0}
                            tabIndex={gridFocus.tabIndex(rowIndex, 0)}
                            onFocus={(event) =>
                              gridFocus.onCellFocus(
                                event.currentTarget,
                                rowIndex,
                                0,
                              )
                            }
                            aria-label={cellAccessibleName(cell.members, cell)}
                            onKeyDown={(event) =>
                              moveGridFocus(
                                event,
                                rowIndex,
                                0,
                                visibleRows.length,
                                1,
                                gridFocus.announceKeyboardPosition,
                              )
                            }
                            aria-pressed={isSelected(cell)}
                            onClick={(event) =>
                              openCellInspector(cell, event.currentTarget)
                            }
                          >
                            <GridCellValue cell={cell} />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : readFailure ? (
              <div
                className="grid-placeholder grid-read-failure"
                role={readFailure.access ? "status" : "alert"}
                tabIndex={-1}
                data-grid-focus-error="read"
              >
                <span aria-hidden="true">!</span>
                <h2>{readFailure.title}</h2>
                <p>
                  {readFailure.access
                    ? checkingAccess
                      ? "Checking access…"
                      : accessCheckMessage || readFailure.message
                    : readFailure.message}
                </p>
                {readFailure.resource && (
                  <button
                    type="button"
                    className="primary"
                    aria-controls="grid-layout-drawer"
                    disabled={interactionBlocked || busy || readInProgress}
                    onClick={() => {
                      if (layoutOpen) layoutHeading.current?.focus();
                      else setLayoutOpen(true);
                    }}
                  >
                    Adjust selection
                  </button>
                )}
                {readFailure.model &&
                  openedGridDefinition &&
                  (catalog?.functions["grid.definition.save"] ? (
                    <>
                      <button
                        type="button"
                        className="primary"
                        disabled={
                          !savedGridReady ||
                          !saveBaselineToken ||
                          !savedViewModelChanged ||
                          interactionBlocked ||
                          busy ||
                          readInProgress ||
                          Boolean(currentPendingViewSave)
                        }
                        onClick={() => void saveSharedGrid(true)}
                      >
                        Update view to current model
                      </button>
                      {!savedViewModelChanged && (
                        <p>
                          Reload the application to load the current model
                          first.
                        </p>
                      )}
                    </>
                  ) : (
                    <p>
                      A view author needs to update this saved view for the
                      current model.
                    </p>
                  ))}
                {readFailure.access && onRefreshCatalog && (
                  <button
                    type="button"
                    className="primary"
                    disabled={interactionBlocked}
                    aria-disabled={
                      interactionBlocked ||
                      checkingAccess ||
                      busy ||
                      readInProgress
                    }
                    onClick={() => void retryViewAccess()}
                  >
                    {checkingAccess ? "Checking access…" : "Retry view"}
                  </button>
                )}
                {readFailure.memberLists && (
                  <>
                    <p>
                      {canOpenMemberLists
                        ? "Check the member lists used here, then return to this data view."
                        : "Ask a model administrator to check the member lists, then refresh this view."}
                    </p>
                    {canOpenMemberLists &&
                    app &&
                    catalog &&
                    openedGridDefinition &&
                    catalog.functions["metadata.member_list.read"] &&
                    gridMemberListReferences(openedGridDefinition.selection)
                      .length > 0 ? (
                      <GridMemberListRecovery
                        app={app}
                        catalog={catalog}
                        references={gridMemberListReferences(
                          openedGridDefinition.selection,
                        )}
                        disabled={interactionBlocked}
                        onOpen={(reference) =>
                          onOpenMemberLists?.(
                            reference,
                            shareableViewContext || undefined,
                          )
                        }
                      />
                    ) : (
                      canOpenMemberLists && (
                        <button
                          type="button"
                          className="primary"
                          disabled={interactionBlocked}
                          onClick={() =>
                            onOpenMemberLists?.(
                              undefined,
                              shareableViewContext || undefined,
                            )
                          }
                        >
                          Open member lists
                        </button>
                      )
                    )}
                  </>
                )}
                {error &&
                  errorRecord?.readContext === gridReadContext &&
                  errorRecord.code && (
                    <details>
                      <summary>Technical details</summary>
                      <code>{errorRecord.code}</code>
                    </details>
                  )}
              </div>
            ) : resolvedStatus === "current-empty" ||
              (loadedRead && !visibleRows.length) ? (
              <div
                className="grid-placeholder"
                aria-label="Current empty result"
              >
                <span>∅</span>
                <h2>
                  {resolvedStatus === "current-empty"
                    ? "No values for this selection"
                    : hasMoreGridPages
                      ? "No values on this page"
                      : "No values for this selection"}
                </h2>
                <p>
                  {loadedRead?.plan.kind === "resolved" &&
                  resolvedStatus === "current-empty"
                    ? "The calculation completed. This selection currently contains no values."
                    : hasMoreGridPages
                      ? "The loaded page contains no values. More pages are available; continue to inspect the remaining results."
                      : rawCellEntry
                        ? "Enter a value for this selection, or change the layout and filters."
                        : "Try a different layout or point of view."}
                </p>
                {rawCellEntry}
              </div>
            ) : (
              <div className="grid-placeholder">
                <span>▦</span>
                <h2>
                  {readingGrid
                    ? "Loading values…"
                    : activeRowDimensions.length &&
                        activeColumnDimensions.length
                      ? "Values not loaded"
                      : "Start with a view of your data"}
                </h2>
                <p>
                  {readingGrid
                    ? "Loading the selected view."
                    : activeRowDimensions.length &&
                        activeColumnDimensions.length
                      ? readUnavailable
                        ? "Resolve the issue above to load this view."
                        : layoutOpen
                          ? "Apply the layout to load values."
                          : "Use Refresh data to load the selected view."
                      : "Choose rows, columns and the remaining members, then apply the layout. Open a cell for its details."}
                </p>
              </div>
            )}
            <footer
              className="grid-status"
              aria-live="polite"
              tabIndex={-1}
              data-grid-focus-status
            >
              <span>
                {readingGrid
                  ? "Reading grid…"
                  : !loadedRead
                    ? "No values loaded"
                    : gridPagePosition}
              </span>
              {hasGridPages && (
                <div
                  className="grid-pagination-controls"
                  role="group"
                  aria-label="Grid pages"
                >
                  <button
                    type="button"
                    onClick={() => changeGridPage(-1)}
                    disabled={busy || readInProgress || !hasPreviousGridPage}
                  >
                    Previous page
                  </button>
                  <button
                    type="button"
                    onClick={() => changeGridPage(1)}
                    disabled={busy || readInProgress || !hasMoreGridPages}
                  >
                    Next page
                  </button>
                </div>
              )}
            </footer>
            {loadedRead && calculationContext && (
              <dl
                className="calculation-read-context"
                aria-label="Calculated result context"
              >
                <div>
                  <dt>Input freshness</dt>
                  <dd>
                    {calculationContext.inputsMatch
                      ? "Match"
                      : "Changed or unavailable"}
                  </dd>
                </div>
                {calculationContext.accountingStatus && (
                  <div>
                    <dt>Accounting status</dt>
                    <dd>{calculationContext.accountingStatus}</dd>
                  </div>
                )}
              </dl>
            )}
          </section>
          <div
            className="cell-inspection-column"
            hidden={
              !selectedCell && !cellMutation.pending && !cellMutation.error
            }
          >
            {loadedRead && selectedCell && (
              <button
                type="button"
                className="cell-back-to-grid"
                disabled={inspectorCloseBlocked}
                onClick={closeCellInspector}
              >
                ← Back to grid
              </button>
            )}
            {cellMutation.error &&
              (!loadedRead || !selectedCell || calculatedGrid) && (
                <p role="alert" tabIndex={-1} data-grid-focus-error="mutation">
                  {cellMutation.error}
                </p>
              )}
            {scope && cellMutation.pending && (
              <details
                className={`grid-save-outcome${previousCellSave ? " grid-save-history" : ""}`}
                open={!previousCellSave}
                tabIndex={-1}
                data-grid-focus-outcome
              >
                <summary hidden={!previousCellSave}>Previous save</summary>
                {previousCellLabels.length > 0 && (
                  <dl className="detail-coordinate">
                    {previousCellLabels.map((label) => (
                      <div key={label.id}>
                        <dt>{label.dimension}</dt>
                        <dd>{label.name}</dd>
                      </div>
                    ))}
                  </dl>
                )}
                <ExactMutationOutcome
                  mutation={{
                    ...cellMutation,
                    retrySubmission: () =>
                      runFocusedMutation(cellMutation.retrySubmission),
                    readOutcome: () =>
                      runFocusedMutation(cellMutation.readOutcome),
                  }}
                  scope={scope}
                  catalog={catalog}
                />
              </details>
            )}
            {loadedRead && selectedCell && (
              <aside
                className="writeback-drawer"
                aria-label="Cell details"
                onKeyDown={(event) => {
                  if (
                    event.key !== "Escape" ||
                    event.defaultPrevented ||
                    event.nativeEvent.isComposing
                  )
                    return;
                  event.preventDefault();
                  event.stopPropagation();
                  closeCellInspector();
                }}
              >
                <div className="drawer-heading">
                  <div>
                    <span>Selected cell</span>
                    <h2 ref={cellInspectorHeading} tabIndex={-1}>
                      {calculatedGrid
                        ? openedGridDefinition?.dataSource.kind === "combined"
                          ? "Raw and calculated result details"
                          : "Calculated result details"
                        : "Cell details"}
                    </h2>
                  </div>
                  <button
                    aria-label="Close cell details"
                    disabled={inspectorCloseBlocked}
                    onClick={closeCellInspector}
                  >
                    ×
                  </button>
                </div>
                <dl className="coordinate-list">
                  {Object.entries(selectedCell.members)
                    .sort(([left], [right]) => {
                      const axes = [
                        ...activeRowDimensions,
                        ...activeColumnDimensions,
                      ];
                      const rank = (id: string) =>
                        axes.includes(id) ? axes.indexOf(id) : axes.length;
                      return (
                        rank(left) - rank(right) || left.localeCompare(right)
                      );
                    })
                    .map(([dimension, member]) => (
                      <div key={dimension}>
                        <dt>
                          {dimensions.find(
                            (candidate) => candidate.dimension_id === dimension,
                          )?.name || dimension}
                        </dt>
                        <dd>{gridMemberName(dimension, member)}</dd>
                      </div>
                    ))}
                </dl>
                <CellAccessReview
                  app={app}
                  catalog={catalog}
                  dimensions={dimensions}
                  metadataRevision={metadataRevision}
                  coordinate={selectedCell.members}
                  numeric={
                    !calculatedGrid &&
                    selectedCell.kind === "numeric" &&
                    writeKind === "numeric"
                  }
                  blocked={inspectorCloseBlocked || cellMutation.frozen}
                >
                  {canOpenSupportingDetail && (
                    <button
                      type="button"
                      className="cell-supporting-detail"
                      disabled={
                        !cellResolved ||
                        busy ||
                        readInProgress ||
                        cellMutation.busy ||
                        cellMutation.frozen ||
                        interactionBlocked
                      }
                      onClick={(event) =>
                        setDetailTarget({
                          context: gridReadContext,
                          coordinate: { ...selectedCell.members },
                          origin: event.currentTarget,
                        })
                      }
                    >
                      Supporting detail
                    </button>
                  )}
                  <section
                    className="cell-details current-cell-value"
                    aria-label="Current cell details"
                  >
                    <div className="current-cell-summary">
                      <h3>Current value</h3>
                      <div
                        className="current-cell-exact-value"
                        data-kind={selectedCell.kind}
                        tabIndex={selectedCell.kind === "text" ? 0 : undefined}
                        aria-label={
                          selectedCell.kind === "text"
                            ? "Current text value"
                            : undefined
                        }
                      >
                        {cellPresence(selectedCell) === "Missing"
                          ? "No value"
                          : selectedCell.kind === "text" &&
                              selectedCell.text === ""
                            ? "Empty text"
                            : cellValue(selectedCell)}
                      </div>
                    </div>
                    {!calculatedGrid && !cellResolved && (
                      <p role="status">Reading the current value…</p>
                    )}
                    <details
                      className="current-cell-information"
                      open={calculatedGrid}
                    >
                      <summary>Value details</summary>
                      {!calculatedGrid && (
                        <p>
                          {cellResolved
                            ? `Current stored input${inspectorSnapshot === null ? "" : ` · revision ${inspectorSnapshot}`}.`
                            : "Reading the current input and editability policy…"}
                        </p>
                      )}
                      <dl>
                        <div>
                          <dt>Presence</dt>
                          <dd>{cellPresence(selectedCell)}</dd>
                        </div>
                        <div>
                          <dt>Exact value</dt>
                          <dd>
                            {cellPresence(selectedCell) === "Missing"
                              ? "Missing"
                              : selectedCell.kind === "text" &&
                                  selectedCell.text === ""
                                ? "Empty text"
                                : cellValue(selectedCell)}
                          </dd>
                        </div>
                        <div>
                          <dt>Source</dt>
                          <dd>
                            {!calculatedGrid && cellResolved
                              ? "Stored raw input for this edit"
                              : source || "Not available"}
                          </dd>
                        </div>
                        {selectedCell.origin && (
                          <div>
                            <dt>Resolved origin</dt>
                            <dd>{selectedCell.origin}</dd>
                          </div>
                        )}
                        {selectedCell.currentness && (
                          <div>
                            <dt>Resolved currentness</dt>
                            <dd>{selectedCell.currentness}</dd>
                          </div>
                        )}
                        {selectedCell.resultUnit && (
                          <div>
                            <dt>Resolved unit</dt>
                            <dd>{selectedCell.resultUnit}</dd>
                          </div>
                        )}
                      </dl>
                      {selectedCell.layerValues && (
                        <dl aria-label="Separate source values">
                          {Object.entries(selectedCell.layerValues).map(
                            ([layer, values]) => (
                              <div key={layer}>
                                <dt>
                                  {layer === "raw" ? "Raw" : "Calculated"}
                                </dt>
                                <dd>
                                  {values?.map(layerValueText).join(" / ")}
                                </dd>
                              </div>
                            ),
                          )}
                        </dl>
                      )}
                    </details>
                  </section>
                  {calculatedGrid && calculationContext && (
                    <section
                      className="cell-details calculated-details"
                      aria-label="Calculated result provenance"
                    >
                      <h3>Calculation result</h3>
                      <dl>
                        <div>
                          <dt>Input freshness</dt>
                          <dd>
                            {calculationContext.inputsMatch
                              ? "Matches at read"
                              : "Changed or unavailable"}
                          </dd>
                        </div>
                        {calculationContext.accountingStatus && (
                          <div>
                            <dt>Accounting status</dt>
                            <dd>{calculationContext.accountingStatus}</dd>
                          </div>
                        )}
                      </dl>
                    </section>
                  )}
                  {cellEditability && !cellEditability.editable && (
                    <section
                      className="cell-details"
                      aria-label="Cell editability"
                    >
                      <h3>Read only</h3>
                      <p>{cellEditability.message}</p>
                    </section>
                  )}
                  {!calculatedGrid && anyCellWriteAvailable && (
                    <>
                      <fieldset
                        className="drawer-fields"
                        disabled={
                          busy ||
                          cellMutation.busy ||
                          cellMutation.frozen ||
                          !cellResolved
                        }
                      >
                        <label>
                          Cell type
                          <select
                            value={writeKind}
                            onChange={(event) => {
                              setWriteTouched(true);
                              const kind = event.target.value as
                                | "numeric"
                                | "text";
                              setWriteKind(kind);
                              const action =
                                kind === "text" && writeOperation === "add"
                                  ? "set"
                                  : writeOperation;
                              if (action !== writeOperation)
                                setWriteOperation(action);
                              void refreshRawCellEditability(
                                selectedCell,
                                action,
                                kind,
                              );
                            }}
                          >
                            <option value="numeric">Numeric amount</option>
                            <option value="text">Text</option>
                          </select>
                        </label>
                        <label>
                          Operation
                          <select
                            value={writeOperation}
                            onChange={(event) => {
                              setWriteTouched(true);
                              const action = event.target.value as
                                | "set"
                                | "add"
                                | "clear";
                              setWriteOperation(action);
                              void refreshRawCellEditability(
                                selectedCell,
                                action,
                              );
                            }}
                          >
                            <option value="set">Set</option>
                            <option value="add" disabled={writeKind === "text"}>
                              Add
                            </option>
                            <option value="clear">Clear</option>
                          </select>
                        </label>
                        <label className="cell-value-field">
                          Value
                          {writeKind === "text" ? (
                            <textarea
                              aria-label="Value"
                              rows={3}
                              value={writeValue}
                              disabled={writeOperation === "clear"}
                              onChange={(event) => {
                                setWriteValue(event.target.value);
                                setWriteTouched(true);
                              }}
                            />
                          ) : (
                            <input
                              value={writeValue}
                              disabled={writeOperation === "clear"}
                              onChange={(event) => {
                                setWriteValue(event.target.value);
                                setWriteTouched(true);
                              }}
                            />
                          )}
                        </label>
                      </fieldset>
                      {writeOperation !== "set" && (
                        <p className="cell-edit-help">{editHint}</p>
                      )}
                      {cellMutation.error && (
                        <>
                          <p
                            role="alert"
                            tabIndex={-1}
                            data-grid-focus-error="mutation"
                          >
                            {cellMutation.error}
                          </p>
                          <button
                            disabled={
                              busy || cellMutation.busy || cellMutation.frozen
                            }
                            title="Reload the saved value without changing your edit."
                            onClick={() => void selectCell(selectedCell, true)}
                          >
                            Reload cell
                          </button>
                        </>
                      )}
                      <p
                        hidden={
                          writeReady || cellEditability?.editable === false
                        }
                        className={
                          writeReady
                            ? "drawer-readiness ready"
                            : "drawer-readiness"
                        }
                      >
                        {!writeAuthorized
                          ? !catalog
                            ? "Checking cell-write availability…"
                            : "Writing this cell type is not available in the current application context."
                          : !cellEditability
                            ? "Checking whether this cell can be edited…"
                            : !cellEditability.editable
                              ? cellEditability.message
                              : !coordinateComplete
                                ? "The coordinate does not cover the complete active model."
                                : !cellResolved
                                  ? "Loading the current value…"
                                  : writeKind === "numeric" &&
                                      writeOperation !== "clear" &&
                                      !exactDecimal.test(writeValue)
                                    ? "Enter an exact decimal without exponent notation."
                                    : ""}
                      </p>

                      <button
                        className="primary"
                        disabled={
                          !writeReady ||
                          busy ||
                          cellMutation.busy ||
                          cellMutation.frozen
                        }
                        onClick={() => void submitWriteback()}
                      >
                        {cellMutation.phase === "submit"
                          ? "Saving…"
                          : "Save changes"}
                      </button>
                      <details>
                        <summary>More cell actions</summary>
                        {writeOperation === "set" && (
                          <p className="cell-edit-help">{editHint}</p>
                        )}
                        {!cellMutation.error && (
                          <button
                            disabled={
                              busy || cellMutation.busy || cellMutation.frozen
                            }
                            title="Reload the saved value without changing your edit."
                            onClick={() => void selectCell(selectedCell, true)}
                          >
                            Reload cell
                          </button>
                        )}
                        <button
                          disabled={
                            !writeReady ||
                            busy ||
                            cellMutation.busy ||
                            cellMutation.frozen
                          }
                          onClick={() => void cellMutation.preview()}
                        >
                          Preview change
                        </button>
                        {cellMutation.review && (
                          <p role="status">Preview ready.</p>
                        )}
                      </details>
                    </>
                  )}
                  {app &&
                    catalog &&
                    (!calculatedGrid || publishedComparison) &&
                    metadataRevision === catalog.revisions.metadata &&
                    scenarioAxis &&
                    comparisonDialogHost &&
                    selectedCell.members[scenarioAxis.dimension_id] &&
                    Boolean(comparisonCapability) && (
                      <ScenarioComparison
                        key={JSON.stringify([
                          app.workspaceId,
                          app.applicationId,
                          catalog.applicationAccess,
                          catalog.revisions,
                          publishedCopy?.sequence,
                          selectedCoordinate,
                          publishedComparison,
                        ])}
                        app={app}
                        catalog={catalog}
                        axis={scenarioAxis}
                        coordinate={selectedCell.members}
                        baselineName={
                          memberNames[scenarioAxis.dimension_id]?.[
                            selectedCell.members[scenarioAxis.dimension_id]
                          ]
                        }
                        dialogHost={comparisonDialogHost}
                        published={publishedComparison}
                        onGridAuthorityFailure={
                          withdrawGridAfterAuthorityFailure
                        }
                        onStalePublication={withdrawGridSnapshot}
                        offerCopySource={
                          !writeTouched &&
                          !inspectorCloseBlocked &&
                          canCopyScenario(catalog) &&
                          catalog.functions["metadata.member.list"]
                            ? (source) => {
                                const accepted =
                                  scenarioCopyControl.current?.offerComparedSource(
                                    source,
                                  ) ?? false;
                                if (
                                  accepted &&
                                  window.matchMedia("(max-width: 1240px)")
                                    .matches
                                ) {
                                  cancelCellRead();
                                  cellReturn.current = null;
                                  copyReturn.current = true;
                                  setSelectedCell(null);
                                }
                                return accepted;
                              }
                            : undefined
                        }
                      />
                    )}
                </CellAccessReview>
                <details className="cell-coordinate-ids">
                  <summary>Exact coordinate IDs</summary>
                  <dl>
                    {Object.entries(selectedCell.members).map(
                      ([dimension, member]) => (
                        <div key={dimension}>
                          <dt>{dimension}</dt>
                          <dd>{member}</dd>
                        </div>
                      ),
                    )}
                  </dl>
                </details>
              </aside>
            )}
          </div>
        </div>
      </div>
      {detailOpen && detailTarget && (
        <div className="page grid-supporting-detail">
          <SupportingDetail
            key={JSON.stringify([
              detailTarget.context,
              detailTarget.coordinate,
            ])}
            app={app}
            catalog={catalog}
            coordinate={detailTarget.coordinate}
            onReturnToCell={returnFromSupportingDetail}
            onRequestTransition={onRequestTransition}
          />
        </div>
      )}
    </>
  );
}
