import { WorkspaceMenu } from "./WorkspaceMenu";
import { observeMetadataViewport } from "./metadata-viewport";
import { Breadcrumbs } from "./Breadcrumbs";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
} from "react";
import { ApiError, readProgram } from "./api";
import { AttributeCatalog } from "./AttributeCatalog";
import { FunctionReference } from "./FunctionReference";
import {
  LayoutReplacementRequestStatus,
  useLayoutReplacementRequest,
} from "./LayoutReplacementRequest";
import { ModelMeaning } from "./ModelMeaning";
import { MetadataDimensionCreate } from "./MetadataDimensionCreate";
import { MetadataDimensionRow } from "./MetadataDimensionRow";
import { MetadataClassificationEditor } from "./MetadataClassificationEditor";
import {
  MetadataMemberGrid,
  type MemberCreationNotice,
} from "./MetadataMemberGrid";
import { MetadataMaintenance } from "./MetadataMaintenance";
import { focusWhenInteractive } from "./MetadataReceiptRecovery";
import { MetadataTaskNavigation } from "./MetadataTaskNavigation";
import { MetadataRelationships } from "./MetadataRelationships";
import {
  canReadSecurityString,
  MetadataSecurityStringEditor,
} from "./MetadataSecurityStringEditor";
import { SecurityTagCatalog } from "./SecurityTagCatalog";
import {
  ModelAccessWorkspace,
  classificationRead,
} from "./ModelAccessWorkspace";
import {
  collectCapabilityDimensions,
  collectCapabilityMembers,
  COMPLETE_METADATA_PAGE_SIZE,
} from "./metadata-data";
import type { MetadataDimension, MetadataMember } from "./metadata-data";
import type {
  MetadataDestination,
  MetadataNavigationDimension,
  MetadataSection,
} from "./metadata-navigation";
import { metadataSectionLabels } from "./metadata-navigation";
import { metadataViewOwner } from "./metadata-view-memory";
import { useViewMemory } from "./view-memory";
import type { ApplicationCatalog, ApplicationSummary } from "./types";
import "./metadata-workspace.css";

const sections: Record<
  MetadataSection,
  { title: string; description: string; requiresDimension: boolean }
> = {
  access: {
    title: "Model access",
    description: "Set read and write tags for dimensions and members.",
    requiresDimension: false,
  },
  dimensions: {
    title: "Dimensions",
    description:
      "Start with the structure of your model. Open a dimension to work with its members, relationships and properties.",
    requiresDimension: false,
  },
  members: {
    title: "Members",
    description:
      "Work with the items in this dimension. Select a member to edit its properties; use the columns to inspect attributes and access.",
    requiresDimension: true,
  },
  relationships: {
    title: "Hierarchy table",
    description:
      "Organize parent–child placements. A member can have more than one parent, so each placement has its own identity.",
    requiresDimension: true,
  },
  tree: {
    title: "Hierarchy tree",
    description:
      "Work with the selected hierarchy as a tree while keeping member identity and each parent-child placement distinct.",
    requiresDimension: true,
  },
  attributes: {
    title: "Attribute definitions",
    description:
      "Define the additional fields your model needs. Choose whether a field describes dimensions, members or relationships.",
    requiresDimension: true,
  },
  "security-tags": {
    title: "Security tags",
    description:
      "Maintain the tags used by this dimension’s access rules. Creating a tag does not grant a user access. Member security strings can reference only active catalogue tags.",
    requiresDimension: true,
  },
  settings: {
    title: "Properties & access",
    description:
      "Maintain this dimension’s name, descriptions, lifecycle and metadata access. Its stable identity stays with the model.",
    requiresDimension: true,
  },
  reference: {
    title: "Function reference",
    description:
      "Inspect the metadata functions available in the current application context. The browser and MCP use these same contracts.",
    requiresDimension: false,
  },
};

const memberSections = new Set<MetadataSection>([
  "members",
  "relationships",
  "tree",
]);
const primaryDimensionViews: MetadataSection[] = [
  "members",
  "relationships",
  "tree",
  "attributes",
  "security-tags",
  "settings",
];
type Snapshot = {
  context: string;
  dimensions: MetadataDimension[];
  dimensionId: string;
  members: MetadataMember[];
  metadataRevision: number;
  membersLoaded: boolean;
};
type MemberDirectoryPage = Awaited<
  ReturnType<typeof collectCapabilityMembers>
>["finalPage"] & { view?: "basic" };

function catalogueIdentity(
  workspaceId: string | undefined,
  applicationId: string | undefined,
  catalog: ApplicationCatalog | null,
) {
  return JSON.stringify([
    workspaceId,
    applicationId,
    catalog?.accessContext,
    catalog?.metadataReadContext,
    catalog?.applicationAccess,
    catalog?.revisions.metadata,
    catalog?.revisions.policy,
    catalog?.revisions.security,
    catalog?.revisions.schemaEpoch,
    Object.keys(catalog?.functions || {}).sort(),
  ]);
}

export function MetadataWorkspace(
  props: Parameters<typeof BrowseMetadataWorkspace>[0],
) {
  if (
    props.section === "access" ||
    (props.catalog?.functions[classificationRead] &&
      !props.catalog.functions["metadata.dimension.list"] &&
      props.section !== "reference")
  ) {
    return <ModelAccessWorkspace {...props} />;
  }
  return <BrowseMetadataWorkspace {...props} />;
}

function BrowseMetadataWorkspace({
  app,
  catalog,
  section = "dimensions",
  dimensionId,
  memberId,
  hierarchyId,
  relationshipId,
  onNavigate,
  hrefForDestination,
  onDimensionsChange,
  showBreadcrumb = true,
  onRequestTransition,
  onRefreshCatalog,
}: {
  app?: ApplicationSummary;
  catalog: ApplicationCatalog | null;
  section?: MetadataSection;
  dimensionId?: string;
  memberId?: string;
  hierarchyId?: string;
  relationshipId?: string;
  onNavigate: (destination: MetadataDestination) => void;
  hrefForDestination: (destination: MetadataDestination) => string;
  showBreadcrumb?: boolean;
  onDimensionsChange: (
    dimensions: MetadataNavigationDimension[],
    metadataRevision: number | null,
  ) => void;
  onRequestTransition: (action: () => void) => void;
  onRefreshCatalog?: (
    signal?: AbortSignal,
    background?: boolean,
    onPublish?: (catalog: ApplicationCatalog) => void,
  ) => Promise<ApplicationCatalog>;
}) {
  const definition = sections[section];
  const [storedSnapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorRecord, setErrorRecord] = useState<{
    context: string;
    value: string;
  } | null>(null);
  const [directory, setDirectory] = useViewMemory(
    metadataViewOwner(app, catalog, ""),
    "dimension-directory",
    { filter: "", status: "All", windowIndex: 0 },
  );
  const { filter, status, windowIndex } = directory;
  const setFilter = (filter: string) =>
    setDirectory((current) => ({ ...current, filter, windowIndex: 0 }));
  const setStatus = (status: string) =>
    setDirectory((current) => ({ ...current, status, windowIndex: 0 }));
  const setWindowIndex = (windowIndex: number) =>
    setDirectory((current) => ({ ...current, windowIndex }));
  const [dimensionCreateOpen, setDimensionCreateOpen] = useState(false);
  const [dimensionRequestActive, setDimensionRequestActive] = useState(false);
  const dimensionCreateButton = useRef<HTMLButtonElement>(null);
  const modelRefreshButton = useRef<HTMLButtonElement>(null);
  const creationOwner = JSON.stringify([
    app?.workspaceId,
    app?.applicationId,
    catalog?.applicationAccess.issuer,
    catalog?.applicationAccess.subjectId,
  ]);
  const currentCreationOwner = useRef(creationOwner);
  currentCreationOwner.current = creationOwner;
  const [createdDimension, setCreatedDimension] = useState<{
    owner: string;
    value: { id: string; name: string };
  } | null>(null);
  const creationResult =
    createdDimension?.owner === creationOwner ? createdDimension.value : null;
  const creationNotice = useRef<HTMLDivElement>(null);
  const focusCreationNotice = useRef(false);
  const creationCompleted = useRef(false);
  useLayoutEffect(() => {
    if (
      creationResult &&
      focusCreationNotice.current &&
      creationNotice.current
    ) {
      focusCreationNotice.current = false;
      creationNotice.current.focus({ preventScroll: true });
      creationNotice.current.scrollIntoView?.({ block: "nearest" });
    }
  }, [creationResult]);

  function closeDimensionCreate() {
    const opener = dimensionCreateButton.current;
    setDimensionCreateOpen(false);
    if (creationCompleted.current) {
      creationCompleted.current = false;
      return;
    }
    requestAnimationFrame(() => {
      if (currentCreationOwner.current !== creationOwner) return;
      if (
        opener &&
        dimensionCreateButton.current === opener &&
        opener.isConnected &&
        !opener.disabled &&
        !opener.closest("[inert]")
      )
        opener.focus();
      else modelRefreshButton.current?.focus();
    });
  }

  const replacement = useLayoutReplacementRequest(app, catalog);
  const trackingReplacement = Boolean(
    replacement.busy || replacement.pending || replacement.recorded,
  );
  const pendingDimensionCreate = useRef<string | null>(null);
  const [attributeTrayOpen, setAttributeTrayOpen] = useState(false);
  const [memberAccessOpen, setMemberAccessOpen] = useState(false);
  const memberList = useRef<HTMLDivElement>(null);
  const memberInspectorTitle = useRef<HTMLHeadingElement>(null);
  const linkedMemberAccessTitle = useRef<HTMLHeadingElement>(null);
  const [linkedMemberAccessOwner, setLinkedMemberAccessOwner] = useState("");
  const [linkedDimensionAccessOwner, setLinkedDimensionAccessOwner] =
    useState("");
  const [linkedTagManagement, setLinkedTagManagement] = useState<{
    owner: string;
    value: boolean;
  } | null>(null);

  const memberInspectionOrigin = useRef<HTMLElement | null>(null);
  const memberListFocus = useRef<{
    owner: string;
    element: HTMLElement;
  } | null>(null);
  const memberInspectionIntent = useRef<{
    owner: string;
    memberId?: string;
    action: "open" | "return";
  } | null>(null);
  const memberInspectionOwner = JSON.stringify([
    app?.workspaceId,
    app?.applicationId,
    dimensionId,
    catalog?.applicationAccess.issuer,
    catalog?.applicationAccess.subjectId,
  ]);
  // A catalogue refresh replaces the read-only member snapshot. Keep the
  // caller's completed creation notice with its application/identity owner so
  // that replacing the grid does not erase the next step for an untagged member.
  const [createdMember, setCreatedMember] = useState<{
    owner: string;
    value: MemberCreationNotice["value"];
  } | null>(null);
  const currentMemberCreationOwner = useRef(memberInspectionOwner);
  currentMemberCreationOwner.current = memberInspectionOwner;
  const memberCreationNotice: MemberCreationNotice = {
    value:
      createdMember?.owner === memberInspectionOwner
        ? createdMember.value
        : null,
    onChange: (value) => {
      if (currentMemberCreationOwner.current === memberInspectionOwner)
        setCreatedMember({ owner: memberInspectionOwner, value });
    },
  };
  const pendingMemberAccess = useRef<{
    workspaceId: string;
    applicationId: string;
    dimensionId: string;
    memberId: string;
  } | null>(null);
  const loadVersion = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const changedRef = useRef(onDimensionsChange);
  changedRef.current = onDimensionsChange;
  const catalogRefreshRef = useRef(onRefreshCatalog);
  catalogRefreshRef.current = onRefreshCatalog;
  const canReadDimensions = Boolean(
    catalog?.functions["metadata.dimension.list"],
  );
  const canReadMembers = Boolean(catalog?.functions["metadata.member.list"]);
  const needsMembers = memberSections.has(section);
  const needsSnapshot = section !== "reference";
  const workspaceId = app?.workspaceId;
  const applicationId = app?.applicationId;
  const catalogueContext = catalogueIdentity(
    workspaceId,
    applicationId,
    catalog,
  );
  const snapshotContext = JSON.stringify([
    catalogueContext,
    dimensionId,
    needsMembers,
    needsSnapshot,
  ]);
  const requestContext = snapshotContext;
  const currentContext = useRef(requestContext);
  currentContext.current = requestContext;
  const refreshOwner = JSON.stringify([
    memberInspectionOwner,
    needsMembers,
    needsSnapshot,
  ]);
  const activeRefresh = useRef<{
    owner: string;
    run: () => Promise<void>;
  } | null>(null);
  const error =
    errorRecord?.context === requestContext ? errorRecord.value : "";
  const setError = (value: string) =>
    setErrorRecord({ context: requestContext, value });
  const snapshot =
    storedSnapshot?.context === snapshotContext ? storedSnapshot : null;
  useLayoutEffect(() => {
    // Navigation must receive these rows under the newly rendered catalogue,
    // not the previous callback's authority scope during staged publication.
    if (snapshot)
      changedRef.current(snapshot.dimensions, snapshot.metadataRevision);
  }, [snapshot]);

  const refresh = useCallback(async () => {
    // A completed mutation still needs a post-save read if only its catalogue
    // changed. Let the current context own that read; never start a stale one
    // or refresh a different application, identity or dimension.
    if (currentContext.current !== requestContext) {
      const active = activeRefresh.current;
      if (active?.owner === refreshOwner && active.run !== refresh)
        return active.run();
      return;
    }
    if (!needsSnapshot || !workspaceId || !applicationId || !canReadDimensions)
      return;
    const version = ++loadVersion.current;
    controller.current?.abort();
    const currentController = new AbortController();
    controller.current = currentController;
    setBusy(true);
    setError("");
    try {
      const scope = { workspaceId, applicationId };
      const result = await collectCapabilityDimensions((arguments_) =>
        readProgram(
          scope,
          "metadata.dimension.list",
          arguments_,
          currentController.signal,
        ),
      );
      const dimensions = result.rows;
      const selected = dimensionId
        ? dimensions.find((dimension) => dimension.dimension_id === dimensionId)
        : dimensions.find((dimension) => dimension.status === "Active") ||
          dimensions[0];
      const metadataRevision = result.finalPage.metadataRevision;
      if (
        version !== loadVersion.current ||
        currentController.signal.aborted ||
        currentContext.current !== requestContext
      )
        return;
      const readContext = result.finalPage.readContext;
      const needsCatalogueRefresh = Boolean(
        catalogRefreshRef.current &&
          metadataRevision !== catalog?.revisions.metadata,
      );
      if (needsCatalogueRefresh && !readContext && catalogRefreshRef.current) {
        // A picker needs the same verified catalogue revision as its model.
        // Let a fresh catalogue own the next read; never invent its revision
        // from a metadata response or publish a mixed-context snapshot.
        const currentCatalog = await catalogRefreshRef.current(
          currentController.signal,
          true,
        );
        if (
          currentCatalog.revisions.metadata < metadataRevision ||
          currentCatalog.revisions.metadata === catalog?.revisions.metadata
        )
          throw new Error(
            "The model changed while its application context was being read. Refresh the model to try again.",
          );
        return;
      }
      let members: MetadataMember[] = [];
      let matchingReadContext = readContext;
      const membersLoaded = Boolean(
        needsMembers && canReadMembers && selected?.status === "Active",
      );
      if (membersLoaded && selected) {
        const memberResult = await collectCapabilityMembers(
          selected.dimension_id,
          async (arguments_) => {
            const page = await readProgram<MemberDirectoryPage>(
              scope,
              "metadata.member.list",
              { ...arguments_, view: "basic" },
              currentController.signal,
            );
            if (
              page.view !== "basic" ||
              page.rows.some((row) => Object.hasOwn(row, "custom_values"))
            )
              throw new ApiError(
                502,
                "INVALID_METADATA_BASIC_VIEW",
                undefined,
                true,
                undefined,
                "The member index could not be loaded. Refresh the model to try again.",
              );
            return page;
          },
          metadataRevision,
          COMPLETE_METADATA_PAGE_SIZE,
        );
        members = memberResult.rows;
        if (memberResult.finalPage.readContext !== readContext)
          matchingReadContext = undefined;
      }
      if (
        version !== loadVersion.current ||
        currentController.signal.aborted ||
        currentContext.current !== requestContext
      )
        return;
      const nextSnapshot = {
        dimensions,
        dimensionId: selected?.dimension_id || dimensionId || "",
        members,
        metadataRevision,
        membersLoaded,
      };
      if (needsCatalogueRefresh && catalogRefreshRef.current) {
        const currentCatalog = await catalogRefreshRef.current(
          currentController.signal,
          true,
          (verified) => {
            if (
              version !== loadVersion.current ||
              currentController.signal.aborted ||
              currentContext.current !== requestContext ||
              !matchingReadContext ||
              verified.metadataReadContext !== matchingReadContext ||
              verified.revisions.metadata !== metadataRevision ||
              !verified.functions["metadata.dimension.list"] ||
              (membersLoaded && !verified.functions["metadata.member.list"])
            )
              return;
            // This callback runs synchronously with catalogue publication.
            // The next render therefore owns both current rows and context.
            setSnapshot({
              ...nextSnapshot,
              context: JSON.stringify([
                catalogueIdentity(workspaceId, applicationId, verified),
                dimensionId,
                needsMembers,
                needsSnapshot,
              ]),
            });
          },
        );
        if (
          currentCatalog.revisions.metadata < metadataRevision ||
          currentCatalog.revisions.metadata === catalog?.revisions.metadata
        )
          throw new Error(
            "The model changed while its application context was being read. Refresh the model to try again.",
          );
        return;
      }
      // Equal revisions alone cannot join reads made under different grants.
      if (readContext && matchingReadContext !== readContext)
        throw new ApiError(409, "METADATA_DIRECTORY_READ_AUTHORIZATION_STALE");
      if (
        readContext &&
        catalog?.metadataReadContext &&
        readContext !== catalog.metadataReadContext
      ) {
        const verified = await catalogRefreshRef.current?.(
          currentController.signal,
          true,
        );
        if (
          !verified ||
          catalogueIdentity(workspaceId, applicationId, verified) ===
            catalogueContext
        )
          throw new ApiError(
            409,
            "METADATA_DIRECTORY_READ_AUTHORIZATION_STALE",
            undefined,
            true,
            undefined,
            "The model changed while its application context was being read. Refresh the model to try again.",
          );
        return;
      }
      setSnapshot({ ...nextSnapshot, context: snapshotContext });
    } catch (reason) {
      if (
        version !== loadVersion.current ||
        currentController.signal.aborted ||
        currentContext.current !== requestContext
      )
        return;
      setError(
        reason instanceof Error
          ? reason.message
          : "Unable to read the metadata workspace.",
      );
      if (
        reason instanceof ApiError &&
        (reason.kind === "authorization" ||
          [
            "METADATA_DIRECTORY_READ_AUTHORIZATION_STALE",
            "METADATA_DIRECTORY_CURSOR_REQUIRED",
            "METADATA_DIRECTORY_CURSOR_STALE",
          ].includes(reason.code))
      ) {
        setSnapshot(null);
        changedRef.current([], null);
      }
    } finally {
      if (
        version === loadVersion.current &&
        currentContext.current === requestContext
      )
        setBusy(false);
    }
  }, [
    workspaceId,
    applicationId,
    dimensionId,
    needsMembers,
    needsSnapshot,
    canReadDimensions,
    canReadMembers,
    catalog?.revisions.metadata,
    snapshotContext,
    requestContext,
    refreshOwner,
  ]);
  activeRefresh.current = { owner: refreshOwner, run: refresh };

  useEffect(() => {
    const interruptedOrFailedRefresh = busy || Boolean(errorRecord?.value);
    setError("");
    setBusy(false);
    setDimensionCreateOpen(false);
    setMemberAccessOpen(false);
    // All model views share the complete basic roster. The member grid owns
    // its current value page separately; no dimension-wide values are retained.
    // Preserve freshness when a view switch interrupts or follows a failed read.
    if (!snapshot) setSnapshot(null);
    if (!snapshot || interruptedOrFailedRefresh) void refresh();
    return () => {
      ++loadVersion.current;
      controller.current?.abort();
    };
  }, [refresh]);
  useEffect(() => {
    setDimensionCreateOpen(
      section === "dimensions" &&
        pendingDimensionCreate.current === catalogueContext,
    );
    pendingDimensionCreate.current = null;
  }, [catalogueContext, section, dimensionId, memberId]);
  useEffect(() => {
    setAttributeTrayOpen(false);
    const pending = pendingMemberAccess.current;
    setMemberAccessOpen(
      Boolean(
        pending &&
          section === "members" &&
          pending.workspaceId === workspaceId &&
          pending.applicationId === applicationId &&
          pending.dimensionId === dimensionId &&
          pending.memberId === memberId,
      ),
    );
    pendingMemberAccess.current = null;
  }, [workspaceId, applicationId, section, dimensionId, memberId]);
  const dimension = snapshot?.dimensions.find(
    (item) => item.dimension_id === snapshot.dimensionId,
  );
  const unresolvedDimension = definition.requiresDimension && !dimension;
  const awaitingSnapshot = Boolean(
    app &&
      catalog &&
      canReadDimensions &&
      needsSnapshot &&
      !error &&
      (!snapshot || (busy && unresolvedDimension)),
  );
  const selectedMember = snapshot?.members.find(
    (item) => item.member_id === memberId,
  );
  const currentDimensionId = dimension?.dimension_id || dimensionId;
  const dimensionCaption = useRef<{
    owner: string;
    dimensionId: string;
    name: string;
  } | null>(null);
  // Keep only the current scope's caption while rows load, never editor data.
  const headingDimensionName =
    dimension?.name ||
    (awaitingSnapshot &&
    dimensionCaption.current?.owner === catalogueContext &&
    dimensionCaption.current.dimensionId === currentDimensionId
      ? dimensionCaption.current.name
      : currentDimensionId);
  useLayoutEffect(() => {
    if (dimension)
      dimensionCaption.current = {
        owner: catalogueContext,
        dimensionId: dimension.dimension_id,
        name: dimension.name,
      };
    else if (
      snapshot ||
      error ||
      dimensionCaption.current?.owner !== catalogueContext ||
      dimensionCaption.current?.dimensionId !== currentDimensionId
    )
      dimensionCaption.current = null;
  }, [
    catalogueContext,
    currentDimensionId,
    dimension?.dimension_id,
    dimension?.name,
    snapshot,
    error,
  ]);
  const filteredDimensions = useMemo(
    () =>
      (snapshot?.dimensions || []).filter(
        (item) =>
          (status === "All" || item.status === status) &&
          `${item.name} ${item.dimension_id} ${item.model_role} ${item.short_description || ""}`
            .toLocaleLowerCase()
            .includes(filter.trim().toLocaleLowerCase()),
      ),
    [snapshot?.dimensions, status, filter],
  );
  const start = Math.min(
    windowIndex * 50,
    Math.max(0, Math.ceil(filteredDimensions.length / 50) - 1) * 50,
  );
  const visibleDimensions = filteredDimensions.slice(start, start + 50);
  const functionNames = Object.keys(catalog?.functions || {})
    .filter((name) => name.startsWith("metadata."))
    .sort();
  const navigate = (
    targetSection: MetadataSection,
    targetDimension = currentDimensionId,
    targetMember?: string,
    targetRelationship?: string,
  ) =>
    onNavigate({
      section: targetSection,
      dimensionId: targetDimension,
      memberId: targetMember,
      relationshipId:
        (targetSection === "relationships" || targetSection === "tree") &&
        targetMember
          ? targetRelationship
          : undefined,
      hierarchyId:
        targetDimension === currentDimensionId ? hierarchyId : undefined,
    });
  const openMember = (id: string) => {
    const active = document.activeElement;
    const activeInList =
      active instanceof HTMLElement && memberList.current?.contains(active)
        ? active
        : null;
    const row = Array.from(
      memberList.current?.querySelectorAll<HTMLButtonElement>(
        ".metadata-row-select",
      ) || [],
    ).find((button) => button.dataset.memberId === id);
    memberInspectionOrigin.current = activeInList?.closest(
      ".metadata-member-created",
    )
      ? activeInList
      : row || activeInList;
    memberInspectionIntent.current = {
      owner: memberInspectionOwner,
      memberId: id,
      action: "open",
    };
    navigate("members", dimension?.dimension_id, id);
  };
  const closeMember = () => {
    setLinkedMemberAccessOwner("");
    memberInspectionIntent.current = {
      owner: memberInspectionOwner,
      memberId,
      action: "return",
    };
    navigate("members", dimension?.dimension_id);
  };
  const rememberMemberListFocus = (event: FocusEvent<HTMLDivElement>) => {
    if (event.target instanceof HTMLElement)
      memberListFocus.current = {
        owner: memberInspectionOwner,
        element: event.target,
      };
  };
  const releaseMemberListFocus = (event: FocusEvent<HTMLDivElement>) => {
    // CSS can hide the focused list before the resize observer runs. Retain
    // only that interrupted focus, never a deliberate move to another control.
    if (
      (event.relatedTarget instanceof Node &&
        !event.currentTarget.contains(event.relatedTarget)) ||
      getComputedStyle(event.currentTarget).display !== "none"
    )
      memberListFocus.current = null;
  };
  useLayoutEffect(() => {
    const list = memberList.current;
    const title = memberInspectorTitle.current;
    if (
      section !== "members" ||
      attributeTrayOpen ||
      !selectedMember ||
      !list ||
      !title
    )
      return;
    let disposed = false;
    let cancelDeferred: (() => void) | undefined;
    const changed = () => {
      if (disposed) return;
      if (
        !list.isConnected ||
        !title.isConnected ||
        getComputedStyle(list).display !== "none"
      ) {
        cancelDeferred?.();
        cancelDeferred = undefined;
        return;
      }
      // Repeated size notifications must not cancel a handoff waiting for a read.
      if (cancelDeferred) return;
      const previous = memberListFocus.current;
      const active = document.activeElement;
      const interrupted =
        previous?.owner === memberInspectionOwner &&
        previous.element.isConnected &&
        list.contains(previous.element);
      memberListFocus.current = null;
      if (list.contains(active) || (active === document.body && interrupted))
        cancelDeferred = focusWhenInteractive(title);
    };
    // Observe actual visibility, so CSS remains the sole breakpoint contract.
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(changed);
    observer?.observe(list);
    if (!observer) window.addEventListener("resize", changed);
    changed();
    return () => {
      disposed = true;
      observer?.disconnect();
      window.removeEventListener("resize", changed);
      cancelDeferred?.();
      memberListFocus.current = null;
    };
  }, [
    memberInspectionOwner,
    section,
    selectedMember?.member_id,
    attributeTrayOpen,
  ]);
  useEffect(() => {
    const intent = memberInspectionIntent.current;
    if (!intent) return;
    if (
      intent.owner !== memberInspectionOwner ||
      section !== "members" ||
      (!canReadMembers && !canReadSecurityString(catalog, "Member"))
    ) {
      memberInspectionIntent.current = null;
      return;
    }
    if (busy || error) return;
    if (
      intent.action === "open" &&
      memberId === intent.memberId &&
      (selectedMember?.member_id === intent.memberId
        ? memberInspectorTitle.current
        : linkedMemberAccessTitle.current)
    ) {
      const target =
        selectedMember?.member_id === intent.memberId
          ? memberInspectorTitle.current
          : linkedMemberAccessTitle.current;
      memberInspectionIntent.current = null;
      target?.focus({ preventScroll: true });
      target?.scrollIntoView?.({
        block: "nearest",
        inline: "nearest",
      });
    } else if (intent.action === "return" && !memberId) {
      memberInspectionIntent.current = null;
      const origin = memberInspectionOrigin.current;
      // Related model views replace the list DOM. Resolve the surviving row
      // from the current authorized list instead of losing its return target.
      const row = Array.from(
        memberList.current?.querySelectorAll<HTMLButtonElement>(
          ".metadata-row-select",
        ) || [],
      ).find((button) => button.dataset.memberId === intent.memberId);
      return focusWhenInteractive(
        origin?.isConnected && memberList.current?.contains(origin)
          ? origin
          : row ||
              memberList.current?.querySelector<HTMLInputElement>(
                'input[type="search"]',
              ) ||
              null,
      );
    }
  }, [
    memberId,
    selectedMember?.member_id,
    section,
    busy,
    error,
    memberInspectionOwner,
    canReadMembers,
    catalog?.functions["security.application.member-tags.read"],
    linkedMemberAccessOwner,
  ]);
  const beginDimensionCreate = () =>
    onRequestTransition(() => {
      setCreatedDimension(null);
      if (section === "dimensions") setDimensionCreateOpen(true);
      else {
        pendingDimensionCreate.current = catalogueContext;
        onNavigate({ section: "dimensions" });
      }
    });
  const contentReady = Boolean(snapshot && !error);
  const hideWorkarea = Boolean(error && (!snapshot || unresolvedDimension));
  const linkedSecurityKind =
    section === "members" && memberId ? "Member" : "Dimension";
  const linkedSecurityTarget =
    linkedSecurityKind === "Member" ? memberId : dimensionId;
  const linkedAccessOwner = JSON.stringify([
    memberInspectionOwner,
    memberId,
    section,
  ]);
  const openLinkedSecurity =
    dimensionId &&
    linkedSecurityTarget &&
    (section === "settings" || section === "members") &&
    canReadSecurityString(catalog, linkedSecurityKind) &&
    ((linkedSecurityKind === "Member" &&
      linkedMemberAccessOwner === linkedAccessOwner) ||
      (linkedSecurityKind === "Dimension" &&
        linkedDimensionAccessOwner === linkedAccessOwner) ||
      !canReadDimensions ||
      (contentReady &&
        !busy &&
        (unresolvedDimension ||
          (linkedSecurityKind === "Member" && !selectedMember))));
  // Access classification can make the member appear in ordinary model reads.
  // Keep this editor in place through its save/readback; opening properties is
  // an explicit navigation action, not a side effect of the refreshed list.
  useEffect(() => {
    if (openLinkedSecurity && linkedSecurityKind === "Member")
      setLinkedMemberAccessOwner(linkedAccessOwner);
  }, [openLinkedSecurity, linkedSecurityKind, linkedAccessOwner]);

  useEffect(() => {
    if (openLinkedSecurity && linkedSecurityKind === "Dimension")
      setLinkedDimensionAccessOwner(linkedAccessOwner);
  }, [openLinkedSecurity, linkedSecurityKind, linkedAccessOwner]);
  const createdSnapshotDimension =
    creationResult &&
    snapshot?.dimensions.find(
      (item) => item.dimension_id === creationResult.id,
    );

  // Navigation describes the selected scope, even while its data is loading.
  // Editors still require the complete, current snapshot below.
  const dimensionWorkspace = Boolean(
    currentDimensionId && catalog && definition.requiresDimension,
  );
  const modelRefreshAction = (
    <button
      ref={modelRefreshButton}
      disabled={!canReadDimensions}
      aria-disabled={busy || undefined}
      onClick={() => {
        if (!busy) onRequestTransition(() => void refresh());
      }}
    >
      {busy ? "Refreshing…" : "Refresh"}
    </button>
  );
  const modelActions = (
    <>
      {Boolean(catalog?.functions[classificationRead]) && (
        <button
          onClick={() =>
            onRequestTransition(() =>
              onNavigate({
                section: "access",
                ...(definition.requiresDimension && currentDimensionId
                  ? {
                      dimensionId: currentDimensionId,
                      ...(section === "members" && memberId
                        ? { memberId }
                        : {}),
                    }
                  : {}),
              }),
            )
          }
        >
          Model access
        </button>
      )}
      {!dimensionWorkspace && modelRefreshAction}
      {section !== "reference" && (
        <button className="secondary" onClick={() => navigate("reference")}>
          Function reference
        </button>
      )}
    </>
  );

  const headingActions = (
    <div className="metadata-heading-actions">
      {modelActions}
      {definition.requiresDimension && (
        <button onClick={() => navigate("dimensions", undefined)}>
          All dimensions
        </button>
      )}
    </div>
  );

  const dimensionPicker = (
    <label className="metadata-dimension-picker">
      <span>Dimension</span>
      <select
        aria-label="Metadata dimension"
        title={headingDimensionName || undefined}
        value={currentDimensionId || ""}
        disabled={busy || !snapshot}
        onChange={(event) => navigate(section, event.target.value)}
      >
        {!dimension && (
          <option value={dimensionId || ""}>
            {!app
              ? "Choose an application"
              : !catalog
                ? "Checking metadata availability…"
                : !canReadDimensions
                  ? "Dimension list unavailable"
                  : busy || awaitingSnapshot
                    ? currentDimensionId
                      ? `${headingDimensionName} · Loading…`
                      : "Loading dimensions…"
                    : error
                      ? "Unable to load dimensions"
                      : dimensionId
                        ? "Dimension unavailable"
                        : "Choose a dimension"}
          </option>
        )}
        {snapshot?.dimensions.map((item) => (
          <option key={item.dimension_id} value={item.dimension_id}>
            {item.name === item.dimension_id
              ? item.name
              : `${item.name} (${item.dimension_id})`}
            {item.status === "Inactive" ? " · Inactive" : ""}
          </option>
        ))}
      </select>
    </label>
  );

  const dimensionHeading = dimensionWorkspace && currentDimensionId && (
    <section
      className="metadata-object-heading"
      aria-label="Dimension workspace selector"
    >
      <h1 className="sr-only" tabIndex={-1}>
        {headingDimensionName}
      </h1>
      {dimensionPicker}
      <MetadataTaskNavigation
        dimensionName={headingDimensionName || currentDimensionId}
        scopeKey={memberInspectionOwner}
        section={section}
        onNavigate={(view) =>
          navigate(view, currentDimensionId, memberId, relationshipId)
        }
      />
      {section === "members" &&
        !openLinkedSecurity &&
        Boolean(catalog?.functions["metadata.attribute-definition.list"]) && (
          <button
            type="button"
            className="secondary metadata-secondary-tab-action"
            disabled={!contentReady || busy}
            onClick={() =>
              onRequestTransition(() => setAttributeTrayOpen(true))
            }
          >
            Manage attributes
          </button>
        )}

      <div className="metadata-workbench-utilities">
        {modelRefreshAction}
        <WorkspaceMenu
          area="metadata"
          label="Model actions"
          selectedLabel=""
          selectionKey={JSON.stringify([memberInspectionOwner, section])}
          navigationLabel="Model actions"
          navClassName="metadata-heading-actions"
          alwaysCollapsed
        >
          <button
            type="button"
            className="secondary"
            onClick={() => navigate("dimensions", undefined)}
          >
            All dimensions
          </button>
          {modelActions}
          {trackingReplacement ? (
            <button
              type="button"
              className="secondary"
              onClick={() => navigate("dimensions", undefined)}
            >
              View layout replacement
            </button>
          ) : (
            Boolean(catalog?.functions["metadata.dimension.create"]) && (
              <button
                type="button"
                className="secondary"
                disabled={!contentReady || busy}
                onClick={beginDimensionCreate}
              >
                + Add dimension
              </button>
            )
          )}
          <details className="workspace-help">
            <summary>About {definition.title.toLowerCase()}</summary>
            <p>{definition.description}</p>
            {section === "tree" && (
              <>
                <p>
                  Members without a parent are hierarchy roots. Drag a root onto
                  another member to give it a parent. Drag an existing placement
                  onto another parent to prepare a move. You can also select a
                  placement and use Move or Copy. Review the preview before
                  applying your changes. Arrow keys browse the tree; Enter or
                  Space selects a member. Type a name to move within expanded
                  branches.
                </p>
                <p>
                  Build current means the hierarchy has been built for the
                  current metadata revision.
                </p>
              </>
            )}
          </details>
        </WorkspaceMenu>
      </div>
    </section>
  );

  return (
    <div className="page metadata-page" aria-busy={busy || awaitingSnapshot}>
      {showBreadcrumb && (
        <Breadcrumbs
          label="Model breadcrumb"
          className="metadata-breadcrumb"
          items={[
            {
              label: "Model",
              href: hrefForDestination({ section: "dimensions" }),
              onNavigate: () => onNavigate({ section: "dimensions" }),
            },
            ...(definition.requiresDimension
              ? [
                  {
                    label:
                      headingDimensionName || dimensionId || "Choose dimension",
                    ...(currentDimensionId
                      ? {
                          href: hrefForDestination({
                            section: "members",
                            dimensionId: currentDimensionId,
                            hierarchyId,
                          }),
                          onNavigate: () =>
                            onNavigate({
                              section: "members",
                              dimensionId: currentDimensionId,
                              hierarchyId,
                            }),
                        }
                      : {}),
                  },
                ]
              : []),
            { label: definition.title },
          ]}
        />
      )}
      {!dimensionWorkspace && (
        <header className="metadata-page-heading">
          <div>
            <h1 tabIndex={-1}>
              {openLinkedSecurity
                ? `${linkedSecurityKind} access`
                : definition.title}
            </h1>
            {!openLinkedSecurity && (
              <details className="workspace-help">
                <summary>About {definition.title.toLowerCase()}</summary>
                <p>{definition.description}</p>
              </details>
            )}
          </div>
          {headingActions}
        </header>
      )}
      {!dimensionWorkspace && (
        <div
          className={`metadata-context-bar${definition.requiresDimension ? " metadata-dimension-context" : ""}`}
        >
          {definition.requiresDimension ? (
            dimensionPicker
          ) : (
            <div className="metadata-context-label">
              <span className="metadata-model-icon" aria-hidden="true">
                ◇
              </span>
              <div>
                <strong>{app?.name || "No application selected"}</strong>
                <span>
                  {section === "dimensions"
                    ? "Dimensions define the axes of your model"
                    : "Current metadata contract"}
                </span>
              </div>
            </div>
          )}
          {dimension && definition.requiresDimension && (
            <span className="metadata-context-role">
              {dimension.model_role}
              <span className={`status-chip ${dimension.status.toLowerCase()}`}>
                {dimension.status}
              </span>
            </span>
          )}
          <div className="metadata-refresh">
            <span>
              {busy
                ? "Reading current model…"
                : snapshot
                  ? "Current model loaded"
                  : "No snapshot loaded"}
            </span>
          </div>
        </div>
      )}
      {dimensionHeading}
      {section === "dimensions" && creationResult && (
        <div
          className="metadata-member-created metadata-dimension-created"
          role="status"
          aria-label="Dimension creation result"
          tabIndex={-1}
          ref={creationNotice}
        >
          <div>
            <span>Created </span>
            <strong>
              {createdSnapshotDimension?.name || creationResult.name}
            </strong>
            <code>{creationResult.id}</code>
            <small>
              {busy || awaitingSnapshot
                ? "Updating dimensions…"
                : error
                  ? "The dimension list could not be refreshed."
                  : !createdSnapshotDimension
                    ? "Not visible in the current dimension list."
                    : !filteredDimensions.some(
                          (item) => item.dimension_id === creationResult.id,
                        )
                      ? "Not in the filtered list."
                      : "Visible in the dimension list."}
            </small>
          </div>
          {createdSnapshotDimension && canReadMembers && (
            <button
              type="button"
              className="primary"
              disabled={busy || Boolean(error)}
              onClick={() =>
                onRequestTransition(() =>
                  navigate("members", creationResult.id),
                )
              }
            >
              Open dimension
            </button>
          )}
          {!createdSnapshotDimension &&
            canReadSecurityString(catalog, "Dimension") && (
              <button
                type="button"
                className="primary"
                disabled={busy || awaitingSnapshot}
                onClick={() =>
                  onRequestTransition(() =>
                    navigate("settings", creationResult.id),
                  )
                }
              >
                {catalog?.functions["metadata.dimension.security-string.set"]
                  ? "Set dimension access"
                  : "View dimension access"}
              </button>
            )}
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setCreatedDimension(null);
              dimensionCreateButton.current?.focus();
            }}
          >
            Dismiss
          </button>
        </div>
      )}
      {section === "dimensions" && trackingReplacement && (
        <section
          className="metadata-dimension-create"
          aria-label="New dimension work"
        >
          <LayoutReplacementRequestStatus
            scope={app}
            catalog={catalog}
            operation={replacement}
            onActivated={() => void refresh()}
            onClose={() => {
              replacement.closeRecorded();
              closeDimensionCreate();
            }}
          />
        </section>
      )}
      {needsSnapshot && error && (
        <div className="inline-error metadata-load-error" role="alert">
          <strong>The model could not be refreshed.</strong>
          <p>{error}</p>
          <p>
            {snapshot
              ? "Your last view is retained for context. Refresh successfully before editing."
              : "Refresh to check the current metadata again."}
          </p>
        </div>
      )}
      {!app ? (
        <div className="metadata-empty">
          <h2>Select an application first</h2>
          <p>
            Metadata belongs to an application. Open an application to inspect
            its model.
          </p>
        </div>
      ) : !catalog ? (
        <div className="metadata-empty" role="status">
          Checking metadata availability…
        </div>
      ) : openLinkedSecurity ? (
        <section
          className="metadata-primary-pane"
          aria-label="Linked metadata classification"
        >
          {linkedSecurityKind === "Dimension" ? (
            <>
              <div className="metadata-heading-actions">
                {dimension && canReadMembers && (
                  <button
                    type="button"
                    disabled={busy || Boolean(error)}
                    onClick={() =>
                      onRequestTransition(() => {
                        setLinkedDimensionAccessOwner("");
                        navigate("members", dimensionId);
                      })
                    }
                  >
                    Open dimension
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    onRequestTransition(() => navigate("dimensions", undefined))
                  }
                >
                  Back to dimensions
                </button>
              </div>
              <MetadataClassificationEditor
                app={app}
                catalog={catalog}
                targetKind="Dimension"
                contextual={Boolean(dimension)}
                targetId={linkedSecurityTarget}
                dimensionId={dimensionId}
                headingLevel={2}
                metadataRevision={
                  snapshot?.metadataRevision ?? catalog.revisions.metadata
                }
                securityRevision={catalog.revisions.security}
                manageTags={
                  linkedTagManagement?.owner === linkedAccessOwner &&
                  linkedTagManagement.value
                }
                onManageTags={(value) =>
                  onRequestTransition(() =>
                    setLinkedTagManagement({ owner: linkedAccessOwner, value }),
                  )
                }
                onChanged={refresh}
              />
            </>
          ) : (
            <MetadataSecurityStringEditor
              app={app}
              catalog={catalog}
              targetKind={linkedSecurityKind}
              targetId={linkedSecurityTarget}
              headingLevel={2}
              headingRef={
                linkedSecurityKind === "Member"
                  ? linkedMemberAccessTitle
                  : undefined
              }
              headerActions={
                linkedSecurityKind === "Member" && (
                  <div className="metadata-heading-actions">
                    {selectedMember && (
                      <button
                        type="button"
                        onClick={() =>
                          onRequestTransition(() => {
                            setLinkedMemberAccessOwner("");
                            memberInspectionIntent.current = {
                              owner: memberInspectionOwner,
                              memberId,
                              action: "open",
                            };
                          })
                        }
                      >
                        Open member properties
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onRequestTransition(closeMember)}
                    >
                      Back to members
                    </button>
                  </div>
                )
              }
              dimensionId={dimensionId}
              onChanged={refresh}
            />
          )}
        </section>
      ) : !canReadDimensions &&
        section !== "reference" &&
        (canReadSecurityString(catalog, "Dimension") ||
          canReadSecurityString(catalog, "Member")) ? (
        <div className="metadata-empty">
          <h2>Review access tags</h2>
          <p>Open a link to the dimension or member you want to classify.</p>
        </div>
      ) : !canReadDimensions && section !== "reference" ? (
        <div className="metadata-empty">
          <h2>Metadata is not available in this application context</h2>
          <p>
            Dimension reads are not offered by the current application contract.
          </p>
        </div>
      ) : awaitingSnapshot ? (
        <div className="metadata-empty" role="status">
          Loading the current metadata snapshot…
        </div>
      ) : hideWorkarea ? null : unresolvedDimension && snapshot ? (
        <div className="metadata-empty">
          <h2>
            {dimensionId
              ? "This dimension is unavailable"
              : "Choose a dimension to begin"}
          </h2>
          <p>
            {dimensionId
              ? "It may have been removed or your access may have changed. Select an available dimension."
              : "Open a dimension from the directory or the navigation tree."}
          </p>
          <button onClick={() => navigate("dimensions", undefined)}>
            Open dimensions
          </button>
        </div>
      ) : (
        <div
          className={`metadata-workarea${section === "members" && (selectedMember || attributeTrayOpen) ? " has-inspector" : ""}`}
          data-member-inspector={
            section === "members" && selectedMember && !attributeTrayOpen
              ? "open"
              : undefined
          }
          data-member-access={
            section === "members" && selectedMember && memberAccessOpen
              ? "open"
              : undefined
          }
          inert={busy || Boolean(error) || undefined}
        >
          <section
            className="metadata-primary-pane"
            aria-label={`${definition.title} workspace`}
          >
            {section === "dimensions" && (
              <>
                {snapshot && app && catalog && (
                  <ModelMeaning
                    app={app}
                    catalog={catalog}
                    dimensions={snapshot.dimensions}
                    metadataRevision={snapshot.metadataRevision}
                    onRefreshCatalog={onRefreshCatalog}
                  />
                )}
                {snapshot && (
                  <MetadataDimensionCreate
                    app={app}
                    catalog={catalog}
                    dimensions={snapshot.dimensions}
                    metadataRevision={snapshot.metadataRevision}
                    open={dimensionCreateOpen}
                    replacement={replacement}
                    disabled={!contentReady || busy}
                    onClose={closeDimensionCreate}
                    onRequestActiveChange={setDimensionRequestActive}
                    onCreated={refresh}
                    onResumeDraft={() => setDimensionCreateOpen(true)}
                    onCreationRecorded={(value, focus) => {
                      if (currentCreationOwner.current !== creationOwner)
                        return;
                      focusCreationNotice.current = focus;
                      creationCompleted.current = true;
                      setCreatedDimension({ owner: creationOwner, value });
                    }}
                    onRefreshCatalog={onRefreshCatalog}
                  />
                )}
                <div className="metadata-grid-toolbar metadata-directory-toolbar">
                  <label>
                    <span>Find a dimension</span>
                    <input
                      type="search"
                      placeholder="Search name, ID or role…"
                      value={filter}
                      onChange={(event) => setFilter(event.target.value)}
                    />
                  </label>
                  <label>
                    <span>Status</span>
                    <select
                      value={status}
                      onChange={(event) => setStatus(event.target.value)}
                    >
                      <option>All</option>
                      <option>Active</option>
                      <option>Inactive</option>
                    </select>
                  </label>
                  <span className="metadata-result-count">
                    {filteredDimensions.length}{" "}
                    {filteredDimensions.length === 1
                      ? "dimension"
                      : "dimensions"}
                  </span>
                  {Boolean(catalog?.functions["metadata.dimension.create"]) && (
                    <button
                      type="button"
                      className="primary"
                      ref={dimensionCreateButton}
                      disabled={
                        !contentReady ||
                        busy ||
                        dimensionCreateOpen ||
                        dimensionRequestActive ||
                        trackingReplacement
                      }
                      onClick={beginDimensionCreate}
                    >
                      + New dimension
                    </button>
                  )}
                </div>
                <div
                  className={`metadata-directory-scroll${dimensionCreateOpen || dimensionRequestActive || trackingReplacement ? " dimension-creation-active" : ""}`}
                  ref={observeMetadataViewport}
                  role="region"
                  aria-label="Dimensions grid"
                  tabIndex={0}
                  onFocus={({ target, currentTarget }) => {
                    if (
                      !(target instanceof HTMLButtonElement) ||
                      !target.matches(":focus-visible")
                    )
                      return;
                    // Native focus scrolling can leave most of a preceding
                    // column clipped when the next row receives keyboard focus.
                    const control = target.getBoundingClientRect();
                    const { left } = currentTarget.getBoundingClientRect();
                    const outlineRoom = 4;
                    const visibleLeft = left + outlineRoom;
                    const visibleRight =
                      left + currentTarget.clientWidth - outlineRoom;
                    if (control.left < visibleLeft)
                      currentTarget.scrollLeft += control.left - visibleLeft;
                    else if (control.right > visibleRight)
                      currentTarget.scrollLeft += control.right - visibleRight;
                  }}
                >
                  <table className="metadata-directory-grid">
                    <colgroup>
                      <col />
                      <col />
                      <col />
                      <col />
                      <col />
                    </colgroup>
                    <thead>
                      <tr>
                        <th scope="col">Dimension</th>
                        <th scope="col">Role</th>
                        <th scope="col">Status</th>
                        <th scope="col">Description</th>
                        <th scope="col">
                          <span className="sr-only">Actions</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleDimensions.map((item) => (
                        <MetadataDimensionRow
                          key={item.dimension_id}
                          dimension={item}
                          selected={item.dimension_id === dimensionId}
                          onOpenMembers={() =>
                            navigate("members", item.dimension_id)
                          }
                          onOpenProperties={() =>
                            navigate("settings", item.dimension_id)
                          }
                          onOpenHierarchy={
                            canReadMembers &&
                            catalog?.functions["metadata.relationship.list"]
                              ? () => navigate("tree", item.dimension_id)
                              : undefined
                          }
                        />
                      ))}
                    </tbody>
                  </table>
                  {snapshot &&
                    !filteredDimensions.length &&
                    !dimensionRequestActive && (
                      <div
                        className={`metadata-empty${creationResult && !snapshot.dimensions.length ? " metadata-created-empty" : ""}`}
                      >
                        <h2>
                          {snapshot.dimensions.length
                            ? "No matching dimensions"
                            : "No dimensions are visible"}
                        </h2>
                        <p>
                          {snapshot.dimensions.length
                            ? "Try a different search or status filter."
                            : creationResult
                              ? canReadSecurityString(catalog, "Dimension")
                                ? "Open the access settings from the creation result above."
                                : "The new dimension is not visible with your current model access."
                              : catalog?.functions["metadata.dimension.create"]
                                ? "Create a dimension to start your model, or check your model access."
                                : "Check your model access."}
                        </p>
                      </div>
                    )}
                </div>
                <footer className="metadata-directory-footer">
                  <span>
                    {filteredDimensions.length
                      ? `${start + 1}–${Math.min(start + 50, filteredDimensions.length)} of ${filteredDimensions.length} ${filteredDimensions.length === 1 ? "dimension" : "dimensions"}`
                      : "0 dimensions"}
                  </span>
                  <div>
                    <button
                      disabled={start === 0}
                      onClick={() =>
                        setWindowIndex(Math.max(0, start / 50 - 1))
                      }
                    >
                      Previous
                    </button>
                    <button
                      disabled={start + 50 >= filteredDimensions.length}
                      onClick={() => setWindowIndex(start / 50 + 1)}
                    >
                      Next
                    </button>
                  </div>
                </footer>
                <details className="metadata-orientation">
                  <summary>How dimensions connect</summary>
                  <p>
                    Open a dimension → maintain its members → connect them with
                    relationships. Attributes add detail; properties and
                    security control how the model is described and accessed.
                  </p>
                </details>
              </>
            )}
            {dimension &&
              dimension.status !== "Active" &&
              !busy &&
              !error &&
              definition.requiresDimension &&
              section !== "settings" && (
                <div className="metadata-empty">
                  <h2>This dimension is inactive</h2>
                  <p>
                    Open its properties to review its status before working with
                    active metadata.
                  </p>
                  <button onClick={() => navigate("settings")}>
                    Open properties &amp; access
                  </button>
                </div>
              )}
            {dimension?.status === "Active" && snapshot && (
              <>
                {(section === "members" ||
                  section === "relationships" ||
                  section === "tree") &&
                  (!canReadMembers ? (
                    <div className="metadata-empty">
                      Member reads are not available in the current application
                      context.
                    </div>
                  ) : !snapshot.members.length && section !== "members" ? (
                    <div className="metadata-empty">
                      <span className="metadata-empty-icon" aria-hidden="true">
                        ◇
                      </span>
                      <h2>No members in {dimension.name} yet</h2>
                      <p>
                        Add the items that belong to this dimension.
                        Relationships connect those items once they exist.
                      </p>
                      {Boolean(
                        catalog?.functions["metadata.member.create"],
                      ) && (
                        <button
                          className="primary"
                          onClick={() => navigate("members")}
                        >
                          Add members
                        </button>
                      )}
                    </div>
                  ) : catalog?.functions["metadata.relationship.list"] ? (
                    <div
                      className={
                        section === "members"
                          ? "metadata-member-list"
                          : undefined
                      }
                      ref={section === "members" ? memberList : undefined}
                      onFocusCapture={
                        section === "members"
                          ? rememberMemberListFocus
                          : undefined
                      }
                      onBlurCapture={
                        section === "members"
                          ? releaseMemberListFocus
                          : undefined
                      }
                    >
                      <MetadataRelationships
                        key={`relationships:${dimension.dimension_id}:${section}`}
                        app={app}
                        catalog={catalog}
                        dimensionId={dimension.dimension_id}
                        hierarchyId={hierarchyId}
                        onHierarchyIdChange={(id) =>
                          onNavigate({
                            section,
                            dimensionId: dimension.dimension_id,
                            hierarchyId: id,
                          })
                        }
                        members={snapshot.members}
                        metadataRevision={snapshot.metadataRevision}
                        readReady={contentReady && !busy}
                        onChanged={refresh}
                        mode={section}
                        showViewToggle={false}
                        selectedMemberId={selectedMember?.member_id || ""}
                        selectedRelationshipId={relationshipId}
                        onSelectedMemberIdChange={(
                          id,
                          placementId,
                          placementHierarchyId,
                        ) =>
                          section === "members" && placementId === undefined
                            ? openMember(id)
                            : section === "members"
                              ? onNavigate({
                                  section: "relationships",
                                  dimensionId: dimension.dimension_id,
                                  memberId: id,
                                  relationshipId: placementId,
                                  hierarchyId:
                                    placementHierarchyId || hierarchyId,
                                })
                              : navigate(
                                  section,
                                  dimension.dimension_id,
                                  id,
                                  placementId,
                                )
                        }
                        onRequestTransition={
                          section === "members"
                            ? undefined
                            : onRequestTransition
                        }
                        onEditMemberSecurityString={
                          catalog.functions[
                            "security.application.member-tags.read"
                          ]
                            ? (member) =>
                                onRequestTransition(() => {
                                  if (!workspaceId || !applicationId) return;
                                  if (
                                    section === "members" &&
                                    member.member_id === memberId
                                  ) {
                                    setMemberAccessOpen(true);
                                    return;
                                  }
                                  pendingMemberAccess.current = {
                                    workspaceId,
                                    applicationId,
                                    dimensionId: dimension.dimension_id,
                                    memberId: member.member_id,
                                  };
                                  navigate(
                                    "members",
                                    dimension.dimension_id,
                                    member.member_id,
                                  );
                                })
                            : undefined
                        }
                        securityBusy={busy}
                        memberCreationNotice={memberCreationNotice}
                        creationDisabled={
                          !contentReady || busy || dimension.status !== "Active"
                        }
                      />
                    </div>
                  ) : section === "members" ? (
                    <div
                      className="metadata-member-list"
                      ref={memberList}
                      onFocusCapture={rememberMemberListFocus}
                      onBlurCapture={releaseMemberListFocus}
                    >
                      <MetadataMemberGrid
                        app={app}
                        catalog={catalog}
                        dimensionId={dimension.dimension_id}
                        members={snapshot.members}
                        relationships={[]}
                        metadataRevision={snapshot.metadataRevision}
                        selectedMemberId={selectedMember?.member_id || ""}
                        onSelectedMember={openMember}
                        onChanged={refresh}
                        memberCreationNotice={memberCreationNotice}
                        creationDisabled={
                          !contentReady || busy || dimension.status !== "Active"
                        }
                        mode="members"
                      />
                    </div>
                  ) : (
                    <div className="metadata-empty">
                      Relationship reads are not available in the current
                      application context.
                    </div>
                  ))}
                {section === "members" && memberId && !selectedMember && (
                  <p className="metadata-selection-note" role="status">
                    The selected member is no longer available in this
                    dimension. Select another row.
                  </p>
                )}
                {section === "attributes" &&
                  (catalog?.functions["metadata.attribute-definition.list"] ? (
                    <AttributeCatalog
                      contextLocked
                      initialScope="Member"
                      onRequestTransition={onRequestTransition}
                      key={dimension.dimension_id}
                      app={app}
                      catalog={catalog}
                      dimensions={snapshot.dimensions}
                      dimensionId={dimension.dimension_id}
                      metadataRevision={snapshot.metadataRevision}
                      onChanged={refresh}
                    />
                  ) : (
                    <div className="metadata-empty">
                      Attribute definitions are not available in the current
                      application context.
                    </div>
                  ))}
                {section === "security-tags" &&
                  (catalog?.functions["metadata.security-tag.list"] ? (
                    <SecurityTagCatalog
                      key={dimension.dimension_id}
                      app={app}
                      catalog={catalog}
                      dimensionId={dimension.dimension_id}
                      metadataRevision={snapshot.metadataRevision}
                      onChanged={refresh}
                    />
                  ) : (
                    <div className="metadata-empty">
                      Security tags are not available in the current application
                      context.
                    </div>
                  ))}
              </>
            )}
            {section === "settings" && dimension && snapshot && (
              <div className="metadata-settings">
                <MetadataMaintenance
                  key={`settings:${dimension.dimension_id}`}
                  app={app}
                  catalog={catalog}
                  dimension={dimension}
                  members={[]}
                  metadataRevision={snapshot.metadataRevision}
                  onChanged={refresh}
                  mode="dimension"
                />
                <MetadataSecurityStringEditor
                  key={`security:${dimension.dimension_id}`}
                  app={app}
                  catalog={catalog}
                  targetKind="Dimension"
                  contextual
                  targetId={dimension.dimension_id}
                  onChanged={refresh}
                />
              </div>
            )}
            {section === "reference" && (
              <div className="metadata-reference">
                <FunctionReference catalog={catalog} names={functionNames} />
              </div>
            )}
          </section>
          {section === "members" &&
            attributeTrayOpen &&
            dimension &&
            snapshot && (
              <aside
                className="metadata-inspector metadata-attribute-tray"
                aria-label="Attribute setup"
              >
                <div className="metadata-inspector-heading">
                  <div>
                    <h2>Attributes</h2>
                  </div>
                  <button
                    aria-label="Close attribute tray"
                    onClick={() =>
                      onRequestTransition(() => setAttributeTrayOpen(false))
                    }
                  >
                    ×
                  </button>
                </div>
                <AttributeCatalog
                  contextLocked
                  initialScope="Member"
                  onRequestTransition={onRequestTransition}
                  key={`member-attribute-tray:${dimension.dimension_id}`}
                  app={app}
                  catalog={catalog}
                  dimensions={snapshot.dimensions}
                  dimensionId={dimension.dimension_id}
                  metadataRevision={snapshot.metadataRevision}
                  onChanged={refresh}
                />
              </aside>
            )}
          {section === "members" &&
            !attributeTrayOpen &&
            selectedMember &&
            dimension &&
            snapshot && (
              <aside
                className="metadata-inspector"
                aria-label="Member properties"
              >
                <div className="metadata-inspector-heading">
                  <div>
                    <small>SELECTED MEMBER</small>
                    <h2 ref={memberInspectorTitle} tabIndex={-1}>
                      {selectedMember.name}
                    </h2>
                    <p>{selectedMember.member_id}</p>
                  </div>
                  <button
                    className="metadata-member-return"
                    type="button"
                    onClick={closeMember}
                  >
                    Back to members
                  </button>
                </div>
                {Boolean(
                  catalog?.functions["security.application.member-tags.read"],
                ) && (
                  <div
                    className="metadata-member-views"
                    role="group"
                    aria-label="Member inspector view"
                  >
                    <button
                      type="button"
                      aria-pressed={!memberAccessOpen}
                      onClick={() => setMemberAccessOpen(false)}
                    >
                      Properties
                    </button>
                    <button
                      type="button"
                      aria-pressed={memberAccessOpen}
                      aria-expanded={memberAccessOpen}
                      onClick={() => setMemberAccessOpen(true)}
                    >
                      Member access
                    </button>
                  </div>
                )}
                <div
                  className="metadata-member-property-fields"
                  hidden={memberAccessOpen}
                >
                  <MetadataMaintenance
                    key={`member:${dimension.dimension_id}:${selectedMember.member_id}`}
                    app={app}
                    catalog={catalog}
                    dimension={dimension}
                    members={snapshot.members}
                    selectedMemberId={selectedMember.member_id}
                    onSelectedMemberIdChange={(id) =>
                      navigate("members", dimension.dimension_id, id)
                    }
                    metadataRevision={snapshot.metadataRevision}
                    onChanged={refresh}
                    mode="member"
                  />
                </div>
                <div className="metadata-member-access">
                  <MetadataSecurityStringEditor
                    key={`member-security:${dimension.dimension_id}:${selectedMember.member_id}`}
                    app={app}
                    catalog={catalog}
                    targetKind="Member"
                    contextual
                    targetId={selectedMember.member_id}
                    dimensionId={dimension.dimension_id}
                    onChanged={refresh}
                    showEditor={memberAccessOpen}
                  />
                </div>
              </aside>
            )}
        </div>
      )}
    </div>
  );
}
