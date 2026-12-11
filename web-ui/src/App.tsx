import {
  readWorkflowWorklistPage,
  type WorkflowWorkItem,
} from "./workflow-worklist";
import { recordedTimestampLabel } from "./workflow-display";
import { ScheduleReturnBar } from "./ScheduleReturnBar";
import { WorkflowReturnBar } from "./WorkflowReturnBar";
import {
  continuingWorkFocus,
  pendingWorkOperation,
  workReturn,
} from "./work-navigation";
import { Breadcrumbs } from "./Breadcrumbs";
import { ViewMemoryProvider } from "./view-memory";
import { RefreshFocusProvider, useRefreshFocus } from "./refresh-focus";
import { ViewActions } from "./ViewActions";
import brandMark from "./brand-mark.svg?inline";
import type { BreadcrumbItem } from "./Breadcrumbs";
import { ApplicationDecisions } from "./ApplicationDecisions";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ApiError,
  adoptBrowserIdentity,
  isApplicationAccessDenied,
  listApplications,
  readCatalog,
  readPlatformCatalog,
  readRuntime,
  readProgram,
  readSession,
  request,
} from "./api";
import type {
  ApplicationCatalog,
  ApplicationSummary,
  SessionIdentity,
} from "./types";
import { applicationRoleLabel } from "./types";
import {
  mergeTaskListPage,
  taskListBody,
  taskFunctionLabel,
  taskStatusLabel,
} from "./task-list";
import type { TaskListPage, TaskListRow } from "./task-list";
import {
  ApplicationContextPanel,
  GlobalSearch,
  HelpPanel,
  Notifications,
} from "./GlobalPanels";
import { outcomeAuthorityKey } from "./ReceiptInspector";
import { Applications } from "./Applications";
import type { CreatedApplication } from "./Applications";
import {
  browserLifecycleSnapshot,
  installConnectivityLifecycle,
  setBrowserLifecycle,
  subscribeBrowserLifecycle,
} from "./browser-lifecycle";
import type {
  BrowserLifecycleSnapshot,
  BrowserRevalidationOptions,
} from "./browser-lifecycle";
import {
  canPreserveUnsavedWork,
  discardUnsavedWork,
  setDraftIdentity,
  subscribeUnsavedWork,
  unsavedWorkSnapshot,
} from "./unsaved-work";
import type { UnsavedWorkItem } from "./unsaved-work";
import { describeDiscard, type DiscardDestination } from "./discard-prompt";
import { WorkspaceInteractionContext } from "./workspace-interaction";
import { resolveWorkflowDestination } from "./workflow-destination";
import { workflowViewPresentation } from "./workflow-view";
import { defaultSavedViewReadSemantics } from "./grid-read-contract";
import {
  parseReferenceHandoff,
  referenceDestination,
  referenceHandoffHash,
  retargetReferenceHandoff,
} from "./reference-handoff";
import type {
  ReferenceHandoff,
  ResolvedReferenceContext,
  SavedViewContext,
} from "./reference-handoff";
import {
  canReadApplicationDecisions,
  applicationDestinations,
  applicationNavigationGroups,
  applicationPages,
  destinationFor,
  nestedApplicationTargets,
  pageTitle,
  primary,
  type Page,
} from "./application-navigation";
import {
  metadataSectionLabels,
  readMetadataDestination,
  metadataRouteIdentifier,
  writeMetadataDestination,
} from "./metadata-navigation";
import {
  firstSecuritySection,
  ruleSectionsFor,
  securitySectionsFor,
  resolveWorkspaceSection,
  workspaceSections,
} from "./workspace-navigation";
import type { WorkspaceArea } from "./workspace-navigation";
import {
  AdministrationWorkspaceLayout,
  type AdministrationDestination,
} from "./AdministrationWorkspaceLayout";
import { UiIcon } from "./UiIcon";
import "./focused-workspaces.css";
import type {
  MetadataDestination,
  MetadataNavigationDimension,
  MetadataSection,
} from "./metadata-navigation";

const Analyze = lazy(() =>
  import("./Analyze").then((module) => ({ default: module.Analyze })),
);
const CapabilityArea = lazy(() =>
  import("./CapabilityArea").then((module) => ({
    default: module.CapabilityArea,
  })),
);
const MetadataWorkspace = lazy(() =>
  import("./MetadataWorkspace").then((module) => ({
    default: module.MetadataWorkspace,
  })),
);
const Monitor = lazy(() =>
  import("./Monitor").then((module) => ({ default: module.Monitor })),
);
const MyWork = lazy(() =>
  import("./MyWork").then((module) => ({ default: module.MyWork })),
);
const GenericWorkflow = lazy(() =>
  import("./GenericWorkflow").then((module) => ({
    default: module.GenericWorkflow,
  })),
);
const ServerAdministration = lazy(() =>
  import("./ServerAdministration").then((module) => ({
    default: module.ServerAdministration,
  })),
);

type WorkFocus = {
  referenceHandoff?: ReferenceHandoff;
  handoffError?: string;
  taskId?: string;
  calculationRunId?: string;
  returnTaskId?: string;
  pendingTaskId?: string;
  listDimensionId?: string;
  memberListId?: string;
  memberListReturnView?: SavedViewContext;
  section?: string;
  workspaceId?: string;
  applicationId?: string;
  metadataSection?: MetadataSection;
  dimensionId?: string;
  memberId?: string;
  hierarchyId?: string;
  relationshipId?: string;
  assignmentId?: string;
  accessPersonId?: string;
  accessGrantId?: string;
  accessAssignmentId?: string;
  returnAccessPersonId?: string;
  occurrenceId?: string;
  activityId?: string;
  viewId?: string;
  viewDigest?: string;
  ruleId?: string;
  artifactKind?:
    | "ApplicationRule"
    | "CalculatedMember"
    | "ApplicationSequence"
    | "ApplicationSchedule";
  artifactId?: string;
  artifactStateToken?: string;
  artifactVersion?: number;
  artifactDigest?: string;
};

export function presentationRouteHash(
  page: Page,
  applicationIndex: number,
  focus: WorkFocus = {},
) {
  if (focus.handoffError) return "#/reference?invalid=1";
  if (focus.referenceHandoff)
    return referenceHandoffHash(focus.referenceHandoff);
  const query = new URLSearchParams();
  if (isWorkspaceArea(page))
    query.set(
      "section",
      resolveWorkspaceSection(page, focus.section, focus.artifactKind),
    );
  if (
    page === "server" &&
    ["users", "groups", "membership"].includes(focus.section || "")
  )
    query.set("section", focus.section!);
  if ((page === "work" || page === "tasks") && focus.section === "decisions")
    query.set("section", "decisions");
  if (page === "applications" && focus.section === "workspace")
    query.set("section", "workspace");
  if (page === "applications" && focus.workspaceId)
    query.set("workspace", focus.workspaceId);
  if (focus.workspaceId && focus.applicationId) {
    query.set("workspace", focus.workspaceId);
    query.set("application", focus.applicationId);
  }
  if (page === "lists" && focus.listDimensionId)
    query.set("listDimension", focus.listDimensionId);
  if (page === "lists" && artifactRouteIdentifier(focus.memberListId))
    query.set("memberList", focus.memberListId!);
  if (page === "lists" && focus.memberListReturnView) {
    const view = focus.memberListReturnView;
    if (
      artifactRouteIdentifier(view.viewId) &&
      /^[0-9a-f]{64}$/.test(view.viewDigest) &&
      ["own", "stored"].includes(view.analyticalRead.semantics)
    ) {
      query.set("returnView", view.viewId);
      query.set("returnViewDigest", view.viewDigest);
      query.set("returnRead", view.analyticalRead.semantics);
    }
  }
  if (page === "metadata")
    writeMetadataDestination(query, {
      section: focus.metadataSection || "dimensions",
      dimensionId: focus.dimensionId,
      memberId: focus.memberId,
      hierarchyId: focus.hierarchyId,
      relationshipId: focus.relationshipId,
    });
  if (page === "flows" && focus.occurrenceId) {
    query.set("occurrence", focus.occurrenceId);
    if (focus.activityId) query.set("activity", focus.activityId);
  }
  if (page === "monitor") {
    if (focus.section === "calculations" || focus.calculationRunId) {
      query.set("section", "calculations");
      if (
        focus.calculationRunId &&
        /^[a-f0-9]{32}$/.test(focus.calculationRunId)
      )
        query.set("run", focus.calculationRunId);
    } else {
      if (focus.section === "changes") query.set("section", "changes");
      if (focus.taskId) query.set("task", focus.taskId);
    }
  }
  if (page === "security") {
    if (focus.section === "effective-access" && focus.accessPersonId)
      query.set("accessPerson", focus.accessPersonId);
    if (focus.section === "assignments") {
      if (focus.accessAssignmentId)
        query.set("accessAssignment", focus.accessAssignmentId);
    }
    if (focus.section === "security" || focus.section === "groups") {
      if (focus.accessGrantId) query.set("accessGrant", focus.accessGrantId);
    }
    if (["assignments", "security", "groups"].includes(focus.section || "")) {
      if (focus.returnAccessPersonId)
        query.set("returnAccessPerson", focus.returnAccessPersonId);
    }
  }
  if (focus.returnTaskId) query.set("returnTask", focus.returnTaskId);
  if (focus.pendingTaskId) query.set("pendingTask", focus.pendingTaskId);
  if (page === "grid" && focus.viewId && focus.viewDigest) {
    query.set("view", focus.viewId);
    query.set("viewDigest", focus.viewDigest);
  }
  if (
    page === "rules" &&
    resolveWorkspaceSection(page, focus.section, focus.artifactKind) ===
      "rules" &&
    !focus.artifactKind &&
    artifactRouteIdentifier(focus.ruleId)
  )
    query.set("rule", focus.ruleId!);
  if (
    page === "rules" &&
    focus.artifactKind &&
    focus.artifactId &&
    (focus.artifactKind === "ApplicationRule" ||
    focus.artifactKind === "CalculatedMember" ||
    focus.artifactKind === "ApplicationSequence" ||
    focus.artifactKind === "ApplicationSchedule"
      ? focus.artifactStateToken
      : focus.artifactVersion) &&
    focus.artifactDigest
  ) {
    query.set("artifactKind", focus.artifactKind);
    query.set("artifactId", focus.artifactId);
    if (focus.artifactStateToken)
      query.set("artifactStateToken", focus.artifactStateToken);
    if (focus.artifactVersion)
      query.set("artifactVersion", String(focus.artifactVersion));
    query.set("artifactDigest", focus.artifactDigest);
  }
  if (page !== "flows" && focus.occurrenceId) {
    query.set("returnOccurrence", focus.occurrenceId);
    if (focus.activityId) query.set("returnActivity", focus.activityId);
  }
  return `#/${page}/${applicationIndex}${query.size ? `?${query}` : ""}`;
}

function lifecycleBlocksWorkspace(state: BrowserLifecycleSnapshot["state"]) {
  return ["expired", "offline", "unavailable", "revalidating"].includes(state);
}

function isWorkspaceArea(page: Page): page is WorkspaceArea {
  return Object.hasOwn(workspaceSections, page);
}
function applicationScopedPage(page: Page) {
  return !["home", "applications", "server"].includes(page);
}

export function applicationPageVisible(
  page: Page,
  catalog: ApplicationCatalog | null,
  section?: string,
) {
  if ((page === "work" || page === "tasks") && section === "decisions")
    return canReadApplicationDecisions(catalog?.functions || {});
  if (page === "work")
    return Boolean(catalog?.functions["application.workflow.worklist"]);
  if (page === "flows") {
    const functions = catalog?.functions || {};
    return Boolean(
      functions["application.workflow.worklist"] ||
        functions["application.workflow.occurrence.read"] ||
        (functions["application.workflow.list"] &&
          functions["application.workflow.read"] &&
          functions["application.workflow.occurrence.start"]),
    );
  }
  if (page === "security")
    return Boolean(catalog && firstSecuritySection(catalog.functions));
  if (page === "lists")
    return Boolean(catalog?.functions["metadata.member_list.list"]);
  if (page === "rules")
    return Boolean(catalog && ruleSectionsFor(catalog.functions).length);
  if (catalog?.applicationAccess.authorizationModel === "group_assignments") {
    let prefixes: string[];
    if (isWorkspaceArea(page)) {
      prefixes = workspaceSections[page].flatMap((section) => section.prefixes);
    } else if (page === "metadata") {
      prefixes = [
        "metadata.dimension.",
        "metadata.classification.",
        "metadata.member.",
        "metadata.hierarchy.",
      ];
    } else if (page === "grid") {
      if (
        catalog.functions["grid.definition.list"] &&
        catalog.functions["grid.definition.read"]
      )
        return true;
      prefixes = ["facts.cube.", "facts.cell."];
    } else if (page === "monitor") {
      const calculations = Boolean(
        catalog.functions["application.rule.run.list"] &&
          catalog.functions["application.rule.run.read"],
      );
      const changes = Boolean(catalog.ownedJobOperations?.includes("list"));
      return section === "calculations"
        ? calculations
        : section === "changes"
          ? changes
          : calculations || changes;
    } else if (page === "tasks") {
      return false;
    } else {
      return true;
    }
    return Object.keys(catalog.functions).some((name) =>
      prefixes.some((prefix) => name.startsWith(prefix)),
    );
  }
  if (page === "administration")
    return Boolean(
      catalog?.applicationAccess.role === "Administrator" ||
        catalog?.applicationAccess.workspaceAdministrator,
    );
  if (page === "metadata")
    return Boolean(catalog && catalog.applicationAccess.role !== "Reader");
  return true;
}

export function applicationDestinationTarget(
  pages: readonly Page[],
  catalog: ApplicationCatalog | null,
): { target: Page; section?: string } | undefined {
  if (!catalog) return;
  const target = pages.find((page) => applicationPageVisible(page, catalog));
  if (target) return { target };
  if (
    pages.includes("work") &&
    applicationPageVisible("work", catalog, "decisions")
  )
    return { target: "work", section: "decisions" };
}

export function shareableViewUrl(
  location: Pick<Location, "origin" | "pathname" | "hash">,
) {
  return `${location.origin}${location.pathname}${location.hash}`;
}

export function browserLogoutPath() {
  return "/oidc/sign_out";
}

export function runtimeBuildFingerprint(build: {
  applicationImage?: string;
  sourceCommit?: string;
  sourceTree?: string;
  packagedSchema?: number;
}) {
  return JSON.stringify({
    applicationImage: build.applicationImage || null,
    sourceCommit: build.sourceCommit || null,
    sourceTree: build.sourceTree || null,
    packagedSchema: build.packagedSchema ?? null,
  });
}

export function editableShortcutTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)
  );
}

const pageIds = new Set<Page>([
  "tasks",
  ...primary.map((item) => item.id),
  ...applicationPages.map((item) => item.id),
]);

export function readPresentationRoute() {
  const match = window.location.hash.match(
    /^#\/([a-z-]+)(?:\/(\d+))?(?:\?(.*))?$/,
  );
  const legacyAliases: Record<string, Page> = {
    analyze: "grid",
    workflow: "flows",
    build: "metadata",
  };
  const requested = match?.[1] || "";
  const candidate = (legacyAliases[requested] || requested) as Page | undefined;
  const query = new URLSearchParams(match?.[3] || "");
  if (requested === "reference" || query.has("handoff")) {
    try {
      if (
        requested !== "reference" ||
        query.size !== 1 ||
        !query.has("handoff")
      )
        throw new Error(
          "Invalid reference link. Request a fresh reference from the originating client.",
        );
      const handoff = parseReferenceHandoff(query.get("handoff"));
      const destination = referenceDestination(handoff);
      return {
        page: destination.page,
        applicationIndex: 0,
        focus: {
          ...handoff.scope,
          ...destination.focus,
          referenceHandoff: handoff,
        } as WorkFocus,
      };
    } catch (reason) {
      return {
        page: "home" as Page,
        applicationIndex: 0,
        focus: {
          handoffError:
            reason instanceof Error
              ? reason.message
              : "Invalid reference link.",
        } as WorkFocus,
      };
    }
  }
  const rawViewDigest = query.get("viewDigest") || "";
  const viewDigest = /^[0-9a-f]{64}$/.test(rawViewDigest)
    ? rawViewDigest
    : undefined;
  const rawArtifactVersion = Number(query.get("artifactVersion"));
  const rawArtifactStateToken = query.get("artifactStateToken") || "";
  const rawArtifactDigest = query.get("artifactDigest") || "";
  const artifactKind = query.get("artifactKind");
  const metadata = readMetadataDestination(query);
  return {
    page: candidate && pageIds.has(candidate) ? candidate : ("home" as Page),
    applicationIndex: Math.max(0, Number(match?.[2] || 0) || 0),
    focus: {
      section:
        candidate && isWorkspaceArea(candidate)
          ? resolveWorkspaceSection(
              candidate,
              query.get("section") || undefined,
              query.get("artifactKind") || undefined,
            )
          : candidate === "server" &&
              ["users", "groups", "membership"].includes(
                query.get("section") || "",
              )
            ? query.get("section")!
            : (candidate === "work" || candidate === "tasks") &&
                query.get("section") === "decisions"
              ? "decisions"
              : candidate === "applications" &&
                  query.get("section") === "workspace"
                ? "workspace"
                : candidate === "monitor" &&
                    ["calculations", "changes"].includes(
                      query.get("section") || "",
                    )
                  ? query.get("section")!
                  : undefined,
      workspaceId: query.get("workspace") || undefined,
      applicationId: query.get("application") || undefined,
      ...(candidate === "metadata"
        ? {
            metadataSection: metadata.section,
            dimensionId: metadata.dimensionId,
            memberId: metadata.memberId,
            hierarchyId: metadata.hierarchyId,
            relationshipId: metadata.relationshipId,
          }
        : {}),
      assignmentId: query.get("assignment") || undefined,
      ...(candidate === "security"
        ? {
            accessPersonId:
              query.get("section") === "effective-access"
                ? query.get("accessPerson") || undefined
                : undefined,
            accessAssignmentId:
              query.get("section") === "assignments"
                ? query.get("accessAssignment") || undefined
                : undefined,
            accessGrantId: ["security", "groups"].includes(
              query.get("section") || "",
            )
              ? query.get("accessGrant") || undefined
              : undefined,
            returnAccessPersonId: [
              "assignments",
              "security",
              "groups",
            ].includes(query.get("section") || "")
              ? query.get("returnAccessPerson") || undefined
              : undefined,
          }
        : {}),
      listDimensionId:
        candidate === "lists"
          ? metadataRouteIdentifier(query.get("listDimension"))
          : undefined,
      memberListId:
        candidate === "lists" && query.getAll("memberList").length === 1
          ? artifactRouteIdentifier(query.get("memberList"))
          : undefined,
      memberListReturnView:
        candidate === "lists" &&
        ["returnView", "returnViewDigest", "returnRead"].every(
          (key) => query.getAll(key).length === 1,
        ) &&
        artifactRouteIdentifier(query.get("returnView")) &&
        /^[0-9a-f]{64}$/.test(query.get("returnViewDigest") || "") &&
        ["own", "stored"].includes(query.get("returnRead") || "")
          ? {
              viewId: query.get("returnView")!,
              viewDigest: query.get("returnViewDigest")!,
              analyticalRead: {
                semantics: query.get("returnRead") as "own" | "stored",
              },
            }
          : undefined,
      taskId:
        candidate === "monitor" && query.get("section") === "calculations"
          ? undefined
          : query.get("task") || undefined,
      calculationRunId:
        candidate === "monitor" &&
        query.get("section") === "calculations" &&
        /^[a-f0-9]{32}$/.test(query.get("run") || "")
          ? query.get("run")!
          : undefined,
      returnTaskId: query.get("returnTask") || undefined,
      pendingTaskId:
        query.get("pendingTask")?.trim() &&
        /^[^\u0000-\u001f\u007f]{1,500}$/.test(query.get("pendingTask")!)
          ? query.get("pendingTask")!
          : undefined,
      viewId: query.get("view") || undefined,
      viewDigest,
      ruleId:
        candidate === "rules" &&
        resolveWorkspaceSection("rules", query.get("section") || undefined) ===
          "rules" &&
        query.getAll("rule").length === 1 &&
        ![
          "artifactKind",
          "artifactId",
          "artifactStateToken",
          "artifactDigest",
          "artifactVersion",
        ].some((key) => query.has(key))
          ? artifactRouteIdentifier(query.get("rule"))
          : undefined,
      artifactKind:
        artifactKind === "ApplicationRule" ||
        artifactKind === "CalculatedMember" ||
        artifactKind === "ApplicationSequence" ||
        artifactKind === "ApplicationSchedule"
          ? artifactKind
          : undefined,
      artifactId: artifactRouteIdentifier(query.get("artifactId")),
      artifactVersion:
        Number.isSafeInteger(rawArtifactVersion) && rawArtifactVersion > 0
          ? rawArtifactVersion
          : undefined,
      artifactStateToken: /^[0-9a-f]{64}$/.test(rawArtifactStateToken)
        ? rawArtifactStateToken
        : undefined,
      artifactDigest: /^[0-9a-f]{64}$/.test(rawArtifactDigest)
        ? rawArtifactDigest
        : undefined,
      occurrenceId:
        query.get("occurrence") || query.get("returnOccurrence") || undefined,
      activityId:
        query.get("activity") || query.get("returnActivity") || undefined,
    } as WorkFocus,
  };
}

function initials(value?: string) {
  return (value || "?").slice(0, 1).toLocaleUpperCase();
}

function artifactRouteIdentifier(value: string | null | undefined) {
  return value && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(value)
    ? value
    : undefined;
}

function sessionIdentityKey(identity: SessionIdentity | null) {
  return identity?.identityBinding ?? "anonymous";
}

type PlatformAccess =
  | {
      state: "granted";
      catalog: Awaited<ReturnType<typeof readPlatformCatalog>>;
    }
  | { state: "denied" | "unavailable" };

async function readPlatformAccess(
  signal: AbortSignal,
  identityBinding: string,
): Promise<PlatformAccess> {
  try {
    const catalog = await readPlatformCatalog(signal, identityBinding);
    if (
      catalog?.languageVersion !== 2 ||
      !catalog.functions ||
      typeof catalog.functions !== "object" ||
      Array.isArray(catalog.functions) ||
      (catalog.authorized !== undefined &&
        typeof catalog.authorized !== "boolean")
    )
      return { state: "unavailable" };
    return catalog.authorized === false
      ? { state: "denied" }
      : { state: "granted", catalog };
  } catch (reason: unknown) {
    if (reason instanceof ApiError) {
      // The platform catalogue reports a confirmed denial as authorized: false.
      // A transport refusal leaves the current grant unconfirmed.
      if (
        reason.kind === "authorization" ||
        reason.kind === "request" ||
        reason.kind === "capacity"
      )
        return { state: "unavailable" };
    }
    throw reason;
  }
}

function validateApplicationCatalog(value: ApplicationCatalog) {
  const access = value?.applicationAccess;
  const revisions = value?.revisions;
  if (
    !access ||
    (access.authorizationModel === "group_assignments"
      ? access.role !== "Assigned" ||
        !Array.isArray(access.roles) ||
        !access.roles.every(
          (role) => typeof role === "string" && role.trim().length > 0,
        )
      : (access.authorizationModel !== undefined &&
          access.authorizationModel !== "legacy") ||
        !["Reader", "Editor", "Administrator"].includes(access.role)) ||
    typeof access.workspaceAdministrator !== "boolean" ||
    (value.workspaceFunctions !== undefined &&
      (!Array.isArray(value.workspaceFunctions) ||
        !value.workspaceFunctions.every(
          (name) => typeof name === "string" && name.length > 0,
        ))) ||
    (value.accessContext !== undefined &&
      (typeof value.accessContext !== "string" ||
        !/^[0-9a-f]{64}$/.test(value.accessContext))) ||
    (value.metadataReadContext !== undefined &&
      (typeof value.metadataReadContext !== "string" ||
        !/^[0-9a-f]{64}$/.test(value.metadataReadContext))) ||
    !value.functions ||
    typeof value.functions !== "object" ||
    Array.isArray(value.functions) ||
    !Array.isArray(value.enabledCapabilities) ||
    !value.enabledCapabilities.every(
      (capability) => typeof capability === "string",
    ) ||
    !revisions ||
    ![
      revisions.metadata,
      revisions.data,
      revisions.policy,
      revisions.security,
      revisions.commit,
    ].every((revision) => Number.isSafeInteger(revision) && revision >= 0)
  )
    throw new ApiError(502, "INVALID_APPLICATION_CATALOG", undefined, true);
  return value;
}

function AppIcon() {
  return (
    <img className="brand-mark" src={brandMark} alt="" aria-hidden="true" />
  );
}

export function App() {
  const initialRoute = useMemo(readPresentationRoute, []);
  const [applications, setApplications] = useState<ApplicationSummary[]>([]);
  const [selected, setSelected] = useState(initialRoute.applicationIndex);
  const [identity, setIdentity] = useState<SessionIdentity | null>(null);
  const identityKey = sessionIdentityKey(identity);
  setDraftIdentity(identityKey);
  const identityRef = useRef<SessionIdentity | null>(null);
  const [pendingIdentity, setPendingIdentity] =
    useState<SessionIdentity | null>(null);
  const [catalogSnapshot, setCatalogSnapshot] = useState<{
    scope: string;
    value: ApplicationCatalog;
  } | null>(null);
  const [catalogError, setCatalogError] = useState<{
    scope: string;
    message: string;
    denied: boolean;
  } | null>(null);
  const [catalogCheck, setCatalogCheck] = useState<{
    scope: string;
    request: AbortController;
    blocking: boolean;
  } | null>(null);
  const [platformAccess, setPlatformAccess] = useState<PlatformAccess | null>(
    null,
  );
  const platformCatalog =
    platformAccess?.state === "granted" ? platformAccess.catalog : null;
  const [page, setPage] = useState<Page>(initialRoute.page);
  const [workFocus, setWorkFocus] = useState<WorkFocus>(initialRoute.focus);
  const [collapsed, setCollapsed] = useState(
    () =>
      typeof window !== "undefined" &&
      Boolean(window.matchMedia?.("(max-width: 950px)").matches),
  );
  const [mobileViewport, setMobileViewport] = useState(() =>
    Boolean(window.matchMedia?.("(max-width: 650px)").matches),
  );
  const mobileNavigationOpen = mobileViewport && !collapsed;
  const mobileNavigationOpenRef = useRef(mobileNavigationOpen);
  mobileNavigationOpenRef.current = mobileNavigationOpen;
  const sidebarToggleRef = useRef<HTMLButtonElement | null>(null);
  const sidebarCloseRef = useRef<HTMLButtonElement | null>(null);
  const sidebarOpeningFocus = useRef(false);
  const sidebarReturningFocus = useRef(false);
  const collapseSidebar = useCallback(() => {
    if (mobileNavigationOpenRef.current) sidebarReturningFocus.current = true;
    else if (document.activeElement?.closest(".sidebar"))
      sidebarToggleRef.current?.focus();
    setCollapsed(true);
  }, []);
  const [accountOpen, setAccountOpen] = useState(false);
  const accountButtonRef = useRef<HTMLButtonElement | null>(null);
  const accountCardRef = useRef<HTMLElement | null>(null);
  const [copyStatus, setCopyStatus] = useState("");
  const copyStatusTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const searchButtonRef = useRef<HTMLButtonElement | null>(null);
  const routeDestinationFocus = useRef(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [applicationDetailsRoute, setApplicationDetailsRoute] = useState<
    string | null
  >(null);
  const applicationDetailsButton = useRef<HTMLButtonElement | null>(null);
  const applicationDetailsReturn = useRef<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [browserLifecycle, setBrowserLifecycleState] =
    useState<BrowserLifecycleSnapshot>(browserLifecycleSnapshot);
  const [directorySessionOutcome, setDirectorySessionOutcome] = useState<{
    owner: string;
    title: string;
  } | null>(null);
  const onSessionEndedAfterDirectoryChange = useCallback(
    (title: string) => {
      if (
        identityRef.current &&
        sessionIdentityKey(identityRef.current) === identityKey &&
        browserLifecycleSnapshot().state === "expired"
      )
        setDirectorySessionOutcome({ owner: identityKey, title });
    },
    [identityKey],
  );
  const [unsavedWork, setUnsavedWorkState] =
    useState<UnsavedWorkItem[]>(unsavedWorkSnapshot);
  const [discardPromptOpen, setDiscardPromptOpen] = useState(false);
  const discardDialogRef = useRef<HTMLElement | null>(null);
  const discardTriggerRef = useRef<{
    element: HTMLElement;
    mobileNavigation: boolean;
  } | null>(null);
  // Focus follows the committed inert boundary, never the covered Menu button.
  useLayoutEffect(() => {
    if (discardPromptOpen) return;
    if (mobileNavigationOpen && sidebarOpeningFocus.current) {
      sidebarOpeningFocus.current = false;
      sidebarCloseRef.current?.focus();
    } else if (!mobileNavigationOpen && sidebarReturningFocus.current) {
      sidebarReturningFocus.current = false;
      sidebarToggleRef.current?.focus();
    }
  }, [mobileNavigationOpen, discardPromptOpen]);
  const [releaseAvailable, setReleaseAvailable] = useState(false);
  const runtimeBuild = useRef<string | null>(null);
  const pendingTransition = useRef<null | (() => void)>(null);
  const pendingAbandonRecovery = useRef(false);
  const pendingDiscardDestination = useRef<DiscardDestination>("continue");
  const discardPrompt = describeDiscard(
    unsavedWork,
    pendingDiscardDestination.current,
  );
  const routeHistoryIndex = useRef(
    Number.isSafeInteger(window.history.state?.openEpmNavigationIndex)
      ? (window.history.state.openEpmNavigationIndex as number)
      : 0,
  );
  const restoringHistory = useRef<string | null>(null);
  const afterHistoryRestore = useRef<null | (() => void)>(null);
  const approvedHistoryTarget = useRef<string | null>(null);
  const managedWorkspaceOnly =
    page === "applications" &&
    Boolean(workFocus.workspaceId) &&
    !workFocus.applicationId;
  const explicitApplication =
    !managedWorkspaceOnly &&
    Boolean(workFocus.workspaceId || workFocus.applicationId);
  const exactApplicationIndex = applications.findIndex(
    (item) =>
      item.workspaceId === workFocus.workspaceId &&
      item.applicationId === workFocus.applicationId,
  );
  const usesApplicationContext =
    applicationScopedPage(page) || page === "applications";
  const selectedApplicationIndex = managedWorkspaceOnly
    ? -1
    : usesApplicationContext && explicitApplication
      ? exactApplicationIndex
      : selected;
  const app = applications[selectedApplicationIndex];
  const activeApplication = useRef(app);
  activeApplication.current = app;
  const applicationKey = app
    ? JSON.stringify([app.workspaceId, app.applicationId])
    : "";
  const catalogScope = JSON.stringify([identityKey, applicationKey]);
  const currentCatalog =
    catalogSnapshot?.scope === catalogScope ? catalogSnapshot.value : null;
  const workspaceUnavailable = Boolean(
    currentCatalog &&
      !applicationPageVisible(page, currentCatalog, workFocus.section),
  );
  const referenceRoute = JSON.stringify([
    catalogScope,
    page,
    presentationRouteHash(page, selected, workFocus),
  ]);
  // Monitor's task and job projections depend on current grants even when
  // the application, account and requested task in the URL stay the same.
  const referenceScope = workspaceUnavailable
    ? ""
    : currentCatalog
      ? JSON.stringify([
          referenceRoute,
          currentCatalog.accessContext,
          ...(page === "monitor"
            ? [
                currentCatalog.applicationAccess.role,
                currentCatalog.applicationAccess.workspaceAdministrator,
                currentCatalog.revisions.security,
                currentCatalog.revisions.policy,
                currentCatalog.revisions.schemaEpoch,
                currentCatalog.revisions.capability,
              ]
            : []),
        ])
      : referenceRoute;
  const activeReferenceScope = useRef(referenceScope);
  activeReferenceScope.current = referenceScope;
  const [resolvedReference, setResolvedReference] = useState<{
    scope: string;
    context: ResolvedReferenceContext | null;
  }>({ scope: "", context: null });
  const onReferenceContextChange = useCallback(
    (context: ResolvedReferenceContext | null) => {
      if (activeReferenceScope.current !== referenceScope) return;
      setResolvedReference({ scope: referenceScope, context });
    },
    [referenceScope],
  );
  const onViewContextChange = useCallback(
    (context: SavedViewContext | null) => {
      onReferenceContextChange(
        context
          ? {
              target: { kind: "savedView", viewId: context.viewId },
              observed: { viewDigest: context.viewDigest },
              analyticalRead: context.analyticalRead,
            }
          : null,
      );
    },
    [onReferenceContextChange],
  );
  const onSavedView = useCallback(
    (view: Pick<SavedViewContext, "viewId" | "analyticalRead">) => {
      if (
        activeReferenceScope.current !== referenceScope ||
        page !== "grid" ||
        !app ||
        (workFocus.viewId && workFocus.viewId !== view.viewId)
      )
        return false;
      // Canonicalize only the editor's confirmed, adopted save. Preserve the
      // work return even when New/Save as left the original saved target.
      const handoff: ReferenceHandoff = workFocus.referenceHandoff
        ? {
            ...workFocus.referenceHandoff,
            target: { kind: "savedView", viewId: view.viewId },
            observed: {},
            analyticalRead: view.analyticalRead,
          }
        : {
            format: "openepm.reference-handoff/v1",
            scope: {
              workspaceId: app.workspaceId,
              applicationId: app.applicationId,
            },
            origin: workReturn(workFocus),
            target: { kind: "savedView", viewId: view.viewId },
            observed: {},
            analyticalRead: view.analyticalRead,
            returnTo: workReturn(workFocus),
            pendingOperation: pendingWorkOperation(workFocus),
          };
      const destination = referenceDestination(handoff);
      setWorkFocus({
        ...handoff.scope,
        ...destination.focus,
        referenceHandoff: handoff,
      });
      return true;
    },
    [referenceScope, page, workFocus, app],
  );
  const onTaskContextChange = useCallback(
    (taskId: string | null) => {
      onReferenceContextChange(
        taskId
          ? {
              target: { kind: "task", taskId },
              observed: {},
            }
          : null,
      );
    },
    [onReferenceContextChange],
  );
  const currentReferenceContext =
    currentCatalog &&
    !workspaceUnavailable &&
    resolvedReference.scope === referenceScope
      ? resolvedReference.context
      : null;
  useEffect(() => {
    if (workspaceUnavailable)
      setResolvedReference({ scope: "", context: null });
  }, [workspaceUnavailable]);
  const returnWork = workReturn(workFocus);
  const referencedOperation = pendingWorkOperation(workFocus);
  const currentReference = useMemo(() => {
    if (!app || !currentReferenceContext) return null;
    const incoming = workFocus.referenceHandoff;
    const workflowOrigin = workFocus.occurrenceId
      ? {
          kind: "workflowActivity" as const,
          occurrenceId: workFocus.occurrenceId,
          ...(workFocus.activityId ? { activityId: workFocus.activityId } : {}),
        }
      : null;
    const taskOrigin = workFocus.returnTaskId
      ? {
          kind: "task" as const,
          taskId: workFocus.returnTaskId,
        }
      : null;
    try {
      return parseReferenceHandoff({
        format: "openepm.reference-handoff/v1",
        scope: {
          workspaceId: app.workspaceId,
          applicationId: app.applicationId,
        },
        origin: incoming?.origin || taskOrigin || workflowOrigin,
        returnTo: incoming?.returnTo || taskOrigin || workflowOrigin,
        pendingOperation: pendingWorkOperation(workFocus),
        ...currentReferenceContext,
      });
    } catch {
      // A malformed legacy origin must not crash the workspace or disappear
      // from an apparently exact handoff. The ordinary page remains usable.
      return null;
    }
  }, [
    app?.workspaceId,
    app?.applicationId,
    currentReferenceContext,
    workFocus,
  ]);
  const activeCatalogScope = useRef(catalogScope);
  activeCatalogScope.current = catalogScope;
  const shell = useRef<HTMLDivElement>(null);
  const recoveryDialog = useRef<HTMLDialogElement>(null);
  const mainContent = useRef<HTMLElement>(null);
  const refreshFocus = useRefreshFocus();
  const catalogVisit = useRef<{
    latest: {
      controller: AbortController;
      result: Promise<ApplicationCatalog>;
    } | null;
  } | null>(null);
  useLayoutEffect(() => {
    // A result belongs to this visit. Returning while another application is
    // still loading requires a fresh check even if the earlier scope matches.
    const visit: NonNullable<typeof catalogVisit.current> = { latest: null };
    catalogVisit.current = visit;
    setCatalogSnapshot(null);
    setCatalogError(null);
    setCatalogCheck(null);
    refreshFocus.cancel();
    return () => {
      catalogVisit.current = null;
      visit.latest?.controller.abort();
    };
  }, [catalogScope]);
  const refreshApplicationCatalog = useCallback(
    async (
      signal?: AbortSignal,
      background = false,
      onPublish?: (catalog: ApplicationCatalog) => void,
    ) => {
      if (!app)
        throw new Error("Select an application before refreshing its context.");
      const requestedScope = catalogScope;
      const visit = catalogVisit.current;
      if (!visit)
        throw new DOMException("Application context changed", "AbortError");
      const assertVisit = () => {
        signal?.throwIfAborted();
        if (
          catalogVisit.current !== visit ||
          activeCatalogScope.current !== requestedScope
        )
          throw new DOMException("Application context changed", "AbortError");
      };
      assertVisit();
      const request = new AbortController();
      if (!background) refreshFocus.capture();
      setCatalogCheck((current) => ({
        scope: requestedScope,
        request,
        // A background check cannot reopen an explicit, still pending check.
        blocking:
          !background ||
          Boolean(current?.scope === requestedScope && current.blocking),
      }));
      const abort = () => request.abort();
      signal?.addEventListener("abort", abort, { once: true });
      setCatalogError((previous) =>
        previous?.scope === requestedScope && previous.denied ? null : previous,
      );
      const assertRequest = () => {
        request.signal.throwIfAborted();
        assertVisit();
      };
      const scope = {
        workspaceId: app.workspaceId,
        applicationId: app.applicationId,
      };
      const load = async () => {
        try {
          const value = validateApplicationCatalog(
            await readCatalog(scope, request.signal),
          );
          assertRequest();
          refreshFocus.capture(true);
          setCatalogSnapshot((previous) =>
            // Authority was freshly checked above. Preserve the object only
            // when the entire validated response is unchanged, so workspaces
            // do not discard their loaded data during a healthy idle check.
            previous?.scope === requestedScope &&
            JSON.stringify(previous.value) === JSON.stringify(value)
              ? previous
              : { scope: requestedScope, value },
          );
          // Publish matching workspace data in the same synchronous update.
          // Only this current request may invoke the callback; overtaken reads
          // follow the latest result without publishing their staged records.
          onPublish?.(value);
          setCatalogError(null);
          return value;
        } catch (reason: unknown) {
          assertRequest();
          if (reason instanceof DOMException && reason.name === "AbortError")
            throw reason;
          const denied = isApplicationAccessDenied(reason);
          if (denied) {
            refreshFocus.cancel();
            setCatalogSnapshot(null);
          }
          setCatalogError({
            scope: requestedScope,
            denied,
            message:
              reason instanceof Error
                ? reason.message
                : "CATALOG_REQUEST_FAILED",
          });
          throw reason;
        } finally {
          signal?.removeEventListener("abort", abort);
          setCatalogCheck((current) =>
            current?.request === request ? null : current,
          );
        }
      };
      // Only the latest request can update the catalogue or the tab lifecycle.
      visit.latest?.controller.abort();
      const loaded = { controller: request, result: load() };
      visit.latest = loaded;
      // A reconnect overtaken by another read must wait for that read before
      // reopening the shell. An older response carries no current authority.
      let observed = loaded;
      for (;;) {
        try {
          const value = await observed.result;
          assertVisit();
          if (observed === visit.latest) return value;
        } catch (reason) {
          assertVisit();
          if (observed === visit.latest) throw reason;
        }
        observed = visit.latest;
      }
    },
    [app?.workspaceId, app?.applicationId, catalogScope, refreshFocus],
  );
  const currentCatalogRefresh = useRef<typeof refreshApplicationCatalog | null>(
    null,
  );
  currentCatalogRefresh.current = app ? refreshApplicationCatalog : null;
  const activeWorkspaceSection = isWorkspaceArea(page)
    ? workspaceSections[page].find(
        (item) =>
          item.id ===
          resolveWorkspaceSection(
            page,
            workFocus.section,
            workFocus.artifactKind,
          ),
      )
    : undefined;
  const activeCatalogError =
    catalogError?.scope === catalogScope ? catalogError : null;
  const catalogAccessDenied =
    applicationScopedPage(page) && Boolean(activeCatalogError?.denied);
  const awaitingApplicationCatalog =
    applicationScopedPage(page) && Boolean(app) && !currentCatalog;
  const checkingApplicationCatalog = Boolean(
    applicationScopedPage(page) &&
      currentCatalog &&
      catalogCheck?.blocking &&
      catalogCheck?.scope === catalogScope,
  );
  const catalogRefreshFailed = Boolean(
    applicationScopedPage(page) &&
      currentCatalog &&
      activeCatalogError &&
      !activeCatalogError.denied,
  );
  const blocked =
    Boolean(pendingIdentity) ||
    checkingApplicationCatalog ||
    catalogRefreshFailed ||
    lifecycleBlocksWorkspace(browserLifecycle.state);
  const applicationDetailsOpen =
    Boolean(app) && !blocked && applicationDetailsRoute === referenceRoute;
  const workspaceModalOpen = searchOpen || helpOpen || applicationDetailsOpen;
  refreshFocus.configure({
    scope: catalogScope,
    route: referenceRoute,
    root: shell,
    fallback: mainContent,
    blockingRoot: recoveryDialog,
    ready:
      !blocked && !catalogCheck && !workspaceModalOpen && !discardPromptOpen,
  });
  useEffect(() => {
    setApplicationDetailsRoute(null);
  }, [blocked, referenceRoute]);
  useLayoutEffect(() => {
    if (applicationDetailsOpen || !applicationDetailsReturn.current) return;
    const sameRoute = applicationDetailsReturn.current === referenceRoute;
    applicationDetailsReturn.current = null;
    if (!blocked && sameRoute) {
      // CSS can hide the rail before its media-query change event reaches React.
      const target =
        collapsed && window.matchMedia?.("(max-width: 650px)").matches
          ? sidebarToggleRef.current
          : applicationDetailsButton.current;
      target?.focus();
    }
  }, [
    applicationDetailsOpen,
    blocked,
    referenceRoute,
    mobileViewport,
    collapsed,
  ]);
  const currentCatalogError =
    catalogAccessDenied || awaitingApplicationCatalog || catalogRefreshFailed
      ? ""
      : activeCatalogError?.message;
  const metadataNavigationScope =
    currentCatalog &&
    applicationPageVisible("metadata", currentCatalog) &&
    Object.hasOwn(currentCatalog.functions, "metadata.dimension.list")
      ? JSON.stringify([
          catalogScope,
          currentCatalog.accessContext,
          currentCatalog.applicationAccess,
          currentCatalog.revisions.security,
          currentCatalog.revisions.policy,
          currentCatalog.revisions.schemaEpoch,
          currentCatalog.revisions.capability,
        ])
      : null;
  const activeMetadataNavigation = useRef(metadataNavigationScope);
  activeMetadataNavigation.current = metadataNavigationScope;
  const [metadataDimensionState, setMetadataDimensionState] = useState<{
    scope: string;
    metadataRevision: number;
    dimensions: MetadataNavigationDimension[];
  } | null>(null);
  const metadataDimensions =
    metadataDimensionState &&
    metadataDimensionState.scope === metadataNavigationScope &&
    metadataDimensionState.metadataRevision >=
      (currentCatalog?.revisions.metadata ?? 0)
      ? metadataDimensionState.dimensions
      : [];
  const onMetadataDimensionsChange = useCallback(
    (
      dimensions: MetadataNavigationDimension[],
      metadataRevision: number | null,
    ) => {
      if (
        !metadataNavigationScope ||
        activeMetadataNavigation.current !== metadataNavigationScope
      )
        return;
      if (metadataRevision === null) {
        setMetadataDimensionState(null);
        return;
      }
      setMetadataDimensionState((previous) =>
        previous?.scope === metadataNavigationScope &&
        previous.metadataRevision > metadataRevision
          ? previous
          : { scope: metadataNavigationScope, metadataRevision, dimensions },
      );
    },
    [metadataNavigationScope],
  );
  useEffect(() => {
    setMetadataDimensionState((current) =>
      current?.scope === metadataNavigationScope ? current : null,
    );
  }, [metadataNavigationScope]);
  useEffect(() => {
    if (
      page !== "metadata" ||
      workFocus.dimensionId ||
      !workFocus.metadataSection ||
      ["dimensions", "access", "reference"].includes(workFocus.metadataSection)
    )
      return;
    const first =
      metadataDimensions.find((dimension) => dimension.status === "Active") ||
      metadataDimensions[0];
    if (first)
      setWorkFocus((current) => ({
        ...current,
        dimensionId: first.dimension_id,
      }));
  }, [
    page,
    workFocus.dimensionId,
    workFocus.metadataSection,
    metadataDimensions,
  ]);

  useEffect(
    () =>
      subscribeBrowserLifecycle((current) => {
        // Remember focus before the shell becomes inert. Session verification
        // awaits identity before a catalog check can capture this control.
        if (lifecycleBlocksWorkspace(current.state)) refreshFocus.capture();
        setBrowserLifecycleState(current);
        if (current.state !== "expired") setDirectorySessionOutcome(null);
      }),
    [],
  );
  useEffect(() => subscribeUnsavedWork(setUnsavedWorkState), []);

  useEffect(() => {
    const guard = (event: BeforeUnloadEvent) => {
      if (unsavedWorkSnapshot().length === 0) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, []);

  useEffect(() => {
    let active = true;
    const controllers = new Set<AbortController>();
    const check = () => {
      const controller = new AbortController();
      controllers.add(controller);
      readRuntime(controller.signal)
        .then((runtime) => {
          if (!active) return;
          const current = runtimeBuildFingerprint(runtime.build);
          if (runtimeBuild.current === null) runtimeBuild.current = current;
          else if (runtimeBuild.current !== current) setReleaseAvailable(true);
        })
        .catch(() => undefined)
        .finally(() => controllers.delete(controller));
    };
    const visible = () => {
      if (document.visibilityState === "visible") check();
    };
    check();
    const timer = window.setInterval(check, 60_000);
    window.addEventListener("online", check);
    document.addEventListener("visibilitychange", visible);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("online", check);
      document.removeEventListener("visibilitychange", visible);
      for (const controller of controllers) controller.abort();
    };
  }, []);

  useEffect(() => {
    let pending: AbortController | undefined;
    const revalidate = async ({
      background = false,
      broadcast = true,
    }: BrowserRevalidationOptions = {}) => {
      // Timer and focus events must not restart an in-flight session check.
      if (background && pending) return;
      const startingState = browserLifecycleSnapshot().state;
      if (background && startingState !== "authenticated") return;
      pending?.abort();
      const controller = new AbortController();
      pending = controller;
      const { signal } = controller;
      try {
        const session = await readSession(signal);
        signal.throwIfAborted();
        const previous = identityRef.current;
        const sameIdentity =
          sessionIdentityKey(previous) === sessionIdentityKey(session);
        if (!sameIdentity && previous)
          setBrowserLifecycle("revalidating", "identity-changed");
        if (!sameIdentity && previous && unsavedWorkSnapshot().length > 0) {
          setPendingIdentity(session);
          return;
        }
        if (sameIdentity) {
          setPendingIdentity(null);
          const requestedScope = activeCatalogScope.current;
          const requestedVisit = catalogVisit.current;
          try {
            await currentCatalogRefresh.current?.(signal, background);
          } catch (reason: unknown) {
            signal.throwIfAborted();
            const authorizationDenied = isApplicationAccessDenied(reason);
            const changedApplication =
              reason instanceof DOMException &&
              reason.name === "AbortError" &&
              (requestedScope !== activeCatalogScope.current ||
                requestedVisit !== catalogVisit.current);
            if (!authorizationDenied && !changedApplication) {
              if (
                ["authenticated", "revalidating"].includes(
                  browserLifecycleSnapshot().state,
                )
              )
                setBrowserLifecycle(
                  "unavailable",
                  "CATALOG_REVALIDATION_FAILED",
                );
              return;
            }
          }
        }
        const [discovered, platform] = await Promise.all([
          listApplications(signal, session.identityBinding),
          readPlatformAccess(signal, session.identityBinding),
        ]);
        signal.throwIfAborted();
        const active = activeApplication.current;
        const activeIndex =
          sameIdentity && active
            ? discovered.findIndex(
                (entry) =>
                  entry.workspaceId === active.workspaceId &&
                  entry.applicationId === active.applicationId,
              )
            : -1;
        if (!sameIdentity) {
          // A returning identity must start from freshly verified projections.
          catalogVisit.current?.latest?.controller.abort();
          setCatalogSnapshot(null);
          setCatalogError(null);
          setAccountOpen(false);
          setSearchOpen(false);
          setNotificationsOpen(false);
        }
        setApplications(discovered);
        setPlatformAccess(platform);
        setSelected((index) =>
          previous || index >= discovered.length
            ? Math.max(0, activeIndex)
            : index,
        );
        identityRef.current = session;
        adoptBrowserIdentity(session);
        setIdentity(session);
        setPendingIdentity(null);
        setBrowserLifecycle(
          "authenticated",
          undefined,
          broadcast && (!sameIdentity || startingState === "expired"),
        );
        setError("");
      } catch (reason: unknown) {
        if (
          !signal.aborted &&
          !(reason instanceof DOMException && reason.name === "AbortError")
        ) {
          const lifecycle = browserLifecycleSnapshot().state;
          if (
            lifecycle === "bootstrapping" ||
            lifecycle === "revalidating" ||
            lifecycle === "authenticated"
          )
            setBrowserLifecycle(
              "unavailable",
              "SESSION_CONTEXT_REVALIDATION_FAILED",
            );
          setError(reason instanceof Error ? reason.message : "REQUEST_FAILED");
        }
      } finally {
        if (pending === controller) {
          pending = undefined;
          if (!signal.aborted) setLoading(false);
          controller.abort();
        }
      }
    };
    const uninstall = installConnectivityLifecycle(
      (options) => void revalidate(options),
    );
    const cancelBlockedRefresh = subscribeBrowserLifecycle(({ state }) => {
      if (state === "offline" || state === "expired") pending?.abort();
    });
    void revalidate();
    return () => {
      cancelBlockedRefresh();
      uninstall();
      pending?.abort();
    };
  }, []);

  useEffect(() => {
    if (!accountOpen) return;
    const dismiss = (event: PointerEvent) => {
      const target = event.target as Node;
      if (
        accountButtonRef.current?.contains(target) ||
        accountCardRef.current?.contains(target)
      )
        return;
      setAccountOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [accountOpen]);

  useEffect(() => {
    if (applicationScopedPage(page) && app && !explicitApplication) {
      setWorkFocus((current) => ({
        ...current,
        workspaceId: app.workspaceId,
        applicationId: app.applicationId,
      }));
      return;
    }
    const route = presentationRouteHash(page, selected, workFocus);
    window.history.replaceState(
      {
        ...window.history.state,
        openEpmNavigationIndex: routeHistoryIndex.current,
      },
      "",
      route,
    );
  }, [
    page,
    selected,
    workFocus,
    app?.workspaceId,
    app?.applicationId,
    explicitApplication,
  ]);

  useEffect(() => {
    if (!workFocus.workspaceId || !workFocus.applicationId) return;
    const exactApplication = applications.findIndex(
      (item) =>
        item.workspaceId === workFocus.workspaceId &&
        item.applicationId === workFocus.applicationId,
    );
    if (exactApplication >= 0 && exactApplication !== selected)
      setSelected(exactApplication);
  }, [applications, selected, workFocus.workspaceId, workFocus.applicationId]);

  useEffect(() => {
    const restore = () => {
      if (restoringHistory.current) {
        if (window.location.hash === restoringHistory.current) {
          restoringHistory.current = null;
          const resume = afterHistoryRestore.current;
          afterHistoryRestore.current = null;
          resume?.();
        }
        return;
      }
      const route = readPresentationRoute();
      const requestedHash = window.location.hash;
      const previousHash = presentationRouteHash(page, selected, workFocus);
      if (requestedHash === previousHash) return;
      const requestedIndex = window.history.state?.openEpmNavigationIndex;
      const restoreRequestedRoute = () => {
        if (Number.isSafeInteger(requestedIndex))
          routeHistoryIndex.current = requestedIndex;
        setPage(route.page);
        setSelected(route.applicationIndex);
        setWorkFocus(route.focus);
      };
      if (approvedHistoryTarget.current === requestedHash) {
        approvedHistoryTarget.current = null;
        restoreRequestedRoute();
      } else if (unsavedWorkSnapshot().length > 0) {
        const delta = Number.isSafeInteger(requestedIndex)
          ? requestedIndex - routeHistoryIndex.current
          : 0;
        if (delta) {
          restoringHistory.current = previousHash;
          window.history.go(-delta);
          requestTransition(() => {
            const resume = () => {
              approvedHistoryTarget.current = requestedHash;
              window.history.go(delta);
            };
            if (restoringHistory.current) afterHistoryRestore.current = resume;
            else resume();
          }, true);
        } else {
          // Manually edited or externally supplied hash entries have no owned
          // history position. Restore the current URL before asking to leave.
          window.history.replaceState(
            {
              ...window.history.state,
              openEpmNavigationIndex: routeHistoryIndex.current,
            },
            "",
            previousHash,
          );
          requestTransition(() => {
            window.history.replaceState(
              {
                ...window.history.state,
                openEpmNavigationIndex: routeHistoryIndex.current,
              },
              "",
              requestedHash,
            );
            restoreRequestedRoute();
          }, true);
        }
      } else restoreRequestedRoute();
    };
    window.addEventListener("hashchange", restore);
    return () => window.removeEventListener("hashchange", restore);
  }, [page, selected, workFocus]);

  function requestTransition(
    transition: () => void,
    preserveDrafts = false,
    abandonRecovery = false,
    destination: DiscardDestination = "continue",
  ) {
    if (
      unsavedWorkSnapshot().length === 0 ||
      (preserveDrafts && canPreserveUnsavedWork())
    ) {
      transition();
      return;
    }
    const active = document.activeElement;
    discardTriggerRef.current =
      active instanceof HTMLElement
        ? {
            element: active.closest("#global-search-panel")
              ? (searchButtonRef.current ?? active)
              : active,
            mobileNavigation: mobileNavigationOpenRef.current,
          }
        : null;
    pendingTransition.current = transition;
    pendingAbandonRecovery.current = abandonRecovery;
    pendingDiscardDestination.current = destination;
    setDiscardPromptOpen(true);
  }

  useEffect(() => {
    if (!discardPromptOpen) return;
    const keyboard = (event: KeyboardEvent) => {
      const dialog = discardDialogRef.current;
      if (!dialog) return;
      if (event.key === "Escape") {
        event.preventDefault();
        pendingTransition.current = null;
        setDiscardPromptOpen(false);
        return;
      }
      if (event.key !== "Tab") return;
      const controls = Array.from(
        dialog.querySelectorAll<HTMLElement>(
          "button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])",
        ),
      );
      if (!controls.length) return;
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", keyboard);
    return () => {
      window.removeEventListener("keydown", keyboard);
      const trigger = discardTriggerRef.current;
      if (
        trigger?.element.isConnected &&
        document.activeElement === document.body
      ) {
        if (trigger.mobileNavigation && !mobileNavigationOpenRef.current)
          sidebarToggleRef.current?.focus();
        else trigger.element.focus();
      }
      discardTriggerRef.current = null;
    };
  }, [discardPromptOpen]);

  function navigationDestination(target: Page, focus: WorkFocus = {}) {
    return applicationScopedPage(target) && app
      ? {
          ...continuingWorkFocus(page, target, app, workFocus, focus),
          ...(target === "lists" &&
          page === "metadata" &&
          workFocus.dimensionId &&
          !Object.hasOwn(focus, "listDimensionId") &&
          (!focus.workspaceId || focus.workspaceId === app.workspaceId) &&
          (!focus.applicationId || focus.applicationId === app.applicationId)
            ? { listDimensionId: workFocus.dimensionId }
            : {}),
          ...(target === "grid" &&
          page === "monitor" &&
          !returnWork &&
          !workReturn(focus) &&
          (!focus.workspaceId || focus.workspaceId === app.workspaceId) &&
          (!focus.applicationId || focus.applicationId === app.applicationId) &&
          currentReferenceContext?.target.kind === "task"
            ? { returnTaskId: currentReferenceContext.target.taskId }
            : {}),
          ...focus,
          ...(target === "security" && !focus.section && currentCatalog
            ? { section: firstSecuritySection(currentCatalog.functions) }
            : {}),
          ...(target === "rules" &&
          !focus.section &&
          !focus.artifactKind &&
          currentCatalog &&
          (currentCatalog.applicationAccess.authorizationModel ===
            "group_assignments" ||
            currentCatalog.applicationAccess.role === "Reader")
            ? { section: ruleSectionsFor(currentCatalog.functions)[0]?.id }
            : {}),
          workspaceId: focus.workspaceId || app.workspaceId,
          applicationId: focus.applicationId || app.applicationId,
        }
      : focus;
  }

  function navigationHref(target: Page, focus: WorkFocus = {}) {
    return presentationRouteHash(
      target,
      selected,
      navigationDestination(target, focus),
    );
  }

  function navigate(
    target: Page,
    focus: WorkFocus = {},
    focusDestination = false,
  ) {
    const destination = navigationDestination(target, focus);
    if (
      target === page &&
      presentationRouteHash(target, selected, destination) ===
        presentationRouteHash(page, selected, workFocus)
    ) {
      if (window.matchMedia?.("(max-width: 950px)").matches) collapseSidebar();
      return;
    }
    const transition = () => {
      if (focusDestination) routeDestinationFocus.current = true;
      setAccountOpen(false);
      routeHistoryIndex.current += 1;
      window.history.pushState(
        { openEpmNavigationIndex: routeHistoryIndex.current },
        "",
        presentationRouteHash(target, selected, destination),
      );
      setWorkFocus(destination);
      setPage(target);
      if (window.matchMedia?.("(max-width: 950px)").matches) collapseSidebar();
    };
    requestTransition(transition, true);
  }

  function workspaceSectionFocus(section: string): WorkFocus {
    const origin = workReturn(workFocus);
    return {
      ...workFocus,
      section,
      // Deliberate section navigation leaves the exact incoming target while
      // retaining its explicit task/activity return destination.
      referenceHandoff: undefined,
      returnTaskId: origin?.kind === "task" ? origin.taskId : undefined,
      occurrenceId:
        origin?.kind === "workflowActivity" ? origin.occurrenceId : undefined,
      activityId:
        origin?.kind === "workflowActivity" ? origin.activityId : undefined,
      pendingTaskId: pendingWorkOperation(workFocus)?.taskId,
      artifactKind: undefined,
      artifactId: undefined,
      artifactVersion: undefined,
      artifactStateToken: undefined,
      artifactDigest: undefined,
      ruleId: undefined,
      memberListId: undefined,
      memberListReturnView:
        section === "lists" ? workFocus.memberListReturnView : undefined,
      accessPersonId: undefined,
      accessGrantId: undefined,
      accessAssignmentId: undefined,
      returnAccessPersonId: undefined,
    };
  }

  function navigateWorkspaceSection(section: string) {
    navigate(page, workspaceSectionFocus(section), true);
  }

  function navigateRuleLocation(ruleId?: string, replace = false) {
    const destination = navigationDestination("rules", {
      ...workspaceSectionFocus("rules"),
      ruleId,
    });
    // Restoring a tab-local selection only canonicalizes the current entry.
    // Deliberate selection/return uses the existing guarded browser history.
    if (replace) setWorkFocus(destination);
    else navigate("rules", destination);
  }

  function navigateMemberListLocation(memberListId?: string, replace = false) {
    const destination = navigationDestination("lists", {
      ...workspaceSectionFocus("lists"),
      memberListId,
    });
    if (replace) setWorkFocus(destination);
    else navigate("lists", destination);
  }

  function navigateMetadata(
    destination: MetadataDestination,
    focusDestination = false,
  ) {
    navigate(
      "metadata",
      {
        metadataSection: destination.section,
        dimensionId: destination.dimensionId,
        memberId: destination.memberId,
        relationshipId: destination.relationshipId,
        hierarchyId: Object.hasOwn(destination, "hierarchyId")
          ? destination.hierarchyId || undefined
          : destination.dimensionId === workFocus.dimensionId
            ? workFocus.hierarchyId
            : undefined,
      },
      focusDestination,
    );
  }

  function signOut() {
    requestTransition(
      () => {
        setAccountOpen(false);
        window.location.assign(browserLogoutPath());
      },
      false,
      true,
      "sign-out",
    );
  }

  function reloadRelease() {
    requestTransition(() => window.location.reload(), false, false, "reload");
  }

  useEffect(() => {
    const compact = window.matchMedia?.("(max-width: 950px)");
    const mobile = window.matchMedia?.("(max-width: 650px)");
    const adaptCompact = (event: MediaQueryListEvent) => {
      if (event.matches) collapseSidebar();
    };
    const adaptMobile = (event: MediaQueryListEvent) => {
      // Either direction ends the overlay before its Close control disappears.
      collapseSidebar();
      setMobileViewport(event.matches);
    };
    compact?.addEventListener?.("change", adaptCompact);
    mobile?.addEventListener?.("change", adaptMobile);
    // Zoom or resize can change the viewport after the initial render snapshot
    // but before these listeners attach. Reconcile after subscribing.
    if (compact?.matches) collapseSidebar();
    setMobileViewport(Boolean(mobile?.matches));
    return () => {
      compact?.removeEventListener?.("change", adaptCompact);
      mobile?.removeEventListener?.("change", adaptMobile);
    };
  }, [collapseSidebar]);

  useEffect(() => {
    if (!app) return;
    const controller = new AbortController();
    void refreshApplicationCatalog(controller.signal).catch(() => undefined);
    return () => controller.abort();
  }, [refreshApplicationCatalog]);

  const visibleApplicationPages = useMemo(
    () =>
      currentCatalog
        ? applicationPages.filter((item) =>
            applicationPageVisible(item.id, currentCatalog),
          )
        : [],
    [currentCatalog],
  );
  const activeDestination = destinationFor(page, workFocus.section);
  const visibleDestinations = applicationDestinations.flatMap((destination) => {
    const entry = applicationDestinationTarget(
      destination.pages,
      currentCatalog,
    );
    return entry ? [{ ...destination, ...entry }] : [];
  });
  const navigationGroups = applicationNavigationGroups
    .map((group) => ({
      label: group.label,
      items: group.ids.flatMap((id) =>
        visibleDestinations.filter((item) => item.id === id),
      ),
    }))
    .filter((group) => group.items.length > 0);
  const localDestinations: {
    label: string;
    target: Page;
    section?: string;
    active: boolean;
  }[] =
    activeDestination === "work"
      ? [
          {
            label: "My Work",
            target: "work",
            active:
              (page === "work" || page === "tasks") &&
              workFocus.section !== "decisions",
          },
          { label: "Workflows", target: "flows", active: page === "flows" },
          ...(applicationPageVisible("work", currentCatalog, "decisions")
            ? [
                {
                  label: "Decisions",
                  target: "work" as Page,
                  section: "decisions",
                  active: workFocus.section === "decisions",
                },
              ]
            : []),
        ]
      : activeDestination === "metadata"
        ? [
            {
              label: "Dimensions",
              target: "metadata",
              active: page === "metadata",
            },
            {
              label: "Member lists",
              target: "lists",
              active: page === "lists",
            },
          ]
        : activeDestination === "administration"
          ? [
              {
                label: "Access & policies",
                target: "security",
                active: page === "security",
              },
              {
                label: "Application state",
                target: "administration",
                active: page === "administration",
              },
            ]
          : activeDestination === "grid"
            ? [
                {
                  label: "Data views",
                  target: "grid",
                  active: page === "grid",
                },
                ...(Object.keys(currentCatalog?.functions || {}).some((name) =>
                  name.startsWith("facts.line-detail."),
                )
                  ? [
                      {
                        label: "Supporting detail",
                        target: "data" as Page,
                        section: "detail",
                        active: page === "data",
                      },
                    ]
                  : []),
              ]
            : activeDestination === "monitor"
              ? [
                  ...(currentCatalog?.applicationAccess.authorizationModel ===
                  "group_assignments"
                    ? [
                        {
                          label: "Calculation runs",
                          target: "monitor" as Page,
                          section: "calculations",
                          active:
                            page === "monitor" &&
                            (workFocus.section === "calculations" ||
                              (!workFocus.section &&
                                !workFocus.taskId &&
                                Boolean(
                                  currentCatalog.functions[
                                    "application.rule.run.list"
                                  ],
                                ))),
                        },
                        {
                          label: "Data changes",
                          target: "monitor" as Page,
                          section: "changes",
                          active:
                            page === "monitor" &&
                            (workFocus.section === "changes" ||
                              (!workFocus.section &&
                                (Boolean(workFocus.taskId) ||
                                  !currentCatalog.functions[
                                    "application.rule.run.list"
                                  ]))),
                        },
                      ]
                    : [
                        {
                          label: "Operations",
                          target: "monitor" as Page,
                          active: page === "monitor",
                        },
                      ]),
                  {
                    label: "Transfers",
                    target: "data",
                    section: "activity",
                    active: page === "data",
                  },
                ]
              : [];
  const permittedLocalDestinations = localDestinations.filter((item) =>
    applicationPageVisible(item.target, currentCatalog, item.section),
  );
  const currentWorkspaceSection = isWorkspaceArea(page)
    ? resolveWorkspaceSection(page, workFocus.section, workFocus.artifactKind)
    : undefined;
  const administrationDestinations: AdministrationDestination[] | undefined =
    activeDestination === "administration"
      ? [
          ...(applicationPageVisible("security", currentCatalog)
            ? securitySectionsFor(currentCatalog?.functions || {})
                .filter((item) => item.id !== "reference")
                .map((item) => ({
                  label: item.label,
                  href: navigationHref(
                    "security",
                    page === "security"
                      ? workspaceSectionFocus(item.id)
                      : { section: item.id },
                  ),
                  active:
                    page === "security" && currentWorkspaceSection === item.id,
                  group: "access" as const,
                  onNavigate: () =>
                    page === "security"
                      ? navigateWorkspaceSection(item.id)
                      : navigate("security", { section: item.id }, true),
                }))
            : []),
          ...(applicationPageVisible("administration", currentCatalog)
            ? [
                {
                  label: "Application state",
                  href: navigationHref("administration", {
                    section: "lifecycle",
                  }),
                  active:
                    page === "administration" &&
                    currentWorkspaceSection === "lifecycle",
                  group: "application" as const,
                  onNavigate: () =>
                    navigate("administration", { section: "lifecycle" }, true),
                },
              ]
            : []),
        ]
      : undefined;
  const notificationScope =
    app && currentCatalog
      ? JSON.stringify([
          identityKey,
          outcomeAuthorityKey(app, currentCatalog),
          currentCatalog.revisions.policy,
        ])
      : null;
  const visiblePrimary = useMemo(
    () => primary.filter((item) => item.id !== "server" || platformCatalog),
    [platformCatalog],
  );

  useEffect(() => {
    function shortcuts(event: KeyboardEvent) {
      if (
        blocked ||
        mobileNavigationOpenRef.current ||
        workspaceModalOpen ||
        discardPromptOpen
      )
        return;
      if (event.key === "Escape") {
        setSearchOpen(false);
        setNotificationsOpen(false);
        setAccountOpen(false);
        setHelpOpen(false);
        return;
      }
      if (
        event.key.toLowerCase() === "k" &&
        (event.metaKey || event.ctrlKey) &&
        !editableShortcutTarget(event.target)
      ) {
        event.preventDefault();
        setSearchOpen(true);
        setNotificationsOpen(false);
        setAccountOpen(false);
        setHelpOpen(false);
        return;
      }
      if (event.key === "?" && !editableShortcutTarget(event.target)) {
        event.preventDefault();
        setHelpOpen(true);
        setSearchOpen(false);
        setNotificationsOpen(false);
        setAccountOpen(false);
      }
    }
    window.addEventListener("keydown", shortcuts);
    return () => window.removeEventListener("keydown", shortcuts);
  }, [blocked, workspaceModalOpen, discardPromptOpen]);

  function chooseApplication(
    index: number,
    destination: Page = "overview",
    focusDestination = false,
    destinationSection?: string,
  ) {
    const target = applications[index];
    if (!target) return;
    if (
      index === selected &&
      page === destination &&
      (destination !== "applications" ||
        workFocus.section === destinationSection) &&
      app?.workspaceId === target.workspaceId &&
      app?.applicationId === target.applicationId
    )
      return;
    const destinationScope = {
      workspaceId: target.workspaceId,
      applicationId: target.applicationId,
      ...(destination === "applications" && destinationSection === "workspace"
        ? { section: "workspace" }
        : {}),
    };
    const transition = () => {
      if (focusDestination) routeDestinationFocus.current = true;
      routeHistoryIndex.current += 1;
      window.history.pushState(
        { openEpmNavigationIndex: routeHistoryIndex.current },
        "",
        presentationRouteHash(destination, index, destinationScope),
      );
      setSelected(index);
      setAccountOpen(false);
      setWorkFocus(destinationScope);
      setPage(destination);
    };
    requestTransition(transition, true);
  }

  async function applicationCreated(
    created: CreatedApplication,
    signal: AbortSignal,
    open: boolean,
  ) {
    const originIdentity = identityKey;
    const apps = await listApplications(signal);
    signal.throwIfAborted();
    if (sessionIdentityKey(identityRef.current) !== originIdentity)
      throw new DOMException("Identity changed", "AbortError");
    if (!open) {
      const previous = apps.findIndex(
        (item) =>
          item.workspaceId === app?.workspaceId &&
          item.applicationId === app?.applicationId,
      );
      setApplications(apps);
      setSelected(Math.max(0, previous));
      return;
    }
    const index = apps.findIndex(
      (item) =>
        item.workspaceId === created.workspaceId &&
        item.applicationId === created.applicationId,
    );
    if (index < 0)
      throw new Error(
        "The created application is not yet available in your application list. Refresh to try opening it again.",
      );
    setApplications(apps);
    setSelected(index);
    navigate("overview", {
      workspaceId: created.workspaceId,
      applicationId: created.applicationId,
    });
  }

  async function applicationDeleted(
    workspaceId: string,
    _applicationId: string,
  ) {
    const originIdentity = identityKey;
    const apps = await listApplications();
    if (sessionIdentityKey(identityRef.current) !== originIdentity)
      throw new DOMException("Identity changed", "AbortError");
    const index = Math.max(
      0,
      apps.findIndex((item) => item.workspaceId === workspaceId),
    );
    setApplications(apps);
    setSelected(index);
    navigate(
      "applications",
      apps[index]
        ? {
            workspaceId: apps[index].workspaceId,
            applicationId: apps[index].applicationId,
          }
        : undefined,
    );
  }

  function go(target: string) {
    if (
      primary.some((item) => item.id === target) ||
      applicationPages.some((item) => item.id === target)
    )
      navigate(target as Page, {}, true);
  }

  async function copyViewLink(references = false) {
    if (copyStatusTimer.current) clearTimeout(copyStatusTimer.current);
    setCopyStatus("");
    try {
      if (references && !currentReference) return;
      await navigator.clipboard.writeText(
        references
          ? JSON.stringify(currentReference, null, 2)
          : currentReference
            ? `${window.location.origin}${window.location.pathname}${referenceHandoffHash(currentReference)}`
            : page === "grid"
              ? `${window.location.origin}${window.location.pathname}${presentationRouteHash(
                  "grid",
                  selected,
                  {
                    workspaceId: app?.workspaceId,
                    applicationId: app?.applicationId,
                  },
                )}`
              : shareableViewUrl(window.location),
      );
      setCopyStatus(
        references
          ? "Client references copied."
          : page === "grid" && !currentReference
            ? "Page link copied. Unsaved or unresolved grid context is not included."
            : "Link copied",
      );
    } catch {
      setCopyStatus(
        references ? "Unable to copy client references" : "Unable to copy link",
      );
    }
    copyStatusTimer.current = setTimeout(() => {
      setCopyStatus("");
      copyStatusTimer.current = null;
    }, 2500);
  }

  function returnToOrigin() {
    if (!returnWork || !app || !currentCatalog) return;
    if (workFocus.referenceHandoff) {
      openReference(
        retargetReferenceHandoff(workFocus.referenceHandoff, returnWork),
      );
    } else {
      navigate(
        returnWork.kind === "task" ? "monitor" : "flows",
        {
          workspaceId: app.workspaceId,
          applicationId: app.applicationId,
          returnTaskId: undefined,
          pendingTaskId: undefined,
          ...(returnWork.kind === "task"
            ? {
                taskId: returnWork.taskId,
                occurrenceId: undefined,
                activityId: undefined,
              }
            : {
                occurrenceId: returnWork.occurrenceId,
                activityId: returnWork.activityId,
              }),
        },
        true,
      );
    }
  }

  function openRunView(
    view: Omit<SavedViewContext, "viewDigest"> & { viewDigest?: string },
  ) {
    if (!app || !currentCatalog) return;
    openReference({
      format: "openepm.reference-handoff/v1",
      scope: { workspaceId: app.workspaceId, applicationId: app.applicationId },
      origin:
        currentReference?.target || workFocus.referenceHandoff?.origin || null,
      target: { kind: "savedView", viewId: view.viewId },
      observed: view.viewDigest ? { viewDigest: view.viewDigest } : {},
      analyticalRead: view.analyticalRead,
      returnTo: workReturn(workFocus),
      pendingOperation: pendingWorkOperation(workFocus),
    });
  }

  function openReference(handoff: ReferenceHandoff) {
    const destination = referenceDestination(handoff);
    navigate(
      destination.page,
      { ...handoff.scope, ...destination.focus, referenceHandoff: handoff },
      true,
    );
  }

  useEffect(
    () => () => {
      if (copyStatusTimer.current) clearTimeout(copyStatusTimer.current);
    },
    [],
  );

  useLayoutEffect(() => {
    if (
      !routeDestinationFocus.current ||
      blocked ||
      workspaceModalOpen ||
      discardPromptOpen
    )
      return;
    routeDestinationFocus.current = false;
    mainContent.current?.focus({ preventScroll: true });
  }, [
    blocked,
    workspaceModalOpen,
    discardPromptOpen,
    page,
    selected,
    workFocus,
  ]);
  const monitorFocus = useRef<{
    element: HTMLElement;
    route: string;
    scope: string;
  } | null>(null);
  useLayoutEffect(() => {
    const previous = monitorFocus.current;
    if (!previous || previous.scope === referenceScope || blocked) return;
    monitorFocus.current = null;
    if (
      previous.route === referenceRoute &&
      !previous.element.isConnected &&
      document.activeElement === document.body &&
      !mobileNavigationOpen
    )
      mainContent.current?.focus({ preventScroll: true });
  }, [blocked, mobileNavigationOpen, referenceRoute, referenceScope]);
  const retry = () => window.dispatchEvent(new Event("online"));
  const applicationContextUnavailable = {
    kind: "unavailable" as const,
    title: "Application context unavailable",
    description:
      "Open EPM could not confirm current access to this application. Your drafts stay in this tab while the workspace is paused.",
    action: "Retry context check",
    perform: () => {
      routeDestinationFocus.current = true;
      retry();
    },
  };
  const confirmedDirectoryTitle =
    directorySessionOutcome?.owner === identityKey
      ? directorySessionOutcome.title
      : undefined;
  const blockedPresentation = pendingIdentity
    ? {
        kind: "identity" as const,
        title: "Identity changed",
        description:
          "This tab was opened by another identity. Its drafts and local recovery records cannot be transferred to the newly authenticated user. Unconfirmed requests may already have completed; clearing local recovery does not cancel them.",
        action: "Discard drafts and continue",
        perform: () => {
          discardUnsavedWork({ abandonRecovery: true });
          setPendingIdentity(null);
          retry();
        },
      }
    : browserLifecycle.state === "expired"
      ? {
          kind: "expired" as const,
          title:
            confirmedDirectoryTitle ||
            (browserLifecycle.reason === "IDENTITY_INACTIVE" ||
            browserLifecycle.reason === "IDENTITY_SESSION_REVOKED"
              ? "Your sign-in is no longer valid"
              : "Your session has timed out"),
          description:
            unsavedWork.length > 0
              ? "Your drafts and local recovery records are still held in this tab. Signing in again will discard them. Unconfirmed requests may already have completed; clearing local recovery does not cancel them."
              : confirmedDirectoryTitle
                ? "The change was saved. This session has ended; sign in again to continue."
                : "Sign in again to continue.",
          action:
            unsavedWork.length > 0
              ? "Discard drafts and sign in"
              : "Sign in again",
          perform: () => {
            discardUnsavedWork({ abandonRecovery: true });
            window.location.assign(browserLogoutPath());
          },
        }
      : browserLifecycle.state === "offline"
        ? {
            kind: "offline" as const,
            title: "You are offline",
            description:
              "Keep this tab open to retain your drafts. Reconnect to continue. If a change or run was interrupted, check its status before trying again.",
            action: "Retry connection",
            perform: retry,
          }
        : browserLifecycle.state === "unavailable"
          ? (catalogRefreshFailed &&
              browserLifecycle.reason !== "BROWSER_IDENTITY_CHANGED") ||
            browserLifecycle.reason === "CATALOG_REVALIDATION_FAILED"
            ? applicationContextUnavailable
            : {
                kind: "unavailable" as const,
                title:
                  browserLifecycle.reason === "BROWSER_IDENTITY_CHANGED"
                    ? "Check the signed-in account"
                    : "Open EPM is temporarily unavailable",
                description:
                  browserLifecycle.reason === "BROWSER_IDENTITY_CHANGED"
                    ? "The signed-in account changed while this tab was open. Drafts remain with their original account while Open EPM checks the current session."
                    : "Open EPM could not complete a request. Keep this tab open to retain your drafts, then retry the connection. If a change or run was interrupted, check its status before trying again.",
                action: "Retry connection",
                perform: retry,
              }
          : browserLifecycle.state === "revalidating"
            ? {
                kind: "revalidating" as const,
                title: "Revalidating your session",
                description:
                  "Open EPM is confirming your identity and current authority before interaction resumes.",
              }
            : checkingApplicationCatalog
              ? {
                  kind: "revalidating" as const,
                  title: "Checking the application context…",
                  description:
                    "Open EPM is confirming your current application access. Your drafts stay in this tab while the workspace is paused.",
                }
              : catalogRefreshFailed
                ? applicationContextUnavailable
                : null;

  const breadcrumbLink = (
    label: string,
    target: Page,
    focus: WorkFocus = {},
  ): BreadcrumbItem => ({
    label,
    href: navigationHref(target, focus),
    onNavigate: () => navigate(target, focus, true),
  });
  const breadcrumbItems: BreadcrumbItem[] = [
    applicationScopedPage(page)
      ? app
        ? breadcrumbLink(app.name, "overview")
        : breadcrumbLink("Applications", "applications")
      : breadcrumbLink("Open EPM", "home"),
  ];
  if (page === "metadata") {
    breadcrumbItems.push(breadcrumbLink("Model", "metadata"));
    if (
      workFocus.dimensionId &&
      !["dimensions", "reference"].includes(
        workFocus.metadataSection || "dimensions",
      )
    ) {
      breadcrumbItems.push(
        breadcrumbLink(
          metadataDimensions.find(
            (dimension) => dimension.dimension_id === workFocus.dimensionId,
          )?.name || workFocus.dimensionId,
          "metadata",
          {
            metadataSection: "members",
            dimensionId: workFocus.dimensionId,
            hierarchyId: workFocus.hierarchyId,
          },
        ),
      );
    }
    breadcrumbItems.push({
      label: metadataSectionLabels[workFocus.metadataSection || "dimensions"],
    });
  } else {
    const destination = applicationDestinations.find(
      (item) => item.id === activeDestination,
    );
    const currentLabel =
      (page === "work" || page === "tasks") && workFocus.section === "decisions"
        ? "Application decisions"
        : page === "applications" && workFocus.section === "workspace"
          ? "Workspace administration"
          : activeWorkspaceSection?.label || pageTitle(page);
    if (page === "applications" && workFocus.section === "workspace")
      breadcrumbItems.push(
        breadcrumbLink("Applications", "applications", {
          workspaceId: managedWorkspaceOnly
            ? workFocus.workspaceId
            : app?.workspaceId,
          applicationId: managedWorkspaceOnly ? undefined : app?.applicationId,
        }),
      );
    if (destination && destination.label !== currentLabel) {
      const entry = applicationDestinationTarget(
        destination.pages,
        currentCatalog,
      );
      breadcrumbItems.push(
        entry
          ? breadcrumbLink(destination.label, entry.target, {
              section: entry.section,
            })
          : { label: destination.label },
      );
    }
    if (
      activeWorkspaceSection &&
      pageTitle(page) !== currentLabel &&
      pageTitle(page) !== destination?.label &&
      !(
        page === "data" &&
        ["detail", "activity"].includes(workFocus.section || "")
      )
    )
      breadcrumbItems.push(breadcrumbLink(pageTitle(page), page));
    breadcrumbItems.push({ label: currentLabel });
  }

  return (
    <ViewMemoryProvider identity={identityKey}>
      <RefreshFocusProvider value={refreshFocus}>
        <WorkspaceInteractionContext.Provider value={blocked}>
          {blockedPresentation && (
            <BrowserStateScreen
              dialog={recoveryDialog}
              {...blockedPresentation}
              pending={pendingIdentity ? [] : unsavedWork}
            />
          )}
          <div
            ref={shell}
            className={collapsed ? "shell collapsed" : "shell"}
            inert={blocked || undefined}
            aria-hidden={blocked || undefined}
          >
            <a
              className="skip-link"
              href="#main-content"
              inert={mobileNavigationOpen || workspaceModalOpen || undefined}
            >
              Skip to main content
            </a>
            {mobileNavigationOpen && (
              <div className="sidebar-scrim" aria-hidden="true" />
            )}
            <aside
              className="sidebar"
              id="primary-navigation"
              role={
                mobileNavigationOpen && !discardPromptOpen
                  ? "dialog"
                  : undefined
              }
              aria-modal={
                mobileNavigationOpen && !discardPromptOpen ? true : undefined
              }
              aria-label={
                mobileNavigationOpen && !discardPromptOpen
                  ? "Application navigation"
                  : undefined
              }
              inert={
                workspaceModalOpen ||
                (mobileNavigationOpen && discardPromptOpen) ||
                undefined
              }
              onKeyDown={(event) => {
                if (!mobileNavigationOpen || discardPromptOpen) return;
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  collapseSidebar();
                  return;
                }
                if (event.key !== "Tab") return;
                const controls = Array.from(
                  event.currentTarget.querySelectorAll<HTMLElement>(
                    "button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])",
                  ),
                ).filter(
                  (control) =>
                    !control.closest("[hidden], [inert]") &&
                    getComputedStyle(control).display !== "none" &&
                    getComputedStyle(control).visibility !== "hidden",
                );
                const first = controls[0],
                  last = controls.at(-1);
                if (
                  first &&
                  last &&
                  ((event.shiftKey && document.activeElement === first) ||
                    (!event.shiftKey && document.activeElement === last))
                ) {
                  event.preventDefault();
                  event.stopPropagation();
                  (event.shiftKey ? last : first).focus();
                }
              }}
            >
              {!collapsed && (
                <button
                  className="sidebar-close"
                  ref={sidebarCloseRef}
                  type="button"
                  aria-label="Close sidebar"
                  onClick={collapseSidebar}
                >
                  Close <span aria-hidden="true">×</span>
                </button>
              )}
              <div className="brand">
                <AppIcon />
                <strong>Open EPM</strong>
              </div>
              <nav aria-label="Global navigation" className="global-nav">
                {visiblePrimary.map((item) => (
                  <button
                    key={item.id}
                    className={page === item.id ? "active" : ""}
                    aria-label={item.label}
                    aria-current={page === item.id ? "page" : undefined}
                    onClick={() => navigate(item.id)}
                  >
                    <UiIcon name={item.id} />
                    <b>{item.label}</b>
                  </button>
                ))}
              </nav>
              {app && (
                <div
                  className="application-context-region"
                  key={applicationKey}
                >
                  <div className="application-context-card">
                    <button
                      className="application-switcher"
                      aria-label={`Choose application; current Application ${app.name} ${app.workspaceName || app.workspaceId} ${app.workspaceId} / ${app.applicationId}`}
                      title={`${app.name} — ${app.workspaceName || app.workspaceId} (${app.workspaceId} / ${app.applicationId})`}
                      onClick={() => navigate("applications")}
                    >
                      <span className="app-glyph" aria-hidden="true">
                        {app.name.slice(0, 1)}
                      </span>
                      <span id="application-navigation-context">
                        <span className="application-context-label">
                          Application
                        </span>{" "}
                        <b>{app.name}</b>{" "}
                        <small className="application-workspace-name">
                          {app.workspaceName || app.workspaceId}
                        </small>{" "}
                        <small className="application-context-id">
                          <span className="sr-only">{app.workspaceId} / </span>
                          <span>{app.applicationId}</span>
                        </small>
                      </span>
                      <em aria-hidden="true">⌄</em>
                      <span
                        className="application-switcher-compact-label"
                        aria-hidden="true"
                      >
                        Choose application
                      </span>
                    </button>
                    <button
                      type="button"
                      className="application-context-details"
                      ref={applicationDetailsButton}
                      aria-label="Application details"
                      aria-haspopup="dialog"
                      aria-expanded={applicationDetailsOpen}
                      aria-controls={
                        applicationDetailsOpen
                          ? "application-context-panel"
                          : undefined
                      }
                      title="Application details"
                      onClick={() => {
                        setSearchOpen(false);
                        setHelpOpen(false);
                        setNotificationsOpen(false);
                        setAccountOpen(false);
                        setApplicationDetailsRoute(referenceRoute);
                      }}
                    >
                      <svg
                        viewBox="0 0 20 20"
                        aria-hidden="true"
                        width="18"
                        height="18"
                      >
                        <circle
                          cx="10"
                          cy="10"
                          r="7.5"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.5"
                        />
                        <path
                          d="M10 9v5M10 6v.5"
                          stroke="currentColor"
                          strokeWidth="1.8"
                          strokeLinecap="round"
                        />
                      </svg>
                    </button>
                  </div>
                  {visibleApplicationPages.length > 0 && (
                    <nav
                      aria-label="Application navigation"
                      aria-describedby="application-navigation-context"
                      className="application-nav"
                    >
                      {navigationGroups.map((group) => (
                        <div className="navigation-group" key={group.label}>
                          <span className="nav-group-label">{group.label}</span>
                          {group.items.map((item) => (
                            <button
                              key={item.id}
                              className={
                                activeDestination === item.id ? "active" : ""
                              }
                              aria-label={item.label}
                              aria-current={
                                activeDestination === item.id
                                  ? "page"
                                  : undefined
                              }
                              disabled={!app}
                              onClick={() =>
                                navigate(item.target, { section: item.section })
                              }
                            >
                              <UiIcon name={item.id} />
                              <b>{item.label}</b>
                            </button>
                          ))}
                        </div>
                      ))}
                    </nav>
                  )}
                </div>
              )}
            </aside>

            <header
              className="topbar"
              inert={mobileNavigationOpen || workspaceModalOpen || undefined}
            >
              <button
                className="menu-button"
                ref={sidebarToggleRef}
                aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
                aria-controls="primary-navigation"
                aria-expanded={!collapsed}
                onClick={() => {
                  if (!collapsed) {
                    collapseSidebar();
                    return;
                  }
                  if (mobileViewport) {
                    setSearchOpen(false);
                    setNotificationsOpen(false);
                    setAccountOpen(false);
                    setHelpOpen(false);
                    sidebarOpeningFocus.current = true;
                  }
                  setCollapsed(false);
                }}
              >
                <span aria-hidden="true">☰</span>
                <span className="sidebar-toggle-label" aria-hidden="true">
                  Menu
                </span>
              </button>
              <Breadcrumbs items={breadcrumbItems} />
              <div className="top-actions">
                <ViewActions
                  contextKey={JSON.stringify([
                    referenceScope,
                    currentReference,
                  ])}
                  blocked={
                    mobileNavigationOpen ||
                    workspaceModalOpen ||
                    notificationsOpen ||
                    accountOpen ||
                    discardPromptOpen
                  }
                  onPrint={() => window.print()}
                  onCopyReferences={
                    currentReference ? () => void copyViewLink(true) : undefined
                  }
                  onBrowseDataViews={
                    page === "monitor" &&
                    currentReference?.target.kind === "task"
                      ? () => navigate("grid", {}, true)
                      : undefined
                  }
                />
                <button
                  aria-label="Copy link to this view"
                  data-copy-feedback={copyStatus || undefined}
                  onClick={() => void copyViewLink()}
                >
                  <UiIcon name="link" />
                </button>
                <button
                  ref={searchButtonRef}
                  aria-label="Search"
                  aria-keyshortcuts="Control+K Meta+K"
                  title="Search (Ctrl/⌘ K)"
                  aria-controls="global-search-panel"
                  aria-expanded={searchOpen}
                  onClick={() => {
                    setSearchOpen(true);
                    setNotificationsOpen(false);
                    setAccountOpen(false);
                    setHelpOpen(false);
                  }}
                >
                  <UiIcon name="search" />
                </button>
                {notificationScope && (
                  <button
                    aria-label="Notifications"
                    aria-controls="notification-panel"
                    aria-expanded={notificationsOpen}
                    onClick={() => {
                      setNotificationsOpen((value) => !value);
                      setSearchOpen(false);
                      setAccountOpen(false);
                      setHelpOpen(false);
                    }}
                  >
                    <UiIcon name="notifications" />
                  </button>
                )}
                <button
                  aria-label="Keyboard help"
                  aria-keyshortcuts="Shift+/"
                  title="Keyboard help (?)"
                  aria-controls="keyboard-help-panel"
                  aria-expanded={helpOpen}
                  onClick={() => {
                    setHelpOpen((value) => !value);
                    setSearchOpen(false);
                    setNotificationsOpen(false);
                    setAccountOpen(false);
                  }}
                >
                  <UiIcon name="help" />
                </button>
                <button
                  ref={accountButtonRef}
                  className="account-button"
                  aria-label="Account"
                  aria-controls="account-card"
                  aria-expanded={accountOpen}
                  onClick={() => {
                    setAccountOpen((value) => !value);
                    setSearchOpen(false);
                    setNotificationsOpen(false);
                    setHelpOpen(false);
                  }}
                >
                  <span aria-hidden="true">
                    {initials(identity?.displayIdentity || identity?.subject)}
                  </span>
                </button>
              </div>
              <span className="sr-only" role="status" aria-live="polite">
                {copyStatus}
              </span>
              {accountOpen && (
                <AccountCard
                  cardRef={accountCardRef}
                  identity={identity}
                  catalog={currentCatalog}
                  applicationCount={applications.length}
                  signOut={signOut}
                />
              )}
              {notificationScope && (
                <Notifications
                  key={notificationScope}
                  open={notificationsOpen}
                  close={() => setNotificationsOpen(false)}
                  app={app}
                  goMonitor={(taskId) => navigate("monitor", { taskId }, true)}
                />
              )}
            </header>

            <GlobalSearch
              key={`search:${identityKey}`}
              open={searchOpen}
              close={() => setSearchOpen(false)}
              applications={applications}
              selectedApplication={app}
              targets={[
                ...visiblePrimary,
                ...(app &&
                currentCatalog?.applicationAccess.workspaceAdministrator
                  ? [
                      {
                        id: "applications",
                        label: `Workspace administration · ${app.workspaceName || app.workspaceId}`,
                        keywords: [
                          "workspace",
                          "people",
                          "administrators",
                          "application entry",
                        ],
                        focus: {
                          section: "workspace",
                          workspaceId: app.workspaceId,
                          applicationId: app.applicationId,
                        },
                      },
                    ]
                  : []),
                ...visibleApplicationPages,
                ...nestedApplicationTargets(
                  currentCatalog,
                  visibleApplicationPages.map((item) => item.id),
                  {
                    dimensionId: workFocus.dimensionId,
                    hierarchyId: workFocus.hierarchyId,
                  },
                ),
              ]}
              catalog={currentCatalog}
              go={(id, focus) =>
                focus ? navigate(id as Page, focus, true) : go(id)
              }
              chooseApplication={(index) =>
                chooseApplication(index, "overview", true)
              }
            />
            <HelpPanel open={helpOpen} close={() => setHelpOpen(false)} />
            <ApplicationContextPanel
              open={applicationDetailsOpen}
              application={app}
              close={() => {
                applicationDetailsReturn.current = referenceRoute;
                setApplicationDetailsRoute(null);
              }}
            />

            <main
              data-page={page}
              inert={mobileNavigationOpen || workspaceModalOpen || undefined}
              id="main-content"
              tabIndex={-1}
              key={identityKey}
              ref={mainContent}
              onFocusCapture={(event) => {
                const element = event.target;
                monitorFocus.current =
                  page === "monitor" &&
                  element instanceof HTMLElement &&
                  element.closest(".monitor-page, .workflow-return")
                    ? { element, route: referenceRoute, scope: referenceScope }
                    : null;
              }}
            >
              {releaseAvailable && (
                <section
                  className="release-update"
                  role="status"
                  aria-live="polite"
                >
                  <div>
                    <strong>A newer Open EPM release is ready</strong>
                    <span>
                      Reload when convenient. Unpublished browser work will be
                      protected before the page changes.
                    </span>
                  </div>
                  <button type="button" onClick={reloadRelease}>
                    Review and reload
                  </button>
                </section>
              )}
              {app && currentReferenceContext && !currentReference && (
                <p role="alert">
                  This route contains an unsupported reference. Open a fresh
                  view before sharing client references.
                </p>
              )}
              {page === "monitor" &&
                app &&
                currentCatalog &&
                workFocus.referenceHandoff?.target.kind === "task" &&
                workFocus.referenceHandoff.target.taskId === workFocus.taskId &&
                workFocus.referenceHandoff.origin?.kind === "definition" &&
                workFocus.referenceHandoff.origin.artifactKind ===
                  "ApplicationSchedule" && (
                  <ScheduleReturnBar
                    key={JSON.stringify([
                      outcomeAuthorityKey(app, currentCatalog),
                      workFocus.referenceHandoff,
                    ])}
                    scope={app}
                    catalog={currentCatalog}
                    scheduleId={workFocus.referenceHandoff.origin.artifactId}
                    taskId={workFocus.taskId!}
                    onReturn={openReference}
                    onRefreshCatalog={refreshApplicationCatalog}
                  />
                )}
              {returnWork?.kind === "task" &&
                !(
                  page === "monitor" && workFocus.taskId === returnWork.taskId
                ) && (
                  <section
                    className="workflow-return"
                    aria-label="Return to originating work"
                  >
                    <span>Opened from an operation.</span>
                    <button
                      type="button"
                      disabled={loading || !app || !currentCatalog}
                      onClick={() => returnToOrigin()}
                    >
                      Return to task
                    </button>
                  </section>
                )}
              {returnWork?.kind === "workflowActivity" &&
                (page !== "flows" || workFocus.referenceHandoff?.returnTo) && (
                  <WorkflowReturnBar
                    scope={app}
                    catalog={currentCatalog}
                    target={returnWork}
                    disabled={loading || !app || !currentCatalog}
                    onReturn={returnToOrigin}
                  />
                )}
              {referencedOperation && (
                <section
                  className="workflow-return"
                  aria-label="Referenced operation"
                >
                  <span>
                    A referenced operation must be inspected before considering
                    another submission.
                  </span>
                  <button
                    type="button"
                    disabled={loading || !app || !currentCatalog}
                    onClick={() =>
                      workFocus.referenceHandoff
                        ? openReference(
                            retargetReferenceHandoff(
                              workFocus.referenceHandoff,
                              referencedOperation,
                            ),
                          )
                        : navigate(
                            "monitor",
                            {
                              taskId: referencedOperation.taskId,
                              pendingTaskId: undefined,
                            },
                            true,
                          )
                    }
                  >
                    Inspect referenced operation
                  </button>
                </section>
              )}
              <div className="print-context" aria-hidden="true">
                <strong>{app?.name || "Open EPM"}</strong>
                <span>{pageTitle(page)}</span>
              </div>
              {(error || currentCatalogError) && (
                <div className="alert" role="alert" aria-live="assertive">
                  {error || currentCatalogError}
                </div>
              )}
              {app &&
                currentCatalog &&
                !loading &&
                activeDestination !== "administration" &&
                permittedLocalDestinations.length > 1 && (
                  <nav
                    className="destination-section-nav"
                    aria-label={`${applicationDestinations.find((item) => item.id === activeDestination)?.label} sections`}
                  >
                    {permittedLocalDestinations.map((item) => (
                      <button
                        key={`${item.target}:${item.section || ""}`}
                        type="button"
                        aria-current={item.active ? "page" : undefined}
                        onClick={() =>
                          navigate(item.target, { section: item.section })
                        }
                      >
                        {item.label}
                      </button>
                    ))}
                  </nav>
                )}
              {loading ? (
                <Loading />
              ) : identity ? (
                <Suspense
                  fallback={
                    <div className="empty-state">Loading workspace…</div>
                  }
                >
                  {workFocus.handoffError ? (
                    <section className="page" role="alert">
                      <h1>Reference unavailable</h1>
                      <p>{workFocus.handoffError}</p>
                      <button
                        type="button"
                        onClick={() => navigate("applications")}
                      >
                        Choose application
                      </button>
                    </section>
                  ) : catalogAccessDenied ||
                    (usesApplicationContext && explicitApplication && !app) ? (
                    <section className="page" role="alert">
                      <h1>Application unavailable</h1>
                      <p>
                        {catalogAccessDenied
                          ? activeCatalogError?.message
                          : "The linked application is unavailable under your current access."}
                      </p>
                      <div className="actions">
                        <button
                          type="button"
                          className="primary"
                          onClick={() => {
                            if (app) {
                              mainContent.current?.focus({
                                preventScroll: true,
                              });
                              void refreshApplicationCatalog().catch(
                                () => undefined,
                              );
                            } else {
                              routeDestinationFocus.current = true;
                              retry();
                            }
                          }}
                        >
                          Recheck application access
                        </button>
                        <button
                          type="button"
                          onClick={() => navigate("applications")}
                        >
                          Choose application
                        </button>
                      </div>
                    </section>
                  ) : awaitingApplicationCatalog ? (
                    activeCatalogError ? (
                      <section className="page" role="alert">
                        <h1>Application context unavailable</h1>
                        <p>
                          Open EPM could not confirm this application's current
                          context.
                        </p>
                        <p>{activeCatalogError.message}</p>
                        <button
                          type="button"
                          className="primary"
                          onClick={() => {
                            setCatalogError(null);
                            void refreshApplicationCatalog().catch(
                              () => undefined,
                            );
                          }}
                        >
                          Retry context check
                        </button>
                      </section>
                    ) : (
                      <Loading message="Checking the application context…" />
                    )
                  ) : workspaceUnavailable ? (
                    <section className="page" role="status">
                      <h1>{pageTitle(page)} unavailable</h1>
                      <p>
                        This workspace is unavailable in the current application
                        context.
                      </p>
                      <button
                        type="button"
                        onClick={() => navigate("overview")}
                      >
                        Open application overview
                      </button>
                    </section>
                  ) : page === "home" && !app ? (
                    <Home
                      identity={identity}
                      serverAvailable={Boolean(platformCatalog)}
                      go={navigate}
                    />
                  ) : page === "applications" ? (
                    <Applications
                      key={`${identityKey}:${managedWorkspaceOnly ? workFocus.workspaceId : app?.workspaceId || "none"}`}
                      applications={applications}
                      selected={selectedApplicationIndex}
                      catalog={currentCatalog}
                      issuer={identity?.issuer || ""}
                      subject={identity?.subject || ""}
                      identityBinding={identity?.identityBinding || ""}
                      section={
                        workFocus.section === "workspace"
                          ? "workspace"
                          : "applications"
                      }
                      onNavigateSection={(section) =>
                        navigate(
                          "applications",
                          {
                            workspaceId: managedWorkspaceOnly
                              ? workFocus.workspaceId
                              : app?.workspaceId,
                            applicationId: managedWorkspaceOnly
                              ? undefined
                              : app?.applicationId,
                            section:
                              section === "workspace" ? "workspace" : undefined,
                          },
                          true,
                        )
                      }
                      choose={(index) =>
                        chooseApplication(index, "overview", true)
                      }
                      managedWorkspaceId={
                        managedWorkspaceOnly ? workFocus.workspaceId : undefined
                      }
                      selectManagedWorkspace={(workspaceId) =>
                        navigate(
                          "applications",
                          { workspaceId, section: workFocus.section },
                          true,
                        )
                      }
                      selectWorkspace={(index) =>
                        chooseApplication(
                          index,
                          "applications",
                          true,
                          workFocus.section,
                        )
                      }
                      onRequestTransition={requestTransition}
                      created={applicationCreated}
                      deleted={applicationDeleted}
                    />
                  ) : (page === "work" || page === "tasks") &&
                    workFocus.section === "decisions" ? (
                    <section className="page decisions-page">
                      <h1>Application decisions</h1>
                      {app && currentCatalog && (
                        <ApplicationDecisions
                          key={applicationKey}
                          scope={app}
                          catalog={currentCatalog}
                          onRequestTransition={requestTransition}
                          showHeading={false}
                        />
                      )}
                    </section>
                  ) : page === "work" ? (
                    <MyWork
                      key={applicationKey}
                      app={app}
                      catalog={currentCatalog}
                      catalogueUnavailable={Boolean(activeCatalogError)}
                      open={(target, focus) => navigate(target, focus, true)}
                    />
                  ) : page === "server" ? (
                    platformCatalog ? (
                      <ServerAdministration
                        key={`${identityKey}:${workFocus.section || "users"}`}
                        functions={platformCatalog.functions}
                        section={workFocus.section}
                        onNavigateSection={(section) =>
                          navigate("server", { section })
                        }
                        onRequestTransition={requestTransition}
                        onSessionEndedAfterChange={
                          onSessionEndedAfterDirectoryChange
                        }
                      />
                    ) : (
                      <section className="page" role="alert">
                        <h1>Server administration unavailable</h1>
                        <p>
                          {platformAccess?.state === "denied"
                            ? "Your current account does not have server administration access."
                            : "Open EPM could not confirm server administration access."}
                        </p>
                        {platformAccess?.state !== "denied" && (
                          <button
                            type="button"
                            className="primary"
                            onClick={retry}
                          >
                            Retry access check
                          </button>
                        )}
                        <button type="button" onClick={() => navigate("home")}>
                          Go to Home
                        </button>
                      </section>
                    )
                  ) : page === "overview" || page === "home" ? (
                    <Overview
                      home={page === "home"}
                      app={app}
                      catalog={currentCatalog}
                      catalogueUnavailable={Boolean(activeCatalogError)}
                      go={navigate}
                      openTask={(taskId) => navigate("monitor", { taskId })}
                      openWork={(occurrenceId, activityId) =>
                        navigate("flows", { occurrenceId, activityId }, true)
                      }
                      onRequestTransition={requestTransition}
                    />
                  ) : page === "grid" ? (
                    <Analyze
                      key={`${identityKey}:${applicationKey}`}
                      interactionBlocked={blocked}
                      app={app}
                      catalog={currentCatalog}
                      index={selected}
                      subject={identity?.subject || ""}
                      onRequestTransition={requestTransition}
                      targetViewId={workFocus.viewId}
                      targetViewDigest={workFocus.viewDigest}
                      targetAnalyticalRead={
                        workFocus.referenceHandoff?.analyticalRead
                      }
                      onViewContextChange={onViewContextChange}
                      onSavedView={onSavedView}
                      onOpenSavedView={
                        currentCatalog?.functions["grid.definition.read"]
                          ? openRunView
                          : undefined
                      }
                      onLeaveSavedView={() =>
                        // New and Save as retain their existing local draft
                        // guards. A local draft has no saved-object address.
                        setWorkFocus(
                          navigationDestination("grid", {
                            ...workspaceSectionFocus("grid"),
                            viewId: undefined,
                            viewDigest: undefined,
                          }),
                        )
                      }
                      onRefreshCatalog={refreshApplicationCatalog}
                      onOpenMemberLists={
                        currentCatalog &&
                        applicationPageVisible("lists", currentCatalog)
                          ? (reference, returnView) =>
                              navigate(
                                "lists",
                                {
                                  ...workspaceSectionFocus("lists"),
                                  listDimensionId: reference?.dimensionId,
                                  memberListId: reference?.listId,
                                  memberListReturnView: returnView,
                                },
                                true,
                              )
                          : undefined
                      }
                    />
                  ) : page === "flows" ? (
                    <GenericWorkflow
                      key={`${identityKey}:${applicationKey}`}
                      app={app}
                      catalog={currentCatalog}
                      catalogueUnavailable={Boolean(activeCatalogError)}
                      onRefreshCatalog={refreshApplicationCatalog}
                      onRequestTransition={requestTransition}
                      targetOccurrenceId={workFocus.occurrenceId}
                      targetActivityId={workFocus.activityId}
                      destinationUnavailable={(destination) => {
                        const resolution = resolveWorkflowDestination(
                          destination,
                          currentCatalog,
                        );
                        return resolution.supported ? null : resolution.message;
                      }}
                      openMyWork={() => go("work")}
                      openOccurrence={(occurrenceId) =>
                        navigate("flows", { occurrenceId }, true)
                      }
                      openDestination={async (
                        destination,
                        activityContext,
                        opening,
                      ) => {
                        const common = {
                          workspaceId: app?.workspaceId,
                          applicationId: app?.applicationId,
                          occurrenceId:
                            activityContext?.occurrenceId ||
                            workFocus.occurrenceId,
                          activityId:
                            activityContext?.activityId || workFocus.activityId,
                        };
                        const resolution = resolveWorkflowDestination(
                          destination,
                          currentCatalog,
                        );
                        if (!resolution.supported) return resolution.message;
                        if (workFocus.referenceHandoff) {
                          const incoming = workFocus.referenceHandoff;
                          let analyticalRead:
                            | { semantics: "own" | "stored" }
                            | undefined;
                          if (resolution.page === "grid") {
                            const { viewId, viewDigest } = resolution.focus;
                            let view = opening?.view;
                            if (
                              !view?.source ||
                              view.gridId !== viewId ||
                              view.canonicalDigest !== viewDigest
                            ) {
                              const value = await readProgram<unknown>(
                                incoming.scope,
                                "grid.definition.read",
                                { gridId: viewId },
                                opening?.signal,
                              );
                              view = workflowViewPresentation(
                                value,
                                viewId,
                                viewDigest,
                              );
                            }
                            opening?.signal.throwIfAborted();
                            if (activeReferenceScope.current !== referenceScope)
                              throw new DOMException(
                                "Destination changed",
                                "AbortError",
                              );
                            if (!view?.source)
                              return "This saved view is unavailable or has changed. Refresh the workflow to check the work link.";
                            analyticalRead = {
                              semantics: defaultSavedViewReadSemantics(
                                view.source,
                                Boolean(
                                  currentCatalog?.functions[
                                    "facts.cube.resolved.read"
                                  ],
                                ),
                                currentCatalog?.applicationAccess
                                  .authorizationModel === "group_assignments",
                              ),
                            };
                          }
                          const origin = common.occurrenceId
                            ? {
                                kind: "workflowActivity" as const,
                                occurrenceId: common.occurrenceId,
                                ...(common.activityId
                                  ? { activityId: common.activityId }
                                  : {}),
                              }
                            : incoming.target;
                          const targetContext =
                            resolution.page === "grid"
                              ? {
                                  target: {
                                    kind: "savedView",
                                    viewId: resolution.focus.viewId,
                                  },
                                  observed: {
                                    viewDigest: resolution.focus.viewDigest,
                                  },
                                  analyticalRead,
                                }
                              : {
                                  target: {
                                    kind: "definition",
                                    artifactKind: resolution.focus.artifactKind,
                                    artifactId: resolution.focus.artifactId,
                                  },
                                  observed: {
                                    stateToken:
                                      resolution.focus.artifactStateToken,
                                    definitionDigest:
                                      resolution.focus.artifactDigest,
                                  },
                                };
                          openReference(
                            parseReferenceHandoff({
                              format: incoming.format,
                              scope: incoming.scope,
                              origin,
                              returnTo:
                                incoming.returnTo ||
                                (origin.kind === "workflowActivity"
                                  ? origin
                                  : null),
                              pendingOperation: incoming.pendingOperation,
                              ...targetContext,
                            }),
                          );
                          return null;
                        }
                        navigate(
                          resolution.page,
                          { ...common, ...resolution.focus },
                          true,
                        );
                        return null;
                      }}
                    />
                  ) : page === "tasks" ? (
                    <MyWork
                      key={applicationKey}
                      app={app}
                      catalog={currentCatalog}
                      catalogueUnavailable={Boolean(activeCatalogError)}
                      open={(target, focus) => navigate(target, focus, true)}
                    />
                  ) : page === "metadata" ? (
                    explicitApplication && !app ? (
                      <section
                        className="page metadata-unavailable"
                        role="alert"
                      >
                        <h1>Application unavailable</h1>
                        <p>
                          This metadata link refers to an application that is
                          not in your authorized application list. Choose an
                          application to continue.
                        </p>
                        <button
                          type="button"
                          onClick={() => navigate("applications")}
                        >
                          Choose application
                        </button>
                      </section>
                    ) : (
                      <MetadataWorkspace
                        showBreadcrumb={false}
                        key={`${identityKey}:${applicationKey}`}
                        app={app}
                        catalog={currentCatalog}
                        section={workFocus.metadataSection || "dimensions"}
                        dimensionId={workFocus.dimensionId}
                        memberId={workFocus.memberId}
                        hierarchyId={workFocus.hierarchyId}
                        relationshipId={workFocus.relationshipId}
                        onNavigate={(destination) =>
                          navigateMetadata(
                            destination,
                            destination.section !==
                              (workFocus.metadataSection || "dimensions"),
                          )
                        }
                        hrefForDestination={(destination) =>
                          navigationHref("metadata", {
                            metadataSection: destination.section,
                            dimensionId: destination.dimensionId,
                            memberId: destination.memberId,
                            relationshipId: destination.relationshipId,
                            hierarchyId: Object.hasOwn(
                              destination,
                              "hierarchyId",
                            )
                              ? destination.hierarchyId || undefined
                              : destination.dimensionId ===
                                  workFocus.dimensionId
                                ? workFocus.hierarchyId
                                : undefined,
                          })
                        }
                        onDimensionsChange={onMetadataDimensionsChange}
                        onRequestTransition={requestTransition}
                        onRefreshCatalog={refreshApplicationCatalog}
                      />
                    )
                  ) : page === "data" ||
                    page === "lists" ||
                    page === "rules" ||
                    page === "security" ||
                    page === "administration" ? (
                    <AdministrationWorkspaceLayout
                      destinations={administrationDestinations}
                      selectedLabel={
                        administrationDestinations?.find((item) => item.active)
                          ?.label ||
                        (currentWorkspaceSection === "reference"
                          ? "Function reference"
                          : "Choose workspace")
                      }
                    >
                      <CapabilityArea
                        contextHeading={activeDestination === "administration"}
                        key={`${identityKey}:${app?.workspaceId || "none"}:${app?.applicationId || "none"}:${page}:${isWorkspaceArea(page) ? resolveWorkspaceSection(page, workFocus.section, workFocus.artifactKind) : ""}`}
                        area={page}
                        canReadDirectoryGroups={Boolean(
                          platformCatalog?.functions["identity.group.list"],
                        )}
                        section={
                          isWorkspaceArea(page)
                            ? resolveWorkspaceSection(
                                page,
                                workFocus.section,
                                workFocus.artifactKind,
                              )
                            : undefined
                        }
                        onNavigateSection={navigateWorkspaceSection}
                        subject={identity?.subject || ""}
                        runWorkReturn={
                          returnWork && !loading && app && currentCatalog
                            ? {
                                label:
                                  returnWork.kind === "task"
                                    ? "Return to task"
                                    : returnWork.activityId
                                      ? "Return to activity"
                                      : "Return to workflow",
                                onReturn: returnToOrigin,
                              }
                            : undefined
                        }
                        onOpenRunView={
                          currentCatalog &&
                          applicationPageVisible("grid", currentCatalog)
                            ? openRunView
                            : undefined
                        }
                        onOpenActivity={
                          currentCatalog &&
                          applicationPageVisible("monitor", currentCatalog)
                            ? () => navigate("monitor", {}, true)
                            : undefined
                        }
                        memberListDimensionId={workFocus.listDimensionId}
                        currentMemberListId={workFocus.memberListId}
                        memberListReturnView={workFocus.memberListReturnView}
                        onMemberListLocationChange={navigateMemberListLocation}
                        onMemberListDimensionChange={(dimensionId) =>
                          navigate(
                            "lists",
                            {
                              ...workspaceSectionFocus("lists"),
                              listDimensionId: dimensionId || undefined,
                            },
                            true,
                          )
                        }
                        targetAccessPersonId={
                          page === "security"
                            ? workFocus.accessPersonId
                            : undefined
                        }
                        targetAccessGrantId={
                          page === "security"
                            ? workFocus.accessGrantId
                            : undefined
                        }
                        onAccessGrantLocationChange={
                          page === "security"
                            ? (principalId) => {
                                setWorkFocus(
                                  navigationDestination("security", {
                                    ...workFocus,
                                    accessGrantId: principalId,
                                  }),
                                );
                              }
                            : undefined
                        }
                        onNavigateAccessGrant={
                          page === "security"
                            ? (kind, principalId, personId) =>
                                navigate(
                                  "security",
                                  {
                                    ...workspaceSectionFocus(
                                      kind === "user" ? "security" : "groups",
                                    ),
                                    accessGrantId: principalId,
                                    returnAccessPersonId: personId,
                                  },
                                  true,
                                )
                            : undefined
                        }
                        onCloseAccessGrant={
                          page === "security" && workFocus.accessGrantId
                            ? () =>
                                navigate(
                                  "security",
                                  {
                                    ...workspaceSectionFocus(
                                      workFocus.section === "groups"
                                        ? "groups"
                                        : "security",
                                    ),
                                    returnAccessPersonId:
                                      workFocus.returnAccessPersonId,
                                  },
                                  true,
                                )
                            : undefined
                        }
                        targetAuthorizationAssignmentId={
                          page === "security"
                            ? workFocus.accessAssignmentId
                            : undefined
                        }
                        onNavigateAccessPerson={
                          page === "security"
                            ? (personId) =>
                                navigate(
                                  "security",
                                  {
                                    ...workspaceSectionFocus(
                                      "effective-access",
                                    ),
                                    accessPersonId: personId,
                                  },
                                  true,
                                )
                            : undefined
                        }
                        onNavigateAuthorizationAssignment={
                          page === "security"
                            ? (assignmentId, personId) =>
                                navigate(
                                  "security",
                                  {
                                    ...workspaceSectionFocus("assignments"),
                                    accessAssignmentId: assignmentId,
                                    returnAccessPersonId: personId,
                                  },
                                  true,
                                )
                            : undefined
                        }
                        onCloseAuthorizationAssignment={
                          page === "security" && workFocus.accessAssignmentId
                            ? () =>
                                navigate(
                                  "security",
                                  {
                                    ...workspaceSectionFocus("assignments"),
                                    returnAccessPersonId:
                                      workFocus.returnAccessPersonId,
                                  },
                                  true,
                                )
                            : undefined
                        }
                        onReturnToAccessPerson={
                          page === "security" && workFocus.returnAccessPersonId
                            ? () =>
                                navigate(
                                  "security",
                                  {
                                    ...workspaceSectionFocus(
                                      "effective-access",
                                    ),
                                    accessPersonId:
                                      workFocus.returnAccessPersonId,
                                  },
                                  true,
                                )
                            : undefined
                        }
                        onRequestTransition={requestTransition}
                        app={app}
                        catalog={currentCatalog}
                        onRefreshCatalog={refreshApplicationCatalog}
                        index={selected}
                        targetApplicationRule={
                          workFocus.artifactKind === "ApplicationRule" &&
                          workFocus.artifactId &&
                          workFocus.artifactStateToken &&
                          workFocus.artifactDigest
                            ? {
                                ruleId: workFocus.artifactId,
                                stateToken: workFocus.artifactStateToken,
                                digest: workFocus.artifactDigest,
                              }
                            : undefined
                        }
                        currentRuleId={workFocus.ruleId}
                        onRuleLocationChange={navigateRuleLocation}
                        targetCalculatedMember={
                          workFocus.artifactKind === "CalculatedMember" &&
                          workFocus.artifactId &&
                          workFocus.artifactStateToken &&
                          workFocus.artifactDigest
                            ? {
                                definitionId: workFocus.artifactId,
                                stateToken: workFocus.artifactStateToken,
                                digest: workFocus.artifactDigest,
                              }
                            : undefined
                        }
                        targetApplicationSequence={
                          workFocus.artifactKind === "ApplicationSequence" &&
                          workFocus.artifactId &&
                          workFocus.artifactStateToken &&
                          workFocus.artifactDigest
                            ? {
                                ruleId: workFocus.artifactId,
                                stateToken: workFocus.artifactStateToken,
                                digest: workFocus.artifactDigest,
                              }
                            : undefined
                        }
                        targetApplicationSchedule={
                          workFocus.artifactKind === "ApplicationSchedule" &&
                          workFocus.artifactId &&
                          workFocus.artifactStateToken &&
                          workFocus.artifactDigest
                            ? {
                                scheduleId: workFocus.artifactId,
                                stateToken: workFocus.artifactStateToken,
                                digest: workFocus.artifactDigest,
                                ...(workFocus.referenceHandoff?.origin?.kind ===
                                "task"
                                  ? { view: "runs" as const }
                                  : {}),
                              }
                            : undefined
                        }
                      />
                    </AdministrationWorkspaceLayout>
                  ) : page === "monitor" ? (
                    <Monitor
                      key={
                        currentCatalog
                          ? JSON.stringify([
                              catalogScope,
                              outcomeAuthorityKey(app, currentCatalog),
                              currentCatalog.revisions.policy,
                              currentCatalog.revisions.schemaEpoch,
                              workFocus.referenceHandoff,
                            ])
                          : referenceScope
                      }
                      app={app}
                      catalog={currentCatalog}
                      onRefreshCatalog={refreshApplicationCatalog}
                      onRequestTransition={requestTransition}
                      targetTaskId={workFocus.taskId}
                      activitySection={workFocus.section}
                      targetCalculationRunId={workFocus.calculationRunId}
                      onCalculationRunChange={(workflowId) => {
                        onReferenceContextChange(null);
                        navigate("monitor", {
                          section: "calculations",
                          calculationRunId: workflowId || undefined,
                        });
                      }}
                      onTaskContextChange={onTaskContextChange}
                      onTaskSelectionChange={
                        workFocus.referenceHandoff
                          ? undefined
                          : (taskId) => {
                              navigate("monitor", {
                                taskId: taskId || undefined,
                              });
                            }
                      }
                      onOwnedJobChange={(jobId) => {
                        navigate("monitor", {
                          section: "changes",
                          taskId: jobId || undefined,
                        });
                      }}
                      onOpenReference={openReference}
                      onCloseTask={
                        workFocus.referenceHandoff?.returnTo
                          ? () =>
                              openReference(
                                retargetReferenceHandoff(
                                  workFocus.referenceHandoff!,
                                  workFocus.referenceHandoff!.returnTo!,
                                ),
                              )
                          : undefined
                      }
                    />
                  ) : null}
                </Suspense>
              ) : null}
            </main>
            {discardPromptOpen && (
              <div className="modal-backdrop" role="presentation">
                <section
                  ref={discardDialogRef}
                  className="unsaved-work-dialog"
                  role="alertdialog"
                  aria-modal="true"
                  aria-labelledby="unsaved-work-title"
                  aria-describedby="unsaved-work-description"
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      event.preventDefault();
                      event.stopPropagation();
                      pendingTransition.current = null;
                      setDiscardPromptOpen(false);
                      return;
                    }
                    if (event.key !== "Tab") return;
                    const controls = Array.from(
                      event.currentTarget.querySelectorAll<HTMLElement>(
                        "button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])",
                      ),
                    );
                    const first = controls[0];
                    const last = controls.at(-1);
                    if (
                      first &&
                      last &&
                      ((event.shiftKey && document.activeElement === first) ||
                        (!event.shiftKey && document.activeElement === last))
                    ) {
                      event.preventDefault();
                      event.stopPropagation();
                      (event.shiftKey ? last : first).focus();
                    }
                  }}
                >
                  <h2 id="unsaved-work-title">{discardPrompt.title}</h2>
                  <p id="unsaved-work-description">
                    {discardPrompt.description}
                  </p>
                  {discardPrompt.edits.length > 0 && (
                    <ul aria-label="Edits to discard">
                      {discardPrompt.edits.map((item) => (
                        <li key={item.id}>{item.label}</li>
                      ))}
                    </ul>
                  )}
                  {discardPrompt.requests.length > 0 && (
                    <section aria-label={discardPrompt.requestsHeading}>
                      {discardPrompt.edits.length > 0 && (
                        <strong>{discardPrompt.requestsHeading}</strong>
                      )}
                      <ul>
                        {discardPrompt.requests.map((item) => (
                          <li key={item.id}>{item.label}</li>
                        ))}
                      </ul>
                      {(discardPrompt.edits.length > 0 ||
                        pendingDiscardDestination.current === "continue") && (
                        <p>{discardPrompt.requestNotice}</p>
                      )}
                    </section>
                  )}
                  <div className="button-row">
                    <button
                      type="button"
                      className="secondary"
                      autoFocus
                      onClick={() => {
                        pendingTransition.current = null;
                        setDiscardPromptOpen(false);
                      }}
                    >
                      {discardPrompt.cancel}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const transition = pendingTransition.current;
                        pendingTransition.current = null;
                        setDiscardPromptOpen(false);
                        discardUnsavedWork({
                          abandonRecovery: pendingAbandonRecovery.current,
                        });
                        transition?.();
                      }}
                    >
                      {discardPrompt.action}
                    </button>
                  </div>
                </section>
              </div>
            )}
          </div>
        </WorkspaceInteractionContext.Provider>
      </RefreshFocusProvider>
    </ViewMemoryProvider>
  );
}

function BrowserStateScreen({
  dialog,
  kind,
  title,
  description,
  action,
  perform,
  pending,
}: {
  dialog: React.RefObject<HTMLDialogElement | null>;
  kind: "expired" | "offline" | "unavailable" | "revalidating" | "identity";
  title: string;
  description: string;
  action?: string;
  perform?: () => void;
  pending: UnsavedWorkItem[];
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  function focusRecovery() {
    const element = dialog.current;
    if (
      element &&
      (document.activeElement === element ||
        document.activeElement === heading.current ||
        !element.contains(document.activeElement))
    )
      (
        element.querySelector<HTMLButtonElement>("button") ?? heading.current
      )?.focus();
  }
  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    focusRecovery();
    return () => {
      if (element?.open) element.close();
    };
  }, []);
  // Wait for the owning dialog ref before focusing a newly available action.
  // React's child autoFocus can run before that recovery boundary is attached.
  useLayoutEffect(focusRecovery, [action]);
  return (
    <dialog
      ref={dialog}
      className="browser-state-layer"
      aria-labelledby="browser-state-title"
      onCancel={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.key !== "Tab") return;
        // This required-context screen has one action, or only its title while
        // checking. Keep both Tab directions in that active recovery surface.
        event.preventDefault();
        (
          event.currentTarget.querySelector<HTMLButtonElement>("button") ??
          heading.current
        )?.focus();
      }}
    >
      <main className={`browser-state browser-state-${kind}`}>
        <section
          role="alert"
          aria-live="assertive"
          aria-labelledby="browser-state-title"
        >
          <AppIcon />
          <p>Open EPM</p>
          <h1 id="browser-state-title" ref={heading} tabIndex={-1}>
            {title}
          </h1>
          <div>{description}</div>
          {pending.length > 0 && (
            <ul aria-label="Unpublished browser work">
              {pending.map((item) => (
                <li key={item.id}>{item.label}</li>
              ))}
            </ul>
          )}
          {action && perform && (
            <button type="button" onClick={perform}>
              {action}
            </button>
          )}
        </section>
      </main>
    </dialog>
  );
}

function Loading({
  message = "Loading your workspace…",
}: {
  message?: string;
}) {
  return (
    <div className="loading" role="status">
      <span />
      <p>{message}</p>
    </div>
  );
}

function AccountCard({
  cardRef,
  identity,
  catalog,
  applicationCount,
  signOut,
}: {
  cardRef: React.RefObject<HTMLElement | null>;
  identity: SessionIdentity | null;
  catalog: ApplicationCatalog | null;
  applicationCount: number;
  signOut: () => void;
}) {
  const name = identity?.displayIdentity || identity?.subject || "Unavailable";
  return (
    <section
      ref={cardRef}
      className="account-card"
      id="account-card"
      aria-label="Your account"
    >
      <div className="account-head">
        <span>{initials(name)}</span>
        <div>
          <strong>{name}</strong>
        </div>
      </div>
      <dl>
        <div>
          <dt>Current role</dt>
          <dd>
            {catalog ? applicationRoleLabel(catalog) : "Select an application"}
          </dd>
        </div>
        <div>
          <dt>Accessible applications</dt>
          <dd>{applicationCount}</dd>
        </div>
      </dl>
      <label>Your personal MCP endpoint</label>
      <code>{identity?.applicationMcpEndpoint || "Not configured"}</code>
      <button type="button" className="account-signout" onClick={signOut}>
        Sign out
      </button>
    </section>
  );
}

function PageHeading({
  eyebrow,
  title,
  description,
  children,
}: React.PropsWithChildren<{
  eyebrow: string;
  title: string;
  description?: string;
}>) {
  return (
    <div className="page-heading">
      <div>
        <span>{eyebrow}</span>
        <h1 title={title}>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {children}
    </div>
  );
}

function Home({
  identity,
  serverAvailable,
  go,
}: {
  identity: SessionIdentity | null;
  serverAvailable: boolean;
  go: (page: Page, focus?: { section: string }) => void;
}) {
  const first = (identity?.displayIdentity || "there").split(/[@. ]/)[0];
  return (
    <div className="page home-page">
      <PageHeading eyebrow="" title={`Welcome back, ${first}`} />
      <section className="home-current-application">
        <div>
          <h2>No applications available</h2>
          <p>Applications appear here when your account has access.</p>
        </div>
        <button
          className="primary"
          onClick={() => go(serverAvailable ? "server" : "applications")}
        >
          {serverAvailable ? "Open Server Administration" : "View applications"}
          <UiIcon name="arrow" />
        </button>
      </section>
    </div>
  );
}

function ApplicationAreaLinks({
  catalog,
  go,
}: {
  catalog: ApplicationCatalog | null;
  go: (page: Page, focus?: { section: string }) => void;
}) {
  const descriptions: Partial<Record<Page, string>> = {
    grid: "Saved views and multidimensional values.",
    work: "Assigned activities and review steps.",
    flows: "Workflow definitions, runs and activities.",
    data: "Import and export application data.",
    monitor: "Running operations, results and recovery.",
    metadata: "Dimensions, members and hierarchies.",
    lists: "Reusable member selections and their results.",
    rules: "Calculation rules, programs and schedules.",
    security: "People, permissions and resource access.",
    administration: "Application lifecycle and state.",
  };
  const groups = applicationNavigationGroups
    .map((group) => ({
      label: group.label,
      items: group.ids.flatMap((id) => {
        if (id === "overview") return [];
        const destination = applicationDestinations.find(
          (item) => item.id === id,
        )!;
        const entry = applicationDestinationTarget(destination.pages, catalog);
        if (!entry) return [];
        const related: { label: string; target: Page; section?: string }[] = [];
        if (id === "work") {
          if (
            entry.target !== "flows" &&
            applicationPageVisible("flows", catalog)
          )
            related.push({ label: "Workflows", target: "flows" });
          if (
            entry.section !== "decisions" &&
            applicationPageVisible("work", catalog, "decisions")
          )
            related.push({
              label: "Application decisions",
              target: "work",
              section: "decisions",
            });
        }
        if (
          id === "metadata" &&
          entry.target !== "lists" &&
          applicationPageVisible("lists", catalog)
        )
          related.push({ label: "Member lists", target: "lists" });
        return [{ ...destination, ...entry, related }];
      }),
    }))
    .filter((group) => group.items.length > 0);
  if (!groups.length) return null;
  return (
    <section className="application-areas" aria-label="Application areas">
      {groups.map((group) => (
        <section
          className="application-area-group"
          key={group.label}
          aria-label={group.label}
        >
          <h2>{group.label}</h2>
          <ul>
            {group.items.map((item) => (
              <li key={item.id}>
                <button
                  className="application-area-link"
                  onClick={() =>
                    go(
                      item.target,
                      item.section ? { section: item.section } : undefined,
                    )
                  }
                >
                  <span className="application-area-icon" aria-hidden="true">
                    <UiIcon name={item.id} />
                  </span>
                  <span className="application-area-description">
                    <strong>{item.label}</strong>{" "}
                    <span>
                      {item.section === "decisions"
                        ? "Application decisions and their rationale."
                        : descriptions[item.target]}
                    </span>
                  </span>
                  <span className="application-area-arrow" aria-hidden="true">
                    →
                  </span>
                </button>
                {item.related.length > 0 && (
                  <div className="application-area-related">
                    {item.related.map((link) => (
                      <button
                        key={link.label}
                        onClick={() =>
                          go(
                            link.target,
                            link.section
                              ? { section: link.section }
                              : undefined,
                          )
                        }
                      >
                        {link.label} →
                      </button>
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </section>
  );
}

type OverviewActivity = {
  tasksHaveMore: boolean;
  inspectedTasks: number;
  running: number;
  attention: number;
  recentTasks: Array<TaskListRow & { sourceId?: string }>;
};

type OverviewScope = {
  workspaceId: string;
  applicationId: string;
  catalog: ApplicationCatalog;
};
type OverviewRead<T> =
  | { scope: OverviewScope; value: T; error?: undefined }
  | { scope: OverviewScope; value?: undefined; error: string };

export function Overview({
  home = false,
  app,
  catalog,
  catalogueUnavailable = false,
  go,
  openTask,
  openWork,
  onRequestTransition = (action) => action(),
}: {
  home?: boolean;
  app?: ApplicationSummary;
  catalog: ApplicationCatalog | null;
  catalogueUnavailable?: boolean;
  go: (page: Page, focus?: { section: string }) => void;
  openTask?: (taskId: string) => void;
  openWork?: (occurrenceId: string, activityId: string) => void;
  onRequestTransition?: (action: () => void) => void;
}) {
  const workspaceId = app?.workspaceId;
  const applicationId = app?.applicationId;
  const context = useMemo(
    () =>
      workspaceId && applicationId && catalog
        ? { workspaceId, applicationId, catalog }
        : null,
    [workspaceId, applicationId, catalog],
  );
  const [workRead, setWorkRead] = useState<OverviewRead<{
    items: WorkflowWorkItem[];
    hasMore: boolean;
  }> | null>(null);
  const [activityRead, setActivityRead] =
    useState<OverviewRead<OverviewActivity> | null>(null);
  const currentWork = workRead?.scope === context ? workRead : null;
  const currentActivity = activityRead?.scope === context ? activityRead : null;
  const work = currentWork?.value;
  const activity = currentActivity?.value;
  const canReadWork = Boolean(
    catalog?.functions["application.workflow.worklist"],
  );
  const canInspectActivity =
    Boolean(catalog) &&
    catalog?.applicationAccess.authorizationModel !== "group_assignments" &&
    applicationPageVisible("monitor", catalog);
  const canOpenGrid =
    Boolean(catalog) && applicationPageVisible("grid", catalog);
  const canOpenModel = Boolean(catalog?.functions["metadata.dimension.create"]);
  const showWork = canReadWork || !catalog;
  const hasActivity = Boolean(
    activity && (activity.inspectedTasks > 0 || activity.tasksHaveMore),
  );

  useEffect(() => {
    if (!context) return;
    const controller = new AbortController();
    const { signal } = controller;
    const scope = {
      workspaceId: context.workspaceId,
      applicationId: context.applicationId,
    };
    if (canReadWork)
      void readWorkflowWorklistPage(scope, { includeBlocked: false }, signal)
        .then((flow) => {
          if (!signal.aborted)
            setWorkRead({
              scope: context,
              value: {
                items: flow.items,
                hasMore: Boolean(flow.nextCursor),
              },
            });
        })
        .catch((reason: Error) => {
          if (!signal.aborted)
            setWorkRead({ scope: context, error: reason.message });
        });

    if (canInspectActivity)
      void request<TaskListPage<OverviewActivity["recentTasks"][number]>>(
        "/api/tasks",
        taskListBody(scope),
        signal,
      )
        .then((response) => {
          if (signal.aborted) return;
          const page = mergeTaskListPage([], response, 0, false);
          setActivityRead({
            scope: context,
            value: {
              tasksHaveMore: page.hasMore,
              inspectedTasks: page.tasks.length,
              running: page.tasks.filter(
                (item) => item.progressState === "inProgress",
              ).length,
              attention: page.tasks.filter(
                (item) => item.progressState === "attention",
              ).length,
              recentTasks: page.tasks.slice(0, 4),
            },
          });
        })
        .catch((reason: Error) => {
          if (!signal.aborted)
            setActivityRead({ scope: context, error: reason.message });
        });
    return () => controller.abort();
  }, [context, canReadWork, canInspectActivity]);

  if (!app)
    return (
      <div className="page">
        <PageHeading
          eyebrow="Application"
          title="No application selected"
          description="Choose an application to continue."
        />
        <button className="primary" onClick={() => go("applications")}>
          Choose application
        </button>
      </div>
    );
  return (
    <div className="page overview-page">
      <PageHeading
        eyebrow={home ? "Current application" : "Application overview"}
        title={app.name}
        description={
          home
            ? `${app.workspaceName || app.workspaceId} · ${app.applicationId}`
            : undefined
        }
      >
        <div className="overview-entry-actions">
          {home && (
            <button onClick={() => go("applications")}>
              Choose another application
            </button>
          )}
          {canOpenModel && (
            <button className="primary" onClick={() => go("metadata")}>
              Open model →
            </button>
          )}
          {canOpenGrid && (
            <button
              className={canOpenModel ? undefined : "primary"}
              onClick={() => go("grid")}
            >
              Open data views →
            </button>
          )}
          {!canOpenGrid && applicationPageVisible("security", catalog) && (
            <button
              className={canOpenModel ? undefined : "primary"}
              onClick={() => go("security")}
            >
              Manage application access
            </button>
          )}
        </div>
      </PageHeading>
      {(showWork || canInspectActivity) && (
        <div
          className={`overview-grid${showWork && canInspectActivity ? "" : " overview-single-column"}`}
        >
          {showWork && (
            <section
              className={`panel overview-work${work?.items.length ? "" : " overview-compact"}`}
              aria-labelledby="overview-work-title"
            >
              <div className="section-title">
                <div className="overview-work-heading">
                  <h2 id="overview-work-title">Ready for you</h2>
                  <output
                    className="overview-work-count"
                    aria-label="Ready activity count"
                  >
                    {work
                      ? `${work.items.length}${work.hasMore ? "+" : ""}`
                      : "—"}
                  </output>
                </div>
                {canReadWork && (
                  <button onClick={() => go("work")}>Open My Work →</button>
                )}
              </div>
              {work ? (
                work.items.length ? (
                  <>
                    <ul className="overview-work-list">
                      {work.items.slice(0, 4).map((item, index) => (
                        <li
                          key={`${item.occurrenceId}\u0000${item.activityId}`}
                        >
                          <button
                            className="overview-work-link"
                            aria-describedby={`overview-work-context-${index}`}
                            onClick={() =>
                              openWork
                                ? openWork(item.occurrenceId, item.activityId)
                                : go("work")
                            }
                          >
                            <span>{item.name || item.activityId}</span>
                            <UiIcon name="arrow" />
                          </button>
                          <div
                            className="overview-work-context"
                            id={`overview-work-context-${index}`}
                          >
                            <p>
                              {item.flowName ||
                                item.flowId ||
                                item.occurrenceId}
                            </p>
                            <small>
                              {recordedTimestampLabel(item.occurrenceStartedAt)
                                ? `Started ${recordedTimestampLabel(item.occurrenceStartedAt)}`
                                : `Run ${item.occurrenceId}`}
                            </small>
                          </div>
                        </li>
                      ))}
                    </ul>
                    {(work.items.length > 4 || work.hasMore) && (
                      <p className="data-scope-note">
                        Showing {Math.min(4, work.items.length)} of{" "}
                        {work.items.length}
                        {work.hasMore ? "+" : ""} ready activities.
                      </p>
                    )}
                  </>
                ) : (
                  <p className="overview-work-state">
                    {work.hasMore
                      ? "No ready activities on this page. Open My Work to see the remaining activities."
                      : "No activities are ready for you."}
                  </p>
                )
              ) : (
                <div
                  className="overview-work-state"
                  role={
                    currentWork?.error || catalogueUnavailable
                      ? "alert"
                      : "status"
                  }
                >
                  {!catalog ? (
                    catalogueUnavailable ? (
                      "Assigned work is unavailable. Reopen the application to retry."
                    ) : (
                      "Loading assigned work…"
                    )
                  ) : currentWork?.error !== undefined ? (
                    <>
                      <p>
                        Assigned work could not be loaded. Open My Work to
                        retry.
                      </p>
                      <p>{currentWork.error}</p>
                    </>
                  ) : (
                    "Loading assigned work…"
                  )}
                </div>
              )}
            </section>
          )}
          {canInspectActivity && (
            <section
              className={`panel overview-activity${hasActivity ? "" : " overview-compact"}`}
              aria-labelledby="overview-activity-title"
            >
              <div className="section-title">
                <h2 id="overview-activity-title">Recent activity</h2>
                <button onClick={() => go("monitor")}>Open Activity →</button>
              </div>
              {hasActivity && (
                <div className="metric-grid">
                  <Metric
                    value={activity ? String(activity.running) : "—"}
                    label="In progress"
                    action={() => go("monitor")}
                    actionLabel="Open Activity"
                  />
                  <Metric
                    value={activity ? String(activity.attention) : "—"}
                    label="Needs attention"
                    action={() => go("monitor")}
                    actionLabel="Open Activity"
                  />
                </div>
              )}
              {hasActivity && activity && (
                <p className="data-scope-note">{`Within ${activity.inspectedTasks} loaded operations${activity.tasksHaveMore ? "; more available" : ""}.`}</p>
              )}
              {currentActivity?.error && (
                <div className="alert" role="alert">
                  <p>Activity could not be loaded. Open Activity to retry.</p>
                  <p>{currentActivity.error}</p>
                </div>
              )}
              {activity?.recentTasks.length ? (
                <div className="overview-task-list">
                  {activity.recentTasks.map((task) => (
                    <article key={task.taskId}>
                      <span className="status-pill">
                        {taskStatusLabel(task.status)}
                      </span>
                      <div>
                        <button
                          className="overview-task-link"
                          onClick={() =>
                            openTask ? openTask(task.taskId) : go("monitor")
                          }
                        >
                          {taskFunctionLabel(task.function)}
                        </button>
                        <small>{task.sourceId || task.taskId}</small>
                      </div>
                    </article>
                  ))}
                </div>
              ) : (
                !currentActivity?.error && (
                  <p className="overview-work-state" role="status">
                    {activity
                      ? "No recent activity is visible."
                      : "Loading recent activity…"}
                  </p>
                )
              )}
            </section>
          )}
        </div>
      )}
      <ApplicationAreaLinks catalog={catalog} go={go} />
      <details className="model-details">
        <summary>Application details</summary>
        <dl>
          <div>
            <dt>Application</dt>
            <dd>{app.name}</dd>
          </div>
          <div>
            <dt>Your role</dt>
            <dd>{catalog ? applicationRoleLabel(catalog) : "—"}</dd>
          </div>
          <div>
            <dt>Lifecycle state</dt>
            <dd>{app.status}</dd>
          </div>
          <div>
            <dt>Model type</dt>
            <dd>{app.kind || "Multidimensional EPM"}</dd>
          </div>
        </dl>
      </details>
      {catalog && (
        <ApplicationDecisions
          key={`${app.workspaceId}:${app.applicationId}`}
          scope={{
            workspaceId: app.workspaceId,
            applicationId: app.applicationId,
          }}
          catalog={catalog}
          onRequestTransition={onRequestTransition}
        />
      )}
    </div>
  );
}

function Metric({
  value,
  label,
  action,
  actionLabel,
}: {
  value: string;
  label: string;
  action?: () => void;
  actionLabel?: string;
}) {
  const content = (
    <>
      <strong>{value}</strong>
      <span>{label}</span>
      {action && <small>{actionLabel} →</small>}
    </>
  );
  return action ? (
    <button type="button" className="metric" onClick={action}>
      {content}
    </button>
  ) : (
    <div className="metric">{content}</div>
  );
}
