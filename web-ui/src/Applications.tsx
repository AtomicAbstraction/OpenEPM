import { useViewMemory } from "./view-memory";
import "./entry-workspaces.css";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ApiError, request } from "./api";
import { useManagedWorkspaces } from "./managed-workspaces";
import { WorkspaceAccessReview } from "./WorkspaceAccessReview";
import { BootstrapGroupPicker } from "./BootstrapGroupPicker";
import type { BootstrapGroup } from "./workspace-access";
import {
  workspacePeople,
  personApplications,
  bootstrapGroups,
} from "./workspace-access";
import { ApplicationPurge } from "./ApplicationPurge";
import type { ApplicationCatalog, ApplicationSummary } from "./types";
import {
  setUnsavedWork,
  usePreservedDraft,
  useUnsavedWork,
  type DraftRecoveryLease,
} from "./unsaved-work";

const APPLICATION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
const MAX_APPLICATION_PREFERENCES = 30;

type ApplicationPreferences = {
  favorites: string[];
  recent: string[];
};

const EMPTY_APPLICATION_PREFERENCES: ApplicationPreferences = {
  favorites: [],
  recent: [],
};

function applicationKey(application: ApplicationSummary) {
  return `${application.workspaceId}/${application.applicationId}`;
}

export function applicationPreferenceKey(identityBinding: string) {
  return `openepm:applications:v2:${identityBinding}`;
}

export function readApplicationPreferences(
  identityBinding: string,
): ApplicationPreferences {
  if (
    !/^[0-9a-f]{64}$/.test(identityBinding) ||
    typeof window === "undefined"
  ) {
    return EMPTY_APPLICATION_PREFERENCES;
  }
  try {
    const value = JSON.parse(
      window.localStorage.getItem(applicationPreferenceKey(identityBinding)) ||
        "{}",
    ) as Partial<ApplicationPreferences>;
    const bounded = (items: unknown) =>
      Array.isArray(items)
        ? [
            ...new Set(
              items.filter((item): item is string => typeof item === "string"),
            ),
          ].slice(0, MAX_APPLICATION_PREFERENCES)
        : [];
    return {
      favorites: bounded(value.favorites),
      recent: bounded(value.recent),
    };
  } catch {
    return EMPTY_APPLICATION_PREFERENCES;
  }
}

function writeApplicationPreferences(
  identityBinding: string,
  preferences: ApplicationPreferences,
) {
  if (!/^[0-9a-f]{64}$/.test(identityBinding) || typeof window === "undefined")
    return;
  try {
    window.localStorage.setItem(
      applicationPreferenceKey(identityBinding),
      JSON.stringify(preferences),
    );
  } catch {
    // Personal display preferences must never block an authorized application.
  }
}

export type CreatedApplication = ApplicationSummary & {
  enabledCapabilities: string[];
  capabilityRevision: number;
  authorizationModel?: "group_assignments";
  administratorGroupId?: string;
};

export function applicationCreateProgram(
  applicationId: string,
  name: string,
  administratorGroupId?: string,
) {
  return {
    languageVersion: 2,
    function: "workspace.application.create",
    arguments: {
      applicationId,
      name,
      kind: "multidimensional",
      ...(administratorGroupId ? { administratorGroupId } : {}),
    },
  };
}

type CreationRequest = {
  workspaceId: string;
  idempotencyKey: string;
  confirmed: true;
  program: ReturnType<typeof applicationCreateProgram>;
};

type OriginalCreation = { owner: string; request: CreationRequest };
type RecordedCreation = { application: CreatedApplication; open: boolean };

const creationRefusals = new Set([
  "APPLICATION_ID_OR_NAME_EXISTS",
  "APPLICATION_GROUP_BOOTSTRAP_UNAVAILABLE",
  "LAST_REACHABLE_APPLICATION_ADMINISTRATOR",
  "CONFIRMATION_REQUIRED",
  "PROGRAMMABLE_BLUEPRINT_SCHEMA_MISMATCH",
  "V2_APPLICATION_CREATE_INVALID",
  "WORKSPACE_ADMIN_REQUIRED",
  "WORKSPACE_UNAVAILABLE",
]);

function confirmsCreation(
  reply: unknown,
  { workspaceId, program }: CreationRequest,
): reply is CreatedApplication {
  if (!reply || typeof reply !== "object" || Array.isArray(reply)) return false;
  const application = reply as Partial<CreatedApplication>;
  return (
    application.workspaceId === workspaceId &&
    application.applicationId === program.arguments.applicationId &&
    application.name === program.arguments.name &&
    application.kind === program.arguments.kind &&
    application.status === "Active" &&
    (program.arguments.administratorGroupId === undefined ||
      (application.authorizationModel === "group_assignments" &&
        application.administratorGroupId ===
          program.arguments.administratorGroupId)) &&
    application.capabilityRevision === 0 &&
    Array.isArray(application.enabledCapabilities) &&
    application.enabledCapabilities.length === 0
  );
}

export function Applications({
  applications,
  selected,
  catalog,
  issuer = "",
  subject = "",
  identityBinding = "",
  choose,
  created,
  deleted,
  selectWorkspace,
  managedWorkspaceId = "",
  selectManagedWorkspace,
  section,
  onNavigateSection,
  onRequestTransition = (action) => action(),
}: {
  applications: ApplicationSummary[];
  selected: number;
  catalog: ApplicationCatalog | null;
  issuer?: string;
  subject?: string;
  identityBinding?: string;
  choose: (index: number) => void;
  created: (
    application: CreatedApplication,
    signal: AbortSignal,
    open: boolean,
  ) => Promise<void>;
  deleted?: (workspaceId: string, applicationId: string) => Promise<void>;
  selectWorkspace?: (index: number) => void;
  managedWorkspaceId?: string;
  selectManagedWorkspace?: (workspaceId: string) => void;
  section?: "applications" | "workspace";
  onNavigateSection?: (section: "applications" | "workspace") => void;
  onRequestTransition?: (action: () => void) => void;
}) {
  const selectedApp = applications[selected];
  const [localSection, setLocalSection] = useState<
    "applications" | "workspace"
  >("applications");
  const activeSection = section || localSection;
  const workspaceView = activeSection === "workspace";
  const pageHeading = useRef<HTMLHeadingElement>(null);
  const previousSection = useRef(activeSection);
  const [visitedWorkspace, setVisitedWorkspace] = useState(workspaceView);
  const [locallyChosen, setLocallyChosen] = useState("");
  const managed = useManagedWorkspaces(
    JSON.stringify([issuer, subject]),
    !selectedApp || Boolean(issuer && subject),
    managedWorkspaceId || locallyChosen,
    selectedApp?.workspaceId || "",
  );
  const workspaceId = managed.id;
  const current =
    selectedApp?.workspaceId === workspaceId ? selectedApp : undefined;
  const applicationCatalog = current ? catalog : null;
  const workspaceFunctions =
    managed.management?.functions ||
    applicationCatalog?.workspaceFunctions ||
    [];
  const creationOwner = JSON.stringify([issuer, subject, workspaceId]);
  const workspaceAdministrator =
    Boolean(managed.management) ||
    applicationCatalog?.applicationAccess.workspaceAdministrator === true;
  const canCreate = managed.management
    ? workspaceFunctions.includes("workspace.application.create") &&
      workspaceFunctions.includes(bootstrapGroups)
    : workspaceAdministrator;
  const guidedGroup = Boolean(workspaceFunctions.includes(bootstrapGroups));
  const groupContext = JSON.stringify([
    creationOwner,
    catalog?.accessContext,
    catalog?.revisions.security,
    guidedGroup,
  ]);
  const [groupChoice, setGroupChoice] = useState<{
    context: string;
    group: BootstrapGroup;
  } | null>(null);
  const group =
    groupChoice?.context === groupContext ? groupChoice.group : null;
  const blueprintDimensions = (
    managed.management?.applicationBlueprint ||
    applicationCatalog?.applicationBlueprint
  )?.dimensions;
  const [createOpen, setCreateOpen] = useState(false);
  const [blueprintHelpOpen, setBlueprintHelpOpen] = useState(false);
  const blueprintHelpId = useId();
  const blueprintHelpRef = useRef<HTMLDivElement | null>(null);
  const [applicationId, setApplicationId] = useState("");
  const [name, setName] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [savedCreation, setSavedCreation] = useState<OriginalCreation | null>(
    null,
  );
  const pendingCreation =
    savedCreation?.owner === creationOwner ? savedCreation : null;
  const creationRecovery = usePreservedDraft(
    workspaceId,
    "",
    `application-creation:${creationOwner}`,
    "Unconfirmed application creation",
    Boolean(pendingCreation),
    pendingCreation,
    setSavedCreation,
  );
  const activeCreation = useRef<AbortController | null>(null);
  const activeOpening = useRef<AbortController | null>(null);
  const [committedApplication, setCommittedApplication] =
    useState<RecordedCreation | null>(null);
  const [opening, setOpening] = useState(false);
  const [openingError, setOpeningError] = useState("");
  const [completedCreation, setCompletedCreation] = useState<
    (RecordedCreation & { owner: string }) | null
  >(null);
  const completion =
    completedCreation?.owner === creationOwner ? completedCreation : null;
  const completedIndex =
    completion && !completion.open
      ? applications.findIndex(
          (application) =>
            application.workspaceId === completion.application.workspaceId &&
            application.applicationId === completion.application.applicationId,
        )
      : -1;
  const creationDraftId = `application-create:${workspaceId || "none"}`;
  useUnsavedWork(
    creationDraftId,
    "Unsaved application creation",
    Boolean(createOpen && !pendingCreation && (applicationId || name || group)),
  );
  const [error, setError] = useState("");
  const [directoryView, setDirectoryView] = useViewMemory<{
    query: string;
    favoritesOnly: boolean;
    returnApplication: string;
  }>(creationOwner, "application-directory", {
    query: "",
    favoritesOnly: false,
    returnApplication: "",
  });
  const { query, favoritesOnly } = directoryView;
  const searchInput = useRef<HTMLInputElement>(null);
  const catalogue = useRef<HTMLElement>(null);
  const restoredOwner = useRef<string | null>(null);
  const [preferences, setPreferences] = useState(() =>
    readApplicationPreferences(identityBinding),
  );

  const workspaces = useMemo(() => {
    const found = new Map<string, string>();
    for (const application of applications)
      if (!found.has(application.workspaceId))
        found.set(
          application.workspaceId,
          application.workspaceName || application.workspaceId,
        );
    for (const workspace of managed.workspaces)
      found.set(workspace.workspaceId, workspace.workspaceName);
    return [...found].map(([workspaceId, workspaceName]) => ({
      workspaceId,
      workspaceName,
    }));
  }, [applications, managed.workspaces]);
  const currentWorkspace = workspaces.find(
    (workspace) => workspace.workspaceId === workspaceId,
  );
  const canInspectWorkspace = Boolean(
    workspaceAdministrator &&
      currentWorkspace &&
      ((workspaceFunctions.includes(workspacePeople) &&
        workspaceFunctions.includes(personApplications)) ||
        (current && deleted)),
  );
  useLayoutEffect(() => {
    if (workspaceView || previousSection.current !== activeSection)
      pageHeading.current?.scrollIntoView?.({
        block: "start",
        inline: "nearest",
      });
    previousSection.current = activeSection;
  }, [activeSection, workspaceView]);
  useEffect(() => {
    if (!workspaceView) return;
    setVisitedWorkspace(true);
    // Section navigation uses the host's existing draft guard. After an
    // approved departure, discard only the ordinary creation form; retained
    // creation requests and their recovery leases remain untouched.
    setCreateOpen(false);
    setApplicationId("");
    setName("");
    setGroupChoice(null);
    setBlueprintHelpOpen(false);
  }, [workspaceView]);
  function navigateSection(next: "applications" | "workspace") {
    if (next === activeSection) return;
    if (onNavigateSection) onNavigateSection(next);
    else onRequestTransition(() => setLocalSection(next));
  }

  useLayoutEffect(() => {
    setPreferences(readApplicationPreferences(identityBinding));
  }, [identityBinding, issuer, subject]);

  useLayoutEffect(() => {
    setSubmitting(false);
    setOpening(false);
    setCommittedApplication(null);
    setError("");
    return () => {
      activeCreation.current?.abort();
      activeCreation.current = null;
      activeOpening.current?.abort();
      activeOpening.current = null;
    };
  }, [creationOwner]);

  useEffect(() => {
    if (!blueprintHelpOpen) return;
    const dismiss = (event: MouseEvent) => {
      if (blueprintHelpRef.current?.contains(event.target as Node)) return;
      setBlueprintHelpOpen(false);
    };
    document.addEventListener("click", dismiss);
    return () => document.removeEventListener("click", dismiss);
  }, [blueprintHelpOpen]);

  const catalogEntries = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase();
    const favoriteSet = new Set(preferences.favorites);
    const recentRank = new Map(
      preferences.recent.map((key, index) => [key, index]),
    );
    return applications
      .map((application, index) => {
        const key = applicationKey(application);
        return {
          application,
          index,
          key,
          favorite: favoriteSet.has(key),
          recentRank: recentRank.get(key),
        };
      })
      .filter(({ application, favorite }) => {
        if (
          currentWorkspace &&
          application.workspaceId !== currentWorkspace.workspaceId
        )
          return false;
        if (favoritesOnly && !favorite) return false;
        if (!normalizedQuery) return true;
        return [
          application.name,
          application.workspaceId,
          application.applicationId,
        ].some((value) => value.toLocaleLowerCase().includes(normalizedQuery));
      })
      .sort((left, right) => {
        if (left.favorite !== right.favorite) return left.favorite ? -1 : 1;
        const leftRank = left.recentRank ?? Number.MAX_SAFE_INTEGER;
        const rightRank = right.recentRank ?? Number.MAX_SAFE_INTEGER;
        if (leftRank !== rightRank) return leftRank - rightRank;
        return left.index - right.index;
      });
  }, [
    applications,
    currentWorkspace?.workspaceId,
    favoritesOnly,
    preferences,
    query,
  ]);

  const workspaceApplications = applications.filter(
    (application) =>
      !currentWorkspace ||
      application.workspaceId === currentWorkspace.workspaceId,
  );
  const favoriteCount = workspaceApplications.filter((application) =>
    preferences.favorites.includes(applicationKey(application)),
  ).length;
  useLayoutEffect(() => {
    if (restoredOwner.current === creationOwner) return;
    restoredOwner.current = creationOwner;
    if (!directoryView.returnApplication || createOpen || pendingCreation)
      return;
    const origin = Array.from(
      catalogue.current?.querySelectorAll<HTMLButtonElement>(
        "[data-application-key]",
      ) || [],
    ).find(
      (button) =>
        button.dataset.applicationKey === directoryView.returnApplication,
    );
    (origin || searchInput.current)?.focus();
  }, [
    creationOwner,
    catalogEntries,
    directoryView.returnApplication,
    createOpen,
    pendingCreation,
  ]);

  function chooseWorkspace(workspaceId: string) {
    const index = applications.findIndex(
      (application) => application.workspaceId === workspaceId,
    );
    if (index >= 0) {
      setLocallyChosen("");
      (selectWorkspace || choose)(index);
    } else if (managed.workspaces.some((w) => w.workspaceId === workspaceId)) {
      if (selectManagedWorkspace) selectManagedWorkspace(workspaceId);
      else onRequestTransition(() => setLocallyChosen(workspaceId));
    }
  }

  function remember(preference: ApplicationPreferences) {
    setPreferences(preference);
    writeApplicationPreferences(identityBinding, preference);
  }

  function openApplication(index: number, key: string) {
    setDirectoryView((current) => ({ ...current, returnApplication: key }));
    remember({
      ...preferences,
      recent: [key, ...preferences.recent.filter((item) => item !== key)].slice(
        0,
        MAX_APPLICATION_PREFERENCES,
      ),
    });
    choose(index);
  }

  function toggleFavorite(key: string) {
    const favorites = preferences.favorites.includes(key)
      ? preferences.favorites.filter((item) => item !== key)
      : [key, ...preferences.favorites].slice(0, MAX_APPLICATION_PREFERENCES);
    remember({ ...preferences, favorites });
  }

  const trimmedId = applicationId.trim();
  const trimmedName = name.trim();
  const valid = useMemo(
    () =>
      Boolean(
        currentWorkspace &&
          canCreate &&
          (!guidedGroup || group) &&
          APPLICATION_ID.test(trimmedId) &&
          trimmedName &&
          Array.from(trimmedName).length <= 200,
      ),
    [currentWorkspace, canCreate, trimmedId, trimmedName, guidedGroup, group],
  );

  function clearCreationFeedback() {
    setCompletedCreation(null);
    setError("");
  }

  function submit() {
    if (
      !currentWorkspace ||
      !valid ||
      pendingCreation ||
      activeCreation.current ||
      committedApplication
    )
      return;
    const original: OriginalCreation = {
      owner: creationOwner,
      request: {
        workspaceId,
        confirmed: true,
        idempotencyKey: `application-ui-${crypto.randomUUID()}`,
        program: applicationCreateProgram(
          trimmedId,
          trimmedName,
          group?.groupId,
        ),
      },
    };
    try {
      const lease = creationRecovery.retain(original);
      setSavedCreation(original);
      void sendCreation(original, lease, true);
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Unable to retain the original request.",
      );
    }
  }

  function retryCreation() {
    if (
      !pendingCreation ||
      !creationRecovery.lease ||
      !workspaceAdministrator ||
      activeCreation.current
    )
      return;
    try {
      const lease = creationRecovery.retain(
        pendingCreation,
        creationRecovery.lease,
      );
      void sendCreation(pendingCreation, lease, false);
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Unable to restore the original request.",
      );
    }
  }

  async function sendCreation(
    original: OriginalCreation,
    lease: DraftRecoveryLease,
    initial: boolean,
  ) {
    const controller = new AbortController();
    activeCreation.current = controller;
    setSubmitting(true);
    setError("");
    setCompletedCreation(null);
    try {
      const result = await request<unknown>(
        "/api/workspace-application",
        original.request,
        controller.signal,
      );
      if (!confirmsCreation(result, original.request)) {
        setError("The response could not confirm the original application.");
        return;
      }
      creationRecovery.release(lease, null);
      setSavedCreation(null);
      const committed = {
        application: result,
        open:
          initial &&
          (!original.request.program.arguments.administratorGroupId ||
            Boolean(group?.actorMember)),
      };
      setCommittedApplication(committed);
      setApplicationId("");
      setName("");

      setCreateOpen(false);
      setBlueprintHelpOpen(false);
      // The write is committed. Settle this editor before navigation can read
      // the registry, without discarding any other editor's work.
      setUnsavedWork(creationDraftId, "Unsaved application creation", false);
      await refreshCreation(committed);
    } catch (reason) {
      if (controller.signal.aborted) return;
      if (
        initial &&
        reason instanceof ApiError &&
        creationRefusals.has(reason.code)
      ) {
        creationRecovery.release(lease, null);
        setSavedCreation(null);

        setError(reason.message);
      } else {
        setError("The original application creation is still unconfirmed.");
      }
    } finally {
      if (activeCreation.current === controller) {
        activeCreation.current = null;
        setSubmitting(false);
      }
    }
  }

  async function refreshCreation({ application, open }: RecordedCreation) {
    if (activeOpening.current) return;
    const controller = new AbortController();
    activeOpening.current = controller;
    setOpening(true);
    setOpeningError("");
    try {
      await created(application, controller.signal, open);
      if (controller.signal.aborted) return;
      setCommittedApplication(null);
      setCompletedCreation({ owner: creationOwner, application, open });
    } catch (reason) {
      if (!controller.signal.aborted)
        setOpeningError(
          reason instanceof Error
            ? reason.message
            : "Unable to refresh the application catalogue.",
        );
    } finally {
      if (activeOpening.current === controller) {
        activeOpening.current = null;
        setOpening(false);
      }
    }
  }

  return (
    <div className="page applications-page">
      <div className="page-heading application-heading">
        <div>
          <h1 ref={pageHeading}>
            {workspaceView ? "Workspace administration" : "Applications"}
          </h1>
          <p>
            {workspaceView
              ? "Review workspace access and application lifecycle operations."
              : "Choose a model in your workspace."}
          </p>
        </div>
        <button
          hidden={workspaceView || !canCreate}
          className="primary-action"
          onClick={() =>
            onRequestTransition(() => {
              setCreateOpen((value) => !value);
              setBlueprintHelpOpen(false);
              setApplicationId("");
              setName("");
              setGroupChoice(null);
            })
          }
          disabled={
            !canCreate ||
            !currentWorkspace ||
            submitting ||
            Boolean(pendingCreation) ||
            Boolean(committedApplication)
          }
          aria-expanded={createOpen && !pendingCreation}
          aria-controls="create-application-panel"
        >
          {createOpen && !pendingCreation
            ? "Close creation"
            : "Create application"}
        </button>
      </div>

      <section className="workspace-context" aria-label="Workspace selection">
        <label>
          Workspace selector
          <select
            aria-label="Workspace selector"
            value={currentWorkspace?.workspaceId || ""}
            disabled={!workspaces.length}
            onChange={(event) => chooseWorkspace(event.target.value)}
          >
            {workspaces.map((workspace) => (
              <option key={workspace.workspaceId} value={workspace.workspaceId}>
                {workspace.workspaceName} ({workspace.workspaceId})
              </option>
            ))}
          </select>
        </label>
        <div className="workspace-refresh">
          <button
            type="button"
            disabled={managed.busy}
            onClick={managed.refresh}
          >
            Refresh workspaces
          </button>
          {managed.busy && <p role="status">Reading workspaces…</p>}
          {managed.error && <p role="status">{managed.error}</p>}
          {managed.missing && (
            <p role="status">
              This workspace is unavailable under your current access.
            </p>
          )}
        </div>
        <details className="workspace-context-details">
          <summary>Workspace details</summary>
          <p>
            Workspace ID: <code>{currentWorkspace?.workspaceId || "—"}</code>
          </p>
          <p>
            {workspaceAdministrator
              ? "Workspace Administrator"
              : "Application access"}
          </p>
          <p>
            {workspaceAdministrator
              ? canCreate
                ? "You can create applications and manage access in this workspace."
                : "You can review access in this workspace."
              : "Open any application granted to your account."}
          </p>
        </details>
      </section>

      {(canInspectWorkspace || workspaceView) && (
        <nav className="workspace-directory-nav" aria-label="Workspace views">
          <button
            type="button"
            aria-current={!workspaceView ? "page" : undefined}
            onClick={() => navigateSection("applications")}
          >
            Applications
          </button>
          {canInspectWorkspace && (
            <button
              type="button"
              aria-current={workspaceView ? "page" : undefined}
              onClick={() => navigateSection("workspace")}
            >
              Workspace administration
            </button>
          )}
        </nav>
      )}

      <div className="application-directory-content" hidden={workspaceView}>
        {createOpen && !pendingCreation && (
          <section
            className="create-application-panel"
            id="create-application-panel"
            aria-labelledby="create-application-title"
          >
            <div className="section-title">
              <div>
                <h2 id="create-application-title">Create application</h2>
                <p>
                  Start with eight empty dimensions: Account, Entity, Year,
                  Period, View, Value, Scenario and Data Type.{" "}
                  {guidedGroup
                    ? "The selected group will manage application access. Business data permissions are assigned separately."
                    : "You will be the application's administrator and can define its members, attributes and calculations."}
                </p>
              </div>
              <span className="workspace-pill">
                Workspace · {currentWorkspace?.workspaceName} (
                {currentWorkspace?.workspaceId})
              </span>
            </div>
            <div className="application-create-fields">
              <label>
                Application name
                <input
                  aria-label="Application name"
                  autoFocus
                  value={name}
                  maxLength={200}
                  disabled={submitting}
                  placeholder="Operating Model"
                  onChange={(event) => {
                    setName(event.target.value);
                    clearCreationFeedback();
                  }}
                />
                <small>Name shown in navigation and application lists.</small>
              </label>
              <label>
                Stable application ID
                <input
                  aria-label="Stable application ID"
                  value={applicationId}
                  maxLength={200}
                  disabled={submitting}
                  placeholder="operating-model"
                  onChange={(event) => {
                    setApplicationId(event.target.value);
                    clearCreationFeedback();
                  }}
                />
                <small>Letters, numbers, dots, underscores and hyphens.</small>
              </label>
            </div>
            {guidedGroup && (
              <BootstrapGroupPicker
                key={groupContext}
                workspaceId={workspaceId}
                disabled={submitting}
                selected={group}
                choose={(value) => {
                  setGroupChoice(
                    value ? { context: groupContext, group: value } : null,
                  );
                  clearCreationFeedback();
                }}
              />
            )}
            <div className="application-blueprint-help" ref={blueprintHelpRef}>
              <button
                type="button"
                className="secondary"
                aria-expanded={blueprintHelpOpen}
                aria-controls={blueprintHelpId}
                onClick={() => setBlueprintHelpOpen((value) => !value)}
                onKeyDown={(event) => {
                  if (!blueprintHelpOpen || event.key !== "Escape") return;
                  event.preventDefault();
                  event.stopPropagation();
                  setBlueprintHelpOpen(false);
                }}
              >
                What is created automatically?
              </button>
              <div
                id={blueprintHelpId}
                role="region"
                aria-label="Automatic application blueprint"
                hidden={!blueprintHelpOpen}
              >
                {blueprintDimensions?.length ? (
                  <>
                    <p>
                      Each axis below is created automatically. A fact’s
                      coordinate will include a member on each axis.
                    </p>
                    <dl className="application-blueprint-dimensions">
                      {blueprintDimensions.map((dimension) => (
                        <div key={dimension.dimensionId}>
                          <dt>{dimension.name}</dt>
                          <dd>{dimension.shortDescription}</dd>
                        </div>
                      ))}
                    </dl>
                    <p>
                      Add business members, hierarchies, formulas and custom
                      attributes after creation.
                    </p>
                  </>
                ) : (
                  <p>
                    The current workspace did not provide a blueprint preview.
                  </p>
                )}
              </div>
            </div>

            <div className="application-create-actions">
              <button
                className="primary-action"
                disabled={!valid || submitting}
                onClick={submit}
              >
                {submitting
                  ? "Creating…"
                  : guidedGroup && !group
                    ? "Create application"
                    : guidedGroup && !group?.actorMember
                      ? "Create for selected group"
                      : "Create and open"}
              </button>
            </div>
            {error && (
              <p className="inline-error" role="alert">
                {error}
              </p>
            )}
          </section>
        )}

        {pendingCreation && (
          <section
            className="create-application-panel"
            aria-labelledby="pending-creation-title"
          >
            <h2 id="pending-creation-title">
              Application creation unconfirmed
            </h2>
            <p role="status">
              {submitting
                ? "Waiting for the original application creation."
                : "The outcome is still unconfirmed."}
            </p>
            <p>
              {pendingCreation.request.program.arguments.name} (
              {pendingCreation.request.program.arguments.applicationId})
            </p>
            <p>
              Workspace {pendingCreation.request.workspaceId}. Retry the same
              request to recover an existing result or finish the confirmed
              creation.
            </p>
            {!workspaceAdministrator && (
              <p>Retry requires current Workspace Administrator access.</p>
            )}
            {error && (
              <p className="inline-error" role="alert">
                {error}
              </p>
            )}
            <button
              type="button"
              className="primary-action"
              onClick={retryCreation}
              disabled={
                submitting || !workspaceAdministrator || !creationRecovery.lease
              }
            >
              Retry original creation
            </button>
            <details className="context-note">
              <summary>Original MCP request</summary>
              <p>
                Use the workspace listener for{" "}
                {pendingCreation.request.workspaceId} with the account that
                approved the request.
              </p>
              <pre className="creation-request">
                {JSON.stringify(
                  {
                    tool: "execute_v2_workspace_program",
                    arguments: {
                      program: pendingCreation.request.program,
                      idempotency_key: pendingCreation.request.idempotencyKey,
                    },
                  },
                  null,
                  2,
                )}
              </pre>
            </details>
          </section>
        )}

        {committedApplication && (
          <section
            className="create-application-panel"
            aria-labelledby="created-application-title"
          >
            <h2 id="created-application-title">
              {committedApplication.open
                ? "Application created"
                : "Application creation recorded"}
            </h2>
            <p role="status">
              {committedApplication.application.name} (
              {committedApplication.application.workspaceId} /{" "}
              {committedApplication.application.applicationId}) was created
              successfully.
              {opening
                ? " Refreshing your application catalogue…"
                : committedApplication.open
                  ? " Refresh the catalogue to open the model."
                  : " Refresh the catalogue to see current applications."}
            </p>
            {openingError && (
              <p className="inline-error" role="alert">
                {committedApplication.open
                  ? "The application was created, but it could not be opened: "
                  : "The catalogue could not be refreshed: "}
                {openingError}
              </p>
            )}
            <button
              className="primary-action"
              disabled={opening}
              onClick={() => void refreshCreation(committedApplication)}
            >
              {opening
                ? "Refreshing…"
                : committedApplication.open
                  ? "Refresh and open"
                  : "Refresh catalogue"}
            </button>
          </section>
        )}

        {completion && (
          <div className="application-creation-result">
            <p className="write-result" role="status">
              {completion.open
                ? `${completion.application.name} was created and opened.`
                : `${completion.application.name} was created.`}
            </p>
            {completedIndex >= 0 && (
              <button
                type="button"
                aria-label={`Open application: ${applications[completedIndex].name}`}
                onClick={() =>
                  openApplication(
                    completedIndex,
                    applicationKey(applications[completedIndex]),
                  )
                }
              >
                Open application
              </button>
            )}
          </div>
        )}
        <section
          ref={catalogue}
          className="application-catalog"
          aria-labelledby="catalog-title"
        >
          <div className="application-catalog-toolbar">
            <div>
              <h2 id="catalog-title">Applications in this workspace</h2>
              <p>
                {catalogEntries.length} of {workspaceApplications.length}{" "}
                applications shown. Favorites and recent ordering are personal
                to this browser.
              </p>
            </div>
            <label className="application-search">
              <span>Search applications</span>
              <input
                ref={searchInput}
                type="search"
                value={query}
                placeholder="Name, workspace or application ID"
                onChange={(event) =>
                  setDirectoryView((current) => ({
                    ...current,
                    query: event.target.value,
                  }))
                }
              />
            </label>
          </div>
          <div
            className="application-catalog-filters"
            role="group"
            aria-label="Catalogue filters"
          >
            <button
              className={!favoritesOnly ? "active" : ""}
              aria-pressed={!favoritesOnly}
              onClick={() =>
                setDirectoryView((current) => ({
                  ...current,
                  favoritesOnly: false,
                }))
              }
            >
              All applications
            </button>
            <button
              className={favoritesOnly ? "active" : ""}
              aria-pressed={favoritesOnly}
              onClick={() =>
                setDirectoryView((current) => ({
                  ...current,
                  favoritesOnly: true,
                }))
              }
            >
              Favorites ({favoriteCount})
            </button>
          </div>

          {catalogEntries.length ? (
            <div className="application-grid">
              {catalogEntries.map(
                ({ application: app, index, key, favorite, recentRank }) => (
                  <article
                    key={key}
                    className={
                      index === selected
                        ? "application-card selected"
                        : "application-card"
                    }
                  >
                    <button
                      className="application-card-open"
                      data-application-key={key}
                      onClick={() => openApplication(index, key)}
                    >
                      <span className="sr-only">Open</span>{" "}
                      <span className="app-logo" aria-hidden="true">
                        {app.name.slice(0, 1)}
                      </span>
                      <span className="application-card-copy">
                        <strong>{app.name}</strong>{" "}
                        <span>
                          {app.workspaceId} / {app.applicationId}
                        </span>
                      </span>{" "}
                      <span className="status">
                        <i />
                        {app.status}
                      </span>{" "}
                      {recentRank !== undefined && (
                        <span className="recent-application">
                          {recentRank === 0 ? "Most recent" : "Recent"}
                        </span>
                      )}
                      <em aria-hidden="true">Open →</em>
                    </button>
                    <button
                      className={
                        favorite ? "favorite-button active" : "favorite-button"
                      }
                      aria-pressed={favorite}
                      aria-label={`${favorite ? "Remove" : "Add"} ${app.name} ${
                        favorite ? "from" : "to"
                      } favorites`}
                      onClick={() => toggleFavorite(key)}
                    >
                      <span aria-hidden="true">{favorite ? "★" : "☆"}</span>
                    </button>
                  </article>
                ),
              )}
            </div>
          ) : (
            <div className="empty-state application-catalog-empty">
              <span aria-hidden="true">⌕</span>
              <strong>
                {!workspaceApplications.length
                  ? "No applications available"
                  : query.trim()
                    ? "No matching applications"
                    : "No favorite applications"}
              </strong>
              <p>
                {!workspaceApplications.length
                  ? "No applications are available to you in this workspace."
                  : query.trim()
                    ? "Try another search or clear the filters."
                    : "Star an application in this workspace to add it to Favorites."}
              </p>
              {workspaceApplications.length > 0 && (query || favoritesOnly) && (
                <button
                  type="button"
                  onClick={() => {
                    setDirectoryView((current) => ({
                      ...current,
                      query: "",
                      favoritesOnly: false,
                    }));
                    searchInput.current?.focus();
                  }}
                >
                  Clear filters
                </button>
              )}
            </div>
          )}
        </section>
      </div>
      {workspaceView && !canInspectWorkspace && (
        <section className="panel" role="status">
          <p>
            {managed.busy
              ? "Reading workspace access…"
              : "Workspace administration is unavailable under your current access."}
          </p>
        </section>
      )}
      {canInspectWorkspace && visitedWorkspace && (
        <div
          className="application-administration"
          hidden={!workspaceView}
          role="region"
          aria-label="Workspace administration"
        >
          {workspaceAdministrator &&
            currentWorkspace &&
            workspaceFunctions.includes(workspacePeople) &&
            workspaceFunctions.includes(personApplications) && (
              <WorkspaceAccessReview
                key={JSON.stringify([
                  creationOwner,
                  applicationCatalog?.accessContext,
                  applicationCatalog?.revisions.security,
                ])}
                workspaceId={workspaceId}
                workspaceName={currentWorkspace.workspaceName}
                autoOpen
                active={workspaceView}
              />
            )}
          {workspaceAdministrator && current && currentWorkspace && deleted && (
            <ApplicationPurge
              workspaceId={currentWorkspace.workspaceId}
              applicationId={current?.applicationId || ""}
              issuer={issuer}
              subject={subject}
              deleted={deleted}
            />
          )}
        </div>
      )}
    </div>
  );
}
