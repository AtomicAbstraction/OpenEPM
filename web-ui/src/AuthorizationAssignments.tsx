import {
  ReviewedTemplateSummary,
  validTemplatePreview,
  validTemplateConfiguration,
} from "./StarterRoleTemplates";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ApiError,
  canonicalJson,
  readSecurityProgram,
  type AdmittedEffectPacket,
} from "./api";
import { useApplicationSecurityChange } from "./application-security-change";
import { validRequesterBenefit } from "./RequesterBenefit";
import { SecurityChangeOutcome } from "./SecurityChangeOutcome";
import { useStableMutationIntentKey } from "./mutation-intent";
import { outcomeAuthorityKey } from "./ReceiptInspector";
import type { ApplicationCatalog, ApplicationSummary } from "./types";
import {
  collectionKeys,
  scopeLabel,
  validWorkflowDuties,
} from "./authorization-config";
import type {
  Assignment,
  Group,
  Privilege,
  Configuration,
  Collection,
  Change,
  Preview,
} from "./authorization-config";
import {
  AssignmentPermissions,
  assignmentPrivilegeLimit,
} from "./AssignmentPermissions";
import { AssignmentIdentityChoice } from "./AssignmentIdentityChoice";
import { AuthorizationDefinitions } from "./AuthorizationDefinitions";
import { AuthorizationCatalogue } from "./AuthorizationCatalogue";
import { AssignmentResourceSummary } from "./AssignmentResourceSummary";
import { authorizationActionLabel } from "./authorization-display";
import { useUnsavedWork } from "./unsaved-work";
import { useViewMemory } from "./view-memory";
import { collectAllContinuations } from "./continuation";

const CONFIG = "security.application.authorization.read";
const PREVIEW = "security.application.authorization.preview";
const APPLY = "security.application.authorization.apply";
type AuthorizationPanel = "assignments" | "roles" | "scopes";
type AuthorizationTarget = { panel: AuthorizationPanel; selectedId: string };
function groupLabel(group: Group) {
  return group.displayName || group.groupName || "Unresolved group";
}

function validConfig(config: Configuration, app: ApplicationSummary) {
  return (
    config &&
    config.workspaceId === app.workspaceId &&
    config.applicationId === app.applicationId &&
    Number.isSafeInteger(config.revision) &&
    config.revision >= 0 &&
    typeof config.complete === "boolean" &&
    typeof config.canManageRoles === "boolean" &&
    (config.canManageWorkflowDuties === undefined ||
      (typeof config.canManageWorkflowDuties === "boolean" &&
        typeof config.workflowDutiesComplete === "boolean" &&
        validWorkflowDuties(config.availableWorkflowDuties))) &&
    typeof config.canManageScopes === "boolean" &&
    typeof config.canManageAssignments === "boolean" &&
    ["legacy", "group_assignments"].includes(config.authorizationMode) &&
    Array.isArray(config.actions) &&
    config.actions.every(
      (action) =>
        typeof action?.action === "string" &&
        typeof action.canDelegate === "boolean" &&
        Array.isArray(action.scopeKinds),
    ) &&
    validTemplateConfiguration(config) &&
    Array.isArray(config.roles) &&
    config.roles.every(
      (role) =>
        typeof role?.roleId === "string" &&
        typeof role.name === "string" &&
        Array.isArray(role.actions) &&
        (config.canManageWorkflowDuties === undefined ||
          validWorkflowDuties(role.workflowDuties)),
    ) &&
    Array.isArray(config.scopes) &&
    config.scopes.every(
      (scope) =>
        typeof scope?.scopeId === "string" &&
        typeof scope.name === "string" &&
        scope.selector &&
        typeof scope.selector === "object",
    ) &&
    Array.isArray(config.assignments) &&
    config.assignments.every(
      (item) =>
        typeof item?.assignmentId === "string" &&
        typeof item.roleId === "string" &&
        typeof item.groupId === "string" &&
        Array.isArray(item.privileges),
    ) &&
    Array.isArray(config.eligibleGroups) &&
    config.eligibleGroups.every(
      (group) => typeof group?.groupId === "string",
    ) &&
    typeof config.snapshotToken === "string" &&
    config.snapshotToken.length > 0 &&
    config.nextAfter &&
    Object.keys(collectionKeys).every((key) => {
      const after = config.nextAfter[key as Collection];
      return after === null || (typeof after === "string" && after.length > 0);
    })
  );
}

function validDutyPreview(
  config: Configuration,
  changes: Change[],
  reviewed: Preview["impact"]["reviewedWorkflowDuties"],
) {
  const expected = changes.flatMap((change) => {
    if (change.op !== "putRole" && change.op !== "removeRole") return [];
    if (change.op === "putRole" && change.workflowDuties === undefined)
      return [];
    const before =
      config.roles.find((role) => role.roleId === change.roleId)
        ?.workflowDuties ?? [];
    const after = change.op === "putRole" ? change.workflowDuties! : [];
    const addedDuties = after.filter((duty) => !before.includes(duty)).sort();
    const removedDuties = before.filter((duty) => !after.includes(duty)).sort();
    return addedDuties.length || removedDuties.length
      ? [{ roleId: change.roleId, addedDuties, removedDuties }]
      : [];
  });
  return canonicalJson(reviewed ?? []) === canonicalJson(expected);
}

function AssignmentContents({
  assignment,
  config,
}: {
  assignment: Assignment;
  config: Configuration;
}) {
  const group = config.eligibleGroups.find(
    (row) => row.groupId === assignment.groupId,
  );
  const role = config.roles.find((row) => row.roleId === assignment.roleId);
  return (
    <div>
      <p>
        {group ? groupLabel(group) : "Group unavailable"} ·{" "}
        {role?.name || "Role unavailable"}
      </p>
      <ul>
        {assignment.privileges.map((privilege) => {
          const resource = config.scopes.find(
            (scope) => scope.scopeId === privilege.scopeId,
          );
          return (
            <li key={JSON.stringify([privilege.action, privilege.scopeId])}>
              {authorizationActionLabel(privilege.action)} —{" "}
              {resource
                ? `${resource.name} · ${scopeLabel(resource)}`
                : "Scope unavailable"}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function AuthorizationAssignments({
  app,
  catalog,
  headingActions,
  targetAssignmentId,
  onCloseTarget,
  onReturnToPerson,
  onRefreshCatalog,
}: {
  app: ApplicationSummary;
  catalog: ApplicationCatalog;
  headingActions?: ReactNode;
  targetAssignmentId?: string;
  onCloseTarget?: () => void;
  onReturnToPerson?: () => void;
  onRefreshCatalog?: () => Promise<ApplicationCatalog>;
}) {
  if (!catalog.functions[CONFIG]) return null;
  return (
    <AssignmentEditor
      key={JSON.stringify([
        app.workspaceId,
        app.applicationId,
        catalog.applicationAccess.issuer,
        catalog.applicationAccess.subjectId,
        targetAssignmentId,
      ])}
      app={app}
      catalog={catalog}
      headingActions={headingActions}
      targetAssignmentId={targetAssignmentId}
      onCloseTarget={onCloseTarget}
      onReturnToPerson={onReturnToPerson}
      onRefreshCatalog={onRefreshCatalog}
    />
  );
}

function AssignmentEditor({
  app,
  catalog,
  headingActions,
  targetAssignmentId,
  onCloseTarget,
  onReturnToPerson,
  onRefreshCatalog,
}: {
  app: ApplicationSummary;
  catalog: ApplicationCatalog;
  headingActions?: ReactNode;
  targetAssignmentId?: string;
  onCloseTarget?: () => void;
  onReturnToPerson?: () => void;
  onRefreshCatalog?: () => Promise<ApplicationCatalog>;
}) {
  const Heading = headingActions ? "h1" : "h2";
  const [config, setConfig] = useState<Configuration | null>(null);
  const viewOwner = JSON.stringify([
    outcomeAuthorityKey(app, catalog),
    catalog.applicationAccess.authorizationModel,
    Boolean(catalog.functions[CONFIG]),
  ]);
  const [view, setView] = useViewMemory(viewOwner, "authorization", {
    panel: "assignments" as AuthorizationPanel,
    selectedId: "",
  });
  const context = JSON.stringify([viewOwner, catalog.revisions.metadata]);
  const currentContext = useRef(context);
  const previousContext = useRef(context);
  const [loadedContext, setLoadedContext] = useState<string | null>(null);
  const stale = loadedContext !== null && loadedContext !== context;
  useLayoutEffect(() => {
    currentContext.current = context;
  }, [context]);
  const [assignmentId, setAssignmentId] = useState("");
  const [assignmentOpen, setAssignmentOpen] = useState(false);
  const [assignmentOriginRole, setAssignmentOriginRole] = useState("");
  const assignmentHeading = useRef<HTMLHeadingElement>(null);
  const assignmentReturn = useRef<HTMLButtonElement | null>(null);
  const assignmentCatalogue = useRef<HTMLDivElement>(null);
  const pendingRestore = useRef("");
  const restoreAssignmentReturn = useRef(false);
  const [groupId, setGroupId] = useState("");
  const [roleId, setRoleId] = useState("");
  const [privileges, setPrivileges] = useState<Privilege[]>([]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [panel, setPanel] = useState<AuthorizationPanel>(
    targetAssignmentId ? "assignments" : view.panel,
  );
  const [returnNotice, setReturnNotice] = useState("");
  const [working, setWorking] = useState(false);
  const [loadingProgress, setLoadingProgress] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [dirty, setDirty] = useState(false);
  const reportHeading = useRef<HTMLHeadingElement>(null);
  const pending = useRef<AbortController | null>(null);
  const catalogueGeneration = useRef(0);
  const [catalogueReload, setCatalogueReload] = useState<{
    target?: AuthorizationTarget;
    previous: ApplicationCatalog;
    settled: boolean;
    unchanged: boolean;
  } | null>(null);
  const mutationKey = useStableMutationIntentKey("authorization-assignment");
  const intentGeneration = useRef(0);
  const [recoveringExpired, setRecoveringExpired] = useState(false);
  const [restoredDefinition, setRestoredDefinition] = useState<Change | null>(
    null,
  );
  const [pendingPreview, setPendingPreview] = useState<Change | null>(null);

  function originalChange(original: AdmittedEffectPacket["body"] | null) {
    if (!original) return null;
    const args = original.program.arguments as
      | { changes?: Change[] }
      | undefined;
    return original.workspaceId === app.workspaceId &&
      original.applicationId === app.applicationId &&
      original.program.function === APPLY &&
      Array.isArray(args?.changes) &&
      args.changes.length === 1
      ? args.changes[0]
      : null;
  }

  function refreshAfterOutcome(
    notice: string,
    original: AdmittedEffectPacket["body"],
    expired = false,
  ) {
    setMessage(notice);
    // Use the retained identity to read current authorized configuration.
    const item = originalChange(original);
    const target: AuthorizationTarget | undefined =
      item?.op === "putRole" || item?.op === "adoptRoleTemplate"
        ? { panel: "roles", selectedId: item.roleId }
        : item?.op === "putScope"
          ? { panel: "scopes", selectedId: item.scopeId }
          : item?.op === "putAssignment"
            ? { panel: "assignments", selectedId: item.assignmentId }
            : undefined;
    if (!onRefreshCatalog) {
      void load(false, target);
      return;
    }
    // The outcome is resolved. Refresh the shell's authority before
    // reopening its saved object; never replay an effect to refresh a menu.
    pending.current?.abort();
    select();
    setConfig(null);
    setLoadedContext(null);
    setWorking(false);
    setLoadingProgress("Updating application access…");
    setCatalogueReload({
      target,
      previous: catalog,
      settled: false,
      unchanged: false,
    });
    const generation = ++catalogueGeneration.current;
    void onRefreshCatalog()
      .then((next) => {
        if (catalogueGeneration.current !== generation) return;
        setCatalogueReload(
          (current) =>
            current && {
              ...current,
              settled: true,
              unchanged: canonicalJson(next) === canonicalJson(catalog),
            },
        );
      })
      .catch(() => {
        if (catalogueGeneration.current !== generation) return;
        setCatalogueReload(null);
        setLoadingProgress(null);
        setError(
          expired
            ? "Current access could not be loaded. The expired proposal is retained; review it again to retry."
            : "The change was saved, but current application access could not be loaded. Retry from the application status message.",
        );
      });
  }
  const change = useApplicationSecurityChange(
    app,
    catalog,
    refreshAfterOutcome,
  );
  const selectedRole = config?.roles.find((row) => row.roleId === roleId);
  const busy = working || change.busy || Boolean(catalogueReload);
  const locked = busy || change.original || stale;
  const canChange = Boolean(
    config?.complete &&
      (panel === "roles"
        ? config.canManageRoles
        : panel === "scopes"
          ? config.canManageScopes
          : config.canManageAssignments) &&
      catalog.functions[PREVIEW] &&
      catalog.functions[APPLY],
  );

  function reviewExpired() {
    if (
      busy ||
      !change.notAppliedRequest ||
      !originalChange(change.notAppliedRequest)
    )
      return;
    setRecoveringExpired(true);
    refreshAfterOutcome(
      "Loading current access for the retained proposal…",
      change.notAppliedRequest,
      true,
    );
  }

  useEffect(() => {
    if (!recoveringExpired || busy || stale || !config) return;
    const item = originalChange(change.notAppliedRequest);
    if (!item || !change.releaseNotApplied()) return;
    // A proven refusal ends the old intent, even if the new preview is equal
    // or the browser clock would still consider its cached admission current.
    intentGeneration.current++;
    setRecoveringExpired(false);
    pendingRestore.current = "";
    setReturnNotice("");
    setPreview(null);
    setError("");
    setMessage(
      "The expired change was not applied. Your proposal is ready for a new review.",
    );
    setDirty(true);
    if (item.op === "putAssignment" || item.op === "removeAssignment") {
      const assignment =
        item.op === "putAssignment"
          ? item
          : config.assignments.find(
              (row) => row.assignmentId === item.assignmentId,
            );
      setPanel("assignments");
      setView({ panel: "assignments", selectedId: item.assignmentId });
      setAssignmentId(item.assignmentId);
      setGroupId(assignment?.groupId || "");
      setRoleId(assignment?.roleId || "");
      setPrivileges(assignment?.privileges || []);
      setAssignmentOpen(true);
      if (item.op === "removeAssignment") setPendingPreview(item);
    } else {
      const role = "roleId" in item;
      const next = role ? "roles" : "scopes";
      setPanel(next);
      setView({ panel: next, selectedId: role ? item.roleId : item.scopeId });
      setRestoredDefinition(item);
    }
  }, [recoveringExpired, busy, stale, config, change.notAppliedRequest]);

  useEffect(() => {
    if (!pendingPreview || locked || !canChange) return;
    setPendingPreview(null);
    void previewChanges([pendingPreview]);
  }, [pendingPreview, locked, canChange]);
  useUnsavedWork(
    "application-authorization-assignment",
    "Unsubmitted application access assignment",
    dirty && !change.original,
  );
  useEffect(() => {
    void load(true);
    return () => {
      pending.current?.abort();
      catalogueGeneration.current++;
    };
  }, []);
  useEffect(() => {
    if (previousContext.current === context) return;
    previousContext.current = context;
    pending.current?.abort();
    setWorking(false);
    setLoadingProgress(null);
    setPreview(null);
    if (catalogueReload) return;
    setError(
      "Access context changed. Reload assignments before continuing; unsaved fields remain until you choose to discard them.",
    );
  }, [context, catalogueReload]);
  useEffect(() => {
    if (
      !catalogueReload?.settled ||
      (catalog === catalogueReload.previous && !catalogueReload.unchanged)
    )
      return;
    const target = catalogueReload.target;
    setCatalogueReload(null);
    setLoadingProgress(null);
    void load(false, target);
  }, [catalogueReload, catalog]);
  useEffect(() => {
    if (preview) reportHeading.current?.focus();
  }, [preview]);
  useEffect(() => {
    if (assignmentOpen) assignmentHeading.current?.focus();
    else if (restoreAssignmentReturn.current) {
      restoreAssignmentReturn.current = false;
      if (assignmentReturn.current?.isConnected)
        assignmentReturn.current.focus();
      else assignmentCatalogue.current?.querySelector("input")?.focus();
    }
  }, [assignmentOpen, assignmentId]);

  useEffect(() => {
    if (
      !config ||
      locked ||
      dirty ||
      panel !== "assignments" ||
      !pendingRestore.current
    )
      return;
    const restored = config.assignments.find(
      (item) => item.assignmentId === pendingRestore.current,
    );
    if (restored) {
      pendingRestore.current = "";
      setReturnNotice("");
      setView({ panel: "assignments", selectedId: restored.assignmentId });
      select(restored);
      setAssignmentOpen(true);
    } else {
      pendingRestore.current = "";
      setView((current) => ({ ...current, selectedId: "" }));
      setReturnNotice(
        targetAssignmentId
          ? "The requested assignment is no longer available in the current configuration."
          : "The previously open assignment is no longer available in the current configuration.",
      );
    }
  }, [config, locked, dirty, panel]);

  function select(assignment?: Assignment) {
    setAssignmentId(assignment?.assignmentId || "");
    setGroupId(assignment?.groupId || "");
    setRoleId(assignment?.roleId || "");
    setPrivileges(assignment?.privileges || []);
    setDirty(false);
    setPreview(null);
    setError("");
  }
  function edit() {
    setDirty(true);
    setPreview(null);
    setMessage("");
    setError("");
  }
  function begin() {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    const owner = currentContext.current;
    setWorking(true);
    setError("");
    return {
      signal: controller.signal,
      current: () =>
        !controller.signal.aborted &&
        pending.current === controller &&
        owner === currentContext.current,
    };
  }

  async function load(restoreSelection = false, target?: AuthorizationTarget) {
    const { signal, current } = begin();
    pendingRestore.current = target
      ? target.panel === "assignments"
        ? target.selectedId
        : ""
      : targetAssignmentId ||
        (restoreSelection && panel === "assignments" ? view.selectedId : "");
    if (target) {
      setView({ panel: target.panel, selectedId: target.selectedId });
      setPanel(target.panel);
    } else if (!restoreSelection) setView({ panel, selectedId: "" });
    if (message === "Loading stopped.") setMessage("");
    setReturnNotice("");
    select();
    setAssignmentOpen(false);
    setConfig(null);
    setLoadingProgress("Loading access configuration…");
    try {
      const first = await readSecurityProgram<Configuration>(
        app,
        CONFIG,
        { limit: 100 },
        signal,
      );
      if (!current()) return;
      if (!validConfig(first, app))
        throw new Error("Invalid assignment configuration");
      let next = first;
      for (const collection of Object.keys(collectionKeys) as Collection[]) {
        const label = {
          roles: "roles",
          scopes: "resource scopes",
          assignments: "assignments",
          eligibleGroups: "eligible groups",
        }[collection];
        let loaded = 0;
        const found = await collectAllContinuations<
          Configuration,
          Configuration[Collection][number]
        >({
          label,
          readPage: async (after) => {
            if (!current())
              throw new DOMException(
                "Configuration read cancelled",
                "AbortError",
              );
            const page = after
              ? await readSecurityProgram<Configuration>(
                  app,
                  CONFIG,
                  {
                    collection,
                    after,
                    expectedSnapshot: first.snapshotToken,
                    limit: 100,
                  },
                  signal,
                )
              : first;
            if (!current())
              throw new DOMException(
                "Configuration read cancelled",
                "AbortError",
              );
            if (!validConfig(page, app))
              throw new Error("Invalid configuration continuation");
            return page;
          },
          rows: (page) => page[collection],
          rowIdentity: (item) => Reflect.get(item, collectionKeys[collection]),
          consistencyIdentity: (page) =>
            canonicalJson({
              snapshot: page.snapshotToken,
              revision: page.revision,
              mode: page.authorizationMode,
              canManageRoles: page.canManageRoles,
              canManageScopes: page.canManageScopes,
              canManageAssignments: page.canManageAssignments,
              canManageWorkflowDuties: page.canManageWorkflowDuties ?? null,
              availableWorkflowDuties: page.availableWorkflowDuties ?? [],
              workflowDutiesComplete: page.workflowDutiesComplete ?? null,
              actions: page.actions,
              roleTemplates: page.roleTemplates ?? [],
            }),
          nextCursor: (page) => page.nextAfter[collection],
          onVerifiedPage: (rows) => {
            loaded += rows.length;
            if (current())
              setLoadingProgress(`Loading ${label}… ${loaded} loaded.`);
          },
        });
        next = {
          ...next,
          [collection]: found.rows,
          nextAfter: { ...next.nextAfter, [collection]: null },
        };
      }
      if (!current()) return;
      setConfig({ ...next, complete: true });
      setLoadedContext(context);
    } catch {
      if (current())
        setError(
          "The access configuration could not be loaded. Retry to read the current configuration.",
        );
    } finally {
      if (current()) {
        setWorking(false);
        setLoadingProgress(null);
      }
    }
  }

  function stopLoading() {
    pending.current?.abort();
    setWorking(false);
    setLoadingProgress(null);
    setMessage("Loading stopped.");
  }

  async function review(remove: boolean) {
    if (!config || !canChange || locked) return;
    if (remove && !assignmentId) return;
    if (!remove && (!groupId || !selectedRole || !privileges.length)) return;
    const changes: Change[] = [
      remove
        ? { op: "removeAssignment", assignmentId }
        : {
            op: "putAssignment",
            assignmentId: assignmentId || `assignment-${crypto.randomUUID()}`,
            groupId,
            roleId,
            privileges,
          },
    ];
    await previewChanges(changes);
  }

  async function previewChanges(changes: Change[]) {
    if (!config || !canChange || locked) return;
    const { signal, current } = begin();
    setPreview(null);
    try {
      const result = await readSecurityProgram<Preview>(
        app,
        PREVIEW,
        { expectedRevision: config.revision, changes },
        signal,
      );
      if (!current()) return;
      if (
        result?.expectedRevision !== config.revision ||
        result.workspaceId !== app.workspaceId ||
        result.applicationId !== app.applicationId ||
        result.authorizationMode !== config.authorizationMode ||
        canonicalJson(result.changes) !== canonicalJson(changes) ||
        !validTemplatePreview(result, changes) ||
        !validDutyPreview(
          config,
          changes,
          result.impact?.reviewedWorkflowDuties,
        ) ||
        !Array.isArray(result.impact?.affectedAssignments) ||
        (result.impact.requesterBenefit !== undefined &&
          !validRequesterBenefit(result.impact.requesterBenefit)) ||
        !result.impact.affectedAssignments.every(
          (id) => typeof id === "string",
        ) ||
        !/^[a-f0-9]{64}$/.test(result.reviewDigest)
      )
        throw new Error("Invalid review response");
      setPreview(result);
      setDirty(true);
    } catch (reason) {
      if (current()) {
        setError(
          reason instanceof ApiError && reason.kind === "conflict"
            ? "The configuration changed. Reload assignments and review the current change."
            : "The server could not approve this preview. Review your access, group, role and selected scopes.",
        );
      }
    } finally {
      if (current()) setWorking(false);
    }
  }

  async function apply() {
    if (
      !preview ||
      !config ||
      !canChange ||
      locked ||
      preview.expectedRevision !== config.revision
    )
      return;
    const body = {
      workspaceId: app.workspaceId,
      applicationId: app.applicationId,
      confirmed: true,
      idempotencyKey: mutationKey({
        preview,
        generation: intentGeneration.current,
      }),
      program: {
        languageVersion: 2,
        function: APPLY,
        arguments: {
          expectedRevision: preview.expectedRevision,
          changes: preview.changes,
          reviewDigest: preview.reviewDigest,
        },
      },
    };
    await change.submit(body, "application authorization");
  }

  const selectedGroup = config?.eligibleGroups.find(
    (group) => group.groupId === groupId,
  );
  const reviewedChange = preview?.changes[0];
  const existingAssignment = config?.assignments.find(
    (item) => item.assignmentId === assignmentId,
  );
  const canAssignRole = Boolean(
    config?.complete &&
      config.canManageAssignments &&
      catalog.functions[PREVIEW] &&
      catalog.functions[APPLY],
  );
  const originRole = config?.roles.find(
    (role) => role.roleId === assignmentOriginRole,
  );
  function assignRole(id: string) {
    if (
      locked ||
      !canAssignRole ||
      !config?.roles.some((role) => role.roleId === id)
    )
      return;
    if (dirty && !window.confirm("Discard the current role draft?")) return;
    select();
    setMessage("");
    pendingRestore.current = "";
    setReturnNotice("");
    setView({ panel: "assignments", selectedId: "" });
    setPanel("assignments");
    setRoleId(id);
    setDirty(true);
    setAssignmentOriginRole(id);
    assignmentReturn.current = null;
    setAssignmentOpen(true);
  }
  function returnToRole() {
    if (locked || !originRole) return;
    if (dirty && !window.confirm("Discard the current assignment draft?"))
      return;
    select();
    pendingRestore.current = "";
    setReturnNotice("");
    setMessage("");
    setView({ panel: "roles", selectedId: originRole.roleId });
    setPanel("roles");
    setAssignmentOpen(false);
    setAssignmentOriginRole("");
  }
  function chooseAssignment(id: string, trigger?: HTMLButtonElement) {
    if (dirty && !window.confirm("Discard the current assignment draft?"))
      return;
    pendingRestore.current = "";
    setReturnNotice("");
    setMessage("");
    setView({ panel: "assignments", selectedId: id });
    setAssignmentOriginRole("");
    select(config?.assignments.find((item) => item.assignmentId === id));
    if (trigger) assignmentReturn.current = trigger;
    setAssignmentOpen(true);
  }
  function closeAssignment() {
    if (
      locked ||
      (dirty && !window.confirm("Discard the current assignment draft?"))
    )
      return;
    select();
    pendingRestore.current = "";
    setReturnNotice("");
    setMessage("");
    setView({ panel: "assignments", selectedId: "" });
    restoreAssignmentReturn.current = true;
    setAssignmentOpen(false);
    setAssignmentOriginRole("");
    if (targetAssignmentId) onCloseTarget?.();
  }
  return (
    <section
      className="panel capability-activity security-workspace authorization-workspace"
      aria-labelledby="authorization-heading"
    >
      <div className="section-heading-row">
        <div>
          <Heading id="authorization-heading">Group role assignments</Heading>
        </div>
        {onReturnToPerson && (
          <button type="button" onClick={onReturnToPerson}>
            Return to access report
          </button>
        )}
        <button
          type="button"
          disabled={busy || change.original}
          onClick={() => {
            if (
              !dirty ||
              window.confirm(
                `Discard the current ${panel === "roles" ? "role" : panel === "scopes" ? "scope" : "assignment"} draft and reload?`,
              )
            )
              void load(!config);
          }}
        >
          {error && !config
            ? "Retry assignments"
            : !config && !working
              ? "Load assignments"
              : "Refresh assignments"}
        </button>
        {headingActions}
      </div>
      <SecurityChangeOutcome
        securityChange={change}
        busy={busy}
        onReviewAgain={reviewExpired}
      />
      {message && <p role="status">{message}</p>}
      {loadingProgress ? (
        <div className="inline-actions">
          <p role="status">{loadingProgress}</p>
          <button type="button" onClick={stopLoading}>
            Stop loading
          </button>
        </div>
      ) : working ? (
        <p role="status">Checking the current authorization configuration…</p>
      ) : null}
      {error && <p role="alert">{error}</p>}
      {returnNotice && <p role="status">{returnNotice}</p>}
      {config && (
        <>
          <div className="authorization-config-status">
            <span>
              {config.authorizationMode === "legacy"
                ? "Staged definitions · existing grants currently govern access."
                : "Group assignments govern access."}
            </span>
            <details>
              <summary>Version details</summary>Configuration revision{" "}
              {config.revision}
            </details>
          </div>
          <nav
            className="workspace-section-nav"
            aria-label="Authorization configuration"
          >
            {(["assignments", "roles", "scopes"] as const).map((id) => (
              <button
                type="button"
                disabled={locked}
                aria-current={panel === id ? "page" : undefined}
                key={id}
                onClick={() => {
                  if (
                    id === panel ||
                    (dirty && !window.confirm("Discard the current draft?"))
                  )
                    return;
                  select();
                  pendingRestore.current = "";
                  setReturnNotice("");
                  setMessage("");
                  setView({ panel: id, selectedId: "" });
                  setAssignmentOpen(false);
                  setAssignmentOriginRole("");
                  setPanel(id);
                }}
              >
                {
                  {
                    assignments: "Assignments",
                    roles: "Roles",
                    scopes: "Resource scopes",
                  }[id]
                }
              </button>
            ))}
          </nav>
          {panel !== "assignments" && (
            <AuthorizationDefinitions
              key={panel}
              panel={panel}
              app={app}
              catalog={catalog}
              config={config}
              viewOwner={viewOwner}
              initialSelectedId={view.panel === panel ? view.selectedId : ""}
              onSelect={(selectedId, userInitiated) => {
                if (userInitiated) setMessage("");
                setView({ panel, selectedId });
              }}
              locked={locked}
              editable={canChange}
              contextCurrent={!stale}
              dirty={dirty}
              edit={edit}
              onReset={() => select()}
              onPreview={(item) => void previewChanges([item])}
              restoredChange={restoredDefinition}
              onRestored={(item) => {
                setRestoredDefinition(null);
                if (item.op !== "putRole" && item.op !== "putScope")
                  setPendingPreview(item);
              }}
              onAssignRole={canAssignRole ? assignRole : undefined}
            />
          )}
          {panel === "assignments" && (
            <>
              <div hidden={assignmentOpen} ref={assignmentCatalogue}>
                <AuthorizationCatalogue
                  viewOwner={viewOwner}
                  name="Assignments"
                  columns={["Group", "Role", "Permitted work and resources"]}
                  locked={locked}
                  createLabel="New assignment"
                  onCreate={
                    canChange
                      ? (trigger) => chooseAssignment("", trigger)
                      : undefined
                  }
                  onOpen={(id, trigger) => chooseAssignment(id, trigger)}
                  rows={config.assignments.map((item) => {
                    const group = config.eligibleGroups.find(
                      (row) => row.groupId === item.groupId,
                    );
                    const role = config.roles.find(
                      (row) => row.roleId === item.roleId,
                    );
                    const name = group ? groupLabel(group) : item.groupId;
                    return {
                      id: item.assignmentId,
                      label: `assignment ${item.assignmentId}`,
                      search: [
                        name,
                        item.groupId,
                        role?.name,
                        item.roleId,
                        item.assignmentId,
                        ...item.privileges.flatMap((privilege) => {
                          const scope = config.scopes.find(
                            (row) => row.scopeId === privilege.scopeId,
                          );
                          return [
                            authorizationActionLabel(privilege.action),
                            privilege.action,
                            privilege.scopeId,
                            scope?.name,
                            scope ? scopeLabel(scope) : "",
                          ];
                        }),
                      ].join(" "),
                      cells: (query) => [
                        <>
                          {name}
                          <span className="security-identity-secondary">
                            {item.assignmentId}
                          </span>
                        </>,
                        role?.name || item.roleId,
                        <AssignmentResourceSummary
                          privileges={item.privileges}
                          scopes={config.scopes}
                          query={query}
                        />,
                      ],
                    };
                  })}
                />
              </div>
              {assignmentOpen && (
                <article className="authorization-editor">
                  <div className="section-heading-row">
                    <h3 ref={assignmentHeading} tabIndex={-1}>
                      {assignmentId
                        ? selectedGroup
                          ? groupLabel(selectedGroup)
                          : assignmentId
                        : "New assignment"}
                    </h3>
                    <div className="inline-actions">
                      <button
                        type="button"
                        disabled={locked}
                        onClick={closeAssignment}
                      >
                        All assignments
                      </button>
                      {originRole && (
                        <button
                          type="button"
                          disabled={locked}
                          onClick={returnToRole}
                        >
                          Back to {originRole.name}
                        </button>
                      )}
                    </div>
                  </div>
                  {assignmentId && (
                    <p className="authorization-object-code">
                      Assignment · {assignmentId}
                    </p>
                  )}
                  {(canChange || assignmentId) && (
                    <>
                      <fieldset
                        className="assignment-identities"
                        disabled={locked || !canChange}
                      >
                        <legend className="authorization-fieldset-label">
                          Assignment details
                        </legend>
                        <AssignmentIdentityChoice
                          key={`group-${assignmentId}-${config.snapshotToken}`}
                          label="Eligible group"
                          noun="group"
                          value={groupId}
                          disabled={Boolean(locked || !canChange)}
                          choices={config.eligibleGroups.map((group) => ({
                            id: group.groupId,
                            name: groupLabel(group),
                            detail:
                              group.groupName &&
                              group.groupName !== group.displayName
                                ? group.groupName
                                : undefined,
                            optionLabel: `${groupLabel(group)}${group.groupName && group.displayName && group.groupName !== group.displayName ? ` (${group.groupName})` : ""}`,
                            disabled: !group.groupName && !group.displayName,
                          }))}
                          onChange={(value) => {
                            edit();
                            setGroupId(value);
                          }}
                        />
                        <AssignmentIdentityChoice
                          key={`role-${assignmentId}-${config.snapshotToken}`}
                          label="Application role"
                          noun="role"
                          value={roleId}
                          disabled={Boolean(locked || !canChange)}
                          choices={config.roles.map((role) => ({
                            id: role.roleId,
                            name: role.name,
                            detail: `${role.actions.length} permissions`,
                          }))}
                          onChange={(value) => {
                            edit();
                            setRoleId(value);
                            setPrivileges([]);
                          }}
                        />
                      </fieldset>
                      {selectedRole && (
                        <AssignmentPermissions
                          key={JSON.stringify([
                            assignmentId,
                            roleId,
                            config.snapshotToken,
                          ])}
                          roleActions={selectedRole.actions}
                          actions={config.actions}
                          scopes={config.scopes}
                          privileges={privileges}
                          disabled={Boolean(locked || !canChange)}
                          privilegeLimit={assignmentPrivilegeLimit(
                            catalog.functions[PREVIEW],
                          )}
                          onChange={(next) => {
                            edit();
                            setPrivileges(next);
                          }}
                        />
                      )}
                      <fieldset
                        className="authorization-assignment-actions"
                        disabled={locked || !canChange}
                      >
                        <legend className="authorization-fieldset-label">
                          Assignment actions
                        </legend>
                        {canChange && (
                          <button
                            type="button"
                            disabled={
                              !selectedGroup ||
                              !selectedRole ||
                              !privileges.length
                            }
                            onClick={() => void review(false)}
                          >
                            Preview assignment
                          </button>
                        )}
                        {canChange && assignmentId && (
                          <button
                            type="button"
                            onClick={() => void review(true)}
                          >
                            Preview removal
                          </button>
                        )}
                      </fieldset>
                    </>
                  )}
                </article>
              )}
            </>
          )}
          {reviewedChange && (
            <section className="program-inspector">
              <h3 ref={reportHeading} tabIndex={-1}>
                Review authorization change
              </h3>
              <p>Configuration revision {config.revision}</p>
              <p>
                Assignments affected by this change ·{" "}
                {preview.impact.affectedAssignments.length}
              </p>
              {preview.impact.affectedAssignments.length > 0 && (
                <details>
                  <summary>View affected assignments</summary>
                  <ul>
                    {preview.impact.affectedAssignments.map((id) => (
                      <li key={id}>{id}</li>
                    ))}
                  </ul>
                </details>
              )}
              {(reviewedChange.op === "putAssignment" ||
                reviewedChange.op === "removeAssignment") && (
                <>
                  <p>
                    {reviewedChange.op === "removeAssignment"
                      ? "Remove the selected assignment."
                      : "Assign the selected role and scopes."}
                  </p>
                  {existingAssignment && (
                    <>
                      <h4>Current assignment</h4>
                      <AssignmentContents
                        assignment={existingAssignment}
                        config={config}
                      />
                    </>
                  )}
                  {reviewedChange.op === "putAssignment" && (
                    <>
                      <h4>Proposed assignment</h4>
                      <AssignmentContents
                        assignment={reviewedChange}
                        config={config}
                      />
                    </>
                  )}
                </>
              )}
              {reviewedChange.op === "adoptRoleTemplate" &&
                preview.impact.reviewedRoleTemplates?.map((item) => (
                  <ReviewedTemplateSummary key={item.roleId} item={item} />
                ))}
              {(reviewedChange.op === "putRole" ||
                reviewedChange.op === "removeRole") && (
                <>
                  <p>
                    {reviewedChange.op === "removeRole"
                      ? "Remove role"
                      : "Save role"}{" "}
                    ·{" "}
                    {reviewedChange.op === "putRole"
                      ? reviewedChange.name
                      : config.roles.find(
                          (item) => item.roleId === reviewedChange.roleId,
                        )?.name}
                  </p>
                  {reviewedChange.op === "putRole" && (
                    <p>
                      Actions ·{" "}
                      {reviewedChange.actions
                        .map(authorizationActionLabel)
                        .join(", ")}
                    </p>
                  )}
                  {preview.impact.reviewedWorkflowDuties?.map((item) => (
                    <div key={item.roleId}>
                      {item.addedDuties.length > 0 && (
                        <p>
                          Planning duties to add · {item.addedDuties.join(", ")}
                        </p>
                      )}
                      {item.removedDuties.length > 0 && (
                        <p>
                          Planning duties to remove ·{" "}
                          {item.removedDuties.join(", ")}
                        </p>
                      )}
                    </div>
                  ))}
                  <p>
                    Existing assignments referencing this role ·{" "}
                    {
                      config.assignments.filter(
                        (row) => row.roleId === reviewedChange.roleId,
                      ).length
                    }
                  </p>
                </>
              )}
              {(reviewedChange.op === "putScope" ||
                reviewedChange.op === "removeScope") && (
                <>
                  <p>
                    {reviewedChange.op === "removeScope"
                      ? "Remove scope"
                      : "Save scope"}{" "}
                    ·{" "}
                    {reviewedChange.op === "putScope"
                      ? reviewedChange.name
                      : config.scopes.find(
                          (item) => item.scopeId === reviewedChange.scopeId,
                        )?.name}
                  </p>
                  {reviewedChange.op === "putScope" && (
                    <p>Selection · {scopeLabel(reviewedChange)}</p>
                  )}
                  <p>
                    Existing assignments referencing this scope ·{" "}
                    {
                      config.assignments.filter((row) =>
                        row.privileges.some(
                          (p) => p.scopeId === reviewedChange.scopeId,
                        ),
                      ).length
                    }
                  </p>
                </>
              )}
              <button
                type="button"
                className="primary"
                disabled={locked}
                onClick={() => void apply()}
              >
                Apply access change
              </button>
            </section>
          )}
        </>
      )}
    </section>
  );
}
