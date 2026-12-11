import {
  MetadataPlacementPreview,
  PlacementMemberIdentity,
} from "./MetadataPlacementPreview";
import { validMetadataDescription, validMetadataText } from "./metadata-create";
import { MetadataTextInput, MetadataTextArea } from "./MetadataTextField";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { metadataViewOwner } from "./metadata-view-memory";
import { useViewMemory } from "./view-memory";
import { ApiError, readProgram } from "./api";
import { COMPLETE_METADATA_PAGE_SIZE } from "./metadata-data";
import { MetadataHierarchyTree } from "./MetadataHierarchyTree";
import {
  MetadataMemberGrid,
  type MemberCreationNotice,
} from "./MetadataMemberGrid";

import { MetadataSecurityStringEditor } from "./MetadataSecurityStringEditor";
import type { ApplicationCatalog, ApplicationSummary } from "./types";
import { usePreservedDraft } from "./unsaved-work";
import { useStableMutationIntentKey } from "./mutation-intent";
import {
  collectMetadataRelationships,
  type MetadataRelationship,
} from "./metadata-relationships-data";
export {
  collectMetadataRelationships,
  type MetadataRelationship,
} from "./metadata-relationships-data";
import {
  collectMetadataHierarchies,
  collectHierarchyMembers,
  type MetadataHierarchy,
  type HierarchyMember,
} from "./metadata-hierarchies";
import {
  focusWhenInteractive,
  MetadataReceiptRecovery,
} from "./MetadataReceiptRecovery";
import { useMetadataMutationRecovery } from "./metadata-mutation-recovery";
import {
  hierarchyBuild,
  useHierarchyBuildRecovery,
} from "./hierarchy-build-recovery";
import { MetadataHierarchyEditor } from "./MetadataHierarchyEditor";
import { MemberSelectionDialog } from "./member-selection/MemberSelectionDialog";
import {
  placementApply,
  useHierarchyPlacementRecovery,
  type HierarchyPatchPreview,
  type HierarchyPatchChange,
  type PlacementDraftAction,
} from "./hierarchy-placement-recovery";

type HierarchyPatchArguments = {
  dimensionId: string;
  hierarchyId?: string;
  changes: HierarchyPatchChange[];
  expectedMetadataRevision: number;
  expectedHierarchyStateToken: string;
};

const newHiddenRelationshipId = () => `placement-${crypto.randomUUID()}`;

export function placementPatchChanges({
  action,
  relationshipId,
  sourceRelationshipId,
  parentMemberId,
  childMemberId,
}: {
  action: PlacementDraftAction;
  relationshipId: string;
  sourceRelationshipId?: string;
  parentMemberId: string;
  childMemberId: string;
}): HierarchyPatchChange[] {
  const create: HierarchyPatchChange = {
    action: "Create",
    relationshipId,
    parentMemberId,
    childMemberId,
  };
  if (action !== "move") return [create];
  if (!sourceRelationshipId)
    throw new Error("A move requires the exact current placement.");
  return [
    { action: "Deactivate", relationshipId: sourceRelationshipId },
    create,
  ];
}

type Member = {
  member_id: string;
  name: string;
  status: string;
  short_description?: string;
  detailed_description?: string;
  numeric_value_kind?: "amount" | "ratio" | null;
  custom_values?: Record<string, unknown>;
};

const relationshipEditFields = {
  "metadata.relationship.rename": ["name"],
  "metadata.relationship.describe": ["shortDescription", "detailedDescription"],
  "metadata.relationship.status.set": ["status"],
  "metadata.relationship.aggregation-operator.set": [
    "aggregationOperatorOverride",
  ],
} as const;
type RelationshipEdit = keyof typeof relationshipEditFields;
type RelationshipProperties = {
  name: string;
  shortDescription: string;
  detailedDescription: string;
  status: MetadataRelationship["status"];
  aggregationOperatorOverride: string;
};
type RelationshipDraft = {
  relationshipId: string;
  fields: Partial<RelationshipProperties>;
};
const relationshipRefusals = new Set([
  "ACTIVE_MEMBERS_REQUIRED",
  "ACTIVE_RELATIONSHIP_REQUIRED",
  "METADATA_DESCRIPTION_UNCHANGED",
  "METADATA_NAME_UNCHANGED",
  "RELATIONSHIP_AGGREGATION_OPERATOR_INVALID",
  "RELATIONSHIP_AGGREGATION_OPERATOR_UNCHANGED",
  "RELATIONSHIP_HAS_ACTIVE_OWNERSHIP",
  "RELATIONSHIP_STATUS_INVALID",
  "RELATIONSHIP_STATUS_UNCHANGED",
  "RELATIONSHIP_UNAVAILABLE",
  "SEMANTIC_REFERENCE_MEMBER_UNAVAILABLE",
]);

export const metadataActionBody = (
  app: ApplicationSummary,
  functionName: string,
  args: Record<string, unknown>,
  idempotencyKey: string,
) => ({
  workspaceId: app.workspaceId,
  applicationId: app.applicationId,
  confirmed: true,
  idempotencyKey,
  program: {
    languageVersion: 2,
    function: functionName,
    arguments: args,
  },
});

export function MetadataRelationships({
  app,
  catalog,
  dimensionId,
  hierarchyId,
  onHierarchyIdChange,
  members,
  metadataRevision,
  onChanged,
  selectedMemberId,
  selectedRelationshipId: routedRelationshipId,
  onSelectedMemberIdChange,
  onRequestTransition,
  onEditMemberSecurityString,
  securityBusy,
  creationDisabled,
  memberCreationNotice,
  mode = "relationships",
  showViewToggle = true,
  readReady = true,
}: {
  app?: ApplicationSummary;
  catalog: ApplicationCatalog | null;
  dimensionId: string;
  hierarchyId?: string;
  onHierarchyIdChange?: (hierarchyId: string) => void;
  members: Member[];
  metadataRevision: number | null;
  onChanged: () => Promise<void>;
  selectedMemberId?: string;
  selectedRelationshipId?: string;
  onSelectedMemberIdChange?: (
    memberId: string,
    relationshipId?: string,
    hierarchyId?: string,
  ) => void;
  onRequestTransition?: (action: () => void) => void;
  onEditMemberSecurityString?: (member: Member) => void;
  securityBusy?: boolean;
  creationDisabled?: boolean;
  memberCreationNotice?: MemberCreationNotice;
  mode?: "members" | "relationships" | "tree";
  showViewToggle?: boolean;
  readReady?: boolean;
}) {
  const mutationIntentKey = useStableMutationIntentKey("relationship-ui");
  const placementFieldId = useId();
  const [storedRelationships, setRelationships] = useState<
    MetadataRelationship[]
  >([]);
  const [internalHierarchySelection, setHierarchySelection] = useState("");
  const hierarchySelection =
    hierarchyId ?? (onHierarchyIdChange ? "" : internalHierarchySelection);
  const [hierarchyCatalogue, setHierarchyCatalogue] = useState<{
    context: string;
    rows: MetadataHierarchy[];
  } | null>(null);
  const [hierarchyMembers, setHierarchyMembers] = useState<HierarchyMember[]>(
    [],
  );
  const [loadedContext, setLoadedContext] = useState("");
  const readAbort = useRef<AbortController | null>(null);
  const hierarchyContext = JSON.stringify([
    app?.workspaceId,
    app?.applicationId,
    dimensionId,
    catalog?.accessContext,
    catalog?.applicationAccess.issuer,
    catalog?.applicationAccess.subjectId,
    catalog?.revisions.security,
    Boolean(catalog?.functions["metadata.hierarchy.list"]),
    Boolean(catalog?.functions["metadata.hierarchy.members.list"]),
  ]);
  const relationshipContext = JSON.stringify([
    hierarchyContext,
    hierarchySelection,
  ]);
  const canReadHierarchies = Boolean(
    catalog?.functions["metadata.hierarchy.list"] &&
      catalog?.functions["metadata.hierarchy.members.list"],
  );
  const hierarchies =
    hierarchyCatalogue?.context === hierarchyContext
      ? hierarchyCatalogue.rows
      : [];
  const selectedHierarchy = hierarchies.find((row) =>
    hierarchySelection ? row.hierarchyId === hierarchySelection : row.isDefault,
  );
  const relationships =
    loadedContext === relationshipContext ? storedRelationships : [];
  const visibleHierarchyMembers = useMemo(
    () => (loadedContext === relationshipContext ? hierarchyMembers : []),
    [loadedContext, relationshipContext, hierarchyMembers],
  );
  const explicitMemberIds = useMemo(
    () =>
      new Set(
        visibleHierarchyMembers
          .filter((row) => row.status === "Active")
          .map((row) => row.memberId),
      ),
    [visibleHierarchyMembers],
  );
  const hierarchyActive =
    !canReadHierarchies || selectedHierarchy?.status === "Active";

  const [relationshipRevision, setRelationshipRevision] = useState<
    number | null
  >(null);
  const [relationshipRefresh, setRelationshipRefresh] = useState(0);
  const [relationshipId, setRelationshipId] = useState("");
  const [parentMemberId, setParentMemberId] = useState("");
  const [childMemberId, setChildMemberId] = useState("");
  const [placementAction, setPlacementAction] =
    useState<PlacementDraftAction>("create");
  const [sourceRelationshipId, setSourceRelationshipId] = useState("");
  const [placementView, setPlacementView] = useState<
    "properties" | "change" | null
  >(null);
  const [storedPatchPreview, setPatchPreview] = useState<{
    context: string;
    arguments: HierarchyPatchArguments;
    result: HierarchyPatchPreview;
  } | null>(null);
  const [internalSelectedRelationshipId, setSelectedRelationshipId] =
    useState("");
  const selectedRelationshipId =
    routedRelationshipId ?? internalSelectedRelationshipId;

  const [propertyDraft, setPropertyDraft] = useState<RelationshipDraft | null>(
    null,
  );

  const [draftRevision, setDraftRevision] = useState(metadataRevision);
  const propertyDraftRef = useRef(propertyDraft);
  propertyDraftRef.current = propertyDraft;
  const readGeneration = useRef(0);
  const [refreshAfterCommit, setRefreshAfterCommit] = useState<{
    view: string;
    message: string;
    metadataRevision: number | null;
    phase: "pending" | "failed";
  } | null>(null);
  const refreshPendingForCurrentView =
    refreshAfterCommit?.view === relationshipContext &&
    refreshAfterCommit.phase === "pending";
  const refreshFailedForCurrentView =
    refreshAfterCommit?.view === relationshipContext &&
    refreshAfterCommit.phase === "failed" &&
    refreshAfterCommit.metadataRevision === metadataRevision;
  const relationshipReadOwner = JSON.stringify([
    relationshipContext,
    metadataRevision,
    readReady,
    !refreshPendingForCurrentView,
    !refreshFailedForCurrentView,
  ]);
  const currentReadOwner = useRef(relationshipReadOwner);
  currentReadOwner.current = relationshipReadOwner;
  const [relationshipRead, setRelationshipRead] = useState<{
    owner: string;
    status: "loading" | "ready" | "failed";
  } | null>(null);
  const readingRelationships =
    !refreshFailedForCurrentView &&
    (!readReady ||
      refreshPendingForCurrentView ||
      relationshipRead?.owner !== relationshipReadOwner ||
      relationshipRead.status === "loading");
  const [previewLoadingContext, setPreviewLoadingContext] = useState<
    string | null
  >(null);
  const previewRequest = useRef<AbortController | null>(null);
  const previewAttempt = useRef<{ context: string } | null>(null);
  const [previewFailureContext, setPreviewFailureContext] = useState<
    string | null
  >(null);
  const previewFocusOrigin = useRef<HTMLElement | null>(null);
  const placementPreviewContext = JSON.stringify([
    placementView === "change",
    relationshipContext,
    catalog?.applicationAccess.role,
    catalog?.revisions.capability,
    Boolean(catalog?.functions["metadata.hierarchy.relationships.preview"]),
    Boolean(catalog?.functions["metadata.hierarchy.relationships.apply"]),
    metadataRevision,
    relationshipRevision,
    draftRevision,
    selectedHierarchy?.hierarchyId,
    selectedHierarchy?.stateToken,
    relationshipId,
    parentMemberId,
    childMemberId,
    placementAction,
    sourceRelationshipId,
  ]);
  // Identity changes even when a context leaves and subsequently returns to
  // the same values. An old read must never become current again.
  const currentPreview = useRef({ context: placementPreviewContext });
  if (currentPreview.current.context !== placementPreviewContext)
    currentPreview.current = { context: placementPreviewContext };
  const patchPreview =
    storedPatchPreview?.context === placementPreviewContext
      ? storedPatchPreview
      : null;
  const previewBusy = previewLoadingContext === placementPreviewContext;
  const busy = readingRelationships || previewBusy;
  useEffect(() => {
    setPatchPreview(null);
    setPreviewFailureContext(null);
    setPreviewLoadingContext(null);
    return () => {
      previewRequest.current?.abort();
      previewAttempt.current = null;
      previewFocusOrigin.current = null;
    };
  }, [placementPreviewContext]);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  const resultStatus = useRef<HTMLParagraphElement>(null);
  const focusReceiptResult = useRef(false);
  const activeView = useRef(relationshipContext);
  activeView.current = relationshipContext;
  async function refreshRelationshipWorkspace() {
    // The model refresh and the following hierarchy read are one loading
    // sequence. A pre-commit read must not republish the invalidated snapshot.
    if (activeView.current !== relationshipContext) {
      await onChanged();
      return;
    }
    const generation = ++readGeneration.current;
    readAbort.current?.abort();
    setRelationshipRevision(null);
    setError("");
    setRelationshipRead({ owner: relationshipReadOwner, status: "loading" });
    try {
      await onChanged();
      if (
        generation === readGeneration.current &&
        activeView.current === relationshipContext
      )
        setRelationshipRefresh((previous) => previous + 1);
    } catch (reason) {
      if (
        generation !== readGeneration.current ||
        activeView.current !== relationshipContext
      )
        return;
      setRelationshipRead({ owner: relationshipReadOwner, status: "failed" });
      throw reason;
    }
  }
  function refreshCurrentHierarchy(message: string) {
    // Confirmation immediately fences reads that started before the commit.
    readGeneration.current += 1;
    readAbort.current?.abort();
    // Publish cleared editor state before the parent can replace this view.
    setRefreshAfterCommit({
      view: activeView.current,
      message,
      metadataRevision,
      phase: "pending",
    });
  }
  // A confirmed destination is a navigation hint, not a retained operation.
  // Keep it through a parent-model publication that remounts this workspace.
  const emptyRecordedSelection = {
    context: "",
    memberId: "",
    relationshipId: "",
    hierarchyId: "",
    previousMemberId: "",
    previousRelationshipId: "",
    minimumMetadataRevision: 0,
  };
  const [recordedSelection, rememberRecordedSelection] = useViewMemory(
    metadataViewOwner(app, catalog, dimensionId, hierarchySelection),
    "metadata-recorded-placement-selection",
    emptyRecordedSelection,
  );
  const recordedPlacement = useRef<typeof recordedSelection | null>(null);
  recordedPlacement.current = recordedSelection.context
    ? recordedSelection
    : null;
  function setRecordedPlacement(value: typeof recordedSelection | null) {
    rememberRecordedSelection(() => {
      // The shared setter rejects callbacks from a departed owner/unmount.
      recordedPlacement.current = value;
      return value || emptyRecordedSelection;
    });
  }
  const placementRecovery = useHierarchyPlacementRecovery(
    app,
    catalog,
    JSON.stringify([
      relationshipContext,
      catalog?.applicationAccess.role,
      catalog?.revisions.capability,
    ]),
    (
      { action, preview, destination, metadataRevision: sourceRevision },
      source,
    ) => {
      setRecordedPlacement({
        context: relationshipContext,
        ...destination,
        hierarchyId: preview.hierarchyId,
        previousMemberId: currentSelection.current.memberId,
        previousRelationshipId: currentSelection.current.relationshipId,
        minimumMetadataRevision: sourceRevision + 1,
      });
      const label =
        action === "move" ? "move" : action === "copy" ? "copy" : "creation";
      setResult(
        source === "receipt"
          ? `The original placement ${label} was recorded.`
          : `The placement ${label} was applied.`,
      );
      focusReceiptResult.current = true;
      if (patchPreview?.result.previewToken === preview.previewToken) {
        setPlacementView(null);
        setPlacementAction("create");
        setSourceRelationshipId("");
        setRelationshipId("");
        setPatchPreview(null);
      }
      refreshCurrentHierarchy(
        "Placement recorded. Refresh the model to see the current hierarchy.",
      );
    },
  );
  const propertyRecovery = useMetadataMutationRecovery<
    RelationshipDraft & {
      actorId: string;
      metadataRevision: number;
    }
  >(
    app,
    mode === "members" ? null : catalog,
    JSON.stringify([
      relationshipContext,
      catalog?.applicationAccess.role,
      catalog?.revisions.capability,
    ]),
    {
      editor: `metadata-relationship-change:${dimensionId}`,
      pendingLabel: "Relationship change with an unconfirmed outcome",
      functions: Object.keys(relationshipEditFields),
      subject: "relationship change",
      closePrompt:
        "Close this unconfirmed relationship change? Read the current model before reviewing another change.",
      refuses: (code) => relationshipRefusals.has(code),
    },
    (attempt, source) => {
      setPropertyDraft((current) => {
        if (current?.relationshipId !== attempt.relationshipId) return current;
        const fields = { ...current.fields };
        for (const field of Object.keys(
          attempt.fields,
        ) as (keyof RelationshipProperties)[])
          if (fields[field] === attempt.fields[field]) delete fields[field];
        return Object.keys(fields).length ? { ...current, fields } : null;
      });

      focusReceiptResult.current = source === "receipt";
      setResult(
        source === "receipt"
          ? "The original relationship change was recorded."
          : "The relationship change was applied.",
      );
      refreshCurrentHierarchy(
        "Relationship change recorded. Refresh the model to see the current placement.",
      );
    },
  );
  const buildRecovery = useHierarchyBuildRecovery(
    app,
    mode === "members" ? null : catalog,
    JSON.stringify([
      relationshipContext,
      catalog?.applicationAccess.role,
      catalog?.revisions.capability,
    ]),
    dimensionId,
    (_attempt, source) => {
      focusReceiptResult.current = source === "receipt";
      setResult(
        source === "receipt"
          ? "The original hierarchy build was recorded."
          : "The hierarchy was built.",
      );
      refreshCurrentHierarchy(
        "Hierarchy build recorded. Refresh the model to see the current closure.",
      );
    },
  );
  const changeBlocked =
    placementRecovery.busy ||
    placementRecovery.pending ||
    propertyRecovery.busy ||
    propertyRecovery.pending ||
    buildRecovery.busy ||
    buildRecovery.pending;
  const outcomeReadSettled = Boolean(
    refreshFailedForCurrentView ||
      (readReady &&
        !refreshPendingForCurrentView &&
        relationshipRead?.owner === relationshipReadOwner &&
        relationshipRead.status !== "loading"),
  );
  useEffect(() => {
    if (result && focusReceiptResult.current && outcomeReadSettled) {
      focusReceiptResult.current = false;
      return focusWhenInteractive(resultStatus.current);
    }
  }, [result, outcomeReadSettled]);
  const [editorMode, setEditorMode] = useState<"grid" | "board">(
    mode === "tree" ? "board" : "grid",
  );
  const [draggedPlacement, setDraggedPlacement] = useState<{
    memberId: string;
    relationshipId?: string;
  } | null>(null);
  const [internalSelectedMemberId, setInternalSelectedMemberId] = useState("");
  const [relationshipMemberChooser, setRelationshipMemberChooser] = useState<
    "parent" | "child" | null
  >(null);
  const placementPropertiesOpen = placementView === "properties";
  const placementChangeOpen = placementView === "change";
  const placementChangeHeading = useRef<HTMLElement>(null);
  const placementChangeTitle = useRef<HTMLHeadingElement>(null);
  const placementChildPicker = useRef<HTMLButtonElement>(null);
  const placementParentPicker = useRef<HTMLButtonElement>(null);
  const completedPlacementPicker = useRef<"parent" | "child">("parent");
  const placementApplyButton = useRef<HTMLButtonElement>(null);
  const pendingPlacementChoice = useRef<{
    action: "move" | "copy";
    relationship: MetadataRelationship;
    origin: HTMLButtonElement;
  } | null>(null);
  const placementPropertiesTitle = useRef<HTMLHeadingElement>(null);
  const placementPropertiesHeading = useRef<HTMLElement>(null);
  const placementPropertiesLaunch = useRef<HTMLButtonElement>(null);
  const placementStartLaunch = useRef<HTMLButtonElement>(null);
  const placementContinueLaunch = useRef<HTMLButtonElement>(null);
  const placementOrigin = useRef<HTMLElement | null>(null);
  const placementFocus = useRef<"open" | "preview" | "return" | null>(null);
  useEffect(() => {
    setPlacementView(null);
    placementFocus.current = null;
    placementOrigin.current = null;
    pendingPlacementChoice.current = null;
    setRelationshipMemberChooser(null);
  }, [relationshipContext, mode]);
  function openPlacementProperties(event: {
    currentTarget: HTMLButtonElement;
  }) {
    placementOrigin.current = event.currentTarget;
    placementFocus.current = "open";
    setPlacementView("properties");
  }
  function closePlacementView() {
    placementFocus.current = "return";
    setPlacementView(null);
  }
  useEffect(() => {
    const action = placementFocus.current;
    if (!action) return;
    placementFocus.current = null;
    if (action === "preview" && placementChangeOpen) {
      const target = !childMemberId
        ? placementChildPicker.current
        : !parentMemberId
          ? placementParentPicker.current
          : completedPlacementPicker.current === "child"
            ? placementChildPicker.current
            : placementParentPicker.current;
      target?.focus();
      target?.scrollIntoView?.({ block: "center" });
    } else if (action === "open" && placementView) {
      const heading = placementChangeOpen
        ? placementChangeHeading
        : placementPropertiesHeading;
      const title = placementChangeOpen
        ? placementChangeTitle
        : placementPropertiesTitle;
      heading.current?.scrollIntoView?.({ block: "start" });
      title.current?.focus({ preventScroll: true });
      title.current?.scrollIntoView?.({ block: "nearest" });
    } else if (action === "return" && !placementView) {
      const origin = placementOrigin.current;
      if (origin?.isConnected) origin.focus();
      else
        (
          placementContinueLaunch.current ||
          placementStartLaunch.current ||
          placementPropertiesLaunch.current
        )?.focus();
    }
  }, [placementView, relationshipMemberChooser]);
  useEffect(() => {
    const origin = previewFocusOrigin.current;
    if (
      !origin ||
      previewBusy ||
      (!patchPreview && previewFailureContext !== placementPreviewContext)
    )
      return;
    previewFocusOrigin.current = null;
    if (
      placementChangeOpen &&
      (document.activeElement === origin ||
        document.activeElement === document.body)
    ) {
      const target = patchPreview ? placementApplyButton.current : origin;
      target?.focus();
      target?.scrollIntoView?.({ block: "center" });
    }
  }, [
    patchPreview,
    placementChangeOpen,
    previewBusy,
    previewFailureContext,
    placementPreviewContext,
  ]);
  function openPlacementChange(
    origin?: HTMLElement,
    next: "open" | "preview" = "open",
  ) {
    if (origin) placementOrigin.current = origin;
    placementFocus.current = next;
    setPlacementView("change");
  }
  function startPlacement(origin: HTMLButtonElement) {
    const start = () => {
      setPlacementAction("create");
      setSourceRelationshipId("");
      setRelationshipId(newHiddenRelationshipId());
      setParentMemberId("");
      setChildMemberId("");
      invalidateCreate();
      openPlacementChange(origin, "preview");
    };
    if (onRequestTransition && propertyDraft) onRequestTransition(start);
    else start();
  }
  function discardPlacement() {
    if (changeBlocked) return;
    setRelationshipId("");
    setParentMemberId("");
    setChildMemberId("");
    setPlacementAction("create");
    setSourceRelationshipId("");
    invalidateCreate();
    setError("");
    if (!propertyDraft) setDraftRevision(metadataRevision);
    closePlacementView();
  }
  function choosePlacementDestination(
    action: "move" | "copy",
    origin: HTMLButtonElement,
  ) {
    if (!selectedRelationship) return;
    const choose = () => {
      pendingPlacementChoice.current = {
        action,
        relationship: selectedRelationship,
        origin,
      };
      setRelationshipMemberChooser("parent");
    };
    if (onRequestTransition && (relationshipId || propertyDraft))
      onRequestTransition(choose);
    else choose();
  }

  const canRead = Boolean(catalog?.functions["metadata.relationship.list"]);
  const canSetStatus = Boolean(
    catalog?.functions["metadata.relationship.status.set"],
  );
  const canRename = Boolean(catalog?.functions["metadata.relationship.rename"]);
  const canDescribe = Boolean(
    catalog?.functions["metadata.relationship.describe"],
  );
  const canBuild = Boolean(catalog?.functions[hierarchyBuild]);
  const canPatchRelationships = Boolean(
    catalog?.functions["metadata.hierarchy.relationships.preview"] &&
      catalog?.functions["metadata.hierarchy.relationships.apply"],
  );
  const canSetOperator = Boolean(
    catalog?.functions["metadata.relationship.aggregation-operator.set"],
  );
  const relationshipSnapshotCurrent = Boolean(
    readReady &&
      !refreshPendingForCurrentView &&
      !refreshFailedForCurrentView &&
      metadataRevision !== null &&
      relationshipRead?.owner === relationshipReadOwner &&
      relationshipRead.status === "ready" &&
      loadedContext === relationshipContext &&
      relationshipRevision === metadataRevision,
  );
  const snapshotCurrent =
    relationshipSnapshotCurrent && draftRevision === metadataRevision;
  const membershipState = relationshipSnapshotCurrent
    ? "ready"
    : readingRelationships
      ? "loading"
      : "unavailable";
  // Preserve snapshot identity across unrelated renders. The attribute grid
  // uses fresh member rows to retry incomplete reads after a model refresh.
  const activeMembers = useMemo(
    () =>
      members.filter(
        (member) =>
          member.status === "Active" &&
          hierarchyActive &&
          (!canReadHierarchies ||
            (loadedContext === relationshipContext &&
              (selectedHierarchy?.membershipMode !== "explicit" ||
                explicitMemberIds.has(member.member_id)))),
      ),
    [
      members,
      hierarchyActive,
      canReadHierarchies,
      loadedContext,
      relationshipContext,
      selectedHierarchy?.membershipMode,
      explicitMemberIds,
    ],
  );
  const activeRelationships = relationships.filter(
    (relationship) => relationship.status === "Active",
  );
  const createValid = Boolean(
    snapshotCurrent &&
      validMetadataText(relationshipId) &&
      activeMembers.some((member) => member.member_id === parentMemberId) &&
      activeMembers.some((member) => member.member_id === childMemberId) &&
      parentMemberId !== childMemberId &&
      !relationships.some(
        (relationship) => relationship.relationship_id === relationshipId,
      ) &&
      !relationships.some(
        (relationship) =>
          relationship.status === "Active" &&
          relationship.parent_member_id === parentMemberId &&
          relationship.child_member_id === childMemberId,
      ),
  );
  const hierarchyPatchValid = Boolean(
    createValid &&
      canPatchRelationships &&
      selectedHierarchy?.stateToken &&
      metadataRevision !== null &&
      (placementAction !== "move" ||
        relationships.some(
          (relationship) =>
            relationship.relationship_id === sourceRelationshipId &&
            relationship.status === "Active" &&
            relationship.child_member_id === childMemberId &&
            relationship.parent_member_id !== parentMemberId,
        )),
  );
  const sourceRelationship = relationships.find(
    (relationship) => relationship.relationship_id === sourceRelationshipId,
  );
  const effectiveSelectedMemberId =
    selectedMemberId === undefined
      ? internalSelectedMemberId
      : selectedMemberId;
  const selectedRelationship = relationships.find(
    (relationship) =>
      relationship.relationship_id === selectedRelationshipId &&
      relationship.child_member_id === effectiveSelectedMemberId,
  );
  const baseProperties: RelationshipProperties = {
    name:
      selectedRelationship?.name || selectedRelationship?.relationship_id || "",
    shortDescription: selectedRelationship?.short_description || "",
    detailedDescription:
      selectedRelationship?.detailed_description ??
      selectedRelationship?.semantic_description ??
      "",
    status: selectedRelationship?.status || "Active",
    aggregationOperatorOverride:
      selectedRelationship?.aggregation_operator_override || "",
  };
  const propertyValues = {
    ...baseProperties,
    ...(propertyDraft?.relationshipId === selectedRelationshipId
      ? propertyDraft.fields
      : {}),
  };
  const {
    name: relationshipName,
    shortDescription: relationshipShort,
    detailedDescription: relationshipSemantic,
    status: selectedStatus,
    aggregationOperatorOverride: relationshipOperator,
  } = propertyValues;
  function editProperty<Field extends keyof RelationshipProperties>(
    field: Field,
    value: RelationshipProperties[Field],
  ) {
    setPropertyDraft((current) => {
      const fields =
        current?.relationshipId === selectedRelationshipId
          ? { ...current.fields }
          : {};
      if (value === baseProperties[field]) delete fields[field];
      else fields[field] = value;
      return Object.keys(fields).length
        ? { relationshipId: selectedRelationshipId, fields }
        : null;
    });
  }
  const currentSelection = useRef({
    memberId: effectiveSelectedMemberId,
    relationshipId: selectedRelationshipId,
    members,
    explicitPlacement: routedRelationshipId !== undefined,
  });
  currentSelection.current = {
    memberId: effectiveSelectedMemberId,
    relationshipId: selectedRelationshipId,
    members,
    explicitPlacement: routedRelationshipId !== undefined,
  };
  const selectedMember = members.find(
    (member) => member.member_id === effectiveSelectedMemberId,
  );
  const statusValid = Boolean(
    snapshotCurrent &&
      selectedRelationship &&
      selectedRelationship.status !== selectedStatus,
  );
  const renameValid = Boolean(
    snapshotCurrent &&
      selectedRelationship &&
      validMetadataText(relationshipName) &&
      relationshipName !== baseProperties.name,
  );
  const describeValid = Boolean(
    snapshotCurrent &&
      selectedRelationship &&
      validMetadataDescription(relationshipShort, 500) &&
      validMetadataDescription(relationshipSemantic, 10000) &&
      (relationshipShort !== baseProperties.shortDescription ||
        relationshipSemantic !== baseProperties.detailedDescription),
  );
  usePreservedDraft(
    app?.workspaceId || "none",
    app?.applicationId || "none",
    `metadata-relationships:${mode}:${dimensionId || "none"}:${selectedHierarchy?.hierarchyId || hierarchySelection || "default"}`,
    "Unsaved hierarchy relationship changes",
    mode !== "members" && Boolean(relationshipId || propertyDraft),
    {
      draftRevision,
      propertyDraft,
      relationshipId,
      parentMemberId,
      childMemberId,
      placementAction,
      sourceRelationshipId,
      selectedRelationshipId,

      editorMode,
      internalSelectedMemberId,
    },
    (draft) => {
      setRelationshipId(draft.relationshipId);
      setParentMemberId(draft.parentMemberId);
      setChildMemberId(draft.childMemberId);
      setPlacementAction(draft.placementAction || "create");
      setSourceRelationshipId(draft.sourceRelationshipId || "");
      setPatchPreview(null);
      setDraftRevision(draft.draftRevision);
      propertyDraftRef.current = draft.propertyDraft;
      setPropertyDraft(draft.propertyDraft);
      setSelectedRelationshipId(draft.selectedRelationshipId);

      setEditorMode(draft.editorMode);
      setInternalSelectedMemberId(draft.internalSelectedMemberId);
    },
  );

  useEffect(() => {
    if (!refreshAfterCommit || refreshAfterCommit.phase !== "pending") return;
    const pending = refreshAfterCommit;
    if (activeView.current !== pending.view) {
      setRefreshAfterCommit((current) =>
        current === pending ? null : current,
      );
      return;
    }
    void refreshRelationshipWorkspace().then(
      () => {
        setRefreshAfterCommit((current) =>
          current === pending ? null : current,
        );
      },
      () => {
        if (activeView.current === pending.view) setError(pending.message);
        setRefreshAfterCommit((current) =>
          current === pending ? { ...pending, phase: "failed" } : current,
        );
      },
    );
  }, [refreshAfterCommit]);

  const previousParentReadReady = useRef(readReady);
  useEffect(() => {
    const recoveredParent = readReady && !previousParentReadReady.current;
    previousParentReadReady.current = readReady;
    if (recoveredParent)
      setRefreshAfterCommit((current) =>
        current?.phase === "failed" && current.view === relationshipContext
          ? null
          : current,
      );
  }, [readReady, relationshipContext]);

  useEffect(() => {
    setRelationships([]);
    setRelationshipRevision(null);
    setRelationshipId("");
    setPropertyDraft(null);
    setParentMemberId("");
    setChildMemberId("");
    setPlacementAction("create");
    setSourceRelationshipId("");
    setPatchPreview(null);
    setDraftRevision(metadataRevision);
    setSelectedRelationshipId("");

    setError("");
    setResult("");
    setInternalSelectedMemberId("");
  }, [
    app?.workspaceId,
    app?.applicationId,
    dimensionId,
    hierarchySelection,
    catalog?.applicationAccess.issuer,
    catalog?.applicationAccess.subjectId,
  ]);

  const priorCanonicalHierarchy = useRef<string | undefined>(undefined);
  useEffect(() => {
    const previous = priorCanonicalHierarchy.current;
    const next = selectedHierarchy?.hierarchyId;
    priorCanonicalHierarchy.current = next;
    if (previous && next && previous !== next) {
      setPropertyDraft(null);
      setRelationshipId("");
      setParentMemberId("");
      setChildMemberId("");
      setPlacementAction("create");
      setSourceRelationshipId("");
      setPatchPreview(null);

      setDraftRevision(metadataRevision);
    }
  }, [selectedHierarchy?.hierarchyId]);

  useEffect(() => {
    // A visible placement can be chosen before this render's passive effects
    // run. Do not replace that newer member/placement intent with a fallback.
    if (
      currentSelection.current.memberId !== effectiveSelectedMemberId ||
      currentSelection.current.relationshipId !== selectedRelationshipId
    )
      return;
    const nextMemberId = members.some(
      (member) => member.member_id === effectiveSelectedMemberId,
    )
      ? effectiveSelectedMemberId
      : members[0]?.member_id || "";
    if (nextMemberId !== effectiveSelectedMemberId)
      selectMember(nextMemberId, undefined, false);
  }, [members, effectiveSelectedMemberId, selectedRelationshipId]);

  useEffect(() => {
    if (
      currentSelection.current.memberId !== effectiveSelectedMemberId ||
      currentSelection.current.relationshipId !== selectedRelationshipId
    )
      return;
    if (!effectiveSelectedMemberId || routedRelationshipId !== undefined)
      return;
    const currentPlacement = relationships.find(
      (relationship) => relationship.relationship_id === selectedRelationshipId,
    );
    if (currentPlacement?.child_member_id === effectiveSelectedMemberId) return;
    const nextPlacement = relationships.find(
      (relationship) =>
        relationship.child_member_id === effectiveSelectedMemberId,
    );
    setSelectedRelationshipId(nextPlacement?.relationship_id || "");
  }, [
    effectiveSelectedMemberId,
    relationships,
    selectedRelationshipId,
    routedRelationshipId,
  ]);

  useEffect(() => {
    if (
      readReady &&
      !refreshPendingForCurrentView &&
      !refreshFailedForCurrentView &&
      canRead &&
      app &&
      dimensionId &&
      metadataRevision !== null
    )
      void readRelationships();
    return () => {
      readGeneration.current += 1;
      readAbort.current?.abort();
    };
  }, [
    app?.workspaceId,
    app?.applicationId,
    dimensionId,
    metadataRevision,
    canRead,
    canReadHierarchies,
    hierarchySelection,
    hierarchyContext,
    relationshipRefresh,
    readReady,
    refreshPendingForCurrentView,
    refreshFailedForCurrentView,
  ]);

  useEffect(() => {
    if (!relationshipId && !propertyDraft) setDraftRevision(metadataRevision);
  }, [metadataRevision]);

  function invalidateCreate() {
    previewRequest.current?.abort();
    currentPreview.current = { context: placementPreviewContext };
    previewAttempt.current = null;
    previewFocusOrigin.current = null;
    setPreviewLoadingContext(null);
    setPreviewFailureContext(null);
    setPatchPreview(null);
    setResult("");
  }

  function prepareRelationship(
    parent: string,
    child: string,
    action: PlacementDraftAction = "create",
    sourceId = "",
    origin?: HTMLElement,
  ) {
    if (!parent || !child || parent === child) return;
    const prepare = () => {
      setParentMemberId(parent);
      setChildMemberId(child);
      setPlacementAction(action);
      setSourceRelationshipId(action === "create" ? "" : sourceId);
      setRelationshipId(newHiddenRelationshipId());
      invalidateCreate();
      openPlacementChange(origin);
    };
    if (onRequestTransition && (relationshipId || propertyDraft))
      onRequestTransition(prepare);
    else prepare();
  }

  function placementLabel(relationship: MetadataRelationship) {
    const parent = members.find(
      (member) => member.member_id === relationship.parent_member_id,
    );
    const child = members.find(
      (member) => member.member_id === relationship.child_member_id,
    );
    return `${child?.name || relationship.child_member_id} under ${parent?.name || relationship.parent_member_id}`;
  }

  function patchChanges(): HierarchyPatchChange[] {
    return placementPatchChanges({
      action: placementAction,
      relationshipId,
      sourceRelationshipId,
      parentMemberId,
      childMemberId,
    });
  }

  function commitSelection(
    memberId: string,
    placementId: string,
    notify: boolean,
  ) {
    currentSelection.current = {
      ...currentSelection.current,
      memberId,
      relationshipId: placementId,
    };
    if (placementId !== selectedRelationshipId) setPropertyDraft(null);
    if (selectedMemberId === undefined) setInternalSelectedMemberId(memberId);
    if (notify) {
      if (mode === "members" && placementId)
        onSelectedMemberIdChange?.(
          memberId,
          placementId,
          selectedHierarchy?.hierarchyId || hierarchySelection || undefined,
        );
      else onSelectedMemberIdChange?.(memberId, placementId || undefined);
    }
    setSelectedRelationshipId(placementId);
  }

  function selectMember(
    memberId: string,
    relationship?: MetadataRelationship,
    notify = true,
    accepted?: () => void,
  ) {
    const placementId = relationship?.relationship_id || "";
    const applySelection = () => {
      if (notify) setRecordedPlacement(null);
      commitSelection(memberId, placementId, notify);
      accepted?.();
    };
    // Placements have independent drafts even when they share a child member
    // and therefore the same route. Guard before changing any local state.
    if (
      notify &&
      onRequestTransition &&
      (memberId !== effectiveSelectedMemberId ||
        placementId !== selectedRelationshipId)
    )
      onRequestTransition(applySelection);
    else applySelection();
  }

  async function readRelationships() {
    if (
      !app ||
      !dimensionId ||
      !canRead ||
      !readReady ||
      refreshPendingForCurrentView ||
      refreshFailedForCurrentView ||
      currentReadOwner.current !== relationshipReadOwner
    )
      return;
    const generation = ++readGeneration.current;
    setRelationshipRead({ owner: relationshipReadOwner, status: "loading" });
    setError("");
    readAbort.current?.abort();
    const controller = new AbortController();
    readAbort.current = controller;
    try {
      const scope = {
        workspaceId: app.workspaceId,
        applicationId: app.applicationId,
      };
      if (hierarchySelection && !canReadHierarchies)
        throw new Error("Named hierarchy read access is unavailable.");
      let selected: MetadataHierarchy | undefined;
      let nodes: HierarchyMember[] = [];
      if (canReadHierarchies && metadataRevision !== null) {
        const catalogue = await collectMetadataHierarchies(
          dimensionId,
          metadataRevision,
          (args) =>
            readProgram(
              scope,
              "metadata.hierarchy.list",
              args,
              controller.signal,
            ),
        );
        if (
          generation !== readGeneration.current ||
          controller.signal.aborted ||
          currentReadOwner.current !== relationshipReadOwner
        )
          return;
        setHierarchyCatalogue({
          context: hierarchyContext,
          rows: catalogue.rows,
        });
        selected = catalogue.rows.find((row) =>
          hierarchySelection
            ? row.hierarchyId === hierarchySelection
            : row.isDefault,
        );
        if (hierarchySelection && !selected)
          throw new Error(
            "The selected hierarchy is unavailable. Choose a current hierarchy.",
          );
        if (selected) {
          const membership = await collectHierarchyMembers(
            dimensionId,
            selected.hierarchyId,
            metadataRevision,
            (args) =>
              readProgram(
                scope,
                "metadata.hierarchy.members.list",
                args,
                controller.signal,
              ),
          );
          nodes = membership.rows;
        }
      }
      if (
        generation !== readGeneration.current ||
        controller.signal.aborted ||
        currentReadOwner.current !== relationshipReadOwner
      )
        return;
      const collected =
        selected?.status === "Inactive"
          ? { rows: [], finalPage: { metadataRevision } }
          : await collectMetadataRelationships(
              dimensionId,
              metadataRevision,
              (args) =>
                readProgram(
                  scope,
                  "metadata.relationship.list",
                  args,
                  controller.signal,
                ),
              selected?.hierarchyId,
              COMPLETE_METADATA_PAGE_SIZE,
            );
      if (
        generation !== readGeneration.current ||
        controller.signal.aborted ||
        currentReadOwner.current !== relationshipReadOwner
      )
        return;
      setHierarchyMembers(nodes);
      setLoadedContext(relationshipContext);
      const found = collected.rows;
      setRelationships(found);
      setRelationshipRevision(collected.finalPage.metadataRevision);
      setRelationshipRead({ owner: relationshipReadOwner, status: "ready" });
      // Refresh data without replacing a more recent selection. A member can
      // have several parent placements, so preserve the exact surviving one.
      const latestSelection = currentSelection.current;
      const recorded = recordedPlacement.current;
      const recordedRevisionCurrent = Boolean(
        recorded &&
          collected.finalPage.metadataRevision !== null &&
          collected.finalPage.metadataRevision >=
            recorded.minimumMetadataRevision,
      );
      const recordedReadCurrent = Boolean(
        recorded &&
          recorded.context === relationshipContext &&
          selected?.hierarchyId === recorded.hierarchyId &&
          recordedRevisionCurrent,
      );
      // An older read cannot consume a destination created by a later commit.
      if (
        recorded &&
        (recorded.context !== relationshipContext || recordedRevisionCurrent)
      )
        setRecordedPlacement(null);
      if (
        recorded &&
        recordedReadCurrent &&
        !propertyDraftRef.current &&
        latestSelection.memberId === recorded.previousMemberId &&
        latestSelection.relationshipId === recorded.previousRelationshipId
      ) {
        const destination = found.find(
          (row) =>
            row.relationship_id === recorded.relationshipId &&
            row.child_member_id === recorded.memberId &&
            row.status === "Active",
        );
        if (destination) {
          commitSelection(recorded.memberId, destination.relationship_id, true);
          return;
        }
      }
      const selectedMemberAfterRead = latestSelection.members.some(
        (member) => member.member_id === latestSelection.memberId,
      )
        ? latestSelection.memberId
        : latestSelection.members[0]?.member_id || "";
      const selectedPlacement =
        found.find(
          (relationship) =>
            relationship.relationship_id === latestSelection.relationshipId &&
            relationship.child_member_id === selectedMemberAfterRead,
        ) ||
        (!latestSelection.explicitPlacement
          ? found.find(
              (relationship) =>
                relationship.child_member_id === selectedMemberAfterRead,
            )
          : undefined);
      if (!propertyDraftRef.current)
        selectMember(selectedMemberAfterRead, selectedPlacement, false);
    } catch (reason) {
      if (
        generation !== readGeneration.current ||
        controller.signal.aborted ||
        currentReadOwner.current !== relationshipReadOwner
      )
        return;
      if (
        reason instanceof ApiError &&
        (reason.kind === "authorization" ||
          [
            "METADATA_DIRECTORY_READ_AUTHORIZATION_STALE",
            "METADATA_DIRECTORY_CURSOR_REQUIRED",
            "METADATA_DIRECTORY_CURSOR_STALE",
            "UNKNOWN_OR_AMBIGUOUS_DIMENSION",
            "HIERARCHY_UNAVAILABLE",
          ].includes(reason.code))
      ) {
        setLoadedContext("");
        setHierarchyCatalogue(null);
        setHierarchyMembers([]);
        setRelationships([]);
        setRelationshipRevision(null);
      }
      setError(
        reason instanceof Error
          ? reason.message
          : "Unable to read relationships",
      );
      setRelationshipRead({ owner: relationshipReadOwner, status: "failed" });
    }
  }

  async function executePropertyChange(functionName: RelationshipEdit) {
    const actorId = catalog?.applicationAccess.subjectId;
    if (
      !app ||
      !actorId ||
      !selectedRelationship ||
      metadataRevision === null ||
      busy ||
      changeBlocked ||
      !snapshotCurrent
    )
      return;
    const fields = Object.fromEntries(
      relationshipEditFields[functionName].map((field) => [
        field,
        propertyValues[field],
      ]),
    ) as Partial<RelationshipProperties>;
    const args = {
      ...fields,
      relationshipId: selectedRelationship.relationship_id,
      expectedMetadataRevision: metadataRevision,
      ...(functionName === "metadata.relationship.aggregation-operator.set"
        ? {
            aggregationOperatorOverride:
              fields.aggregationOperatorOverride || null,
          }
        : {}),
    };
    setError("");
    setResult("");

    await propertyRecovery.submit(
      metadataActionBody(
        app,
        functionName,
        args,
        mutationIntentKey({
          workspaceId: app.workspaceId,
          applicationId: app.applicationId,
          functionName,
          args,
        }),
      ),
      {
        actorId,
        metadataRevision,
        relationshipId: selectedRelationship.relationship_id,
        fields,
      },
    );
  }

  async function buildHierarchy() {
    const actorId = catalog?.applicationAccess.subjectId;
    const stateToken = selectedHierarchy?.stateToken ?? null;
    if (
      !app ||
      !actorId ||
      metadataRevision === null ||
      busy ||
      changeBlocked ||
      !snapshotCurrent
    )
      return;
    const args = {
      dimensionId,
      ...(selectedHierarchy
        ? { hierarchyId: selectedHierarchy.hierarchyId }
        : {}),
      expectedMetadataRevision: metadataRevision,
      ...(stateToken !== null ? { expectedStateToken: stateToken } : {}),
    };

    setError("");
    setResult("");
    await buildRecovery.submit(
      metadataActionBody(
        app,
        hierarchyBuild,
        args,
        mutationIntentKey({
          workspaceId: app.workspaceId,
          applicationId: app.applicationId,
          functionName: hierarchyBuild,
          args,
        }),
      ),
      {
        actorId,
        metadataRevision,
        hierarchyId: selectedHierarchy?.hierarchyId,
        stateToken,
      },
    );
  }

  async function previewPlacementChangeset(retryOrigin?: HTMLElement) {
    if (
      !app ||
      !placementChangeOpen ||
      relationshipMemberChooser ||
      busy ||
      changeBlocked ||
      !hierarchyPatchValid ||
      metadataRevision === null ||
      !selectedHierarchy?.stateToken
    )
      return;
    const args: HierarchyPatchArguments = {
      dimensionId,
      hierarchyId: selectedHierarchy.hierarchyId,
      changes: patchChanges(),
      expectedMetadataRevision: metadataRevision,
      expectedHierarchyStateToken: selectedHierarchy.stateToken,
    };
    previewRequest.current?.abort();
    const controller = new AbortController();
    previewRequest.current = controller;
    const context = currentPreview.current;
    previewAttempt.current = context;
    previewFocusOrigin.current = retryOrigin ?? null;
    const isCurrent = () =>
      !controller.signal.aborted &&
      previewRequest.current === controller &&
      currentPreview.current === context;
    setPreviewLoadingContext(placementPreviewContext);
    setError("");
    setResult("");
    try {
      const preview = await readProgram<HierarchyPatchPreview>(
        {
          workspaceId: app.workspaceId,
          applicationId: app.applicationId,
        },
        "metadata.hierarchy.relationships.preview",
        args,
        controller.signal,
      );
      if (!isCurrent()) return;
      setPreviewFailureContext(null);
      setPatchPreview({
        context: placementPreviewContext,
        arguments: args,
        result: preview,
      });
    } catch (reason) {
      if (!isCurrent()) return;
      setPatchPreview(null);
      setPreviewFailureContext(placementPreviewContext);
      setError(
        reason instanceof Error
          ? reason.message
          : "Unable to preview the hierarchy placement changeset.",
      );
    } finally {
      if (isCurrent()) setPreviewLoadingContext(null);
    }
  }

  // The exact draft identity owns one automatic read. Failure waits for an
  // explicit retry; rerenders and unrelated state changes must not poll.
  useEffect(() => {
    if (
      placementChangeOpen &&
      !relationshipMemberChooser &&
      hierarchyPatchValid &&
      !busy &&
      !changeBlocked &&
      previewAttempt.current !== currentPreview.current
    )
      void previewPlacementChangeset();
  });

  async function applyPlacementChangeset() {
    const actorId = catalog?.applicationAccess.subjectId;
    if (
      !app ||
      !actorId ||
      !patchPreview ||
      !hierarchyPatchValid ||
      !snapshotCurrent ||
      busy ||
      changeBlocked
    )
      return;
    const args = {
      ...patchPreview.arguments,
      previewToken: patchPreview.result.previewToken,
    };
    const created = args.changes.find((change) => change.action === "Create");
    if (!created) return;
    setError("");
    setResult("");
    await placementRecovery.submit(
      metadataActionBody(
        app,
        placementApply,
        args,
        mutationIntentKey({
          workspaceId: app.workspaceId,
          applicationId: app.applicationId,
          functionName: placementApply,
          args,
        }),
      ),
      {
        action: placementAction,
        actorId,
        destination: {
          memberId: created.childMemberId,
          relationshipId: created.relationshipId,
        },
        preview: patchPreview.result,
        metadataRevision: args.expectedMetadataRevision,
      },
    );
  }

  if (!canRead) return null;

  if (mode === "members") {
    return (
      <section className="metadata-members-workspace" aria-label="Members">
        {error && (
          <div className="inline-error" role="alert">
            {error}
          </div>
        )}
        <MetadataMemberGrid
          app={app}
          catalog={catalog}
          dimensionId={dimensionId}
          members={members}
          relationships={relationships}
          metadataRevision={metadataRevision}
          hierarchyId={selectedHierarchy?.hierarchyId || hierarchySelection}
          relationshipsReady={
            readReady && loadedContext === relationshipContext
          }
          placementContext={{
            label:
              selectedHierarchy?.name ||
              hierarchySelection ||
              "Default hierarchy",
            state: error
              ? "unavailable"
              : readingRelationships || loadedContext !== relationshipContext
                ? "loading"
                : selectedHierarchy?.status === "Inactive"
                  ? "inactive"
                  : "ready",
            includedMemberIds:
              selectedHierarchy?.membershipMode === "explicit"
                ? explicitMemberIds
                : undefined,
          }}
          selectedMemberId={effectiveSelectedMemberId}
          selectedRelationshipId={selectedRelationshipId}
          onSelectedMember={selectMember}
          onChanged={onChanged}
          onEditSecurityString={onEditMemberSecurityString}
          securityBusy={securityBusy}
          creationDisabled={creationDisabled}
          memberCreationNotice={memberCreationNotice}
          mode="members"
        />
      </section>
    );
  }

  return (
    <section
      className="metadata-create metadata-relationships-workspace embedded"
      aria-labelledby="metadata-relationships-heading"
      data-placement-properties={placementPropertiesOpen ? "open" : undefined}
      data-placement-change={placementChangeOpen ? "open" : undefined}
    >
      <div className="section-heading-row">
        <div>
          <h3 id="metadata-relationships-heading" className="sr-only">
            {mode === "relationships"
              ? "Hierarchy placements"
              : mode === "tree"
                ? "Hierarchy tree"
                : "Relationships"}
          </h3>
        </div>
        {readingRelationships && !canReadHierarchies && (
          <span className="automatic-read-status" role="status">
            Refreshing relationships…
          </span>
        )}
      </div>
      {error && (
        <div className="inline-error" role="alert">
          {error}
        </div>
      )}
      {result && (
        <p role="status" tabIndex={-1} ref={resultStatus}>
          {result}
        </p>
      )}
      <MetadataReceiptRecovery
        object="placement"
        recovery={placementRecovery}
        onClose={() => {
          if (placementRecovery.closeRecovery()) {
            setPatchPreview(null);
            void readRelationships();
          }
        }}
      />
      <MetadataReceiptRecovery
        object="relationship"
        recovery={propertyRecovery}
        onClose={() => {
          if (propertyRecovery.closeRecovery()) {
            void refreshRelationshipWorkspace().catch(() =>
              setError(
                "Refresh the model before reviewing another relationship change.",
              ),
            );
          }
        }}
      />
      <MetadataReceiptRecovery
        object="hierarchy build"
        recovery={buildRecovery}
        onClose={() => {
          if (buildRecovery.closeRecovery())
            refreshCurrentHierarchy(
              "Refresh the model before reviewing another hierarchy build.",
            );
        }}
      />
      {relationshipSnapshotCurrent && (
        <p role="status" className={snapshotCurrent ? "sr-only" : undefined}>
          {relationships.length} current relationships
          {!snapshotCurrent && " · refresh the dimension/member snapshot"}
        </p>
      )}
      {metadataRevision !== null && draftRevision !== metadataRevision && (
        <div className="inline-error" role="status">
          <p>
            Metadata changed since this draft began. Your entries are retained;
            update this draft to the current model before saving.
          </p>
          <button
            type="button"
            onClick={() => {
              setDraftRevision(metadataRevision);
            }}
          >
            Update draft to current model
          </button>
        </div>
      )}
      {canReadHierarchies && (
        <div className="metadata-hierarchy-bar">
          <label>
            Hierarchy
            <select
              aria-label="Hierarchy"
              value={hierarchySelection}
              disabled={busy || !hierarchies.length}
              onChange={(event) => {
                const value = event.target.value;
                const change = () => {
                  if (onHierarchyIdChange) onHierarchyIdChange(value);
                  else setHierarchySelection(value);
                };
                if (onRequestTransition) onRequestTransition(change);
                else change();
              }}
            >
              <option value="">
                Default hierarchy
                {hierarchies.find((row) => row.isDefault)
                  ? ` · ${hierarchies.find((row) => row.isDefault)?.name}`
                  : ""}
              </option>
              {hierarchySelection && !selectedHierarchy && (
                <option value={hierarchySelection}>
                  Unavailable hierarchy · {hierarchySelection}
                </option>
              )}
              {hierarchies.map((row) => (
                <option key={row.hierarchyId} value={row.hierarchyId}>
                  {row.name}
                  {row.status === "Inactive" ? " (inactive)" : ""}
                </option>
              ))}
            </select>
          </label>
          {selectedHierarchy && (
            <p role="status">
              {membershipState !== "ready" ? (
                membershipState === "loading" ? (
                  "Loading hierarchy members…"
                ) : (
                  "Hierarchy members unavailable"
                )
              ) : (
                <>
                  {selectedHierarchy.membershipMode === "explicit"
                    ? `${visibleHierarchyMembers.filter((row) => row.status === "Active").length} declared members`
                    : "All active members"}
                  {" · "}
                  {selectedHierarchy.current &&
                  selectedHierarchy.builtMetadataRevision === metadataRevision
                    ? "Build current"
                    : "Build not current"}
                </>
              )}
            </p>
          )}
          {canBuild &&
            hierarchyActive &&
            (selectedHierarchy || relationshipRevision !== null) && (
              <div className="reviewed-inline-action">
                <button
                  disabled={busy || changeBlocked || !snapshotCurrent}
                  onClick={() => void buildHierarchy()}
                >
                  Build hierarchy
                </button>
              </div>
            )}
          {canPatchRelationships && hierarchyActive && !relationshipId && (
            <button
              type="button"
              disabled={
                busy ||
                changeBlocked ||
                !snapshotCurrent ||
                activeMembers.length < 2
              }
              ref={placementStartLaunch}
              onClick={(event) => startPlacement(event.currentTarget)}
            >
              Add placement…
            </button>
          )}
          {!selectedRelationship && relationships.length > 0 && (
            <button
              type="button"
              ref={placementPropertiesLaunch}
              onClick={openPlacementProperties}
            >
              Placement properties
            </button>
          )}
          {relationshipId && !placementChangeOpen && (
            <button
              type="button"
              ref={placementContinueLaunch}
              onClick={(event) => openPlacementChange(event.currentTarget)}
            >
              Continue placement change
            </button>
          )}
          {hierarchyCatalogue?.context === hierarchyContext && (
            <MetadataHierarchyEditor
              key={`${hierarchyContext}:${selectedHierarchy?.hierarchyId || "none"}`}
              app={app}
              catalog={catalog}
              dimensionId={dimensionId}
              metadataRevision={metadataRevision}
              hierarchy={selectedHierarchy}
              hierarchies={hierarchies}
              members={members}
              memberships={visibleHierarchyMembers}
              membershipState={membershipState}
              current={snapshotCurrent && !changeBlocked}
              onChanged={refreshRelationshipWorkspace}
            />
          )}
        </div>
      )}
      {!canReadHierarchies &&
        !selectedRelationship &&
        relationships.length > 0 && (
          <button
            type="button"
            ref={placementPropertiesLaunch}
            onClick={openPlacementProperties}
          >
            Placement properties
          </button>
        )}
      <section
        className="metadata-placement-properties"
        hidden={!placementPropertiesOpen}
        aria-label="Placement properties and access"
      >
        <header
          className="metadata-placement-properties-heading"
          ref={placementPropertiesHeading}
        >
          <button type="button" onClick={closePlacementView}>
            Back to {editorMode === "board" ? "hierarchy" : "relationships"}
          </button>
          <div>
            <h3 tabIndex={-1} ref={placementPropertiesTitle}>
              {selectedRelationship
                ? placementLabel(selectedRelationship)
                : "Choose a placement"}
            </h3>
            {selectedRelationship && (
              <p>
                {selectedRelationship.relationship_id} ·{" "}
                {selectedHierarchy?.name || "Default hierarchy"}
              </p>
            )}
          </div>
        </header>
        {selectedRelationship && (
          <dl className="metadata-placement-readonly">
            {selectedRelationship.semantic_description &&
              selectedRelationship.semantic_description !==
                baseProperties.detailedDescription && (
                <>
                  <dt>Legacy semantic description</dt>
                  <dd>{selectedRelationship.semantic_description}</dd>
                </>
              )}
            {!canSetStatus && (
              <>
                <dt>Status</dt>
                <dd>{selectedRelationship.status}</dd>
              </>
            )}
            {!canRename && (
              <>
                <dt>Name</dt>
                <dd>{baseProperties.name}</dd>
              </>
            )}
            {!canSetOperator && (
              <>
                <dt>Aggregation operator</dt>
                <dd>
                  {baseProperties.aggregationOperatorOverride ||
                    "Inherit member operator"}
                </dd>
              </>
            )}
            {!canDescribe && (
              <>
                <dt>Short description</dt>
                <dd>{baseProperties.shortDescription || "—"}</dd>
                <dt>Detailed description</dt>
                <dd>{baseProperties.detailedDescription || "—"}</dd>
              </>
            )}
          </dl>
        )}
        {canSetStatus && relationships.length > 0 && (
          <fieldset
            className="metadata-placement-status"
            disabled={changeBlocked}
          >
            <legend>Relationship status</legend>
            <div className="metadata-create-fields">
              <label>
                Relationship
                <select
                  value={selectedRelationship?.relationship_id || ""}
                  onChange={(event) => {
                    const selected = relationships.find(
                      (item) => item.relationship_id === event.target.value,
                    );
                    if (selected)
                      selectMember(selected.child_member_id, selected);
                  }}
                >
                  {!selectedRelationship && (
                    <option value="">
                      {routedRelationshipId !== undefined
                        ? "Unavailable placement"
                        : "Choose a placement"}
                    </option>
                  )}
                  {relationships.map((relationship) => (
                    <option
                      key={relationship.relationship_id}
                      value={relationship.relationship_id}
                    >
                      {placementLabel(relationship)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                New status
                <select
                  value={selectedStatus}
                  onChange={(event) => {
                    editProperty(
                      "status",
                      event.target.value as "Active" | "Inactive",
                    );
                  }}
                >
                  <option>Active</option>
                  <option>Inactive</option>
                </select>
              </label>
            </div>
            <div className="reviewed-inline-action">
              <button
                disabled={busy || changeBlocked || !statusValid}
                onClick={() =>
                  void executePropertyChange("metadata.relationship.status.set")
                }
              >
                Set relationship status
              </button>
            </div>
          </fieldset>
        )}
        {selectedRelationship &&
          (canRename || canDescribe || canSetOperator) && (
            <fieldset
              className="metadata-placement-editor"
              disabled={changeBlocked}
            >
              <legend>Selected placement editor</legend>
              {canRename && (
                <div className="maintenance-action">
                  <label>
                    Relationship display name
                    <MetadataTextInput
                      aria-label="Relationship display name"
                      value={relationshipName}
                      limit={200}
                      onValueChange={(value) => {
                        editProperty("name", value);

                        setResult("");
                      }}
                    />
                  </label>
                  <div className="reviewed-inline-action">
                    <button
                      disabled={busy || changeBlocked || !renameValid}
                      onClick={() =>
                        void executePropertyChange(
                          "metadata.relationship.rename",
                        )
                      }
                    >
                      Rename relationship
                    </button>
                  </div>
                </div>
              )}
              {canSetOperator && (
                <div className="maintenance-action">
                  <label>
                    Placement aggregation operator
                    <select
                      value={relationshipOperator}
                      onChange={(event) => {
                        editProperty(
                          "aggregationOperatorOverride",
                          event.target.value,
                        );
                      }}
                    >
                      <option value="">Inherit member operator</option>
                      {[
                        "Add",
                        "Subtract",
                        "Ignore",
                        "NeverAggregate",
                        "Formula",
                      ].map((value) => (
                        <option key={value} value={value}>
                          {value}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    disabled={
                      busy ||
                      changeBlocked ||
                      !snapshotCurrent ||
                      relationshipOperator ===
                        (selectedRelationship.aggregation_operator_override ||
                          "")
                    }
                    onClick={() =>
                      void executePropertyChange(
                        "metadata.relationship.aggregation-operator.set",
                      )
                    }
                  >
                    Save placement operator
                  </button>
                </div>
              )}

              {canDescribe && (
                <div className="maintenance-action">
                  <div className="metadata-placement-description">
                    <label htmlFor={`${placementFieldId}-short`}>
                      Relationship short description
                    </label>
                    <MetadataTextArea
                      aria-label="Relationship short description"
                      id={`${placementFieldId}-short`}
                      value={relationshipShort}
                      limit={500}
                      onValueChange={(value) => {
                        editProperty("shortDescription", value);

                        setResult("");
                      }}
                    />
                  </div>
                  <div className="metadata-placement-description">
                    <label htmlFor={`${placementFieldId}-detailed`}>
                      Relationship detailed description
                    </label>
                    <MetadataTextArea
                      aria-label="Relationship detailed description"
                      id={`${placementFieldId}-detailed`}
                      value={relationshipSemantic}
                      limit={10000}
                      onValueChange={(value) => {
                        editProperty("detailedDescription", value);

                        setResult("");
                      }}
                    />
                  </div>
                  <div className="reviewed-inline-action">
                    <button
                      disabled={busy || changeBlocked || !describeValid}
                      onClick={() =>
                        void executePropertyChange(
                          "metadata.relationship.describe",
                        )
                      }
                    >
                      Save relationship descriptions
                    </button>
                  </div>
                </div>
              )}
            </fieldset>
          )}
        <MetadataSecurityStringEditor
          key={`Relationship:${selectedRelationshipId}`}
          app={app}
          catalog={catalog}
          targetKind="Relationship"
          contextual={Boolean(selectedRelationship)}
          targetId={selectedRelationshipId}
          onChanged={refreshRelationshipWorkspace}
          showEditor={placementPropertiesOpen}
        />
      </section>
      {showViewToggle && mode === "relationships" && (
        <div
          className="metadata-editor-tabs"
          role="group"
          aria-label="Relationship editor mode"
        >
          <button
            className={editorMode === "grid" ? "active" : ""}
            aria-pressed={editorMode === "grid"}
            onClick={() => setEditorMode("grid")}
          >
            List View
          </button>
          <button
            className={editorMode === "board" ? "active" : ""}
            aria-pressed={editorMode === "board"}
            onClick={() => setEditorMode("board")}
          >
            Tree View
          </button>
        </div>
      )}
      {editorMode === "grid" &&
        members.length > 0 &&
        loadedContext === relationshipContext && (
          <MetadataMemberGrid
            app={app}
            catalog={catalog}
            dimensionId={dimensionId}
            // Reference attributes may target any authorized member in the
            // dimension. Hierarchy membership limits placements, not references.
            members={members}
            relationships={relationships}
            metadataRevision={metadataRevision}
            hierarchyId={selectedHierarchy?.hierarchyId || hierarchySelection}
            relationshipsReady={loadedContext === relationshipContext}
            selectedMemberId={effectiveSelectedMemberId}
            selectedRelationshipId={selectedRelationshipId}
            onSelectedMember={selectMember}
            onChanged={onChanged}
            onEditSecurityString={onEditMemberSecurityString}
            securityBusy={securityBusy}
            creationDisabled={creationDisabled}
            memberCreationNotice={memberCreationNotice}
            mode={mode === "tree" ? "relationships" : mode}
          />
        )}
      <div
        className={
          editorMode === "board"
            ? `metadata-hierarchy-workbench${selectedMember ? " has-selection" : ""}`
            : undefined
        }
      >
        {(editorMode === "board" || showViewToggle) && (
          <div
            hidden={editorMode !== "board"}
            className="hierarchy-board"
            role="group"
            aria-label="Metadata Tree View"
            aria-busy={membershipState === "loading"}
          >
            {mode !== "tree" && (
              <details className="metadata-tree-help">
                <summary>Arranging the hierarchy</summary>
                <p>
                  Members without a parent are hierarchy roots. Drag a root onto
                  another member to give it a parent. Drag an existing placement
                  onto another parent to prepare a move. You can also select a
                  placement and use Move or Copy. Review the preview before
                  applying your changes. Arrow keys browse the tree; Enter or
                  Space selects a member. Type a name to move within expanded
                  branches.
                </p>
              </details>
            )}
            {membershipState === "loading" && (
              <div className="metadata-tree-loading" aria-hidden="true">
                <span />
                <span />
                <span />
              </div>
            )}
            {membershipState === "unavailable" && (
              <div className="metadata-tree-read-error">
                <button
                  type="button"
                  disabled={busy || changeBlocked}
                  onClick={() =>
                    refreshCurrentHierarchy(
                      "Unable to refresh the hierarchy. Try the read again.",
                    )
                  }
                >
                  Retry hierarchy read
                </button>
              </div>
            )}
            {relationshipSnapshotCurrent && (
              <div className="metadata-tree-workspace">
                <div>
                  <MetadataHierarchyTree
                    viewOwner={metadataViewOwner(
                      app,
                      catalog,
                      dimensionId,
                      selectedHierarchy?.hierarchyId || hierarchySelection,
                    )}
                    key={metadataViewOwner(
                      app,
                      catalog,
                      dimensionId,
                      selectedHierarchy?.hierarchyId || hierarchySelection,
                    )}
                    members={activeMembers}
                    relationships={activeRelationships}
                    selectedMemberId={effectiveSelectedMemberId}
                    selectedRelationshipId={selectedRelationshipId}
                    onSelect={(memberId, relationship, accepted) =>
                      selectMember(memberId, relationship, true, accepted)
                    }
                    onDragStart={(memberId, relationship) =>
                      setDraggedPlacement({
                        memberId,
                        ...(relationship
                          ? { relationshipId: relationship.relationship_id }
                          : {}),
                      })
                    }
                    onDragEnd={() => setDraggedPlacement(null)}
                    onDrop={(memberId, origin) => {
                      if (!draggedPlacement) return;
                      const source = draggedPlacement.relationshipId
                        ? relationships.find(
                            (row) =>
                              row.relationship_id ===
                              draggedPlacement.relationshipId,
                          )
                        : undefined;
                      prepareRelationship(
                        memberId,
                        draggedPlacement.memberId,
                        source ? "move" : "create",
                        source?.relationship_id,
                        origin,
                      );
                      setDraggedPlacement(null);
                    }}
                  />
                </div>
              </div>
            )}
          </div>
        )}
        {routedRelationshipId !== undefined &&
          !selectedRelationship &&
          loadedContext === relationshipContext &&
          relationshipRevision !== null &&
          !busy && (
            <p role="status">
              The selected placement is unavailable for this member and
              hierarchy. Choose a current placement.
            </p>
          )}
        {selectedMember && (
          <aside
            className="metadata-property-pane"
            aria-label="Selected metadata properties"
            tabIndex={0}
          >
            <div>
              <small>
                {selectedRelationship
                  ? "PLACEMENT PROPERTIES"
                  : "HIERARCHY MEMBER"}
              </small>
              {selectedRelationship && (
                <button
                  className="metadata-placement-open"
                  ref={placementPropertiesLaunch}
                  type="button"
                  onClick={openPlacementProperties}
                >
                  Placement properties
                </button>
              )}
              {selectedRelationship ? (
                <>
                  <h4>{placementLabel(selectedRelationship)}</h4>
                  {canPatchRelationships &&
                    selectedRelationship.status === "Active" && (
                      <div className="reviewed-inline-action">
                        <button
                          type="button"
                          disabled={busy || changeBlocked}
                          onClick={(event) =>
                            choosePlacementDestination(
                              "move",
                              event.currentTarget,
                            )
                          }
                        >
                          Move placement…
                        </button>
                        <button
                          type="button"
                          disabled={busy || changeBlocked}
                          onClick={(event) =>
                            choosePlacementDestination(
                              "copy",
                              event.currentTarget,
                            )
                          }
                        >
                          Copy placement…
                        </button>
                      </div>
                    )}
                  <dl>
                    <dt>Name</dt>
                    <dd>
                      {selectedRelationship.name ||
                        placementLabel(selectedRelationship)}
                    </dd>
                    <dt>Parent</dt>
                    <dd>
                      {members.find(
                        (member) =>
                          member.member_id ===
                          selectedRelationship.parent_member_id,
                      )?.name || selectedRelationship.parent_member_id}
                    </dd>
                    <dt>Child</dt>
                    <dd>
                      {members.find(
                        (member) =>
                          member.member_id ===
                          selectedRelationship.child_member_id,
                      )?.name || selectedRelationship.child_member_id}
                    </dd>
                    <dt>Status</dt>
                    <dd>{selectedRelationship.status}</dd>
                    <dt>Hierarchy</dt>
                    <dd>{selectedHierarchy?.name || "Default"}</dd>
                    <dt>Aggregation operator</dt>
                    <dd>
                      {selectedRelationship.aggregation_operator_override ||
                        "Inherit member operator"}
                    </dd>
                    <dt>Short description</dt>
                    <dd>{selectedRelationship.short_description || "—"}</dd>
                    <dt>Semantic description</dt>
                    <dd>{baseProperties.detailedDescription || "—"}</dd>
                    {selectedRelationship.semantic_description &&
                      selectedRelationship.semantic_description !==
                        baseProperties.detailedDescription && (
                        <>
                          <dt>Legacy semantic description</dt>
                          <dd>{selectedRelationship.semantic_description}</dd>
                        </>
                      )}
                  </dl>
                </>
              ) : (
                <>
                  <h4>{selectedMember.name}</h4>
                  {selectedMember.name !== selectedMember.member_id && (
                    <small>{selectedMember.member_id}</small>
                  )}
                  <p>
                    {!relationshipSnapshotCurrent
                      ? readingRelationships
                        ? "Loading hierarchy placement…"
                        : "Hierarchy placement unavailable."
                      : routedRelationshipId !== undefined
                        ? "The selected placement is unavailable."
                        : !activeMembers.some(
                              (member) =>
                                member.member_id === selectedMember.member_id,
                            )
                          ? "Not included in this hierarchy."
                          : activeRelationships.some(
                                (relationship) =>
                                  relationship.child_member_id ===
                                  selectedMember.member_id,
                              )
                            ? "Select a parent placement to view its properties."
                            : "Hierarchy root · No parent placement."}
                  </p>
                </>
              )}
            </div>
          </aside>
        )}
      </div>
      {canPatchRelationships && hierarchyActive && placementChangeOpen && (
        <fieldset
          className="metadata-placement-changeset"
          disabled={changeBlocked}
        >
          <legend className="sr-only">Placement change</legend>
          <header
            className="metadata-placement-change-heading"
            ref={placementChangeHeading}
          >
            {placementChangeOpen && (
              <button type="button" onClick={closePlacementView}>
                {editorMode === "board"
                  ? "Back to hierarchy"
                  : "Back to relationships"}
              </button>
            )}
            <div>
              <h3 ref={placementChangeTitle} tabIndex={-1}>
                {placementAction === "move"
                  ? "Move placement"
                  : placementAction === "copy"
                    ? "Copy placement"
                    : "Create placement"}
              </h3>
              <p>
                {selectedHierarchy?.name || "Default hierarchy"} · {dimensionId}
              </p>
            </div>
          </header>
          <div className="metadata-placement-change-fields">
            <div>
              <span className="field-label">Member</span>
              {placementAction !== "create" ? (
                <PlacementMemberIdentity
                  memberId={childMemberId}
                  name={
                    members.find((member) => member.member_id === childMemberId)
                      ?.name
                  }
                />
              ) : (
                <button
                  type="button"
                  className="metadata-member-picker"
                  ref={placementChildPicker}
                  disabled={
                    !app ||
                    !catalog ||
                    metadataRevision === null ||
                    placementAction !== "create"
                  }
                  onClick={(event) => {
                    if (!placementChangeOpen)
                      placementOrigin.current = event.currentTarget;
                    setRelationshipMemberChooser("child");
                  }}
                >
                  <span className="sr-only">Child member:</span>{" "}
                  {childMemberId ? (
                    <PlacementMemberIdentity
                      memberId={childMemberId}
                      name={
                        members.find(
                          (member) => member.member_id === childMemberId,
                        )?.name
                      }
                    />
                  ) : (
                    "Choose child"
                  )}
                  <span aria-hidden="true">▾</span>
                </button>
              )}
            </div>
            {sourceRelationship && (
              <div className="metadata-placement-source">
                <span className="field-label">
                  {placementAction === "copy"
                    ? "Original placement stays under"
                    : "Move from"}
                </span>
                <PlacementMemberIdentity
                  memberId={sourceRelationship.parent_member_id}
                  name={
                    members.find(
                      (member) =>
                        member.member_id ===
                        sourceRelationship.parent_member_id,
                    )?.name
                  }
                />
              </div>
            )}
            <div>
              <span className="field-label">
                {placementAction === "create" ? "Parent" : "New parent"}
              </span>
              <button
                type="button"
                className="metadata-member-picker"
                ref={placementParentPicker}
                disabled={!app || !catalog || metadataRevision === null}
                onClick={(event) => {
                  if (!placementChangeOpen)
                    placementOrigin.current = event.currentTarget;
                  setRelationshipMemberChooser("parent");
                }}
              >
                <span className="sr-only">Parent member:</span>{" "}
                {parentMemberId ? (
                  <PlacementMemberIdentity
                    memberId={parentMemberId}
                    name={
                      members.find(
                        (member) => member.member_id === parentMemberId,
                      )?.name
                    }
                  />
                ) : (
                  "Choose parent"
                )}
                <span aria-hidden="true">▾</span>
              </button>
            </div>
          </div>
          {snapshotCurrent &&
            [parentMemberId, childMemberId].some(
              (id) =>
                id && !activeMembers.some((member) => member.member_id === id),
            ) && (
              <p role="status">
                A selected member is no longer available in this hierarchy.
                Choose a current member before previewing.
              </p>
            )}
          {relationshipId &&
            parentMemberId &&
            childMemberId &&
            parentMemberId === childMemberId && (
              <p role="status">
                Choose a different parent. A member cannot be placed under
                itself.
              </p>
            )}
          {relationshipId &&
            parentMemberId !== childMemberId &&
            activeRelationships.some(
              (row) =>
                row.parent_member_id === parentMemberId &&
                row.child_member_id === childMemberId,
            ) && (
              <p role="status">
                This member is already placed under the selected parent. Choose
                another parent.
              </p>
            )}
          {previewBusy && <p role="status">Preparing placement preview…</p>}
          {patchPreview &&
            hierarchyPatchValid &&
            !placementRecovery.pending && (
              <MetadataPlacementPreview
                members={members}
                relationships={relationships}
                changes={patchPreview.arguments.changes}
                preview={patchPreview.result}
              />
            )}
          <div className="metadata-placement-change-actions">
            {patchPreview &&
              hierarchyPatchValid &&
              !placementRecovery.pending && (
                <button
                  type="button"
                  className="primary"
                  disabled={
                    busy ||
                    !snapshotCurrent ||
                    !catalog?.applicationAccess.subjectId
                  }
                  ref={placementApplyButton}
                  onClick={() => void applyPlacementChangeset()}
                >
                  {placementAction === "move"
                    ? "Move placement"
                    : placementAction === "copy"
                      ? "Copy placement"
                      : "Create placement"}
                </button>
              )}
            {previewFailureContext === placementPreviewContext && (
              <button
                type="button"
                disabled={busy || !hierarchyPatchValid}
                onClick={(event) =>
                  void previewPlacementChangeset(event.currentTarget)
                }
              >
                Retry preview
              </button>
            )}
            <button
              type="button"
              onClick={discardPlacement}
              disabled={changeBlocked}
            >
              Discard placement change
            </button>
          </div>
        </fieldset>
      )}
      {relationshipMemberChooser &&
        app &&
        catalog &&
        metadataRevision !== null && (
          <MemberSelectionDialog
            app={app}
            catalog={catalog}
            request={{
              title:
                relationshipMemberChooser === "parent"
                  ? pendingPlacementChoice.current?.relationship
                      .child_member_id || childMemberId
                    ? `Choose a parent for ${members.find((member) => member.member_id === (pendingPlacementChoice.current?.relationship.child_member_id || childMemberId))?.name || childMemberId}`
                    : "Choose a parent"
                  : "Choose a member to place",
              dimensionId,
              dimensionName: dimensionId,
              metadataRevision,
              hierarchyId: selectedHierarchy?.hierarchyId,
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
              initial: (
                relationshipMemberChooser === "parent"
                  ? parentMemberId
                  : childMemberId
              )
                ? {
                    kind: "member",
                    memberId:
                      relationshipMemberChooser === "parent"
                        ? parentMemberId
                        : childMemberId,
                  }
                : null,
            }}
            members={activeMembers}
            onCancel={() => {
              pendingPlacementChoice.current = null;
              setRelationshipMemberChooser(null);
            }}
            onApply={(result) => {
              if (result.include.kind !== "member") return;
              if (relationshipMemberChooser)
                completedPlacementPicker.current = relationshipMemberChooser;
              const pending = pendingPlacementChoice.current;
              if (pending) {
                setPlacementAction(pending.action);
                setSourceRelationshipId(pending.relationship.relationship_id);
                setChildMemberId(pending.relationship.child_member_id);
                setRelationshipId(newHiddenRelationshipId());
              } else if (!relationshipId)
                setRelationshipId(newHiddenRelationshipId());
              if (relationshipMemberChooser === "parent")
                setParentMemberId(result.include.memberId);
              else setChildMemberId(result.include.memberId);
              invalidateCreate();
              openPlacementChange(pending?.origin, "preview");
              pendingPlacementChoice.current = null;
              setRelationshipMemberChooser(null);
            }}
          />
        )}
      {!canReadHierarchies && (
        <>
          {canBuild && hierarchyActive && relationshipRevision !== null && (
            <div className="reviewed-inline-action">
              <button
                disabled={busy || changeBlocked || !snapshotCurrent}
                onClick={() => void buildHierarchy()}
              >
                Build hierarchy
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
