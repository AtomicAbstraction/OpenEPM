import {
  validMetadataDescription,
  metadataCreateBody,
  validMetadataText,
} from "./metadata-create";
import { MetadataTextInput, MetadataTextArea } from "./MetadataTextField";
import { observeMetadataViewport } from "./metadata-viewport";
import {
  AttributeTextChoices,
  allowedAttributeTextValues,
} from "./AttributeTextChoices";
import {
  AttributeSaveRecovery,
  attributeChange,
  useAttributeRecovery,
  type AttributeAttempt,
} from "./attribute-recovery";
import { EditorActions, revealEditorFocus } from "./EditorActions";
import {
  attributeDraftValidationError,
  compareExactDecimals,
  decimalParts,
  readAttributeDraft,
} from "./attribute-value";
import {
  editTextareaText,
  MetadataTextValue,
  textareaText,
} from "./metadata-text";
import "./metadata-creation.css";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type SetStateAction,
} from "react";
import { useViewMemory } from "./view-memory";
import { metadataViewOwner } from "./metadata-view-memory";
import { outcomeAuthorityKey } from "./ReceiptInspector";
import {
  MetadataReceiptRecovery,
  focusWhenInteractive,
} from "./MetadataReceiptRecovery";
import { useMetadataCreationRecovery } from "./metadata-creation-recovery";
import { ApiError, readProgram } from "./api";
import {
  MemberValueReadError,
  readMemberValuesForIds,
  type LoadedMemberValues,
} from "./metadata-member-values";
import type { ApplicationCatalog, ApplicationSummary } from "./types";
import { usePreservedDraft } from "./unsaved-work";
import { useStableMutationIntentKey } from "./mutation-intent";

import {
  collectCapabilityAttributeDefinitions,
  collectCapabilityMembers,
  type MetadataMember,
} from "./metadata-data";
import { MetadataColumnPicker } from "./MetadataColumnPicker";
import { MemberSelectionDialog } from "./member-selection/MemberSelectionDialog";
import { canReadSecurityString } from "./MetadataSecurityStringEditor";
import {
  coordinateInMetadataGridRange,
  metadataClipboardDraft,
  metadataGridRange,
  parseMetadataClipboard,
  serializeMetadataClipboard,
  type MetadataGridCoordinate,
} from "./metadata-grid-clipboard";

type Member = {
  member_id: string;
  name: string;
  status: string;
  short_description?: string;
  custom_values?: Record<string, unknown>;
};

type Relationship = {
  relationship_id: string;
  dimension_id: string;
  name?: string;
  short_description?: string;
  parent_member_id: string;
  child_member_id: string;
  status: "Active" | "Inactive";
  custom_values?: Record<string, unknown>;
};

type AttributeDefinition = {
  attribute_id: string;
  display_name: string;
  value_type: "Text" | "Decimal" | "Boolean" | "MemberReference";
  validation_constraints: Record<string, unknown>;
  status: "Active" | "Inactive";
  state_token: string;
};

type AttributeEdit = {
  scope: "Member" | "Relationship";
  objectId: string;
  objectName: string;
  attributeId: string;
  definition: AttributeDefinition;
  sourceValue: unknown;
  metadataRevision: number | null;
  securityRevision: number | null;
};

type AttributeDiscovery = { owner: string } & (
  | { status: "loading" }
  | { status: "failed"; message: string }
  | {
      status: "ready";
      revision: number;
      members: AttributeDefinition[];
      relationships: AttributeDefinition[];
    }
);

type MemberCellDraft = AttributeEdit & {
  scope: "Member";
  draft: string;
  clear: boolean;
};

type AttributeCell = Pick<AttributeEdit, "scope" | "objectId" | "attributeId">;
type GridAttributeAttempt = AttributeAttempt & {
  returnCell?: AttributeCell & { owner: string };
};

const ROW_WINDOW = 50;
const MAX_VISIBLE_ATTRIBUTES = 20;

function observeMetadataPinnedColumns(element: HTMLDivElement | null) {
  if (!element || typeof ResizeObserver === "undefined") return;
  const releaseViewport = observeMetadataViewport(element);
  const headers = [
    ...element.querySelectorAll<HTMLElement>(
      "thead .metadata-sticky-id, thead .metadata-sticky-name, thead .metadata-member-identity",
    ),
  ];
  const update = () => {
    const pinnedWidth = headers.reduce((width, header) => {
      const style = getComputedStyle(header);
      // Narrow grids keep headings pinned vertically, without covering cells
      // horizontally. Only columns with a horizontal inset need clearance.
      return (
        width +
        (style.position === "sticky" && style.left !== "auto"
          ? header.getBoundingClientRect().width
          : 0)
      );
    }, 0);
    // Native focus/scrollIntoView must use the unobscured part of the grid.
    element.style.scrollPaddingInlineStart = `${pinnedWidth ? pinnedWidth + 8 : 0}px`;
    const id = headers.find((header) =>
      header.classList.contains("metadata-sticky-id"),
    );
    element.style.setProperty(
      "--metadata-member-id-width",
      `${id?.getBoundingClientRect().width || 0}px`,
    );
  };
  const observer = new ResizeObserver(update);
  observer.observe(element);
  headers.forEach((header) => observer.observe(header));
  update();
  return () => {
    releaseViewport?.();
    observer.disconnect();
  };
}

function memberCellKey(objectId: string, attributeId: string) {
  return `${objectId}\u0000${attributeId}`;
}

export function metadataAttributeValue(
  value: unknown,
  type: AttributeDefinition["value_type"],
) {
  if (value === undefined || value === null) return "";
  if (type === "Boolean") return value === true ? "True" : "False";
  return String(value);
}

function referenceDimensionId(definition: AttributeDefinition) {
  const value = definition.validation_constraints.referenceDimensionId;
  return typeof value === "string" && value.trim() ? value : null;
}

function attributeDraftChanged(
  definition: AttributeDefinition,
  sourceValue: unknown,
  draft: string,
  clear: boolean,
) {
  const parsed = readAttributeDraft(definition.value_type, draft, clear);
  if (parsed.error) return true;
  const next = parsed.value;
  if (
    definition.value_type === "Decimal" &&
    typeof sourceValue === "string" &&
    typeof next === "string" &&
    decimalParts(sourceValue) &&
    decimalParts(next)
  )
    return compareExactDecimals(sourceValue, next) !== 0;
  return JSON.stringify(next) !== JSON.stringify(sourceValue ?? null);
}

export type MemberCreationNotice = {
  value: { id: string; name: string } | null;
  onChange: (value: { id: string; name: string } | null) => void;
};

export function MetadataMemberGrid({
  app,
  catalog,
  dimensionId,
  members,
  relationships,
  metadataRevision,
  selectedMemberId,
  selectedRelationshipId = "",
  onSelectedMember,
  onChanged,
  onEditSecurityString,
  securityBusy = false,
  creationDisabled = false,
  memberCreationNotice,
  mode = "members",
  hierarchyId = "",
  relationshipsReady = true,
  placementContext,
}: {
  app?: ApplicationSummary;
  catalog: ApplicationCatalog | null;
  dimensionId: string;
  members: Member[];
  relationships: Relationship[];
  metadataRevision: number | null;
  selectedMemberId: string;
  selectedRelationshipId?: string;
  onSelectedMember: (memberId: string, relationship?: Relationship) => void;
  onChanged: () => Promise<void>;
  onEditSecurityString?: (member: Member) => void;
  securityBusy?: boolean;
  creationDisabled?: boolean;
  memberCreationNotice?: MemberCreationNotice;
  mode?: "members" | "relationships";
  hierarchyId?: string;
  relationshipsReady?: boolean;
  placementContext?: {
    label: string;
    state: "loading" | "ready" | "unavailable" | "inactive";
    includedMemberIds?: ReadonlySet<string>;
  };
}) {
  const mutationIntentKey = useStableMutationIntentKey("member-grid-ui");
  const [discovery, setDiscovery] = useState<AttributeDiscovery | null>(null);
  const definitionRequest = useRef<AbortController | null>(null);
  const canRead = Boolean(
    catalog?.functions["metadata.attribute-definition.list"],
  );
  const canReadReferenceMembers = Boolean(
    catalog?.functions["metadata.member.list"],
  );
  const viewOwner = metadataViewOwner(
    app,
    catalog,
    dimensionId,
    mode === "members" ? "" : hierarchyId,
  );
  // Record reads retain the strict authority/revision owner independently of
  // presentation preferences, which survive ordinary metadata edits.
  const definitionReadOwner = JSON.stringify([
    viewOwner,
    app && catalog ? outcomeAuthorityKey(app, catalog) : null,
    metadataRevision,
  ]);
  const currentDefinitionReadOwner = useRef(definitionReadOwner);
  currentDefinitionReadOwner.current = definitionReadOwner;
  const currentDiscovery =
    canRead && discovery?.owner === definitionReadOwner ? discovery : null;
  const definitions =
    currentDiscovery?.status === "ready" ? currentDiscovery.members : [];
  const relationshipDefinitions =
    currentDiscovery?.status === "ready" ? currentDiscovery.relationships : [];
  const definitionRevision =
    currentDiscovery?.status === "ready" ? currentDiscovery.revision : null;
  const reading = Boolean(
    canRead &&
      app &&
      dimensionId &&
      metadataRevision !== null &&
      (!currentDiscovery || currentDiscovery.status === "loading"),
  );
  const [view, setView] = useViewMemory(viewOwner, `metadata-grid:${mode}`, {
    memberSearch: "",
    memberStatus: "",
    windowStart: 0,
    relationshipSearch: "",
    relationshipStatus: "",
    relationshipWindowStart: 0,
    showMemberDetails: false as boolean,
    showMemberAccess: false as boolean,
    lastMemberSelection: "",
    lastPlacementSelection: "",
    memberColumns: null as string | null,
    relationshipColumns: null as string | null,
  });
  const parentViewOwner = metadataViewOwner(
    app,
    catalog,
    dimensionId,
    hierarchyId,
  );
  const [parentView, setParentView] = useViewMemory(
    parentViewOwner,
    "metadata-parent-placements",
    { expandedMemberId: "", returnPlacementId: "" },
  );
  const parentReturnFocus = useRef({
    owner: parentViewOwner,
    pending: Boolean(parentView.returnPlacementId),
  });
  function cancelParentReturn() {
    parentReturnFocus.current.pending = false;
    if (parentView.returnPlacementId)
      setParentView((current) => ({ ...current, returnPlacementId: "" }));
  }
  const {
    memberSearch,
    memberStatus,
    windowStart,
    relationshipSearch,
    relationshipStatus,
    relationshipWindowStart,
    showMemberDetails,
    showMemberAccess = false,
  } = view;
  const visibleAttributes: string[] = JSON.parse(view.memberColumns || "[]");
  const visibleRelationshipAttributes: string[] = JSON.parse(
    view.relationshipColumns || "[]",
  );
  function updateView<K extends keyof typeof view>(
    field: K,
    value: (typeof view)[K],
  ) {
    setView((current) => ({ ...current, [field]: value }));
  }
  const setMemberSearch = (value: string) => updateView("memberSearch", value);
  const setMemberStatus = (value: string) => updateView("memberStatus", value);
  const setWindowStart = (value: number) => updateView("windowStart", value);
  const setRelationshipSearch = (value: string) =>
    updateView("relationshipSearch", value);
  const setRelationshipStatus = (value: string) =>
    updateView("relationshipStatus", value);
  const setRelationshipWindowStart = (value: number) =>
    updateView("relationshipWindowStart", value);
  const setShowMemberDetails = (value: boolean) =>
    updateView("showMemberDetails", value);
  const setShowMemberAccess = (value: boolean) =>
    updateView("showMemberAccess", value);
  function updateColumns(
    field: "memberColumns" | "relationshipColumns",
    update: SetStateAction<string[]>,
  ) {
    setView((current) => ({
      ...current,
      [field]: JSON.stringify(
        typeof update === "function"
          ? update(JSON.parse(current[field] || "[]"))
          : update,
      ),
    }));
  }
  const setVisibleAttributes = (update: SetStateAction<string[]>) =>
    updateColumns("memberColumns", update);
  const setVisibleRelationshipAttributes = (update: SetStateAction<string[]>) =>
    updateColumns("relationshipColumns", update);
  const [editing, setEditing] = useState<AttributeEdit | null>(null);
  const [memberEditorLocation, setMemberEditorLocation] = useState<
    "grid" | "review"
  >("grid");
  const [memberDrafts, setMemberDrafts] = useState<
    Record<string, MemberCellDraft>
  >({});
  const [rangeSelection, setRangeSelection] = useState<{
    owner: string;
    anchor: MetadataGridCoordinate;
    focus: MetadataGridCoordinate;
  } | null>(null);

  const [draft, setDraft] = useState("");
  const [clear, setClear] = useState(false);

  const [referenceReading, setReferenceReading] = useState(false);
  const [referenceRetry, setReferenceRetry] = useState(0);
  const [referenceFailure, setReferenceFailure] = useState<{
    owner: string;
    dimensions: string;
    message: string;
  } | null>(null);
  const referenceRetryButton = useRef<HTMLButtonElement>(null);
  const referenceReturnFocus = useRef<{
    owner: string;
    origin: HTMLButtonElement;
  } | null>(null);
  const [referenceCache, setReferenceCache] = useState<{
    owner: string;
    members: Map<string, MetadataMember[]>;
  } | null>(null);
  // Display names and chooser inputs are current read results, not view
  // preferences. Withdraw an older owner's rows before any new effect runs.
  const referenceMembers = useMemo(
    () =>
      canReadReferenceMembers && referenceCache?.owner === definitionReadOwner
        ? referenceCache.members
        : new Map<string, MetadataMember[]>(),
    [canReadReferenceMembers, referenceCache, definitionReadOwner],
  );
  const [referenceChooserOpen, setReferenceChooserOpen] = useState(false);
  const [refreshingValues, setRefreshingValues] = useState(false);
  // An identity token carries no records. A known stale context fences new
  // writes until a verified value read or a fresh parent publication replaces it.
  const memberContextOwner = useMemo(
    () => ({}),
    [definitionReadOwner, members, mode],
  );
  const [invalidatedMemberContext, setInvalidatedMemberContext] = useState<
    typeof memberContextOwner | null
  >(null);
  const [memberReviewRead, setMemberReviewRead] = useState<{
    owner: string;
    scope: string;
    controller: AbortController;
  } | null>(null);
  const memberReviewRequest = useRef<typeof memberReviewRead>(null);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  const [editReturnNotice, setEditReturnNotice] = useState<{
    scope: string;
    text: string;
  } | null>(null);
  const [creatingMember, setCreatingMember] = useState(false);
  const [createdMember, setLocalCreatedMember] = useState<{
    owner: string;
    id: string;
    name: string;
  } | null>(null);
  const createdMemberAction = useRef<HTMLButtonElement>(null);
  const memberCreatePanel = useRef<HTMLElement | null>(null);
  const memberCreateField = useRef<HTMLInputElement | null>(null);
  const memberCreateLaunch = useRef<HTMLButtonElement | null>(null);
  const memberWorkspace = useRef<HTMLDivElement | null>(null);
  function revealAttributeColumn(attributeId: string) {
    const workspace = memberWorkspace.current;
    if (!workspace) return;
    const cells = [
      ...workspace.querySelectorAll<HTMLElement>("[data-attribute-id]"),
    ].filter((cell) => cell.dataset.attributeId === attributeId);
    const selectedId =
      mode === "members" ? selectedMemberId : selectedRelationshipId;
    const cell =
      cells.find((item) => item.dataset.attributeObjectId === selectedId) ||
      cells[0];
    const header = [
      ...workspace.querySelectorAll<HTMLElement>("[data-attribute-column]"),
    ].find((item) => item.dataset.attributeColumn === attributeId);
    const target = cell && cell.tabIndex >= 0 ? cell : header;
    target?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    target?.focus({ preventScroll: true });
  }
  const memberCreateFocus = useRef<{
    scope: string;
    action: "open" | "return" | "result";
  } | null>(null);
  const [newMemberId, setNewMemberId] = useState("");
  const [newMemberName, setNewMemberName] = useState("");
  const [newMemberShort, setNewMemberShort] = useState("");
  const [newMemberSemantic, setNewMemberSemantic] = useState("");

  const [newMemberDraftRevision, setNewMemberDraftRevision] =
    useState(metadataRevision);
  const readGeneration = useRef(0);
  const referenceReadGeneration = useRef(0);
  const editOrigin = useRef<HTMLElement | null>(null);
  const editReturnCell = useRef<AttributeCell | null>(null);
  const returnFocusAfterEdit = useRef<"cancel" | "done" | null>(null);
  const savedCellReturn = useRef<{
    cell: NonNullable<GridAttributeAttempt["returnCell"]>;
    minimumRevision: number;
  } | null>(null);
  const stopSavedCellFocus = useRef<(() => void) | undefined>(undefined);
  const reviewControl = useRef<HTMLButtonElement | null>(null);
  const batchReviewControl = useRef<HTMLButtonElement | null>(null);
  const textEditHelpId = useId();
  const scopeKey = JSON.stringify([
    app?.workspaceId,
    app?.applicationId,
    dimensionId,
    mode,
  ]);
  // The opaque access context also changes after ordinary metadata writes.
  // Focus ownership follows this visit and its current access/lifecycle fields;
  // the rendered, freshly authorized cells remain the only return targets.
  const focusOwner = JSON.stringify([
    scopeKey,
    hierarchyId,
    catalog?.applicationAccess,
    catalog?.revisions.security,
    catalog?.revisions.policy,
    catalog?.revisions.schemaEpoch,
    catalog?.revisions.capability,
  ]);
  const currentScope = useRef(scopeKey);
  currentScope.current = scopeKey;
  useEffect(() => {
    const owner = definitionReadOwner;
    const scope = scopeKey;
    return () => {
      const pending = memberReviewRequest.current;
      if (pending?.owner === owner && pending.scope === scope) {
        pending.controller.abort();
        memberReviewRequest.current = null;
      }
    };
  }, [definitionReadOwner, scopeKey]);
  const attributeRecovery = useAttributeRecovery<GridAttributeAttempt>(
    app,
    catalog,
    scopeKey,
    `metadata-attribute-save:${dimensionId}:${mode}`,
    (details) => {
      setMemberDrafts({});
      setEditing(null);
      setRangeSelection(null);
      if (details.returnCell)
        savedCellReturn.current = {
          cell: details.returnCell,
          minimumRevision: details.metadataRevision + 1,
        };
      setResult(
        details.kind === "batch"
          ? "The member attribute changeset was applied atomically."
          : "The value was applied.",
      );
      void onChanged().catch(() => {
        if (currentScope.current === scopeKey)
          setError(
            "The save was confirmed. Refresh the members to see the current values.",
          );
      });
    },
  );
  const creationOwner = JSON.stringify([
    scopeKey,
    catalog?.applicationAccess.issuer,
    catalog?.applicationAccess.subjectId,
  ]);
  const currentCreationOwner = useRef(creationOwner);
  currentCreationOwner.current = creationOwner;
  const creationActor = catalog?.applicationAccess.subjectId;
  const creationDraft = {
    newMemberId,
    newMemberName,
    newMemberShort,
    newMemberSemantic,
    newMemberDraftRevision,
  };
  const creationSubmit = useRef<HTMLButtonElement>(null);
  const creationRecovery = useMetadataCreationRecovery<{
    actorId: string;
    metadataRevision: number;
    draft: typeof creationDraft;
    focusAfterCreate: boolean;
  }>(
    app,
    catalog,
    creationOwner,
    "member",
    (details) => {
      if (
        currentScope.current !== scopeKey ||
        currentCreationOwner.current !== creationOwner
      )
        return;
      if (
        details.focusAfterCreate &&
        (document.activeElement === document.body ||
          memberCreatePanel.current?.contains(document.activeElement))
      )
        memberCreateFocus.current = { scope: scopeKey, action: "result" };
      resetNewMember();
      setCreatedMember({
        owner: creationOwner,
        id: details.draft.newMemberId,
        name: details.draft.newMemberName,
      });
      void onChanged().catch((reason) => {
        if (
          currentScope.current === scopeKey &&
          currentCreationOwner.current === creationOwner
        )
          setError(
            `The member was created, but its updated list could not be read. ${reason instanceof Error ? reason.message : ""}`,
          );
      });
    },
    dimensionId,
  );
  useLayoutEffect(() => {
    resetNewMember();
  }, [
    app?.workspaceId,
    app?.applicationId,
    dimensionId,
    catalog?.applicationAccess.issuer,
    catalog?.applicationAccess.subjectId,
  ]);
  const creationLocked = creationRecovery.busy || creationRecovery.pending;
  useEffect(() => {
    if (
      creationRecovery.message &&
      !creationLocked &&
      document.activeElement === document.body
    )
      return focusWhenInteractive(creationSubmit.current);
  }, [creationRecovery.message, creationLocked]);
  function resumeCreationDraft() {
    const original = creationRecovery.closeRecovery();
    if (!original) return;
    const saved = original.draft;
    setNewMemberId(saved.newMemberId);
    setNewMemberName(saved.newMemberName);
    setNewMemberShort(saved.newMemberShort);
    setNewMemberSemantic(saved.newMemberSemantic);
    setNewMemberDraftRevision(saved.newMemberDraftRevision);
    setCreatingMember(true);
    memberCreateFocus.current = { scope: scopeKey, action: "open" };
  }
  const busy =
    reading ||
    referenceReading ||
    refreshingValues ||
    invalidatedMemberContext === memberContextOwner ||
    (memberReviewRead?.owner === definitionReadOwner &&
      memberReviewRead.scope === scopeKey) ||
    creationLocked ||
    attributeRecovery.busy ||
    attributeRecovery.pending;
  useLayoutEffect(() => {
    const document = memberWorkspace.current?.ownerDocument;
    if (!document) return;
    const cancel = () => {
      savedCellReturn.current = null;
      stopSavedCellFocus.current?.();
      stopSavedCellFocus.current = undefined;
    };
    // Observe focus choices throughout the visit, including the interval
    // between save acknowledgement and the next passive refresh effect.
    document.addEventListener("focusin", cancel);
    return () => {
      document.removeEventListener("focusin", cancel);
      cancel();
    };
  }, [scopeKey]);
  useEffect(() => {
    // The ordinary save controls are replaced during original-save recovery.
    // A definite first refusal restores them. Keep keyboard users at that
    // action if its removal dropped focus to the document, without moving
    // focus away from another control the user has chosen.
    if (
      attributeRecovery.refusalCode &&
      !attributeRecovery.busy &&
      !attributeRecovery.pending &&
      document.activeElement === document.body
    )
      return focusWhenInteractive(
        batchReviewControl.current || reviewControl.current,
      );
  }, [
    attributeRecovery.refusalCode,
    attributeRecovery.busy,
    attributeRecovery.pending,
  ]);
  const creationResult = memberCreationNotice
    ? memberCreationNotice.value
    : createdMember?.owner === creationOwner
      ? createdMember
      : null;
  function setCreatedMember(value: typeof createdMember) {
    if (memberCreationNotice)
      memberCreationNotice.onChange(
        value ? { id: value.id, name: value.name } : null,
      );
    else setLocalCreatedMember(value);
  }
  const createdSnapshotMember = creationResult
    ? members.find((member) => member.member_id === creationResult.id)
    : undefined;

  const canWrite = Boolean(catalog?.functions["metadata.attribute-value.set"]);
  const canPatchMemberValues = Boolean(
    catalog?.functions["metadata.attribute-values.patch"],
  );
  const canCreateMember = Boolean(catalog?.functions["metadata.member.create"]);
  const newMemberDirty = Boolean(
    newMemberId || newMemberName || newMemberShort || newMemberSemantic,
  );
  const newMemberCurrent = newMemberDraftRevision === metadataRevision;
  const newMemberValid = Boolean(
    creationActor &&
      canCreateMember &&
      !creationDisabled &&
      metadataRevision !== null &&
      newMemberCurrent &&
      validMetadataText(newMemberId) &&
      validMetadataText(newMemberName) &&
      validMetadataDescription(newMemberShort, 500) &&
      validMetadataDescription(newMemberSemantic, 10000) &&
      !members.some((member) => member.member_id === newMemberId),
  );
  useEffect(() => {
    const request = memberCreateFocus.current;
    if (!request) return;
    if (request.scope !== scopeKey) {
      memberCreateFocus.current = null;
      return;
    }
    if (
      request.action === "open" &&
      creatingMember &&
      memberCreateField.current
    ) {
      memberCreateFocus.current = null;
      memberCreateField.current.focus({ preventScroll: true });
      memberCreatePanel.current?.scrollIntoView?.({ block: "start" });
      memberCreateField.current.scrollIntoView?.({
        block: "nearest",
        inline: "nearest",
      });
    } else if (request.action !== "open" && !creatingMember && !busy) {
      memberCreateFocus.current = null;
      if (
        request.action === "result" &&
        document.activeElement !== document.body
      )
        return;
      const target =
        request.action === "result" && createdMemberAction.current
          ? createdMemberAction.current
          : memberCreateLaunch.current;
      if (target && !target.disabled) target.focus();
      else memberWorkspace.current?.focus();
    }
  }, [creatingMember, busy, creationDisabled, canCreateMember, scopeKey]);
  const activeDefinitions = definitions.filter(
    (definition) => definition.status === "Active",
  );
  const activeRelationshipDefinitions = relationshipDefinitions.filter(
    (definition) => definition.status === "Active",
  );
  const selectedDefinitions = activeDefinitions.filter((definition) =>
    visibleAttributes.includes(definition.attribute_id),
  );
  const selectedRelationshipDefinitions = activeRelationshipDefinitions.filter(
    (definition) =>
      visibleRelationshipAttributes.includes(definition.attribute_id),
  );
  const visibleReferenceDimensions = Array.from(
    new Set(
      // Hidden view preferences must not introduce reads, busy state or
      // failures into the grid the user is currently working in.
      (mode === "relationships"
        ? selectedRelationshipDefinitions
        : selectedDefinitions
      ).flatMap((definition) => {
        if (definition.value_type !== "MemberReference") return [];
        const referenceDimension = referenceDimensionId(definition);
        return referenceDimension ? [referenceDimension] : [];
      }),
    ),
  ).sort();
  const visibleReferenceDimensionKey =
    visibleReferenceDimensions.join("\u0000");
  const currentReferenceFailure =
    canReadReferenceMembers &&
    referenceFailure?.owner === definitionReadOwner &&
    referenceFailure.dimensions === visibleReferenceDimensionKey
      ? referenceFailure.message
      : null;
  useEffect(() => {
    const pending = referenceReturnFocus.current;
    const workspace = memberWorkspace.current;
    if (!pending || !workspace) return;
    const document = workspace.ownerDocument;
    if (
      pending.owner !== focusOwner ||
      (document.activeElement !== document.body &&
        document.activeElement !== pending.origin)
    ) {
      referenceReturnFocus.current = null;
      return;
    }
    let stopWaiting: (() => void) | undefined;
    const cancel = () => {
      referenceReturnFocus.current = null;
      document.removeEventListener("focusin", cancel);
      stopWaiting?.();
    };
    document.addEventListener("focusin", cancel);
    if (!busy)
      stopWaiting = focusWhenInteractive(
        currentReferenceFailure ? referenceRetryButton.current : workspace,
      );
    return () => {
      document.removeEventListener("focusin", cancel);
      stopWaiting?.();
    };
  }, [busy, currentReferenceFailure, focusOwner]);
  const memberNameById = new Map(
    members.map((member) => [member.member_id, member.name]),
  );
  const relationshipLabel = (relationship: Relationship) =>
    relationship.name ||
    `${memberNameById.get(relationship.child_member_id) || relationship.child_member_id} under ${memberNameById.get(relationship.parent_member_id) || relationship.parent_member_id}`;
  const memberIdentityLabel = (memberId: string) => {
    const name = memberNameById.get(memberId);
    return name && name !== memberId ? `${name} (${memberId})` : memberId;
  };
  const filteredMembers = useMemo(() => {
    const search = memberSearch.trim().toLowerCase();
    return members.filter(
      (member) =>
        (!memberStatus || member.status === memberStatus) &&
        (!search ||
          [
            member.member_id,
            member.name,
            member.status,
            member.short_description || "",
          ].some((value) => value.toLowerCase().includes(search))),
    );
  }, [members, memberSearch, memberStatus]);
  const filteredRelationships = useMemo(() => {
    const search = relationshipSearch.trim().toLowerCase();
    return relationships.filter(
      (relationship) =>
        (!relationshipStatus || relationship.status === relationshipStatus) &&
        (!search ||
          [
            relationship.name || "",
            relationship.short_description || "",
            relationship.status,
            relationship.parent_member_id,
            relationship.child_member_id,
            memberNameById.get(relationship.parent_member_id) || "",
            memberNameById.get(relationship.child_member_id) || "",
          ].some((value) => value.toLowerCase().includes(search))),
    );
  }, [relationships, relationshipSearch, relationshipStatus, members]);
  const selectedMemberIndex = filteredMembers.findIndex(
    (member) => member.member_id === selectedMemberId,
  );
  const selectedPlacementIndex = filteredRelationships.findIndex(
    (row) =>
      row.relationship_id === selectedRelationshipId &&
      row.child_member_id === selectedMemberId,
  );
  const placementSelection = JSON.stringify([
    selectedMemberId,
    selectedRelationshipId,
  ]);
  const currentSelectedMember = members.find(
    (member) => member.member_id === selectedMemberId,
  );
  const currentSelectedPlacement = relationships.find(
    (row) =>
      row.relationship_id === selectedRelationshipId &&
      row.child_member_id === selectedMemberId,
  );
  useEffect(() => {
    if (
      mode === "relationships" ||
      view.lastMemberSelection === selectedMemberId
    )
      return;
    setView((current) => ({
      ...current,
      lastMemberSelection: selectedMemberId,
      windowStart:
        selectedMemberIndex >= 0
          ? Math.floor(selectedMemberIndex / ROW_WINDOW) * ROW_WINDOW
          : current.windowStart,
    }));
  }, [mode, selectedMemberId, selectedMemberIndex, view.lastMemberSelection]);
  useEffect(() => {
    if (
      mode === "members" ||
      !relationshipsReady ||
      view.lastPlacementSelection === placementSelection
    )
      return;
    setView((current) => ({
      ...current,
      lastPlacementSelection: placementSelection,
      relationshipWindowStart:
        selectedPlacementIndex >= 0
          ? Math.floor(selectedPlacementIndex / ROW_WINDOW) * ROW_WINDOW
          : current.relationshipWindowStart,
    }));
  }, [
    mode,
    relationshipsReady,
    placementSelection,
    selectedPlacementIndex,
    view.lastPlacementSelection,
  ]);
  const baseWindowedMembers = filteredMembers.slice(
    windowStart,
    windowStart + ROW_WINDOW,
  );
  const memberPageIds = JSON.stringify(
    baseWindowedMembers.map((member) => member.member_id),
  );
  const memberValuesRequired =
    mode === "members" &&
    selectedDefinitions.length > 0 &&
    baseWindowedMembers.length > 0;
  const [memberValueRetry, setMemberValueRetry] = useState(0);
  const memberValueOwner = useMemo(
    () => ({
      authority: definitionReadOwner,
      members,
      ids: baseWindowedMembers.map((member) => member.member_id),
      readContext: catalog?.metadataReadContext,
      canRead: canReadReferenceMembers,
      required: memberValuesRequired,
      retry: memberValueRetry,
    }),
    [
      definitionReadOwner,
      members,
      memberPageIds,
      memberValuesRequired,
      memberValueRetry,
      catalog?.metadataReadContext,
      canReadReferenceMembers,
    ],
  );
  const currentMemberValueOwner = useRef(memberValueOwner);
  currentMemberValueOwner.current = memberValueOwner;
  const [memberValueResult, setMemberValueResult] = useState<
    | { owner: typeof memberValueOwner; status: "loading" }
    | {
        owner: typeof memberValueOwner;
        status: "ready";
        rows: Map<string, LoadedMemberValues>;
      }
    | {
        owner: typeof memberValueOwner;
        status: "failed";
        message: string;
        contextChanged: boolean;
      }
    | null
  >(null);
  const currentMemberValues =
    memberValueResult?.owner === memberValueOwner ? memberValueResult : null;
  const memberValuesReady =
    !memberValuesRequired || currentMemberValues?.status === "ready";
  const canLoadMemberValues = Boolean(
    app && metadataRevision !== null && canReadReferenceMembers,
  );
  const memberValueStatusId = useId();
  useEffect(() => {
    if (!memberValuesRequired) {
      setMemberValueResult(null);
      return;
    }
    if (!app || metadataRevision === null || !canReadReferenceMembers) {
      setMemberValueResult({
        owner: memberValueOwner,
        status: "failed",
        message:
          "Member attribute values are not available in this application context.",
        contextChanged: true,
      });
      return;
    }
    const controller = new AbortController();
    const current = () =>
      !controller.signal.aborted &&
      currentMemberValueOwner.current === memberValueOwner;
    setMemberValueResult({ owner: memberValueOwner, status: "loading" });
    void readMemberValuesForIds({
      dimensionId,
      memberIds: memberValueOwner.ids,
      metadataRevision,
      readContext: catalog?.metadataReadContext,
      signal: controller.signal,
      readPage: (args) =>
        readProgram(app, "metadata.member.list", args, controller.signal),
    })
      .then((rows) => {
        if (current()) {
          setInvalidatedMemberContext((owner) =>
            owner === memberContextOwner ? null : owner,
          );
          setMemberValueResult({
            owner: memberValueOwner,
            status: "ready",
            rows,
          });
        }
      })
      .catch((reason: unknown) => {
        if (!current()) return;
        const contextChanged =
          (reason instanceof MemberValueReadError &&
            reason.kind === "context") ||
          (reason instanceof ApiError &&
            (reason.kind === "authorization" ||
              reason.kind === "authentication" ||
              [
                "APPLICATION_UNAVAILABLE",
                "WORKSPACE_UNAVAILABLE",
                "STALE_METADATA_REVISION",
                "METADATA_CHANGED_DURING_READ",
                "METADATA_DIRECTORY_READ_AUTHORIZATION_STALE",
                "METADATA_DIRECTORY_CURSOR_REQUIRED",
                "METADATA_DIRECTORY_CURSOR_STALE",
              ].includes(reason.code)));
        if (contextChanged) setInvalidatedMemberContext(memberContextOwner);
        setMemberValueResult({
          owner: memberValueOwner,
          status: "failed",
          message:
            reason instanceof ApiError && reason.message === reason.code
              ? contextChanged
                ? "The model or your access changed. Read the current model before editing these values."
                : "Unable to read the current member attribute values. Try again."
              : reason instanceof Error
                ? reason.message
                : "Unable to read the current member attribute values.",
          contextChanged,
        });
      });
    return () => controller.abort();
  }, [
    memberValueOwner,
    memberContextOwner,
    app?.workspaceId,
    app?.applicationId,
    dimensionId,
    metadataRevision,
    canReadReferenceMembers,
    catalog?.metadataReadContext,
  ]);
  const windowedMembers = baseWindowedMembers.map((member) =>
    currentMemberValues?.status === "ready"
      ? currentMemberValues.rows.get(member.member_id) || member
      : member,
  );
  useEffect(() => {
    const pending = savedCellReturn.current;
    const workspace = memberWorkspace.current;
    if (!pending || !workspace) return;
    const document = workspace.ownerDocument;
    const active = document.activeElement;
    const returnCellFocused =
      active &&
      workspace.contains(active) &&
      active.getAttribute("data-attribute-scope") === pending.cell.scope &&
      active.getAttribute("data-attribute-object-id") ===
        pending.cell.objectId &&
      active.getAttribute("data-attribute-id") === pending.cell.attributeId;
    // A user may focus the submitted cell to copy it while saving. Keep its
    // return target when the following refresh temporarily makes it inert.
    if (
      pending.cell.owner !== focusOwner ||
      (active !== document.body && !returnCellFocused)
    ) {
      savedCellReturn.current = null;
      return;
    }
    let stopWaiting: (() => void) | undefined;
    if (
      !busy &&
      (pending.cell.scope !== "Member" || memberValuesReady) &&
      metadataRevision !== null &&
      metadataRevision >= pending.minimumRevision &&
      definitionRevision === metadataRevision
    ) {
      const cell = [
        ...workspace.querySelectorAll<HTMLElement>(
          "[data-attribute-object-id]",
        ),
      ].find(
        (element) =>
          element.dataset.attributeScope === pending.cell.scope &&
          element.dataset.attributeObjectId === pending.cell.objectId &&
          element.dataset.attributeId === pending.cell.attributeId &&
          element.tabIndex >= 0,
      );
      // Preserve filters/columns if the cell is no longer in this view.
      stopWaiting = focusWhenInteractive(cell || workspace);
      stopSavedCellFocus.current = stopWaiting;
    }
    return () => {
      stopWaiting?.();
      if (stopSavedCellFocus.current === stopWaiting)
        stopSavedCellFocus.current = undefined;
    };
  }, [
    busy,
    memberValuesReady,
    metadataRevision,
    definitionRevision,
    focusOwner,
    members,
    relationships,
  ]);
  const windowedRelationships = filteredRelationships.slice(
    relationshipWindowStart,
    relationshipWindowStart + ROW_WINDOW,
  );
  // Coordinates are meaningful only for the exact authorized display that
  // produced them. Paging or changing columns must not retarget a rectangle.
  const rangeOwner = JSON.stringify([
    viewOwner,
    mode,
    windowedMembers.map((member) => member.member_id),
    selectedDefinitions.map((definition) => definition.attribute_id),
  ]);
  const ownedRange =
    rangeSelection?.owner === rangeOwner ? rangeSelection : null;
  const selectedRange = ownedRange
    ? metadataGridRange(ownedRange.anchor, ownedRange.focus)
    : null;
  const memberDraftList = Object.values(memberDrafts);
  const membersById = useMemo(
    () => new Map(members.map((member) => [member.member_id, member])),
    [members],
  );
  const reviewEditing =
    editing?.scope === "Member" && memberEditorLocation === "review";
  // Keep the current editor mounted even while its value temporarily matches
  // the saved value and therefore no longer belongs to the pending changes.
  const reviewCells: MemberCellDraft[] = [...memberDraftList];
  if (
    reviewEditing &&
    !memberDrafts[memberCellKey(editing.objectId, editing.attributeId)]
  )
    reviewCells.push({ ...editing, scope: "Member", draft, clear });
  const memberDraftValidationErrors = memberDraftList.flatMap((cell) => {
    const typedError = attributeDraftValidationError(
      cell.definition,
      cell.draft,
      cell.clear,
    );
    if (typedError)
      return [
        `${cell.objectName} · ${cell.definition.display_name}: ${typedError}`,
      ];
    if (cell.definition.value_type !== "MemberReference" || !cell.draft)
      return [];
    const referenceDimension = referenceDimensionId(cell.definition);
    const available =
      referenceDimension === dimensionId
        ? members
        : referenceMembers.get(referenceDimension || "") || [];
    return available.some(
      (member) => member.status === "Active" && member.member_id === cell.draft,
    )
      ? []
      : [`${cell.objectName} · Choose a current authorized referenced member.`];
  });
  const staleMemberDrafts = memberDraftList.some((cell) => {
    const object = membersById.get(cell.objectId);
    const definition = activeDefinitions.find(
      (candidate) => candidate.attribute_id === cell.attributeId,
    );
    return (
      cell.metadataRevision === null ||
      cell.metadataRevision !== metadataRevision ||
      cell.metadataRevision !== definitionRevision ||
      cell.securityRevision !== (catalog?.revisions.security ?? null) ||
      object?.status !== "Active" ||
      !definition ||
      definition.state_token !== cell.definition.state_token
    );
  });
  const memberBatchSupported = canPatchMemberValues;
  const editingCellVisible = Boolean(
    editing &&
      (editing.scope === "Member"
        ? mode !== "relationships" &&
          activeDefinitions.some(
            (definition) => definition.attribute_id === editing.attributeId,
          ) &&
          windowedMembers.some(
            (member) => member.member_id === editing.objectId,
          ) &&
          visibleAttributes.includes(editing.attributeId)
        : mode !== "members" &&
          activeRelationshipDefinitions.some(
            (definition) => definition.attribute_id === editing.attributeId,
          ) &&
          windowedRelationships.some(
            (relationship) => relationship.relationship_id === editing.objectId,
          ) &&
          visibleRelationshipAttributes.includes(editing.attributeId)),
  );
  const selectedDefinition = editing
    ? (editing.scope === "Member"
        ? activeDefinitions
        : activeRelationshipDefinitions
      ).find((definition) => definition.attribute_id === editing.attributeId)
    : undefined;
  const selectedObject = editing
    ? editing.scope === "Member"
      ? members.find((member) => member.member_id === editing.objectId)
      : relationships.find(
          (relationship) => relationship.relationship_id === editing.objectId,
        )
    : undefined;
  const nextValue = editing
    ? readAttributeDraft(editing.definition.value_type, draft, clear).value
    : null;
  const editChanged = Boolean(
    editing &&
      attributeDraftChanged(
        editing.definition,
        editing.sourceValue,
        draft,
        clear,
      ),
  );
  const staleEdit = Boolean(
    editing &&
      (editing.metadataRevision === null ||
        editing.metadataRevision !== metadataRevision ||
        editing.metadataRevision !== definitionRevision ||
        editing.securityRevision !== (catalog?.revisions.security ?? null) ||
        !selectedObject ||
        !selectedDefinition ||
        selectedDefinition.state_token !== editing.definition.state_token),
  );
  const editValidationError = (() => {
    if (!editing) return null;
    const typedError = attributeDraftValidationError(
      editing.definition,
      draft,
      clear,
    );
    if (typedError) return typedError;
    if (editing.definition.value_type !== "MemberReference" || !draft)
      return null;
    const referenceDimension = referenceDimensionId(editing.definition);
    const available =
      referenceDimension === dimensionId
        ? members
        : referenceMembers.get(referenceDimension || "") || [];
    return available.some(
      (member) => member.status === "Active" && member.member_id === draft,
    )
      ? null
      : "Choose a current authorized referenced member.";
  })();
  usePreservedDraft(
    app?.workspaceId || "none",
    app?.applicationId || "none",
    `metadata-member-grid:${dimensionId}:${mode}`,
    "Unsaved metadata attribute value",
    Boolean(memberDraftList.length || (editing && editChanged)),
    {
      editing,
      draft,
      clear,
      memberDrafts,
    },
    (saved) => {
      setEditing(saved.editing);
      setDraft(saved.draft);
      setClear(saved.clear);
      setMemberDrafts(saved.memberDrafts || {});
    },
  );
  usePreservedDraft(
    app?.workspaceId || "none",
    app?.applicationId || "none",
    `metadata-member-create:${dimensionId}`,
    "Unsaved member creation",
    creatingMember && newMemberDirty && !creationRecovery.pending,
    {
      creatingMember,
      newMemberId,
      newMemberName,
      newMemberShort,
      newMemberSemantic,
      newMemberDraftRevision,
    },
    (saved) => {
      setCreatingMember(saved.creatingMember);
      setNewMemberId(saved.newMemberId);
      setNewMemberName(saved.newMemberName);
      setNewMemberShort(saved.newMemberShort);
      setNewMemberSemantic(saved.newMemberSemantic);
      setNewMemberDraftRevision(saved.newMemberDraftRevision);
    },
  );

  const placementsByMember = useMemo(() => {
    const index = new Map<string, Relationship[]>();
    for (const relationship of relationships) {
      if (relationship.status !== "Active") continue;
      const current = index.get(relationship.child_member_id) || [];
      current.push(relationship);
      index.set(relationship.child_member_id, current);
    }
    return index;
  }, [relationships]);

  useEffect(() => {
    if (parentReturnFocus.current.owner !== parentViewOwner)
      parentReturnFocus.current = {
        owner: parentViewOwner,
        pending: Boolean(parentView.returnPlacementId),
      };
    if (
      mode !== "members" ||
      !parentReturnFocus.current.pending ||
      !parentView.returnPlacementId ||
      !relationshipsReady ||
      placementContext?.state === "loading"
    )
      return;
    parentReturnFocus.current.pending = false;
    const target = [
      ...(memberWorkspace.current?.querySelectorAll<HTMLButtonElement>(
        "button[data-parent-placement]",
      ) ?? []),
    ].find(
      (button) =>
        button.dataset.parentPlacement === parentView.returnPlacementId,
    );
    const active = document.activeElement;
    if (
      target &&
      (active === document.body ||
        active === document.getElementById("main-content"))
    )
      return focusWhenInteractive(target);
  }, [
    mode,
    parentViewOwner,
    parentView.returnPlacementId,
    relationshipsReady,
    placementContext?.state,
    relationships,
    members,
    memberSearch,
    memberStatus,
    windowStart,
    parentView.expandedMemberId,
  ]);

  useEffect(() => {
    setDiscovery(null);
    setEditing(null);
    setMemberEditorLocation("grid");
    setMemberDrafts({});
    setRangeSelection(null);

    setDraft("");
    setClear(false);
    setReferenceCache(null);
    setReferenceFailure(null);
    setReferenceChooserOpen(false);
    setReferenceReading(false);

    setRefreshingValues(false);
    setError("");
    setResult("");
    editOrigin.current = null;
    editReturnCell.current = null;
    savedCellReturn.current = null;
    referenceReturnFocus.current = null;
    returnFocusAfterEdit.current = null;
    setEditReturnNotice(null);
    referenceReadGeneration.current += 1;
  }, [app?.workspaceId, app?.applicationId, dimensionId, mode]);

  useEffect(() => {
    if (!editing && returnFocusAfterEdit.current) {
      const reason = returnFocusAfterEdit.current;
      returnFocusAfterEdit.current = null;
      const origin = editOrigin.current;
      if (origin?.isConnected) origin.focus();
      else memberWorkspace.current?.focus();
      if (reason === "cancel" && origin && origin === document.activeElement) {
        const label = origin.getAttribute("aria-label");
        if (label)
          setEditReturnNotice({
            scope: scopeKey,
            text: `Edit cancelled. ${label}`,
          });
      }
    }
  }, [editing, scopeKey]);

  useEffect(() => {
    const generation = ++readGeneration.current;

    if (canRead && app && dimensionId && metadataRevision !== null)
      void readDefinitions(generation);
    else setDiscovery(null);
    return () => {
      readGeneration.current += 1;
      definitionRequest.current?.abort();
    };
  }, [
    app?.workspaceId,
    app?.applicationId,
    dimensionId,
    mode,
    metadataRevision,
    canRead,
    definitionReadOwner,
  ]);

  useEffect(() => {
    const generation = ++referenceReadGeneration.current;
    const missing = visibleReferenceDimensions.filter(
      (referenceDimension) =>
        referenceDimension !== dimensionId &&
        !referenceMembers.has(referenceDimension),
    );
    if (
      !app ||
      metadataRevision === null ||
      !canReadReferenceMembers ||
      missing.length === 0
    ) {
      setReferenceReading(false);
      return;
    }
    const controller = new AbortController();
    const current = () =>
      !controller.signal.aborted &&
      generation === referenceReadGeneration.current &&
      currentDefinitionReadOwner.current === definitionReadOwner;
    setReferenceReading(true);
    setReferenceFailure(null);
    void Promise.all(
      missing.map(async (referenceDimension) => {
        const result = await collectCapabilityMembers(
          referenceDimension,
          (arguments_) =>
            readProgram(
              app,
              "metadata.member.list",
              { ...arguments_, view: "basic" },
              controller.signal,
            ),
          metadataRevision,
        );
        return [
          referenceDimension,
          result.rows.filter((member) => member.status === "Active"),
        ] as const;
      }),
    )
      .then((loaded) => {
        if (!current()) return;
        setReferenceCache((cached) => {
          const members = new Map(
            cached?.owner === definitionReadOwner ? cached.members : [],
          );
          for (const [dimension, rows] of loaded) members.set(dimension, rows);
          return { owner: definitionReadOwner, members };
        });
      })
      .catch((reason: unknown) => {
        if (!current()) return;
        setReferenceFailure({
          owner: definitionReadOwner,
          dimensions: visibleReferenceDimensionKey,
          message:
            reason instanceof Error
              ? reason.message
              : "Unable to read referenced members.",
        });
      })
      .finally(() => {
        if (current()) setReferenceReading(false);
      });
    return () => controller.abort();
  }, [
    app?.workspaceId,
    app?.applicationId,
    metadataRevision,
    catalog?.revisions.security,
    canReadReferenceMembers,
    definitionReadOwner,
    visibleReferenceDimensionKey,
    referenceMembers,
    dimensionId,
    // A successful parent refresh publishes fresh rows even when the revision
    // is unchanged. Retry missing lookups; retain completed same-owner reads.
    members,
    referenceRetry,
  ]);

  useEffect(() => {
    if (!newMemberDirty) setNewMemberDraftRevision(metadataRevision);
  }, [metadataRevision]);

  useEffect(() => {
    if (windowStart >= filteredMembers.length)
      setWindowStart(
        Math.max(0, Math.ceil(filteredMembers.length / ROW_WINDOW) - 1) *
          ROW_WINDOW,
      );
  }, [filteredMembers.length, windowStart]);

  useEffect(() => {
    if (
      relationshipsReady &&
      relationshipWindowStart >= filteredRelationships.length
    )
      setRelationshipWindowStart(
        Math.max(0, Math.ceil(filteredRelationships.length / ROW_WINDOW) - 1) *
          ROW_WINDOW,
      );
  }, [
    filteredRelationships.length,
    relationshipWindowStart,
    relationshipsReady,
  ]);

  async function readDefinitions(generation: number) {
    if (!app || !dimensionId || !canRead || metadataRevision === null) return;
    definitionRequest.current?.abort();
    const controller = new AbortController();
    definitionRequest.current = controller;
    setDiscovery({ owner: definitionReadOwner, status: "loading" });
    const current = () =>
      !controller.signal.aborted &&
      generation === readGeneration.current &&
      currentDefinitionReadOwner.current === definitionReadOwner;
    try {
      const scope = {
        workspaceId: app.workspaceId,
        applicationId: app.applicationId,
      };
      async function readScope(definitionScope: "Member" | "Relationship") {
        const page =
          await collectCapabilityAttributeDefinitions<AttributeDefinition>(
            (continuation) =>
              readProgram(
                scope,
                "metadata.attribute-definition.list",
                {
                  scope: definitionScope,
                  dimensionId,
                  status: "Active",
                  limit: 200,
                  ...continuation,
                },
                controller.signal,
              ),
            { maximumRows: 200 },
          );
        return { found: page.rows, revision: page.finalPage.metadataRevision };
      }
      const [memberResult, relationshipResult] = await Promise.all([
        readScope("Member"),
        readScope("Relationship"),
      ]);
      if (
        memberResult.revision !== relationshipResult.revision ||
        memberResult.revision !== metadataRevision
      )
        throw new Error(
          "Metadata changed while reading attribute definitions.",
        );
      if (!current()) return;
      setDiscovery({
        owner: definitionReadOwner,
        status: "ready",
        members: memberResult.found,
        relationships: relationshipResult.found,
        revision: memberResult.revision,
      });
      setView((current) => {
        function columns(saved: string | null, found: AttributeDefinition[]) {
          // null means first use; [] is a deliberate choice to show no attributes.
          const ids: string[] =
            saved === null
              ? found
                  .slice(0, MAX_VISIBLE_ATTRIBUTES)
                  .map((definition) => definition.attribute_id)
              : JSON.parse(saved);
          return JSON.stringify(
            ids.filter((id) =>
              found.some((definition) => definition.attribute_id === id),
            ),
          );
        }
        return {
          ...current,
          memberColumns: columns(current.memberColumns, memberResult.found),
          relationshipColumns: columns(
            current.relationshipColumns,
            relationshipResult.found,
          ),
        };
      });
    } catch (reason) {
      if (!current()) return;
      setDiscovery({
        owner: definitionReadOwner,
        status: "failed",
        message:
          reason instanceof Error
            ? reason.message
            : "Unable to read metadata attribute definitions",
      });
    } finally {
      // If one scope fails, stop its sibling read rather than leaving an
      // unowned request running after the combined result has been rejected.
      controller.abort();
      if (definitionRequest.current === controller)
        definitionRequest.current = null;
    }
  }

  async function retryReferencedMembers(origin: HTMLButtonElement) {
    if (!canReadReferenceMembers || busy) return;
    if (document.activeElement === origin)
      referenceReturnFocus.current = { owner: focusOwner, origin };
    const generation = ++referenceReadGeneration.current;
    const current = () =>
      generation === referenceReadGeneration.current &&
      currentDefinitionReadOwner.current === definitionReadOwner;
    setReferenceReading(true);
    try {
      // Refresh the current model without navigating or discarding proposals.
      await onChanged();
      // A new parent snapshot starts its own read. If none was published,
      // retry the missing lookups under the still-current owner explicitly.
      if (current()) setReferenceRetry((value) => value + 1);
    } catch (reason) {
      if (current()) {
        setReferenceFailure({
          owner: definitionReadOwner,
          dimensions: visibleReferenceDimensionKey,
          message:
            reason instanceof Error
              ? reason.message
              : "Unable to refresh the model.",
        });
        setReferenceReading(false);
      }
    }
  }

  async function retryAttributeColumns(origin: HTMLButtonElement) {
    if (!canRead || busy) return;
    if (document.activeElement === origin)
      origin
        .closest("details")
        ?.querySelector("summary")
        ?.focus({ preventScroll: true });
    const generation = ++readGeneration.current;
    setDiscovery({ owner: definitionReadOwner, status: "loading" });
    try {
      await onChanged();
      // A new revision/authority starts its own read through the effect above.
      // When the model is unchanged, retry the failed catalogue explicitly.
      if (
        generation === readGeneration.current &&
        currentDefinitionReadOwner.current === definitionReadOwner
      )
        await readDefinitions(generation);
    } catch (reason) {
      if (
        generation === readGeneration.current &&
        currentDefinitionReadOwner.current === definitionReadOwner
      )
        setDiscovery({
          owner: definitionReadOwner,
          status: "failed",
          message:
            reason instanceof Error
              ? reason.message
              : "Unable to refresh the model.",
        });
    }
  }

  function attributeColumnsStatus(
    scope: "member" | "relationship",
    count: number,
  ) {
    if (!canRead)
      return <p>Attribute columns are unavailable with your current access.</p>;
    if (!currentDiscovery || currentDiscovery.status === "loading")
      return <p role="status">Loading attribute columns…</p>;
    if (currentDiscovery.status === "failed")
      return (
        <div role="alert">
          <p>Attribute columns could not be loaded.</p>
          <p>{currentDiscovery.message}</p>
          <button
            type="button"
            disabled={Boolean(busy)}
            onClick={(event) => void retryAttributeColumns(event.currentTarget)}
          >
            Retry attribute columns
          </button>
        </div>
      );
    return count === 0 ? (
      <p>No active {scope} attributes are defined.</p>
    ) : null;
  }

  function canEditAttribute(definition: AttributeDefinition) {
    return Boolean(
      canWrite &&
        (definition.value_type !== "MemberReference" ||
          (canReadReferenceMembers && referenceDimensionId(definition))),
    );
  }

  function beginEdit(
    scope: "Member" | "Relationship",
    object: Member | Relationship,
    definition: AttributeDefinition,
    origin?: HTMLElement,
    coordinate?: MetadataGridCoordinate,
    location: "grid" | "review" = "grid",
  ) {
    if (busy) return;
    if (scope === "Member" && location === "grid" && !memberValuesReady) return;
    if (
      definition.value_type === "MemberReference" &&
      (!canReadReferenceMembers || !referenceDimensionId(definition))
    )
      return;
    const objectId =
      scope === "Member"
        ? (object as Member).member_id
        : (object as Relationship).relationship_id;
    if (scope === "Member" && (object as Member).status !== "Active") {
      setError("Only active members can be edited.");
      return;
    }
    if (scope === "Relationship" && memberDraftList.length) {
      setError(
        "Apply or discard the pending member changeset before editing relationship attributes.",
      );
      return;
    }
    if (
      editing?.scope === scope &&
      editing.objectId === objectId &&
      editing.attributeId === definition.attribute_id
    ) {
      if (scope === "Member") setMemberEditorLocation(location);
      editOrigin.current = origin || null;
      return;
    }
    if (editing && editChanged && editing.scope === "Relationship") {
      if (
        !window.confirm(
          "Discard the unsaved attribute value and edit this cell?",
        )
      )
        return;
    } else if (editing && editChanged && !memberBatchSupported) {
      if (
        !window.confirm(
          "Discard the unsaved attribute value and edit this cell?",
        )
      )
        return;
    }
    if (!memberDraftList.length) attributeRecovery.clearRefusal();
    editOrigin.current = origin || null;
    editReturnCell.current = {
      scope,
      objectId,
      attributeId: definition.attribute_id,
    };
    setEditReturnNotice(null);
    const value = object.custom_values?.[definition.attribute_id];
    const staged =
      scope === "Member"
        ? memberDrafts[memberCellKey(objectId, definition.attribute_id)]
        : undefined;
    setMemberEditorLocation(location);
    setEditing({
      scope,
      objectId,
      attributeId: definition.attribute_id,
      objectName: object.name || (object as Relationship).relationship_id,
      definition,
      sourceValue: staged ? staged.sourceValue : (value ?? null),
      metadataRevision: staged ? staged.metadataRevision : metadataRevision,
      securityRevision: staged
        ? staged.securityRevision
        : (catalog?.revisions.security ?? null),
    });
    setClear(staged ? staged.clear : value === undefined || value === null);
    setDraft(
      staged?.draft ??
        (definition.value_type === "Boolean"
          ? value === true
            ? "true"
            : value === false
              ? "false"
              : ""
          : value === undefined || value === null
            ? ""
            : String(value)),
    );
    if (scope === "Member" && coordinate) {
      setRangeSelection({
        owner: rangeOwner,
        anchor: coordinate,
        focus: coordinate,
      });
    }

    setReferenceChooserOpen(false);
    setResult("");
    setError("");
  }

  function changeActiveDraft(
    value: string,
    clearValue = value === "" && editing?.definition.value_type !== "Text",
  ) {
    setDraft(value);
    setClear(clearValue);

    setResult("");
    if (!editing || editing.scope !== "Member" || !memberBatchSupported) return;
    const key = memberCellKey(editing.objectId, editing.attributeId);
    setMemberDrafts((current) => {
      if (
        !attributeDraftChanged(
          editing.definition,
          editing.sourceValue,
          value,
          clearValue,
        )
      ) {
        const next = { ...current };
        delete next[key];
        return next;
      }
      return {
        ...current,
        [key]: { ...editing, scope: "Member", draft: value, clear: clearValue },
      };
    });
  }

  function closeActiveMemberEditor() {
    if (editing?.scope !== "Member") return;
    setReferenceChooserOpen(false);
    setEditing(null);
  }

  function cancelEdit() {
    if (busy) return;
    if (
      editChanged &&
      !window.confirm("Discard the unsaved attribute value in this cell?")
    )
      return;
    if (editing?.scope === "Member" && memberBatchSupported) {
      const key = memberCellKey(editing.objectId, editing.attributeId);
      setMemberDrafts((current) => {
        const next = { ...current };
        delete next[key];
        return next;
      });
    }
    attributeRecovery.clearRefusal();
    returnFocusAfterEdit.current = "cancel";
    setReferenceChooserOpen(false);
    setEditing(null);
  }

  function inlineValueEditor() {
    if (!editing) return null;
    if (editing.definition.value_type === "MemberReference") {
      const referenceDimension = referenceDimensionId(editing.definition);
      const available =
        referenceDimension === dimensionId
          ? members.filter((member) => member.status === "Active")
          : referenceMembers.get(referenceDimension || "") || [];
      const selected = available.find((member) => member.member_id === draft);
      return (
        <div className="metadata-inline-reference-editor">
          <button
            type="button"
            autoFocus
            disabled={
              busy || !canWrite || !referenceDimension || !available.length
            }
            aria-label="Choose referenced member"
            onClick={(event) => {
              event.stopPropagation();
              setReferenceChooserOpen(true);
            }}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === "Escape") {
                event.preventDefault();
                cancelEdit();
              }
            }}
          >
            {selected?.name ||
              (draft ? "Referenced member unavailable" : "Choose member")}
          </button>
          {draft && (
            <button
              type="button"
              className="metadata-inline-reference-clear"
              disabled={busy || !canWrite}
              aria-label="Clear referenced member"
              onClick={(event) => {
                event.stopPropagation();
                changeActiveDraft("", true);
              }}
            >
              Clear
            </button>
          )}
        </div>
      );
    }
    const common = {
      value:
        editing.definition.value_type === "Text" ? textareaText(draft) : draft,
      disabled: busy || !canWrite,
      autoFocus: true,
      className: "metadata-inline-cell-input",
      "aria-label": "Typed value",
      "aria-invalid": Boolean(editValidationError),
      onClick: (event: React.MouseEvent<HTMLElement>) =>
        event.stopPropagation(),
      onChange: (
        event: React.ChangeEvent<
          HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
        >,
      ) => {
        changeActiveDraft(
          editing.definition.value_type === "Text"
            ? editTextareaText(draft, event.target.value)
            : event.target.value,
        );
      },
      onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
        event.stopPropagation();
        if (event.key === "Escape") {
          event.preventDefault();
          cancelEdit();
        } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
          if (editing.definition.value_type === "Text" && event.shiftKey)
            return;
          event.preventDefault();
          if (editing?.scope === "Member" && memberBatchSupported)
            batchReviewControl.current?.focus();
          else reviewControl.current?.focus();
        }
      },
    };
    return editing.definition.value_type === "Boolean" ? (
      <select {...common}>
        <option value="">Missing</option>
        <option value="true">True</option>
        <option value="false">False</option>
      </select>
    ) : (
      <div className="metadata-inline-value-editor">
        {editing.definition.value_type === "Text" ? (
          <textarea
            {...common}
            rows={Math.min(
              8,
              Math.max(2, textareaText(draft).split("\n").length),
            )}
            aria-describedby={textEditHelpId}
          />
        ) : (
          <input {...common} inputMode="decimal" />
        )}
        {editing.definition.value_type === "Text" && (
          <AttributeTextChoices
            choices={allowedAttributeTextValues(editing.definition)}
            maximumLength={
              editing.definition.validation_constraints.maximumLength
            }
            name={editing.definition.display_name}
            context={`${editing.scope} · ${editing.objectName}`}
            value={clear ? null : draft}
            disabled={busy || !canWrite || staleEdit}
            onChange={(value) => changeActiveDraft(value, false)}
          />
        )}
        {editing.definition.value_type === "Text" && (
          <small id={textEditHelpId} className="metadata-text-edit-help">
            Shift+Enter: new line. Enter: review. Escape: cancel.
          </small>
        )}
        {editing.definition.value_type === "Text" && (
          <button
            type="button"
            disabled={busy || !canWrite}
            onClick={(event) => {
              event.stopPropagation();
              changeActiveDraft("", !clear);
            }}
          >
            {clear ? "Use empty text" : "Clear value"}
          </button>
        )}
      </div>
    );
  }

  function displayedAttributeValue(
    value: unknown,
    definition: AttributeDefinition,
  ) {
    if (definition.value_type !== "MemberReference")
      return metadataAttributeValue(value, definition.value_type);
    if (value === undefined || value === null || value === "") return "";
    const referenceDimension = referenceDimensionId(definition);
    if (!referenceDimension) return "Reference configuration unavailable";
    const available =
      referenceDimension === dimensionId
        ? members
        : referenceMembers.get(referenceDimension) || [];
    const selected = available.find(
      (member) => member.member_id === String(value),
    );
    if (selected) return selected.name;
    return referenceReading
      ? "Reading referenced member…"
      : "Referenced member unavailable";
  }

  function reviewAttributeValue(
    value: unknown,
    definition: AttributeDefinition,
    label: string,
  ) {
    if (value === undefined || value === null) return "Missing";
    if (value === "" && definition.value_type === "Text") return "Empty text";
    return renderAttributeText(
      displayedAttributeValue(value, definition),
      definition,
      label,
    );
  }

  function renderAttributeText(
    text: string,
    definition: AttributeDefinition,
    label: string,
  ) {
    return definition.value_type === "Text" && text ? (
      <MetadataTextValue text={text} label={label} />
    ) : (
      text
    );
  }

  function stagedMemberDraft(member: Member, definition: AttributeDefinition) {
    return memberDrafts[
      memberCellKey(member.member_id, definition.attribute_id)
    ];
  }

  function reviewMemberDraft(cell: MemberCellDraft) {
    const label = `After change · ${cell.definition.display_name} for ${cell.objectName} (${cell.objectId})`;
    const parsed = readAttributeDraft(
      cell.definition.value_type,
      cell.draft,
      cell.clear,
    );
    // An invalid proposal is still the user's input, not an absent value.
    return parsed.error ? (
      <MetadataTextValue text={cell.draft} label={label} />
    ) : (
      reviewAttributeValue(parsed.value, cell.definition, label)
    );
  }

  function memberGridValue(member: Member, definition: AttributeDefinition) {
    const staged = stagedMemberDraft(member, definition);
    if (staged) {
      const parsed = readAttributeDraft(
        staged.definition.value_type,
        staged.draft,
        staged.clear,
      );
      // Copy uses this value too. Never turn invalid input into a blank paste,
      // which means clear to the existing clipboard contract.
      return parsed.error
        ? staged.draft
        : displayedAttributeValue(parsed.value, definition);
    }
    return displayedAttributeValue(
      member.custom_values?.[definition.attribute_id],
      definition,
    );
  }

  function copyMemberRange(
    event: React.ClipboardEvent<HTMLElement>,
    coordinate: MetadataGridCoordinate,
  ) {
    if ((event.target as HTMLElement).closest("input,select,textarea,button"))
      return;
    if (!memberValuesReady) {
      event.preventDefault();
      return;
    }
    const range =
      selectedRange && coordinateInMetadataGridRange(coordinate, selectedRange)
        ? selectedRange
        : metadataGridRange(coordinate, coordinate);
    const rows: string[][] = [];
    for (let row = range.firstRow; row <= range.lastRow; row += 1) {
      const member = windowedMembers[row];
      if (!member) continue;
      const values: string[] = [];
      for (
        let column = range.firstColumn;
        column <= range.lastColumn;
        column += 1
      ) {
        const definition = selectedDefinitions[column];
        if (!definition) continue;
        values.push(memberGridValue(member, definition));
      }
      rows.push(values);
    }
    event.clipboardData.setData("text/plain", serializeMetadataClipboard(rows));
    event.preventDefault();
    const cellCount =
      (range.lastRow - range.firstRow + 1) *
      (range.lastColumn - range.firstColumn + 1);
    setResult(
      `Copied ${cellCount} visible attribute ${cellCount === 1 ? "cell" : "cells"}.`,
    );
  }

  function pasteMemberCells(
    event: React.ClipboardEvent<HTMLElement>,
    coordinate: MetadataGridCoordinate,
  ) {
    if ((event.target as HTMLElement).closest("input,select,textarea,button"))
      return;
    event.preventDefault();
    // The pending save owns this changeset until its exact result is known.
    // Paste must obey the same lock as ordinary cell editing.
    if (busy || !memberValuesReady) return;
    setError("");
    setResult("");
    if (!memberBatchSupported) {
      setError(
        "This application does not authorize atomic member-attribute changesets.",
      );
      return;
    }
    try {
      const pasted = parseMetadataClipboard(
        event.clipboardData.getData("text/plain"),
      );
      const pastedColumns = Math.max(0, ...pasted.map((row) => row.length));
      if (
        coordinate.row + pasted.length > windowedMembers.length ||
        coordinate.column + pastedColumns > selectedDefinitions.length
      )
        throw new Error(
          "The pasted rectangle must fit within the current 50-row window and visible attribute columns.",
        );
      const staged: MemberCellDraft[] = [];
      for (let rowOffset = 0; rowOffset < pasted.length; rowOffset += 1) {
        const member = windowedMembers[coordinate.row + rowOffset];
        if (!member || member.status !== "Active")
          throw new Error("Pasted changes can target only active members.");
        for (
          let columnOffset = 0;
          columnOffset < pasted[rowOffset].length;
          columnOffset += 1
        ) {
          const definition =
            selectedDefinitions[coordinate.column + columnOffset];
          if (!definition || !canEditAttribute(definition))
            throw new Error("Every pasted column must be currently editable.");
          const cellDraft = metadataClipboardDraft(
            definition.value_type,
            pasted[rowOffset][columnOffset],
          );
          const validationError = attributeDraftValidationError(
            definition,
            cellDraft,
            cellDraft === "",
          );
          if (validationError)
            throw new Error(`${member.name} · ${validationError}`);
          staged.push({
            scope: "Member",
            objectId: member.member_id,
            objectName: member.name,
            attributeId: definition.attribute_id,
            definition,
            sourceValue:
              member.custom_values?.[definition.attribute_id] ?? null,
            metadataRevision,
            securityRevision: catalog?.revisions.security ?? null,
            draft: cellDraft,
            clear: cellDraft === "",
          });
        }
      }
      setMemberDrafts((current) => {
        const next = { ...current };
        for (const cell of staged) {
          const key = memberCellKey(cell.objectId, cell.attributeId);
          if (
            attributeDraftChanged(
              cell.definition,
              cell.sourceValue,
              cell.draft,
              cell.clear,
            )
          )
            next[key] = cell;
          else delete next[key];
        }
        return next;
      });
      closeActiveMemberEditor();
      const first = staged[0];
      if (first)
        editReturnCell.current = {
          scope: "Member",
          objectId: first.objectId,
          attributeId: first.attributeId,
        };
      setRangeSelection({
        owner: rangeOwner,
        anchor: coordinate,
        focus: {
          row: coordinate.row + pasted.length - 1,
          column: coordinate.column + pastedColumns - 1,
        },
      });

      const changedCells = staged.filter((cell) =>
        attributeDraftChanged(
          cell.definition,
          cell.sourceValue,
          cell.draft,
          cell.clear,
        ),
      ).length;
      setResult(
        changedCells
          ? `Staged ${changedCells} pasted attribute ${changedCells === 1 ? "cell" : "cells"} for one atomic review.`
          : "The pasted values match the current saved values.",
      );
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Unable to stage the pasted cells.",
      );
    }
  }

  function attributeSaveFeedback() {
    return (
      <>
        {error && (
          <div className="inline-error" role="alert">
            {error}
          </div>
        )}
        {!(
          attributeRecovery.refusalCode === "STALE_METADATA_REVISION" &&
          (memberDraftList.length ? staleMemberDrafts : staleEdit)
        ) && (
          <AttributeSaveRecovery
            recovery={attributeRecovery}
            onRefresh={canRead ? () => void loadCurrentValues() : undefined}
            refreshBusy={busy}
            onClose={() => {
              if (attributeRecovery.closeRecovery()) void loadCurrentValues();
            }}
          />
        )}
      </>
    );
  }

  async function loadCurrentValues() {
    if (refreshingValues || attributeRecovery.busy) return;
    setRefreshingValues(true);
    setError("");
    try {
      await onChanged();
    } catch {
      if (currentScope.current === scopeKey)
        setError(
          "Unable to read the current member values. Try loading them again.",
        );
    } finally {
      if (currentScope.current === scopeKey) setRefreshingValues(false);
    }
  }

  async function reviewCurrentValues() {
    if (
      busy ||
      !canRead ||
      !canWrite ||
      !app ||
      metadataRevision === null ||
      definitionRevision !== metadataRevision
    )
      return;
    function currentEdit(
      previous: AttributeEdit,
      member?: Member,
    ): AttributeEdit {
      const definition = (
        previous.scope === "Member"
          ? activeDefinitions
          : activeRelationshipDefinitions
      ).find((item) => item.attribute_id === previous.attributeId);
      const object =
        previous.scope === "Member"
          ? member || membersById.get(previous.objectId)
          : relationships.find(
              (item) => item.relationship_id === previous.objectId,
            );
      if (!definition || !object || object.status !== "Active")
        throw new Error(
          `${previous.objectName} · ${previous.definition.display_name} is no longer available. Your proposed value is retained.`,
        );
      if (definition.value_type !== previous.definition.value_type)
        throw new Error(
          `${definition.display_name} now has a different value type. Your original proposal is retained; reopen this cell to enter a value of the current type.`,
        );
      return {
        ...previous,
        definition,
        objectName: object.name || previous.objectName,
        sourceValue: object.custom_values?.[previous.attributeId] ?? null,
        metadataRevision,
        securityRevision: catalog?.revisions.security ?? null,
      };
    }
    const pending = {
      owner: definitionReadOwner,
      scope: scopeKey,
      controller: new AbortController(),
    };
    memberReviewRequest.current?.controller.abort();
    memberReviewRequest.current = pending;
    setMemberReviewRead(pending);
    const current = () =>
      memberReviewRequest.current === pending &&
      !pending.controller.signal.aborted &&
      currentScope.current === pending.scope &&
      currentDefinitionReadOwner.current === pending.owner;
    try {
      const next: Record<string, MemberCellDraft> = {};
      const cellsByMember = new Map<string, MemberCellDraft[]>();
      for (const cell of memberDraftList) {
        // Validate current identities/types before reading; do not publish
        // anything from the basic roster as an attribute source value.
        currentEdit(cell);
        const cells = cellsByMember.get(cell.objectId) || [];
        cells.push(cell);
        cellsByMember.set(cell.objectId, cells);
      }
      let refreshedEdit = editing ? currentEdit(editing) : null;
      const ids = Array.from(
        new Set([
          ...cellsByMember.keys(),
          ...(editing?.scope === "Member" ? [editing.objectId] : []),
        ]),
      );
      if (ids.length && !canReadReferenceMembers)
        throw new Error(
          "Current member values cannot be read in this application context. Your proposals are retained.",
        );
      for (let start = 0; start < ids.length; start += ROW_WINDOW) {
        const batch = ids.slice(start, start + ROW_WINDOW);
        const values = await readMemberValuesForIds({
          dimensionId,
          memberIds: batch,
          metadataRevision,
          readContext: catalog?.metadataReadContext,
          signal: pending.controller.signal,
          readPage: (args) =>
            readProgram(
              app,
              "metadata.member.list",
              args,
              pending.controller.signal,
            ),
        });
        if (!current()) return;
        for (const id of batch) {
          const member = values.get(id)!;
          for (const cell of cellsByMember.get(id) || []) {
            const refreshed = {
              ...cell,
              ...currentEdit(cell, member),
              scope: "Member" as const,
            };
            if (
              attributeDraftChanged(
                refreshed.definition,
                refreshed.sourceValue,
                cell.draft,
                cell.clear,
              )
            )
              next[memberCellKey(cell.objectId, cell.attributeId)] = refreshed;
          }
          if (editing?.scope === "Member" && editing.objectId === id)
            refreshedEdit = currentEdit(editing, member);
        }
        // Keep only the proposed cells' source values between batches, never
        // complete off-page member records or unrelated custom attributes.
      }
      if (!current()) return;
      setMemberDrafts(next);
      setEditing((current) => (current === editing ? refreshedEdit : current));
      attributeRecovery.clearRefusal();
      setError("");
      setResult(
        "Current values are loaded for review. Your proposed values have not been saved.",
      );
    } catch (reason) {
      if (!current()) return;
      setError(
        reason instanceof Error
          ? reason.message
          : "Unable to review the current values.",
      );
    } finally {
      if (memberReviewRequest.current === pending) {
        memberReviewRequest.current = null;
        setMemberReviewRead((value) => (value === pending ? null : value));
      }
    }
  }

  async function saveMemberDrafts() {
    if (
      !app ||
      !memberBatchSupported ||
      memberDraftList.length === 0 ||
      memberDraftValidationErrors.length > 0 ||
      staleMemberDrafts ||
      busy ||
      metadataRevision === null
    )
      return;
    const edits = new Map<string, Record<string, unknown>>();
    for (const cell of memberDraftList) {
      const values = edits.get(cell.objectId) || {};
      values[cell.attributeId] = readAttributeDraft(
        cell.definition.value_type,
        cell.draft,
        cell.clear,
      ).value;
      edits.set(cell.objectId, values);
    }
    if (edits.size > 1_000) {
      setError("Apply at most 1,000 changed members in one changeset.");
      return;
    }
    const rows = [...edits].map(([objectId, values]) => ({ objectId, values }));
    const args = {
      scope: "Member",
      dimensionId,
      rows,
      expectedMetadataRevision: metadataRevision,
    };
    if (
      new TextEncoder().encode(JSON.stringify(args)).byteLength >
      16 * 1024 * 1024
    ) {
      setError(
        "The changeset exceeds the 16 MiB atomic metadata limit. Reduce the selected attribute set and review a smaller semantic changeset.",
      );
      return;
    }
    setError("");
    setResult("");
    const returnCell =
      memberDraftList.find(
        (cell) =>
          cell.objectId === editReturnCell.current?.objectId &&
          cell.attributeId === editReturnCell.current?.attributeId,
      ) || memberDraftList[0];
    await attributeRecovery.submit(
      attributeChange(app, "metadata.attribute-values.patch", args),
      {
        kind: "batch",
        returnCell: {
          scope: "Member",
          objectId: returnCell.objectId,
          attributeId: returnCell.attributeId,
          owner: focusOwner,
        },
        metadataRevision,
        commitRevision: catalog?.revisions.commit ?? 0,
      },
    );
  }

  async function saveEdit() {
    if (
      !app ||
      !editing ||
      !selectedDefinition ||
      !canWrite ||
      busy ||
      staleEdit ||
      editValidationError ||
      !editChanged ||
      metadataRevision === null ||
      metadataRevision !== definitionRevision
    )
      return;
    setError("");
    setResult("");
    const args = {
      scope: editing.scope,
      dimensionId,
      attributeId: selectedDefinition.attribute_id,
      objectId: editing.objectId,
      value: nextValue,
      expectedMetadataRevision: editing.metadataRevision,
    };
    await attributeRecovery.submit(
      attributeChange(app, "metadata.attribute-value.set", args),
      {
        kind: "single",
        returnCell: {
          scope: editing.scope,
          objectId: editing.objectId,
          attributeId: editing.attributeId,
          owner: focusOwner,
        },
        metadataRevision,
        commitRevision: catalog?.revisions.commit ?? 0,
      },
    );
  }

  function changeNewMember(change: () => void) {
    change();
    creationRecovery.clearRefusal();

    setResult("");
  }

  function resetNewMember() {
    setCreatingMember(false);
    setNewMemberId("");
    setNewMemberName("");
    setNewMemberShort("");
    setNewMemberSemantic("");

    setNewMemberDraftRevision(metadataRevision);
  }

  async function createMember() {
    if (
      !app ||
      !creationActor ||
      !canCreateMember ||
      busy ||
      !newMemberValid ||
      metadataRevision === null
    )
      return;
    const args = {
      dimensionId,
      memberId: newMemberId,
      name: newMemberName,
      shortDescription: newMemberShort,
      detailedDescription: newMemberSemantic,
      expectedMetadataRevision: metadataRevision,
    };
    const focusAfterCreate = Boolean(
      memberCreatePanel.current?.contains(document.activeElement),
    );
    setCreatedMember(null);
    setError("");
    setResult("");
    await creationRecovery.submit(
      metadataCreateBody(
        app,
        "member",
        args,
        mutationIntentKey({
          workspaceId: app.workspaceId,
          applicationId: app.applicationId,
          functionName: "metadata.member.create",
          args,
        }),
      ),
      {
        actorId: creationActor,
        metadataRevision,
        draft: creationDraft,
        focusAfterCreate,
      },
    );
  }

  return (
    <div
      className="metadata-wide-grid"
      onPointerDownCapture={cancelParentReturn}
      onKeyDownCapture={cancelParentReturn}
      ref={memberWorkspace}
      tabIndex={-1}
      role="group"
      aria-label={
        mode === "relationships" ? "Relationship List View" : "Member List View"
      }
    >
      <p className="sr-only" role="status" aria-live="polite">
        {canRead && editReturnNotice?.scope === scopeKey
          ? editReturnNotice.text
          : ""}
      </p>
      {currentReferenceFailure && (
        <div
          className="inline-error"
          role="alert"
          aria-label="Referenced member lookup"
        >
          <p>Referenced members could not be loaded.</p>
          <p>{currentReferenceFailure}</p>
          <button
            type="button"
            ref={referenceRetryButton}
            disabled={Boolean(busy)}
            onClick={(event) =>
              void retryReferencedMembers(event.currentTarget)
            }
          >
            Retry referenced members
          </button>
        </div>
      )}
      {memberDraftList.length === 0 &&
        !(editing && !(editing.scope === "Member" && memberBatchSupported)) &&
        attributeSaveFeedback()}
      {creationLocked && (
        <section
          className="member-create-panel"
          ref={memberCreatePanel}
          aria-label="New member work"
        >
          <MetadataReceiptRecovery
            object="member creation"
            target={
              creationRecovery.review
                ? {
                    name: creationRecovery.review.draft.newMemberName,
                    id: creationRecovery.review.draft.newMemberId,
                  }
                : null
            }
            recovery={creationRecovery}
            onClose={resumeCreationDraft}
          />
        </section>
      )}
      {mode !== "relationships" && (
        <>
          {creationResult && (
            <div
              className="metadata-member-created"
              role="status"
              aria-label="Member creation result"
            >
              <div>
                <span>Created </span>
                <strong>
                  {createdSnapshotMember?.name || creationResult.name}
                </strong>
                <code>{creationResult.id}</code>
                {createdSnapshotMember &&
                  !filteredMembers.some(
                    (member) => member.member_id === creationResult.id,
                  ) && <small>Not in the filtered list.</small>}
                {!createdSnapshotMember && (
                  <small>
                    {busy
                      ? "Updating members…"
                      : "Not visible in the current member list."}
                  </small>
                )}
              </div>
              {createdSnapshotMember &&
                Boolean(catalog?.functions["metadata.member.list"]) && (
                  <button
                    ref={createdMemberAction}
                    type="button"
                    disabled={busy}
                    aria-label={`Open member ${createdSnapshotMember.name}`}
                    onClick={() => onSelectedMember(creationResult.id)}
                  >
                    Open member
                  </button>
                )}
              {!createdSnapshotMember &&
                canReadSecurityString(catalog, "Member") && (
                  <button
                    ref={createdMemberAction}
                    type="button"
                    disabled={busy}
                    onClick={() => onSelectedMember(creationResult.id)}
                  >
                    {catalog?.functions["metadata.member.security-string.set"]
                      ? "Set member access"
                      : "View member access"}
                  </button>
                )}
              <button
                type="button"
                className="secondary"
                onClick={() => setCreatedMember(null)}
              >
                Dismiss
              </button>
            </div>
          )}
          <div className="metadata-grid-toolbar metadata-record-toolbar">
            <div className="metadata-record-count">
              <strong>
                {filteredMembers.length === members.length
                  ? `${members.length} ${members.length === 1 ? "member" : "members"}`
                  : `${filteredMembers.length} of ${members.length} ${members.length === 1 ? "member" : "members"}`}
              </strong>
              {memberValuesRequired &&
                !memberValuesReady &&
                currentMemberValues?.status !== "failed" && (
                  <span
                    id={memberValueStatusId}
                    className="metadata-value-read-status"
                    role="status"
                    aria-label="Loading member attribute values"
                  >
                    {canLoadMemberValues ? "Loading…" : "Unavailable"}
                  </span>
                )}
            </div>
            {canCreateMember && (
              <button
                type="button"
                className="primary"
                ref={memberCreateLaunch}
                disabled={
                  creationDisabled ||
                  busy ||
                  creatingMember ||
                  metadataRevision === null
                }
                onClick={() => {
                  memberCreateFocus.current = {
                    scope: scopeKey,
                    action: "open",
                  };
                  setCreatedMember(null);
                  setCreatingMember(true);
                  setNewMemberDraftRevision(metadataRevision);

                  setError("");
                  setResult("");
                }}
              >
                + New member
              </button>
            )}
            <div className="metadata-grid-filters">
              <label>
                Search members
                <input
                  type="search"
                  placeholder="Name, ID, status or description"
                  value={memberSearch}
                  onChange={(event) => {
                    setMemberSearch(event.target.value);
                    setWindowStart(0);
                  }}
                />
              </label>
              <label>
                Member status
                <select
                  value={memberStatus}
                  onChange={(event) => {
                    setMemberStatus(event.target.value);
                    setWindowStart(0);
                  }}
                >
                  <option value="">All statuses</option>
                  <option value="Active">Active</option>
                  <option value="Inactive">Inactive</option>
                </select>
              </label>
            </div>
            <MetadataColumnPicker
              key={viewOwner}
              attributes={activeDefinitions}
              selected={visibleAttributes}
              maximum={MAX_VISIBLE_ATTRIBUTES}
              onChange={setVisibleAttributes}
              onReveal={revealAttributeColumn}
              searchable={canRead}
              status={attributeColumnsStatus(
                "member",
                activeDefinitions.length,
              )}
            >
              <label className="metadata-column-option">
                <input
                  type="checkbox"
                  checked={showMemberDetails}
                  onChange={(event) =>
                    setShowMemberDetails(event.target.checked)
                  }
                />
                Descriptions
              </label>
              {onEditSecurityString && (
                <label className="metadata-column-option">
                  <input
                    type="checkbox"
                    checked={showMemberAccess}
                    onChange={(event) =>
                      setShowMemberAccess(event.target.checked)
                    }
                  />
                  Access tags
                </label>
              )}
            </MetadataColumnPicker>
            {canPatchMemberValues && (
              <details>
                <summary>Editing help</summary>
                <span className="metadata-toolbar-help">
                  Click an attribute cell to edit. Shift-click another cell to
                  select a rectangle; copy or paste tab-separated spreadsheet
                  cells within the visible 50 × 20 window.
                </span>
              </details>
            )}
            <div className="metadata-window-controls">
              <span className="metadata-row-range">
                Rows {filteredMembers.length === 0 ? 0 : windowStart + 1}–
                {Math.min(windowStart + ROW_WINDOW, filteredMembers.length)}
              </span>
              <button
                type="button"
                aria-label="Previous rows"
                disabled={windowStart === 0}
                onClick={() =>
                  setWindowStart(Math.max(0, windowStart - ROW_WINDOW))
                }
              >
                Previous
              </button>
              <button
                type="button"
                aria-label="Next rows"
                disabled={windowStart + ROW_WINDOW >= filteredMembers.length}
                onClick={() => setWindowStart(windowStart + ROW_WINDOW)}
              >
                Next
              </button>
            </div>
          </div>
          {currentSelectedMember &&
            (selectedMemberIndex < windowStart ||
              selectedMemberIndex >= windowStart + ROW_WINDOW) && (
              <p className="metadata-selection-note">
                Selected member {currentSelectedMember.name} is outside the
                current rows.{" "}
                <button
                  type="button"
                  onClick={() => {
                    setView((current) => ({
                      ...current,
                      memberSearch: "",
                      memberStatus: "",
                      windowStart:
                        Math.floor(
                          members.indexOf(currentSelectedMember) / ROW_WINDOW,
                        ) * ROW_WINDOW,
                    }));
                  }}
                >
                  Show member in list
                </button>
              </p>
            )}
          {creatingMember && !creationLocked && (
            <section
              className="member-create-panel"
              ref={memberCreatePanel}
              aria-labelledby="member-create-heading"
            >
              <MetadataReceiptRecovery
                object="member creation"
                recovery={creationRecovery}
                onClose={resumeCreationDraft}
              />
              <header>
                <h3 id="member-create-heading">New member</h3>
                <p>
                  Creates an active member without parent placements. Add
                  placements in Relationships or Tree.
                </p>
              </header>
              {!newMemberCurrent && metadataRevision !== null && (
                <div className="inline-error" role="status">
                  Metadata changed while this member was being drafted.
                  <button
                    type="button"
                    onClick={() => setNewMemberDraftRevision(metadataRevision)}
                  >
                    Update draft to current model
                  </button>
                </div>
              )}
              <div className="member-create-fields">
                <label>
                  Stable ID
                  <MetadataTextInput
                    ref={memberCreateField}
                    aria-label="New member stable ID"
                    value={newMemberId}
                    limit={200}
                    placeholder="Stable ID"
                    onValueChange={(value) =>
                      changeNewMember(() => setNewMemberId(value))
                    }
                  />
                </label>
                <label>
                  Name
                  <MetadataTextInput
                    aria-label="New member name"
                    value={newMemberName}
                    limit={200}
                    placeholder="Member name"
                    onValueChange={(value) =>
                      changeNewMember(() => setNewMemberName(value))
                    }
                  />
                </label>
                <label>
                  Short description
                  <MetadataTextArea
                    aria-label="New member short description"
                    value={newMemberShort}
                    limit={500}
                    placeholder="Optional description"
                    onValueChange={(value) =>
                      changeNewMember(() => setNewMemberShort(value))
                    }
                  />
                </label>
                <label>
                  Detailed description
                  <MetadataTextArea
                    aria-label="New member detailed description"
                    value={newMemberSemantic}
                    limit={10000}
                    placeholder="Optional business meaning"
                    onValueChange={(value) =>
                      changeNewMember(() => setNewMemberSemantic(value))
                    }
                  />
                </label>
              </div>
              <div className="metadata-create-actions">
                <button
                  type="button"
                  disabled={busy || !newMemberValid}
                  ref={creationSubmit}
                  onClick={() => void createMember()}
                >
                  Create member
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => {
                    if (
                      !newMemberDirty ||
                      window.confirm("Discard this new member?")
                    ) {
                      memberCreateFocus.current = {
                        scope: scopeKey,
                        action: "return",
                      };
                      resetNewMember();
                    }
                  }}
                >
                  Cancel member
                </button>
              </div>
            </section>
          )}
          {canPatchMemberValues && memberDraftList.length > 0 && (
            <div className="metadata-grid-spreadsheet-help" role="status">
              {memberDraftList.length > 0 && (
                <strong>
                  {memberDraftList.length} pending{" "}
                  {memberDraftList.length === 1 ? "cell" : "cells"}
                </strong>
              )}
            </div>
          )}
          {memberValuesRequired &&
            !memberValuesReady &&
            currentMemberValues?.status === "failed" && (
              <div
                id={memberValueStatusId}
                className="metadata-grid-value-status"
                role="alert"
              >
                <>
                  <span>{currentMemberValues.message}</span>{" "}
                  <button
                    type="button"
                    className="secondary"
                    disabled={refreshingValues}
                    onClick={() => {
                      if (currentMemberValues.contextChanged)
                        void loadCurrentValues();
                      else setMemberValueRetry((value) => value + 1);
                    }}
                  >
                    {currentMemberValues.contextChanged
                      ? "Read current model"
                      : "Retry attribute values"}
                  </button>
                </>
              </div>
            )}
          <div
            className="react-grid-scroll metadata-wide-grid-scroll"
            ref={observeMetadataPinnedColumns}
            role="region"
            aria-label="Scrollable member attributes"
            tabIndex={0}
          >
            <table
              className="react-cube-grid metadata-relationship-grid"
              aria-label="Member attribute grid"
              aria-busy={
                (memberValuesRequired &&
                  !memberValuesReady &&
                  currentMemberValues?.status !== "failed") ||
                undefined
              }
              aria-describedby={
                !memberValuesReady ? memberValueStatusId : undefined
              }
            >
              <thead>
                <tr>
                  <th className="metadata-member-identity">
                    Member <small>ID · name</small>
                  </th>
                  <th className="metadata-member-status">Status</th>
                  {onEditSecurityString && (
                    <th hidden={!showMemberAccess}>Access tags</th>
                  )}
                  {placementContext && (
                    <th className="metadata-parent-column">
                      Parent placements <small>{placementContext.label}</small>
                    </th>
                  )}
                  <th
                    hidden={!showMemberDetails}
                    className="metadata-readonly-description"
                  >
                    Short description
                  </th>
                  {selectedDefinitions.map((definition) => (
                    <th
                      key={definition.attribute_id}
                      data-attribute-column={definition.attribute_id}
                      data-value-type={definition.value_type}
                      tabIndex={-1}
                    >
                      {definition.display_name}
                      <small>{definition.value_type}</small>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {windowedMembers.map((member, rowIndex) => {
                  const placements =
                    placementsByMember.get(member.member_id) || [];
                  const parentLink = (placement: Relationship) =>
                    placementContext && (
                      <button
                        type="button"
                        className="placement-link"
                        key={placement.relationship_id}
                        data-parent-placement={placement.relationship_id}
                        aria-label={`Open placement of ${member.name} under ${memberNameById.get(placement.parent_member_id) || placement.parent_member_id}${memberNameById.get(placement.parent_member_id) && memberNameById.get(placement.parent_member_id) !== placement.parent_member_id ? ` ${placement.parent_member_id}` : ""} in ${placementContext.label}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          setParentView((current) => ({
                            ...current,
                            returnPlacementId: placement.relationship_id,
                          }));
                          onSelectedMember(member.member_id, placement);
                        }}
                      >
                        <span>
                          {memberNameById.get(placement.parent_member_id) ||
                            placement.parent_member_id}
                        </span>{" "}
                        {(memberNameById.get(placement.parent_member_id) ||
                          placement.parent_member_id) !==
                          placement.parent_member_id && (
                          <small>{placement.parent_member_id}</small>
                        )}
                      </button>
                    );
                  const parentsExpanded =
                    parentView.expandedMemberId === member.member_id;
                  const parentToggleLabel = parentsExpanded
                    ? "Show fewer parents"
                    : `Show ${placements.length - 2} more ${placements.length === 3 ? "parent" : "parents"}`;
                  return (
                    <tr
                      key={member.member_id}
                      className={
                        selectedMemberId === member.member_id
                          ? "selected-row"
                          : ""
                      }
                      onClick={() => onSelectedMember(member.member_id)}
                    >
                      <th className="metadata-member-identity" scope="row">
                        <button
                          type="button"
                          className="metadata-row-select"
                          data-member-id={member.member_id}
                          aria-label={`Select member ${member.name} (${member.member_id})`}
                          aria-pressed={selectedMemberId === member.member_id}
                          onClick={(event) => {
                            event.stopPropagation();
                            onSelectedMember(member.member_id);
                          }}
                        >
                          <span className="metadata-member-code">
                            {member.member_id}
                          </span>
                          {member.name !== member.member_id && (
                            <span className="metadata-member-name">
                              {member.name}
                            </span>
                          )}
                        </button>
                      </th>
                      <td className="metadata-member-status">
                        {member.status}
                      </td>
                      {onEditSecurityString && (
                        <td hidden={!showMemberAccess}>
                          <button
                            type="button"
                            disabled={securityBusy}
                            onClick={(event) => {
                              event.stopPropagation();
                              onEditSecurityString(member);
                            }}
                          >
                            Edit Security String
                          </button>
                        </td>
                      )}
                      {placementContext && (
                        <td className="metadata-member-placements">
                          {placementContext.state === "loading" ? (
                            "Loading…"
                          ) : placementContext.state === "unavailable" ? (
                            "Unavailable"
                          ) : placementContext.state === "inactive" ? (
                            "Inactive hierarchy"
                          ) : placementContext.includedMemberIds &&
                            !placementContext.includedMemberIds.has(
                              member.member_id,
                            ) ? (
                            "Not included"
                          ) : placements.length > 0 ? (
                            <>
                              {placements.slice(0, 2).map(parentLink)}
                              {placements.length > 2 && (
                                <>
                                  <button
                                    type="button"
                                    className="metadata-parent-disclosure"
                                    aria-expanded={parentsExpanded}
                                    aria-label={`${parentToggleLabel} for ${member.name} (${member.member_id}) in ${placementContext.label}`}
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      setParentView((current) => ({
                                        ...current,
                                        expandedMemberId: parentsExpanded
                                          ? ""
                                          : member.member_id,
                                      }));
                                    }}
                                  >
                                    {parentToggleLabel}
                                  </button>
                                  {parentsExpanded &&
                                    placements.slice(2).map(parentLink)}
                                </>
                              )}
                            </>
                          ) : (
                            "No active parent"
                          )}
                        </td>
                      )}
                      <td
                        hidden={!showMemberDetails}
                        className="metadata-readonly-description"
                        onClick={(event) => event.stopPropagation()}
                      >
                        {member.short_description && (
                          <MetadataTextValue
                            text={member.short_description}
                            label={`Short description for ${member.name} (${member.member_id})`}
                          />
                        )}
                      </td>
                      {selectedDefinitions.map((definition, columnIndex) => {
                        const coordinate = {
                          row: rowIndex,
                          column: columnIndex,
                        };
                        const editable =
                          member.status === "Active" &&
                          memberValuesReady &&
                          canEditAttribute(definition);
                        const staged = stagedMemberDraft(member, definition);
                        const selected = coordinateInMetadataGridRange(
                          coordinate,
                          selectedRange,
                        );
                        return (
                          <td
                            key={definition.attribute_id}
                            className={[
                              editable ? "metadata-attribute-cell" : "",
                              selected
                                ? "metadata-attribute-cell-selected"
                                : "",
                              staged ? "metadata-attribute-cell-pending" : "",
                            ]
                              .filter(Boolean)
                              .join(" ")}
                            onClick={(event) => {
                              event.stopPropagation();
                              if (!editable) return;
                              if (event.shiftKey && ownedRange) {
                                closeActiveMemberEditor();
                                setRangeSelection({
                                  ...ownedRange,
                                  focus: coordinate,
                                });
                              } else
                                beginEdit(
                                  "Member",
                                  member,
                                  definition,
                                  event.currentTarget,
                                  coordinate,
                                );
                            }}
                            onKeyDown={(event) => {
                              if (
                                editable &&
                                (event.key === "Enter" || event.key === " ")
                              ) {
                                event.preventDefault();
                                beginEdit(
                                  "Member",
                                  member,
                                  definition,
                                  event.currentTarget,
                                  coordinate,
                                );
                              }
                            }}
                            onCopy={(event) =>
                              copyMemberRange(event, coordinate)
                            }
                            onPaste={(event) =>
                              pasteMemberCells(event, coordinate)
                            }
                            tabIndex={editable ? 0 : undefined}
                            aria-disabled={
                              !memberValuesReady || (editable && busy)
                                ? true
                                : undefined
                            }
                            aria-label={`${definition.display_name} for ${member.name}`}
                            data-value-type={definition.value_type}
                            data-attribute-scope="Member"
                            data-attribute-object-id={member.member_id}
                            data-attribute-id={definition.attribute_id}
                          >
                            {editing?.scope === "Member" &&
                            memberEditorLocation === "grid" &&
                            editing.objectId === member.member_id &&
                            editing.attributeId === definition.attribute_id ? (
                              inlineValueEditor()
                            ) : !memberValuesReady && !staged ? (
                              <span
                                className="metadata-missing-value"
                                aria-hidden="true"
                              >
                                {currentMemberValues?.status === "failed"
                                  ? "Unavailable"
                                  : "…"}
                              </span>
                            ) : (
                              renderAttributeText(
                                memberGridValue(member, definition),
                                definition,
                                `${definition.display_name} for ${member.name} (${member.member_id})`,
                              ) || (
                                <span className="metadata-missing-value">
                                  —
                                </span>
                              )
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {filteredMembers.length === 0 && (
            <p className="metadata-grid-empty">
              {members.length === 0
                ? "No members are visible in this dimension."
                : "No members match the current filters."}
            </p>
          )}
        </>
      )}
      {mode !== "members" && (
        <>
          <div className="metadata-grid-toolbar metadata-placement-toolbar metadata-record-toolbar">
            <div className="metadata-record-count">
              <strong>
                {filteredRelationships.length === relationships.length
                  ? `${relationships.length} relationship ${relationships.length === 1 ? "placement" : "placements"}`
                  : `${filteredRelationships.length} of ${relationships.length} relationship ${relationships.length === 1 ? "placement" : "placements"}`}
              </strong>
            </div>
            <div className="metadata-grid-filters">
              <label>
                Search relationships
                <input
                  type="search"
                  placeholder="Name, parent, child or description"
                  value={relationshipSearch}
                  onChange={(event) => {
                    setRelationshipSearch(event.target.value);
                    setRelationshipWindowStart(0);
                  }}
                />
              </label>
              <label>
                Relationship status
                <select
                  value={relationshipStatus}
                  onChange={(event) => {
                    setRelationshipStatus(event.target.value);
                    setRelationshipWindowStart(0);
                  }}
                >
                  <option value="">All statuses</option>
                  <option value="Active">Active</option>
                  <option value="Inactive">Inactive</option>
                </select>
              </label>
            </div>
            <MetadataColumnPicker
              key={viewOwner}
              attributes={activeRelationshipDefinitions}
              selected={visibleRelationshipAttributes}
              maximum={MAX_VISIBLE_ATTRIBUTES}
              onChange={setVisibleRelationshipAttributes}
              onReveal={revealAttributeColumn}
              searchable={canRead}
              status={attributeColumnsStatus(
                "relationship",
                activeRelationshipDefinitions.length,
              )}
            />
            <div className="metadata-window-controls">
              <span className="metadata-row-range">
                Rows{" "}
                {filteredRelationships.length === 0
                  ? 0
                  : relationshipWindowStart + 1}
                –
                {Math.min(
                  relationshipWindowStart + ROW_WINDOW,
                  filteredRelationships.length,
                )}
              </span>
              <button
                type="button"
                aria-label="Previous relationship rows"
                disabled={relationshipWindowStart === 0}
                onClick={() =>
                  setRelationshipWindowStart(
                    Math.max(0, relationshipWindowStart - ROW_WINDOW),
                  )
                }
              >
                Previous
              </button>
              <button
                type="button"
                aria-label="Next relationship rows"
                disabled={
                  relationshipWindowStart + ROW_WINDOW >=
                  filteredRelationships.length
                }
                onClick={() =>
                  setRelationshipWindowStart(
                    relationshipWindowStart + ROW_WINDOW,
                  )
                }
              >
                Next
              </button>
            </div>
          </div>
          {currentSelectedPlacement &&
            (selectedPlacementIndex < relationshipWindowStart ||
              selectedPlacementIndex >=
                relationshipWindowStart + ROW_WINDOW) && (
              <p className="metadata-selection-note">
                Selected placement {relationshipLabel(currentSelectedPlacement)}{" "}
                ({currentSelectedPlacement.child_member_id} under{" "}
                {currentSelectedPlacement.parent_member_id}) is outside the
                current rows.{" "}
                <button
                  type="button"
                  onClick={() => {
                    setView((current) => ({
                      ...current,
                      relationshipSearch: "",
                      relationshipStatus: "",
                      relationshipWindowStart:
                        Math.floor(
                          relationships.indexOf(currentSelectedPlacement) /
                            ROW_WINDOW,
                        ) * ROW_WINDOW,
                    }));
                  }}
                >
                  Show placement in list
                </button>
              </p>
            )}
          <div
            className="react-grid-scroll metadata-wide-grid-scroll"
            ref={observeMetadataPinnedColumns}
            role="region"
            aria-label="Scrollable relationship attributes"
            tabIndex={0}
          >
            <table
              className="react-cube-grid metadata-relationship-grid metadata-placement-grid"
              aria-label="Relationship placement attribute grid"
            >
              <thead>
                <tr>
                  <th className="metadata-sticky-id">Child member</th>
                  <th className="metadata-sticky-name">Parent member</th>
                  <th className="metadata-placement-name">Placement name</th>
                  <th>Status</th>
                  <th className="metadata-placement-short-description">
                    Short description
                  </th>
                  {selectedRelationshipDefinitions.map((definition) => (
                    <th
                      key={definition.attribute_id}
                      data-attribute-column={definition.attribute_id}
                      data-value-type={definition.value_type}
                      tabIndex={-1}
                    >
                      {definition.display_name}
                      <small>{definition.value_type}</small>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {windowedRelationships.map((relationship) => (
                  <tr
                    key={relationship.relationship_id}
                    className={
                      (
                        selectedRelationshipId
                          ? selectedRelationshipId ===
                            relationship.relationship_id
                          : selectedMemberId === relationship.child_member_id
                      )
                        ? "selected-row"
                        : ""
                    }
                    onClick={() =>
                      onSelectedMember(
                        relationship.child_member_id,
                        relationship,
                      )
                    }
                  >
                    <th className="metadata-sticky-id" scope="row">
                      <button
                        type="button"
                        className="metadata-row-select"
                        aria-label={`Select placement of ${memberIdentityLabel(relationship.child_member_id)} under ${memberIdentityLabel(relationship.parent_member_id)}${relationship.name ? ` — ${relationship.name}` : ""}`}
                        aria-pressed={
                          selectedRelationshipId
                            ? selectedRelationshipId ===
                              relationship.relationship_id
                            : undefined
                        }
                        onClick={(event) => {
                          event.stopPropagation();
                          onSelectedMember(
                            relationship.child_member_id,
                            relationship,
                          );
                        }}
                      >
                        <span>
                          {memberNameById.get(relationship.child_member_id) ||
                            relationship.child_member_id}
                        </span>{" "}
                        {memberNameById.get(relationship.child_member_id) &&
                          memberNameById.get(relationship.child_member_id) !==
                            relationship.child_member_id && (
                            <small>{relationship.child_member_id}</small>
                          )}
                      </button>
                    </th>
                    <td className="metadata-sticky-name">
                      <span>
                        {memberNameById.get(relationship.parent_member_id) ||
                          relationship.parent_member_id}
                      </span>{" "}
                      {memberNameById.get(relationship.parent_member_id) &&
                        memberNameById.get(relationship.parent_member_id) !==
                          relationship.parent_member_id && (
                          <small>{relationship.parent_member_id}</small>
                        )}
                    </td>
                    <td className="metadata-placement-name">
                      {relationship.name || "—"}
                    </td>
                    <td>{relationship.status}</td>
                    <td
                      className="metadata-placement-short-description metadata-readonly-description"
                      onClick={(event) => event.stopPropagation()}
                    >
                      {relationship.short_description && (
                        <MetadataTextValue
                          text={relationship.short_description}
                          label={`Short description for placement ${relationship.relationship_id}`}
                        />
                      )}
                    </td>
                    {selectedRelationshipDefinitions.map((definition) => (
                      <td
                        key={definition.attribute_id}
                        className={
                          canEditAttribute(definition)
                            ? "metadata-attribute-cell"
                            : ""
                        }
                        onClick={(event) => {
                          event.stopPropagation();
                          if (canEditAttribute(definition))
                            beginEdit(
                              "Relationship",
                              relationship,
                              definition,
                              event.currentTarget,
                            );
                        }}
                        onKeyDown={(event) => {
                          if (
                            canEditAttribute(definition) &&
                            (event.key === "Enter" || event.key === " ")
                          ) {
                            event.preventDefault();
                            beginEdit(
                              "Relationship",
                              relationship,
                              definition,
                              event.currentTarget,
                            );
                          }
                        }}
                        tabIndex={canEditAttribute(definition) ? 0 : undefined}
                        aria-label={`${definition.display_name} for ${relationshipLabel(relationship)}`}
                        data-value-type={definition.value_type}
                        data-attribute-scope="Relationship"
                        data-attribute-object-id={relationship.relationship_id}
                        data-attribute-id={definition.attribute_id}
                      >
                        {editing?.scope === "Relationship" &&
                        editing.objectId === relationship.relationship_id &&
                        editing.attributeId === definition.attribute_id
                          ? inlineValueEditor()
                          : renderAttributeText(
                              displayedAttributeValue(
                                relationship.custom_values?.[
                                  definition.attribute_id
                                ],
                                definition,
                              ),
                              definition,
                              `${definition.display_name} for ${relationshipLabel(relationship)} (${relationship.relationship_id})`,
                            ) || (
                              <span className="metadata-missing-value">—</span>
                            )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {filteredRelationships.length === 0 && (
            <p className="metadata-grid-empty">
              {relationships.length === 0
                ? "This dimension has no relationship placements."
                : "No relationships match the current filters."}
            </p>
          )}
        </>
      )}
      {(memberDraftList.length > 0 || reviewEditing) && (
        <aside
          className="metadata-cell-editor metadata-changeset-editor editor-action-scope"
          onFocusCapture={revealEditorFocus}
          aria-label="Member attribute changeset"
        >
          <div className="metadata-changeset-heading">
            <h4>
              {memberDraftList.length
                ? `${memberDraftList.length} pending ${memberDraftList.length === 1 ? "cell" : "cells"}`
                : "Editing member attribute"}
            </h4>
            {memberDraftList.length > 0 && (
              <p>
                {new Set(memberDraftList.map((cell) => cell.objectId)).size}{" "}
                {new Set(memberDraftList.map((cell) => cell.objectId)).size ===
                1
                  ? "member"
                  : "members"}
              </p>
            )}
          </div>
          {memberDraftValidationErrors.length > 0 &&
            !attributeRecovery.pending && (
              <div className="inline-error" role="alert">
                <strong>Correct these cells before saving:</strong>
                <ul>
                  {memberDraftValidationErrors.map((message, index) => (
                    <li key={`${message}-${index}`}>{message}</li>
                  ))}
                </ul>
              </div>
            )}
          <div className="metadata-changeset-review">
            <table aria-label="Pending member attribute changes">
              <thead>
                <tr>
                  <th>Member</th>
                  <th>Attribute</th>
                  <th>Before</th>
                  <th>After</th>
                  <th>
                    <span className="sr-only">Edit proposal</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {reviewCells.map((cell) => {
                  const currentMember = membersById.get(cell.objectId);
                  const currentDefinition = activeDefinitions.find(
                    (definition) =>
                      definition.attribute_id === cell.attributeId,
                  );
                  const active =
                    reviewEditing &&
                    editing.objectId === cell.objectId &&
                    editing.attributeId === cell.attributeId;
                  return (
                    <tr key={memberCellKey(cell.objectId, cell.attributeId)}>
                      <th scope="row">{cell.objectName}</th>
                      <td>{cell.definition.display_name}</td>
                      <td>
                        {reviewAttributeValue(
                          cell.sourceValue,
                          cell.definition,
                          `Before change · ${cell.definition.display_name} for ${cell.objectName} (${cell.objectId})`,
                        )}
                      </td>
                      <td>
                        {active ? inlineValueEditor() : reviewMemberDraft(cell)}
                      </td>
                      <td>
                        <button
                          type="button"
                          className="secondary metadata-review-edit"
                          aria-label={`${active ? "Finish editing" : "Edit"} ${cell.definition.display_name} for ${cell.objectName}`}
                          disabled={
                            busy ||
                            (!active &&
                              (!currentMember ||
                                currentMember.status !== "Active" ||
                                !currentDefinition ||
                                !canEditAttribute(currentDefinition)))
                          }
                          onClick={(event) => {
                            if (active) {
                              returnFocusAfterEdit.current = "done";
                              closeActiveMemberEditor();
                            } else if (currentMember && currentDefinition) {
                              beginEdit(
                                "Member",
                                currentMember,
                                currentDefinition,
                                event.currentTarget,
                                undefined,
                                "review",
                              );
                            }
                          }}
                        >
                          {active ? "Done" : "Edit"}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {editing?.scope === "Member" &&
            memberEditorLocation === "grid" &&
            editingCellVisible &&
            !attributeRecovery.pending && (
              <p className="metadata-inline-edit-help">
                Continue editing in the highlighted cell, or choose another cell
                without losing this changeset. Press Enter to move to review.
              </p>
            )}

          <EditorActions>
            {staleMemberDrafts && !attributeRecovery.pending && (
              <p className="inline-error" role="alert">
                The metadata or access snapshot changed while this changeset was
                being drafted. The typed cells are preserved, but they cannot be
                applied yet. Review them against the current values before
                saving.
              </p>
            )}
            {staleMemberDrafts && !attributeRecovery.pending && (
              <button
                type="button"
                disabled={
                  busy ||
                  !canRead ||
                  !canWrite ||
                  metadataRevision === null ||
                  definitionRevision !== metadataRevision
                }
                onClick={reviewCurrentValues}
              >
                Review current values
              </button>
            )}

            {attributeSaveFeedback()}
            {!attributeRecovery.pending && (
              <div className="button-row">
                <button
                  type="button"
                  className="secondary"
                  disabled={busy || memberDraftList.length === 0}
                  onClick={() => {
                    if (
                      !window.confirm(
                        `Discard all ${memberDraftList.length} pending attribute changes?`,
                      )
                    )
                      return;
                    attributeRecovery.clearRefusal();
                    setError("");
                    setMemberDrafts({});

                    if (editing?.scope === "Member") setEditing(null);
                    setRangeSelection(null);
                  }}
                >
                  Discard changeset
                </button>
                <button
                  type="button"
                  disabled={
                    busy ||
                    memberDraftList.length === 0 ||
                    staleMemberDrafts ||
                    memberDraftValidationErrors.length > 0
                  }
                  ref={batchReviewControl}
                  onClick={() => void saveMemberDrafts()}
                >
                  Apply changes atomically
                </button>
              </div>
            )}
          </EditorActions>
        </aside>
      )}
      {editing && !(editing.scope === "Member" && memberBatchSupported) && (
        <aside
          className="metadata-cell-editor editor-action-scope"
          onFocusCapture={revealEditorFocus}
          aria-label="Attribute cell editor"
        >
          <div>
            <small>CELL EDIT</small>
            <h4>
              {editing.definition.display_name} · {editing.scope} ·{" "}
              {editing.objectName}
            </h4>
            <p>{editing.definition.value_type} value for this exact object.</p>
          </div>
          {editValidationError && !attributeRecovery.pending && (
            <p className="inline-error" role="alert">
              {editValidationError}
            </p>
          )}
          {editingCellVisible ? (
            !attributeRecovery.pending && (
              <p className="metadata-inline-edit-help">
                Edit directly in the highlighted grid cell. Press Enter to
                review; press Escape to cancel.
              </p>
            )
          ) : (
            <label>
              Typed value (cell outside the current view)
              {inlineValueEditor()}
            </label>
          )}

          <EditorActions>
            {staleEdit && !attributeRecovery.pending && (
              <p role="alert">
                The metadata or access snapshot has changed or is unavailable.
                Your typed value is preserved. Review it against the current
                value before making a new change.
              </p>
            )}
            {staleEdit && !attributeRecovery.pending && (
              <button
                type="button"
                disabled={
                  busy ||
                  !canRead ||
                  !canWrite ||
                  metadataRevision === null ||
                  definitionRevision !== metadataRevision
                }
                onClick={reviewCurrentValues}
              >
                Review current values
              </button>
            )}

            {attributeSaveFeedback()}
            {!attributeRecovery.pending && (
              <div className="button-row">
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={cancelEdit}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={
                    busy ||
                    !canWrite ||
                    !editChanged ||
                    staleEdit ||
                    Boolean(editValidationError)
                  }
                  ref={reviewControl}
                  onClick={() => void saveEdit()}
                >
                  Save value
                </button>
              </div>
            )}
          </EditorActions>
        </aside>
      )}
      {referenceChooserOpen &&
        editing?.definition.value_type === "MemberReference" &&
        app &&
        catalog &&
        metadataRevision !== null &&
        referenceDimensionId(editing.definition) && (
          <MemberSelectionDialog
            app={app}
            catalog={catalog}
            request={{
              dimensionId: referenceDimensionId(editing.definition) as string,
              dimensionName: referenceDimensionId(editing.definition) as string,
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
              initial: draft ? { kind: "member", memberId: draft } : null,
            }}
            members={
              referenceDimensionId(editing.definition) === dimensionId
                ? members
                : referenceMembers.get(
                    referenceDimensionId(editing.definition) as string,
                  ) || []
            }
            onCancel={() => setReferenceChooserOpen(false)}
            onApply={(selection) => {
              if (selection.include.kind !== "member") return;
              changeActiveDraft(selection.include.memberId);
              setReferenceChooserOpen(false);
            }}
          />
        )}
      {(reading || referenceReading || attributeRecovery.busy) && (
        <p role="status">
          {attributeRecovery.busy ? "Saving metadata…" : "Refreshing metadata…"}
        </p>
      )}
      {result && (
        <p className="inline-success" role="status">
          {result}
        </p>
      )}
    </div>
  );
}
