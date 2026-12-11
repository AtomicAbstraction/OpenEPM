import {
  usePythonScheduleOccurrences,
  type PythonOccurrenceSelection,
} from "./usePythonScheduleOccurrences";
import {
  pythonOccurrenceBody,
  pythonOccurrencePending,
} from "./python-schedule-occurrences";
export {
  pythonOccurrenceBody,
  pythonOccurrenceListBody,
} from "./python-schedule-occurrences";
import {
  PythonExecutionInspection,
  ScheduleRunFailure,
} from "./PythonExecutionInspection";
import {
  dataViewNavigationOwner,
  useDataViewNavigation,
  returnDataView,
} from "./data-view-navigation";
import type { SavedViewContext } from "./reference-handoff";
import type { RunNavigationProps } from "./RunNavigation";
import { WorkspaceMenu } from "./WorkspaceMenu";
import { WorkspaceGuidance } from "./WorkspaceGuidance";
import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ApiError,
  readProgram,
  readSecurityProgram,
  request,
  requestAdmittedEffect,
} from "./api";
import { BuildRules } from "./BuildRules";
import {
  DEFINITION_OWNER_REASONS,
  DEFINITION_VALIDATION_EXPLANATION,
  definitionAvailabilityLabel,
  isDefinitionLifecycle,
} from "./definition-lifecycle";
import { PythonRuleEditor } from "./PythonRuleEditor";
import { usePythonEnvironmentGuidance } from "./usePythonEnvironmentGuidance";
import {
  pythonEnvironmentSelection,
  pythonProgramActionBody,
  pythonProgramSaveBody,
  newDefinitionOutput,
  pythonSaveEnvironment,
  pythonSourceSaveError,
} from "./python-source-contract";
import { PythonProgramTest } from "./PythonProgramTest";
import { PythonSourceValidation } from "./PythonSourceValidation";
import { PythonEnvironmentSetup } from "./PythonEnvironmentSetup";
import { PythonProgramRun } from "./PythonProgramRun";
import {
  ParameterFields,
  parameterInputError,
  parameterObject,
} from "./ParameterFields";
import type { SealedPythonTest } from "./PythonProgramTest";
import type {
  PythonCompletionDescriptor,
  PythonDiagnostics,
} from "./PythonRuleEditor";
import {
  authoringCompletions,
  authoringContextKey,
  pythonDiagnostics,
  pythonBuildStatusLabel,
} from "./python-authoring";
import type { PythonBuildStatus } from "./python-authoring";
import { usePythonBuildObserver } from "./usePythonBuildObserver";
import type { PythonBuildObservation } from "./usePythonBuildObserver";
import { BuildSchedules } from "./BuildSchedules";
import { scheduleIntervalLabel } from "./schedule-display";
import { CalculatedMembers } from "./CalculatedMembers";
import { PlanningPolicies } from "./PlanningPolicies";
import { AdministrationSecurity } from "./AdministrationSecurity";
import { EffectiveApplicationAccess } from "./EffectiveApplicationAccess";
import { AuthorizationAssignments } from "./AuthorizationAssignments";
import {
  collectSecuritySubjectOptions,
  type SecuritySubject,
} from "./security-directory";
import { DataLoad } from "./DataLoad";
import { DataExport } from "./DataExport";
import { FunctionReference } from "./FunctionReference";
import { MemberLists } from "./MemberLists";
import { SupportingDetail } from "./SupportingDetail";
import type { ApplicationCatalog, ApplicationSummary, Scope } from "./types";
import { applicationRoleLabel } from "./types";
import { usePreservedDraft, useUnsavedWork } from "./unsaved-work";
import { useStableMutationIntentKey } from "./mutation-intent";
import { collectAllContinuations } from "./continuation";
import { useExecutionDelegationChange } from "./execution-delegation-change";
import { usePythonScheduleRecovery } from "./python-schedule-recovery";
import {
  resolveWorkspaceSection,
  firstSecuritySection,
  ruleSectionsFor,
  securitySectionReads,
  securitySectionUnavailable,
  workspaceSections,
} from "./workspace-navigation";
import type { WorkspaceArea } from "./workspace-navigation";
import "./focused-workspaces.css";

type Area = WorkspaceArea;

type Journey = {
  title: string;
  description: string;
  prefixes: string[];
  nativeAnchor: string;
  nativeOverview?: boolean;
};

export type TaskSummary = {
  taskId: string;
  sourceFamily: string;
  function: string;
  status: string;
  updatedAt?: string;
  initiatorKind?: string;
  initiatedBy?: string;
};

export type PythonProgramSummary = {
  programId: string;
  stateToken: string;
  sourceToken: string;
  status: "Inactive" | "Active" | "Unavailable";
  entryPoint: string;
  environmentId: string;
  environmentStateToken: string;
  sourceDigest: string;
  declaredOutput: Record<string, unknown> | null;
  defined?: boolean;
  valid?: boolean;
  active?: boolean;
  sourceCurrent?: boolean;
  executable?: boolean;
  reason?: keyof typeof DEFINITION_OWNER_REASONS | null;
  validation?: PythonBuildStatus | null;
  latestImpactTest?: PythonBuildStatus | null;
};

type PythonProgramDetail = PythonProgramSummary & {
  environmentAuthoring?: unknown;
  defined: boolean;
  parameterSchema: unknown;
  sourceText: string;
};
type PythonDraftOrigin = Pick<
  PythonProgramSummary,
  | "programId"
  | "stateToken"
  | "environmentId"
  | "environmentStateToken"
  | "declaredOutput"
>;

type PythonProgramListResponse = {
  result: {
    programs: PythonProgramSummary[];
    nextAfterProgramId: string | null;
  };
};

type PythonEnvironment = {
  environment_id: string;
  state_token: string;
  status: string;
  image_digest: string;
};

type PythonEnvironmentListResponse = {
  result: {
    environments: PythonEnvironment[];
    nextAfterEnvironmentId: string | null;
  };
};

type ExecutionDelegation = {
  delegation_id: string;
  state_token: string;
  status: "Active" | "Revoked";
  operation_scope: string[];
  valid_from: string;
  valid_until: string;
  issuer: string;
  subject_id: string;
  schedule_id?: string | null;
};

type PythonSchedule = {
  schedule_id: string;
  state_token: string;
  status: "Saved" | "Active";
  program_id: string;
  program_source_token: string;
  parameter_values: Record<string, unknown>;
  interval_seconds: number;
  first_due_at: string;
  catch_up_policy: "skip" | "latest" | "all";
  max_catch_up: number;
  delegation_id: string;
  delegation_state_token: string;
  last_due_at?: string | null;
};

export function utcDateTimeInput(value: string) {
  return new Date(value).toISOString().replace(/Z$/, "");
}

function utcDateTimeLabel(value: string) {
  const utc = /(?:Z|\+00:00)$/.test(value)
    ? value.replace(/(?:Z|\+00:00)$/, "")
    : utcDateTimeInput(value);
  return utc.replace(/\.0+$/, "").replace("T", " ");
}

export function utcDateTimeValue(input: string, saved?: string) {
  // Keep the original timestamp, including sub-millisecond precision, when
  // the displayed value was not edited. datetime-local itself has no zone.
  if (saved && input === utcDateTimeInput(saved)) return saved;
  const value = new Date(`${input}Z`);
  if (!Number.isFinite(value.getTime()))
    throw new Error("Enter a valid date and time in UTC.");
  return value.toISOString();
}

export {
  dimensionListArguments,
  memberListArguments,
  collectCapabilityDimensions,
  collectCapabilityMembers,
  exactMemberTags,
  memberSecurityMutationBody,
  memberSecurityStringMutationBody,
} from "./metadata-data";

export function pythonProgramListArguments(afterProgramId?: string | null) {
  return afterProgramId ? { limit: 100, afterProgramId } : { limit: 100 };
}

export function pythonProgramReadArguments(programId: string) {
  return { programId };
}

export { pythonProgramActionBody } from "./python-source-contract";

export function pythonProgramAvailabilityLabel(program: PythonProgramSummary) {
  if (program.declaredOutput === null) return "Source only · no typed output";
  return isDefinitionLifecycle(program)
    ? definitionAvailabilityLabel(program)
    : "Current definition unavailable";
}

const PROGRAM_ACRONYMS = new Set([
  "aic",
  "bs",
  "cf",
  "csp",
  "gp",
  "is",
  "sbc",
  "smp",
  "wc",
  "yoy",
]);

export function pythonProgramDisplayName(
  program: Pick<PythonProgramSummary, "programId" | "declaredOutput">,
) {
  const definitionId = program.declaredOutput?.definitionId;
  const source =
    typeof definitionId === "string" && definitionId.trim()
      ? definitionId
      : program.programId.replace(/^source-rule-/, "");
  return source
    .split(/[._-]+/)
    .filter(Boolean)
    .map((part) =>
      PROGRAM_ACRONYMS.has(part.toLowerCase())
        ? part.toUpperCase()
        : part.charAt(0).toUpperCase() + part.slice(1),
    )
    .join(" ");
}

function pythonProgramTypeLabel(program: PythonProgramSummary) {
  const kind = program.declaredOutput?.kind;
  if (kind === "ApplicationRule") return "Application rule";
  if (kind === "CalculatedMember") return "Calculated member";
  return typeof kind === "string" && kind ? kind : "Python program";
}

export function pythonProgramHasParameters(schema: unknown) {
  if (!schema || typeof schema !== "object" || Array.isArray(schema))
    return false;
  const value = schema as Record<string, unknown>;
  const properties = value.properties;
  return Boolean(
    properties &&
      typeof properties === "object" &&
      !Array.isArray(properties) &&
      Object.keys(properties).length,
  );
}

function validatedPythonProgram(program: PythonProgramSummary, detail = false) {
  const output = program?.declaredOutput;
  if (
    !program ||
    typeof program.programId !== "string" ||
    !program.programId ||
    typeof program.stateToken !== "string" ||
    !/^[0-9a-f]{64}$/.test(program.stateToken) ||
    typeof program.sourceToken !== "string" ||
    !/^[0-9a-f]{64}$/.test(program.sourceToken) ||
    !["Inactive", "Active", "Unavailable"].includes(program.status) ||
    typeof program.sourceDigest !== "string" ||
    !/^[0-9a-f]{64}$/.test(program.sourceDigest) ||
    !(output === null || (typeof output === "object" && !Array.isArray(output)))
  )
    throw new Error("Python program summary is invalid.");
  if (output === null) {
    if (
      program.status === "Unavailable" ||
      (detail ? program.defined !== true : program.defined !== undefined) ||
      program.valid !== undefined ||
      program.active !== undefined ||
      program.sourceCurrent !== undefined ||
      program.executable !== undefined ||
      program.reason !== undefined
    )
      throw new Error("Python source-only lifecycle is invalid.");
    return program;
  }
  if (
    !["ApplicationRule", "CalculatedMember", "MemberList"].includes(
      String(output.kind),
    ) ||
    typeof output.definitionId !== "string" ||
    !output.definitionId
  )
    throw new Error("Python declared output is invalid.");
  if (!isDefinitionLifecycle(program))
    throw new Error("Python program lifecycle is invalid.");
  return program;
}

export function pythonEnvironmentListArguments(
  afterEnvironmentId?: string | null,
) {
  return afterEnvironmentId ? { limit: 50, afterEnvironmentId } : { limit: 50 };
}

export function collectPythonPrograms(
  readPage: (
    arguments_: ReturnType<typeof pythonProgramListArguments>,
  ) => Promise<PythonProgramListResponse>,
) {
  return collectAllContinuations<
    PythonProgramListResponse,
    PythonProgramSummary
  >({
    label: "Python programs",
    readPage: (cursor) => readPage(pythonProgramListArguments(cursor)),
    rows: (page) =>
      page.result.programs.map((program) => validatedPythonProgram(program)),
    nextCursor: (page) => page.result.nextAfterProgramId,
    rowIdentity: (row) => row.programId,
  });
}

export function collectPythonEnvironments(
  readPage: (
    arguments_: ReturnType<typeof pythonEnvironmentListArguments>,
  ) => Promise<PythonEnvironmentListResponse>,
) {
  return collectAllContinuations<
    PythonEnvironmentListResponse,
    PythonEnvironment
  >({
    label: "Python environments",
    readPage: (cursor) => readPage(pythonEnvironmentListArguments(cursor)),
    rows: (page) => page.result.environments,
    nextCursor: (page) => page.result.nextAfterEnvironmentId,
    rowIdentity: (row) => `${row.environment_id}\u0000${row.state_token}`,
  });
}

export { pythonProgramSaveBody } from "./python-source-contract";

export function executionDelegationReadBody(
  app: ApplicationSummary,
  delegationId: string,
) {
  return {
    workspaceId: app.workspaceId,
    applicationId: app.applicationId,
    program: {
      languageVersion: 2,
      function: "execution.delegation.read",
      arguments: { delegationId },
    },
  };
}

export function executionDelegationListBody(
  app: ApplicationSummary,
  afterDelegationId?: string | null,
) {
  return {
    workspaceId: app.workspaceId,
    applicationId: app.applicationId,
    program: {
      languageVersion: 2,
      function: "execution.delegation.list",
      arguments: {
        limit: 50,
        afterDelegationId: afterDelegationId || null,
      },
    },
  };
}

export function executionDelegationMutationBody(
  app: ApplicationSummary,
  catalog: ApplicationCatalog,
  action: "create" | "revoke",
  draft: {
    delegationId: string;
    expectedStateToken?: string;
    issuer?: string;
    subjectId?: string;
    operationScope?: string[];
    validFrom?: string;
    validUntil?: string;
    scheduleId?: string | null;
  },
  idempotencyKey: string,
) {
  const arguments_ = {
    delegationId: draft.delegationId,
    expectedMetadataRevision: catalog.revisions.metadata,
    expectedPolicyRevision: catalog.revisions.policy,
    expectedSchemaEpoch: catalog.revisions.schemaEpoch,
    ...(action === "create"
      ? {
          issuer: draft.issuer,
          subjectId: draft.subjectId,
          operationScope: draft.operationScope,
          validFrom: draft.validFrom,
          validUntil: draft.validUntil,
          scheduleId: draft.scheduleId ?? null,
          ...(draft.expectedStateToken
            ? { expectedStateToken: draft.expectedStateToken }
            : {}),
        }
      : { expectedStateToken: draft.expectedStateToken }),
  };
  return {
    workspaceId: app.workspaceId,
    applicationId: app.applicationId,
    idempotencyKey,
    confirmed: true,
    program: {
      languageVersion: 2,
      function: `execution.delegation.${action}`,
      arguments: arguments_,
    },
  };
}

export function pythonScheduleReadBody(
  app: ApplicationSummary,
  scheduleId: string,
) {
  return {
    workspaceId: app.workspaceId,
    applicationId: app.applicationId,
    program: {
      languageVersion: 2,
      function: "python.schedule.read",
      arguments: { scheduleId },
    },
  };
}

export function pythonScheduleListBody(
  app: ApplicationSummary,
  afterScheduleId?: string | null,
) {
  return {
    workspaceId: app.workspaceId,
    applicationId: app.applicationId,
    program: {
      languageVersion: 2,
      function: "python.schedule.list",
      arguments: { limit: 50, afterScheduleId: afterScheduleId || null },
    },
  };
}

export function pythonScheduleMutationBody(
  app: ApplicationSummary,
  catalog: ApplicationCatalog,
  action: "save" | "activate" | "deactivate" | "run",
  draft: {
    scheduleId: string;
    expectedStateToken?: string;
    programId?: string;
    programSourceToken?: string;
    parameters?: Record<string, unknown>;
    intervalSeconds?: number;
    firstDueAt?: string;
    catchUpPolicy?: "skip" | "latest" | "all";
    maxCatchUp?: number;
    delegationId?: string;
    delegationStateToken?: string;
  },
  idempotencyKey: string,
) {
  const arguments_ =
    action === "save"
      ? {
          scheduleId: draft.scheduleId,
          ...(draft.expectedStateToken
            ? { expectedStateToken: draft.expectedStateToken }
            : {}),
          programId: draft.programId,
          programSourceToken: draft.programSourceToken,
          parameters: draft.parameters,
          intervalSeconds: draft.intervalSeconds,
          firstDueAt: draft.firstDueAt,
          catchUpPolicy: draft.catchUpPolicy,
          maxCatchUp: draft.maxCatchUp,
          delegationId: draft.delegationId,
          delegationStateToken: draft.delegationStateToken,
          expectedMetadataRevision: catalog.revisions.metadata,
          expectedPolicyRevision: catalog.revisions.policy,
          expectedSchemaEpoch: catalog.revisions.schemaEpoch,
        }
      : action === "run"
        ? {
            scheduleId: draft.scheduleId,
            expectedStateToken: draft.expectedStateToken,
          }
        : {
            scheduleId: draft.scheduleId,
            expectedStateToken: draft.expectedStateToken,
            expectedMetadataRevision: catalog.revisions.metadata,
            expectedPolicyRevision: catalog.revisions.policy,
            expectedSchemaEpoch: catalog.revisions.schemaEpoch,
          };
  return {
    workspaceId: app.workspaceId,
    applicationId: app.applicationId,
    idempotencyKey,
    confirmed: true,
    program: {
      languageVersion: 2,
      function: `python.schedule.${action}`,
      arguments: arguments_,
    },
  };
}

export {
  pythonBuildRequestBody,
  pythonRunRequestBody,
} from "./python-execution-contract";

const definitions: Record<
  Area,
  { title: string; description: string; journeys: Journey[] }
> = {
  data: {
    title: "Transfers",
    description: "Import, validate and export application data.",
    journeys: [
      {
        title: "Load data",
        description:
          "Stage files, validate members and publish exact-scope changes.",
        prefixes: ["facts.transfer.import", "facts.source."],
        nativeAnchor: "data-load-heading",
      },
      {
        title: "Export snapshot",
        description:
          "Produce an authorized export tied to a stable application snapshot.",
        prefixes: ["facts.transfer.export"],
        nativeAnchor: "data-export-heading",
      },
      {
        title: "Supporting detail",
        description: "Review detail lines and their exact total.",
        prefixes: ["facts.line-detail."],
        nativeAnchor: "detail-heading",
      },
    ],
  },
  lists: {
    title: "Member lists",
    description:
      "Create reusable selections of dimension members for your model.",
    journeys: [
      {
        title: "Reusable member lists",
        description:
          "Save, publish, evaluate and deactivate explicit, hierarchy and attribute-driven member sets.",
        prefixes: ["metadata.member_list."],
        nativeAnchor: "member-list-heading",
      },
    ],
  },
  rules: {
    title: "Calculations",
    description: "Manage calculation rules and scheduled work.",
    journeys: [
      {
        title: "Rules and calculations",
        description:
          "Work with typed expressions, saved rules and deterministic calculation plans.",
        prefixes: [
          "facts.expression",
          "facts.rule",
          "rules.expression",
          "application.program",
          "application.rule.",
        ],
        nativeAnchor: "rule-explorer-heading",
      },
      {
        title: "Python programs",
        description: "Write Python programs, test their effects and run them.",
        prefixes: ["python.program."],
        nativeAnchor: "python-program-explorer-heading",
      },
    ],
  },
  security: {
    title: "Access & policies",
    description:
      "Assign application users and roles, then govern rule permissions and dimensional read/write access.",
    journeys: [
      {
        title: "Application users and roles",
        description:
          "Grant or revoke application access and choose each user's fixed application role.",
        prefixes: ["security.application.access"],
        nativeAnchor: "application-security-heading",
      },
      {
        title: "Role and data security",
        description:
          "Set rule capabilities and dimensional read/write assignments.",
        prefixes: [
          "security.rule.",
          "security.application.dimension",
          "application.dimension.access",
        ],
        nativeAnchor: "role-data-security-heading",
      },
    ],
  },
  administration: {
    title: "Application state",
    description: "Inspect controlled application state and lifecycle context.",
    journeys: [
      {
        title: "Application lifecycle",
        description:
          "Inspect controlled application state and maintenance operations.",
        prefixes: [
          "application.lifecycle",
          "application.maintenance",
          "application.reset",
        ],
        nativeAnchor: "application-lifecycle-heading",
        nativeOverview: true,
      },
    ],
  },
};

export function matchingFunctions(
  functions: Record<string, unknown>,
  prefixes: string[],
) {
  return Object.keys(functions)
    .filter((name) => prefixes.some((prefix) => name.startsWith(prefix)))
    .sort();
}

export function scrollToJourney(anchor: string) {
  const target = document.getElementById(anchor);
  target?.scrollIntoView({
    behavior: "smooth",
    block: "start",
  });
  target?.focus({ preventScroll: true });
}

export const capabilityTaskListBody = (
  workspaceId: string,
  applicationId: string,
) => ({ workspaceId, applicationId, afterSequence: 0, limit: 100 });

export function matchingJourney(
  task: Pick<TaskSummary, "function">,
  journeys: Journey[],
) {
  return journeys.find((journey) =>
    journey.prefixes.some((prefix) => task.function.startsWith(prefix)),
  );
}

function activityInitiator(task: TaskSummary) {
  const kind = (task.initiatorKind || "").toLowerCase();
  if (kind.includes("agent") || kind.includes("mcp")) return "MCP agent";
  if (kind.includes("schedule")) return "Schedule";
  if (kind.includes("recover")) return "Recovery";
  return task.initiatedBy ? `Human · ${task.initiatedBy}` : "Verified user";
}

function activityTime(value?: string) {
  if (!value) return "Time unavailable";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString();
}

export function ApplicationLifecycleSummary({
  app,
  catalog,
  index,
  headingActions,
}: {
  app?: ApplicationSummary;
  catalog: ApplicationCatalog | null;
  index: number;
  headingActions?: ReactNode;
}) {
  const Heading = headingActions ? "h1" : "h2";
  return (
    <section
      className="panel capability-activity"
      aria-labelledby="application-lifecycle-heading"
    >
      <div className="section-heading-row">
        <div>
          <small>APPLICATION STATE</small>
          <Heading id="application-lifecycle-heading" tabIndex={-1}>
            Application lifecycle
          </Heading>
          <p>
            Inspect the selected application's status and access. Create a new
            model from Applications.
          </p>
        </div>
        <a className="secondary-link" href={`#/applications/${index}`}>
          Open Applications →
        </a>
        {headingActions}
      </div>
      {!app ? (
        <p className="muted-copy">No accessible application is selected.</p>
      ) : (
        <div className="metric-grid application-lifecycle-summary">
          <article>
            <span>Application</span>
            <strong>{app.name}</strong>
            <small>{app.kind || "Multidimensional EPM"}</small>
          </article>
          <article>
            <span>Lifecycle state</span>
            <strong>{app.status}</strong>
            <small>{app.kind || "Multidimensional EPM"}</small>
          </article>
          <article>
            <span>Current authority</span>
            <strong>
              {catalog ? applicationRoleLabel(catalog) : "Checking…"}
            </strong>
            <small>
              {catalog?.applicationAccess.workspaceAdministrator
                ? "Workspace Administrator"
                : "Application-scoped access"}
            </small>
          </article>
          <article>
            <span>Model information</span>
            <strong>{catalog ? "Current" : "Checking…"}</strong>
            <small>
              {catalog
                ? "Latest authorized application catalogue loaded"
                : "Application catalogue pending"}
            </small>
          </article>
        </div>
      )}
      <p className="authority-note">
        Application status and access are shown for the selected model.
      </p>
    </section>
  );
}

type CapabilityAreaProps = {
  contextHeading?: boolean;
  area: Area;
  app?: ApplicationSummary;
  catalog: ApplicationCatalog | null;
  index: number;
  canReadDirectoryGroups?: boolean;
  targetApplicationRule?: {
    ruleId: string;
    stateToken: string;
    digest: string;
  };
  currentRuleId?: string;
  onRuleLocationChange?: (ruleId?: string, replace?: boolean) => void;
  targetCalculatedMember?: {
    definitionId: string;
    stateToken: string;
    digest: string;
  };
  targetApplicationSequence?: {
    ruleId: string;
    stateToken: string;
    digest: string;
  };
  targetApplicationSchedule?: {
    scheduleId: string;
    stateToken: string;
    digest: string;
    view?: "runs";
  };
  section?: string;
  memberListDimensionId?: string;
  currentMemberListId?: string;
  memberListReturnView?: SavedViewContext;
  onMemberListLocationChange?: (listId?: string, replace?: boolean) => void;
  onMemberListDimensionChange?: (dimensionId: string) => void;
  targetAccessPersonId?: string;
  targetAccessGrantId?: string;
  targetAuthorizationAssignmentId?: string;
  onNavigateAccessPerson?: (personId?: string) => void;
  onNavigateAccessGrant?: (
    kind: "user" | "group",
    principalId: string,
    personId: string,
  ) => void;
  onCloseAccessGrant?: () => void;
  onAccessGrantLocationChange?: (principalId?: string) => void;
  onNavigateAuthorizationAssignment?: (
    assignmentId: string,
    personId: string,
  ) => void;
  onCloseAuthorizationAssignment?: () => void;
  onReturnToAccessPerson?: () => void;
  onNavigateSection?: (section: string) => void;
  subject?: string;
  onOpenRunView?: (view: SavedViewContext) => void;
  runWorkReturn?: RunNavigationProps["workReturn"];
  onOpenActivity?: () => void;
  onRequestTransition?: (action: () => void, preserveDrafts?: boolean) => void;
  onRefreshCatalog?: (
    signal?: AbortSignal,
    background?: boolean,
  ) => Promise<ApplicationCatalog>;
};

export function CapabilityArea(props: CapabilityAreaProps) {
  const [localSection, setLocalSection] = useState<string>();
  const artifactKind = props.targetApplicationRule
    ? "ApplicationRule"
    : props.targetCalculatedMember
      ? "CalculatedMember"
      : props.targetApplicationSequence
        ? "ApplicationSequence"
        : props.targetApplicationSchedule
          ? "ApplicationSchedule"
          : undefined;
  const section = resolveWorkspaceSection(
    props.area,
    props.section ??
      localSection ??
      (props.area === "security" && props.catalog
        ? firstSecuritySection(props.catalog.functions)
        : props.area === "rules" &&
            !artifactKind &&
            props.catalog &&
            (props.catalog.applicationAccess.authorizationModel ===
              "group_assignments" ||
              props.catalog.applicationAccess.role === "Reader")
          ? ruleSectionsFor(props.catalog.functions)[0]?.id
          : undefined),
    artifactKind,
  );
  const changeSection = (next: string) => {
    if (
      next === section &&
      !props.targetApplicationSequence &&
      !props.targetApplicationSchedule
    )
      return;
    const change = () =>
      props.onNavigateSection
        ? props.onNavigateSection(next)
        : setLocalSection(next);
    // Section navigation remounts each editor under its existing draft owner.
    // The shell still refuses preservation if any dirty work cannot be retained.
    if (props.onRequestTransition) props.onRequestTransition(change, true);
    else change();
  };
  return (
    <CapabilityWorkspace
      key={`${props.app?.workspaceId}:${props.app?.applicationId}:${props.area}:${section}`}
      {...props}
      section={section}
      onNavigateSection={changeSection}
    />
  );
}

function CapabilityWorkspace({
  area,
  app,
  catalog,
  index,
  canReadDirectoryGroups,
  targetApplicationRule,
  currentRuleId,
  onRuleLocationChange,
  targetCalculatedMember,
  targetApplicationSequence,
  targetApplicationSchedule,
  memberListDimensionId,
  currentMemberListId,
  memberListReturnView,
  onMemberListLocationChange,
  onMemberListDimensionChange,
  targetAccessPersonId,
  targetAccessGrantId,
  targetAuthorizationAssignmentId,
  onNavigateAccessPerson,
  onNavigateAccessGrant,
  onCloseAccessGrant,
  onAccessGrantLocationChange,
  onNavigateAuthorizationAssignment,
  onCloseAuthorizationAssignment,
  onReturnToAccessPerson,
  section,
  onNavigateSection,
  onRequestTransition,
  onRefreshCatalog,
  subject = "",
  onOpenRunView,
  runWorkReturn,
  onOpenActivity,
  contextHeading = false,
}: CapabilityAreaProps & {
  section: string;
  onNavigateSection: (section: string) => void;
}) {
  const [dataViewNavigation] = useDataViewNavigation(
    dataViewNavigationOwner(app, catalog, subject),
  );
  const runNavigation = {
    workReturn: runWorkReturn,
    view: onOpenRunView ? returnDataView(dataViewNavigation, catalog) : null,
    onOpenView: onOpenRunView,
    onOpenActivity,
  };
  const mutationKey = useStableMutationIntentKey("capability-ui");
  const definition = definitions[area];
  const workspace = workspaceSections[area].find(
    (item) => item.id === section,
  )!;
  const canReadGroupAccess = Boolean(
    catalog?.functions["security.application.group-access.list"],
  );
  const canReviewAccess = Boolean(
    catalog?.functions[securitySectionReads["effective-access"]],
  );
  const unavailableSecuritySection = (id: string) =>
    area === "security" &&
    securitySectionUnavailable(id, catalog?.functions || {});
  const canReadExecutionAuthorities = Boolean(
    catalog?.functions["execution.delegation.list"] &&
      catalog?.functions["execution.delegation.read"],
  );
  const canReadPythonSchedules = Boolean(
    catalog?.functions["python.schedule.list"] &&
      catalog?.functions["python.schedule.read"],
  );
  const managementUnavailable =
    (section === "authorities" && !canReadExecutionAuthorities) ||
    (section === "python-schedules" && !canReadPythonSchedules);
  const showProgramInventory = section === "python";
  const needsProgramChoices =
    showProgramInventory ||
    (section === "python-schedules" && canReadPythonSchedules);
  const [tasks, setTasks] = useState<TaskSummary[]>([]);
  const [taskError, setTaskError] = useState("");
  const [pythonPrograms, setPythonPrograms] = useState<PythonProgramSummary[]>(
    [],
  );
  const [selectedPythonProgram, setSelectedPythonProgram] =
    useState<PythonProgramDetail | null>(null);
  const [pythonProgramQuery, setPythonProgramQuery] = useState("");
  const [pythonOtherBusy, setPythonProgramBusy] = useState(false);
  const [pythonProgramDetailBusy, setPythonProgramDetailBusy] = useState(false);
  const pythonProgramBusy = pythonOtherBusy || pythonProgramDetailBusy;
  const [pythonProgramError, setPythonProgramError] = useState("");
  const [pythonSelectedContextKey, setPythonSelectedContextKey] = useState("");
  const [pythonSealedTest, setPythonSealedTest] =
    useState<SealedPythonTest | null>(null);
  const [pythonProgramResult, setPythonProgramResult] = useState("");
  const [pythonEnvironments, setPythonEnvironments] = useState<
    PythonEnvironment[]
  >([]);
  const [pythonEnvironmentBusy, setPythonEnvironmentBusy] = useState(false);
  const [pythonEnvironmentError, setPythonEnvironmentError] = useState("");
  const pythonEnvironmentRequest = useRef<AbortController | null>(null);
  const [pythonDraftId, setPythonDraftId] = useState("");
  const [pythonDraftEntry, setPythonDraftEntry] = useState("build");
  const [pythonDraftEnvironment, setPythonDraftEnvironment] = useState("");
  const [pythonDraftParameters, setPythonDraftParameters] = useState(
    '{\n  "type": "object"\n}',
  );
  const [pythonDraftSource, setPythonDraftSource] = useState("");
  const [pythonDraftOrigin, setPythonDraftOrigin] =
    useState<PythonDraftOrigin | null>(null);
  const [pythonDraftEdited, setPythonDraftEdited] = useState(false);
  // Keep source guidance with this in-memory edit, never in persisted draft data.
  const [pythonDraftGuidance, setPythonDraftGuidance] = useState<{
    contextKey: string;
    value: unknown;
  } | null>(null);
  const [pythonAuthoringOpen, setPythonAuthoringOpen] = useState(false);
  const pythonAuthoringRef = useRef<HTMLElement | null>(null);
  const pythonDetailRef = useRef<HTMLElement | null>(null);
  const pythonInventoryHeading = useRef<HTMLHeadingElement | null>(null);
  const pythonDetailTrigger = useRef<HTMLButtonElement | null>(null);
  const pythonProgramDetailRequest = useRef<AbortController | null>(null);
  const pythonReturnFocus = useRef<"library" | "source" | "editor" | null>(
    null,
  );
  const pythonAuthoringFocusOrigin = useRef<Element | null>(null);
  const pythonDetailFocus = useRef<{
    detail: PythonProgramDetail;
    originDocument?: Document;
    initialFocus?: Element | null;
  } | null>(null);
  useLayoutEffect(() => {
    if (pythonReturnFocus.current === "editor" && pythonAuthoringOpen) {
      pythonReturnFocus.current = null;
      if (
        document.activeElement === pythonAuthoringFocusOrigin.current ||
        document.activeElement === document.body
      ) {
        pythonAuthoringRef.current?.scrollIntoView?.({ block: "start" });
        pythonAuthoringRef.current?.focus();
      }
    }
    if (
      pythonReturnFocus.current === "library" &&
      !selectedPythonProgram &&
      !pythonAuthoringOpen
    ) {
      pythonReturnFocus.current = null;
      const trigger = pythonDetailTrigger.current;
      if (trigger?.isConnected && !trigger.closest("[hidden]")) trigger.focus();
      else pythonInventoryHeading.current?.focus();
    } else if (
      pythonReturnFocus.current === "source" &&
      selectedPythonProgram &&
      !pythonAuthoringOpen
    ) {
      pythonReturnFocus.current = null;
      pythonDetailRef.current?.focus();
    }
    const pending = pythonDetailFocus.current;
    if (!pending) return;
    pythonDetailFocus.current = null;
    if (
      section !== "python" ||
      selectedPythonProgram !== pending.detail ||
      (pending.originDocument &&
        pending.originDocument.activeElement !== pending.initialFocus &&
        pending.originDocument.activeElement !== pending.originDocument.body &&
        !pending.originDocument.activeElement?.closest("[hidden]"))
    )
      return;
    // A browser frame may precede React's commit; focus only the mounted detail.
    pythonDetailRef.current?.scrollIntoView?.({ block: "start" });
    pythonDetailRef.current?.focus();
  }, [selectedPythonProgram, pythonAuthoringOpen, section]);
  const pythonListGeneration = useRef(0);
  const [pythonValidation, setPythonValidation] = useState<{
    build: PythonBuildStatus;
    contextKey: string;
  } | null>(null);
  const [pythonSelectedValidation, setPythonSelectedValidation] =
    useState<PythonBuildObservation | null>(null);
  const [pythonSourceDiagnostics, setPythonSourceDiagnostics] = useState<{
    diagnostics: PythonDiagnostics;
    contextKey: string;
  } | null>(null);

  const [pythonMetadata, setPythonMetadata] = useState<{
    contextKey: string;
    completions: PythonCompletionDescriptor[];
  } | null>(null);
  const [pythonMetadataError, setPythonMetadataError] = useState("");
  const [pythonMetadataRefresh, setPythonMetadataRefresh] = useState(0);
  const authoringGeneration = useRef(0);
  useEffect(
    () => () => {
      authoringGeneration.current += 1;
    },
    [],
  );
  const pythonContextKey =
    app && catalog ? authoringContextKey(app, catalog) : "";
  const pythonContextKeyRef = useRef(pythonContextKey);
  pythonContextKeyRef.current = pythonContextKey;
  const groupDesign =
    catalog?.applicationAccess.authorizationModel === "group_assignments";
  const observedRule = (programId?: string) =>
    groupDesign
      ? catalog?.functions["python.program.read"] && programId
        ? programId
        : null
      : undefined;
  const selectedValidationObserver = usePythonBuildObserver(
    app,
    pythonContextKey,
    pythonSelectedValidation,
    "Validation",
    setPythonSelectedValidation,
    observedRule(selectedPythonProgram?.programId),
    area === "rules" && section === "python",
  );
  const selectedValidation =
    pythonSelectedValidation?.build.buildId ===
    selectedPythonProgram?.validation?.buildId
      ? pythonSelectedValidation?.build
      : selectedPythonProgram?.validation;
  // This mirrors the server's two accepted semantic prerequisites. Neither
  // Validation nor ImpactTest grants runtime authority; activation still goes
  // through the exact-current-source server mutation and revision checks.
  const currentSealedTest =
    pythonSealedTest?.contextKey === pythonContextKey &&
    pythonSealedTest.programId === selectedPythonProgram?.programId &&
    pythonSealedTest.sourceToken === selectedPythonProgram?.sourceToken
      ? pythonSealedTest
      : null;
  const activationArtifact =
    currentSealedTest ??
    (!groupDesign &&
    pythonSelectedContextKey === pythonContextKey &&
    selectedValidationObserver.current &&
    selectedValidation?.status === "sealed" &&
    selectedPythonProgram?.validation?.status === "sealed" &&
    selectedPythonProgram.validation.current === true &&
    selectedPythonProgram.validation.ownedByCaller !== false
      ? selectedValidation
      : null);
  const pythonActivationReady = Boolean(
    selectedPythonProgram && activationArtifact,
  );
  useEffect(() => {
    if (
      !app ||
      !selectedPythonProgram ||
      selectedValidation?.status !== "sealed" ||
      (selectedPythonProgram.validation?.status === "sealed" &&
        selectedPythonProgram.validation.current === true) ||
      !selectedValidationObserver.current
    )
      return;
    const controller = new AbortController();
    const selected = selectedPythonProgram;
    void request<{ result: PythonProgramDetail }>(
      "/api/python-program",
      {
        workspaceId: app.workspaceId,
        applicationId: app.applicationId,
        program: {
          languageVersion: 2,
          function: "python.program.read",
          arguments: { programId: selected.programId },
        },
      },
      controller.signal,
    )
      .then((response) => {
        if (controller.signal.aborted) return;
        validatedPythonProgram(response.result, true);
        if (
          !response.result.defined ||
          response.result.programId !== selected.programId ||
          response.result.sourceToken !== selected.sourceToken ||
          response.result.sourceDigest !== selected.sourceDigest ||
          response.result.validation?.buildId !== selectedValidation.buildId ||
          response.result.validation.purpose !== "Validation" ||
          response.result.validation.ownedByCaller === false ||
          response.result.validation.status !== "sealed" ||
          response.result.validation.current !== true
        )
          throw new Error("The exact saved validation is unavailable.");
        setSelectedPythonProgram(response.result);
        setPythonSelectedValidation({
          build: response.result.validation,
          contextKey: pythonContextKey,
        });
      })
      .catch((reason) => {
        if (!controller.signal.aborted)
          setPythonProgramError(
            reason instanceof Error
              ? reason.message
              : "Unable to refresh validated source.",
          );
      });
    return () => controller.abort();
  }, [
    pythonContextKey,
    selectedPythonProgram?.programId,
    selectedPythonProgram?.sourceToken,
    selectedValidation?.buildId,
    selectedValidation?.status,
    selectedValidationObserver.current,
  ]);
  const {
    current: pythonValidationCurrent,
    error: pythonValidationError,
    refresh: refreshPythonValidation,
  } = usePythonBuildObserver(
    app,
    pythonContextKey,
    pythonValidation,
    "Validation",
    setPythonValidation,
    observedRule(pythonDraftOrigin?.programId),
    area === "rules" && section === "python" && pythonAuthoringOpen,
  );
  const pythonEditorDiagnostics =
    pythonSourceDiagnostics?.contextKey === pythonContextKey
      ? pythonSourceDiagnostics.diagnostics
      : pythonValidationCurrent
        ? pythonDiagnostics(pythonValidation?.build.diagnostics)
        : undefined;
  const [pythonDelegationId, setPythonDelegationId] = useState("");
  const [pythonDelegationStateToken, setPythonDelegationStateToken] =
    useState("");
  const [pythonDelegation, setPythonDelegation] =
    useState<ExecutionDelegation | null>(null);
  const [pythonDelegationReadVerified, setPythonDelegationReadVerified] =
    useState(false);
  const [executionDelegations, setExecutionDelegations] = useState<
    ExecutionDelegation[]
  >([]);
  const [executionDirectory, setExecutionDirectory] = useState<
    | {
        key: string;
        status: "ready";
        subjects: SecuritySubject[];
        issuer: string;
      }
    | { key: string; status: "failed"; error: string }
    | null
  >(null);
  const [executionDirectoryRetry, setExecutionDirectoryRetry] = useState(0);
  const executionDirectoryKey =
    app &&
    area === "rules" &&
    !managementUnavailable &&
    ["authorities", "python-schedules"].includes(section) &&
    catalog?.functions["security.application.subject.list"] &&
    catalog.functions["security.identity.current.read"]
      ? JSON.stringify([pythonContextKey, section])
      : "";
  const currentExecutionDirectory =
    executionDirectory?.key === executionDirectoryKey
      ? executionDirectory
      : null;
  const executionDirectoryPending = Boolean(
    executionDirectoryKey && !currentExecutionDirectory,
  );
  const executionSubjects =
    currentExecutionDirectory?.status === "ready"
      ? currentExecutionDirectory.subjects
      : [];
  const executionDirectoryIssuer =
    currentExecutionDirectory?.status === "ready"
      ? currentExecutionDirectory.issuer
      : "";
  const [executionDelegationAfter, setExecutionDelegationAfter] = useState<
    string | null
  >(null);
  const executionDelegationListGeneration = useRef(0);
  const executionDelegationReadGeneration = useRef(0);
  const [pythonDelegationSubject, setPythonDelegationSubject] = useState("");
  const [pythonDelegationValidFrom, setPythonDelegationValidFrom] =
    useState("");
  const [pythonDelegationValidUntil, setPythonDelegationValidUntil] =
    useState("");
  const [pythonDelegationBuild, setPythonDelegationBuild] = useState(true);
  const [pythonDelegationRun, setPythonDelegationRun] = useState(true);

  const [pythonDelegationResult, setPythonDelegationResult] = useState("");
  const [delegationInventoryRefresh, setDelegationInventoryRefresh] =
    useState(0);
  const [authorityView, setAuthorityView] = useState<
    "library" | "create" | "inspect" | "replace"
  >("library");
  const [authorityQuery, setAuthorityQuery] = useState("");
  const authorityOrigin = useRef<HTMLElement | null>(null);
  const authorityFocus = useRef<"library" | "detail" | null>(null);
  const authorityDetailHeading = useRef<HTMLHeadingElement | null>(null);
  const [authorityListBusy, setAuthorityListBusy] = useState(false);
  const [authorityListError, setAuthorityListError] = useState("");
  const [authorityListRead, setAuthorityListRead] = useState(false);
  const [authorityReadBusy, setAuthorityReadBusy] = useState(false);
  const authorityListRequest = useRef<AbortController | null>(null);
  const authorityReadRequest = useRef<AbortController | null>(null);
  const authorityHeading = useRef<HTMLHeadingElement | null>(null);
  const retryAuthorityButton = useRef<HTMLButtonElement | null>(null);
  const authorityChange = useExecutionDelegationChange(
    app,
    catalog,
    pythonContextKey,
    ({ action }) => {
      if (document.activeElement === retryAuthorityButton.current)
        authorityHeading.current?.focus();
      setAuthorityView("library");
      authorityFocus.current = "library";
      setPythonDelegationResult(
        action === "create"
          ? "Authority saved."
          : "Authority revocation was recorded.",
      );
      setPythonDelegationId("");
      setPythonDelegationStateToken("");
      setPythonDelegationSubject("");
      setPythonDelegationValidFrom("");
      setPythonDelegationValidUntil("");
      setPythonDelegationBuild(true);
      setPythonDelegationRun(true);
      setPythonDelegation(null);
      setPythonDelegationReadVerified(false);

      executionDelegationListGeneration.current += 1;
      setExecutionDelegations([]);
      setExecutionDelegationAfter(null);
      if (app && onRefreshCatalog) {
        void onRefreshCatalog()
          .then((value) => {
            if (authoringContextKey(app, value) === pythonContextKey)
              setDelegationInventoryRefresh((value) => value + 1);
          })
          .catch(() =>
            setPythonProgramError("Refresh to read the current authorities."),
          );
      } else setDelegationInventoryRefresh((value) => value + 1);
    },
  );
  const authorityEditorLocked = authorityChange.pending || authorityChange.busy;
  const [pythonBuildParameters, setPythonBuildParameters] = useState("{}");
  const [pythonSchedules, setPythonSchedules] = useState<PythonSchedule[]>([]);
  const [pythonScheduleOpen, setPythonScheduleOpen] = useState(false);
  const [pythonScheduleView, setPythonScheduleView] = useState<
    "definition" | "runs"
  >("definition");
  const [pythonScheduleQuery, setPythonScheduleQuery] = useState("");
  const [pythonRunQuery, setPythonRunQuery] = useState("");
  const [pythonScheduleProgramChoice, setPythonScheduleProgramChoice] =
    useState("");
  const [pythonScheduleAuthorityChoice, setPythonScheduleAuthorityChoice] =
    useState("");
  const pythonScheduleFocusKey =
    app && catalog
      ? JSON.stringify([
          app.workspaceId,
          app.applicationId,
          catalog.applicationAccess.issuer,
          catalog.applicationAccess.subjectId,
        ])
      : null;
  const pythonScheduleOrigin = useRef<HTMLElement | null>(null);
  const pythonScheduleFocus = useRef<{
    target: "detail" | "library" | "origin";
    identity: string | null;
  } | null>(null);
  const pythonScheduleDetailHeading = useRef<HTMLHeadingElement | null>(null);
  const pythonScheduleDetail = useRef<HTMLElement | null>(null);
  const pythonScheduleProgramLookup = useRef("");
  const [pythonSchedulesRead, setPythonSchedulesRead] = useState(false);
  const [pythonScheduleListBusy, setPythonScheduleListBusy] = useState(false);
  const [pythonScheduleReadBusy, setPythonScheduleReadBusy] = useState(false);
  const [pythonScheduleListError, setPythonScheduleListError] = useState("");
  const pythonScheduleListRequest = useRef<AbortController | null>(null);
  const pythonScheduleReadRequest = useRef<AbortController | null>(null);
  const [pythonScheduleAfter, setPythonScheduleAfter] = useState<string | null>(
    null,
  );
  const [pythonSchedule, setPythonSchedule] = useState<PythonSchedule | null>(
    null,
  );
  const [pythonScheduleReadVerified, setPythonScheduleReadVerified] =
    useState(false);
  const [pythonScheduleReadProblem, setPythonScheduleReadProblem] = useState<{
    kind: "error" | "changed";
    message: string;
  } | null>(null);
  const pythonScheduleRefreshAttempt = useRef<string | null>(null);
  const pythonScheduleDraftGeneration = useRef(0);
  const pythonScheduleEditorIdentity = useRef<string | null>(null);
  const [pythonScheduleId, setPythonScheduleId] = useState("");
  const [pythonScheduleInterval, setPythonScheduleInterval] = useState("3600");
  const [pythonScheduleFirstDue, setPythonScheduleFirstDue] = useState("");
  const [pythonScheduleCatchUp, setPythonScheduleCatchUp] = useState<
    "skip" | "latest" | "all"
  >("latest");
  const [pythonScheduleMaxCatchUp, setPythonScheduleMaxCatchUp] = useState("1");
  const [pythonScheduleParameters, setPythonScheduleParameters] =
    useState("{}");
  const [pythonScheduleReviewedAction, setPythonScheduleReviewedAction] =
    useState<"save" | "activate" | "deactivate" | "run" | null>(null);
  const scheduleActionHeading = useRef<HTMLHeadingElement>(null);
  const scheduleActionLaunch = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    if (pythonScheduleReviewedAction) scheduleActionHeading.current?.focus();
  }, [pythonScheduleReviewedAction]);
  const [pythonScheduleResult, setPythonScheduleResult] = useState("");
  const [pythonOccurrenceSelection, setPythonOccurrenceSelection] =
    useState<PythonOccurrenceSelection | null>(null);
  const pythonRunHeading = useRef<HTMLHeadingElement | null>(null);
  const pythonRunListHeading = useRef<HTMLElement | null>(null);
  const pythonRunLinks = useRef(new Map<string, HTMLButtonElement>());
  const pythonRunFocus = useRef<{
    context: string;
    id: string;
    target: "detail" | "row";
    origin: Element | null;
  } | null>(null);
  const canListPythonOccurrences = Boolean(
    catalog?.functions["python.schedule.occurrence.list"],
  );
  const canReadPythonOccurrence = Boolean(
    catalog?.functions["python.schedule.occurrence.read"],
  );
  const {
    page: pythonRunPage,
    detail: currentPythonOccurrenceRead,
    readList: readPythonOccurrences,
  } = usePythonScheduleOccurrences({
    scope: app,
    contextKey: pythonContextKey,
    enabled: area === "rules" && section === "python-schedules",
    visible: pythonScheduleView === "runs",
    canList: canListPythonOccurrences,
    canRead: canReadPythonOccurrence,
    selection: pythonOccurrenceSelection,
  });
  const pythonOccurrences = pythonRunPage.occurrences;
  const pythonOccurrenceAfter = pythonRunPage.nextAfterOccurrenceId;
  const pythonOccurrenceBusy = pythonRunPage.busy;
  const pythonOccurrenceListError = pythonRunPage.error;
  const pythonOccurrence = currentPythonOccurrenceRead?.occurrence ?? null;
  const pythonOccurrenceId = pythonOccurrenceSelection?.id ?? "";
  const cancellablePythonOccurrence =
    pythonOccurrence &&
    [
      "ready",
      "running",
      "building",
      "running_program",
      "cancel_requested",
    ].includes(pythonOccurrence.status)
      ? pythonOccurrence
      : null;
  const scheduleHeading = useRef<HTMLHeadingElement>(null);
  const scheduleRecoveryControls = useRef<HTMLDivElement>(null);
  const scheduleChange = usePythonScheduleRecovery(
    app,
    catalog,
    pythonContextKey,
    (details, result) => {
      if (scheduleRecoveryControls.current?.contains(document.activeElement))
        scheduleHeading.current?.focus();
      setPythonScheduleResult(
        result.status === "NotDue"
          ? "No occurrence was due for the original request."
          : details.action === "cancel"
            ? `Original cancellation returned ${pythonOccurrenceStatusLabel(result.status)}.`
            : `Schedule ${result.status} was recorded.`,
      );
      setPythonScheduleReviewedAction(null);
      setPythonScheduleReadVerified(false);

      if (result.occurrenceId) {
        choosePythonOccurrence(result.occurrenceId);
        setPythonScheduleView("runs");
      }
      if (
        details.action === "save" ||
        details.action === "activate" ||
        details.action === "deactivate"
      ) {
        setPythonScheduleOpen(false);
        pythonScheduleFocus.current = {
          target: "library",
          identity: pythonScheduleFocusKey,
        };
      }
      void readPythonSchedules(false);
      if (catalog?.functions["python.schedule.occurrence.list"])
        void readPythonOccurrences(false);
      if (details.action !== "run" && details.action !== "cancel")
        void onRefreshCatalog?.().catch(() =>
          setPythonProgramError(
            "Refresh the application context before reviewing another schedule change.",
          ),
        );
    },
  );
  const scheduleChangeLocked = scheduleChange.pending || scheduleChange.busy;
  const visiblePythonOccurrences = canListPythonOccurrences
    ? pythonOccurrences
    : [];
  const occurrenceChoices = pythonOccurrence
    ? visiblePythonOccurrences.some(
        (item) => item.occurrence_id === pythonOccurrenceId,
      )
      ? visiblePythonOccurrences.map((item) =>
          item.occurrence_id === pythonOccurrenceId ? pythonOccurrence : item,
        )
      : [pythonOccurrence, ...visiblePythonOccurrences]
    : visiblePythonOccurrences;

  const filteredPythonSchedules = pythonSchedules.filter((schedule) =>
    `${schedule.schedule_id} ${schedule.program_id} ${schedule.status}`
      .toLocaleLowerCase()
      .includes(pythonScheduleQuery.trim().toLocaleLowerCase()),
  );
  const filteredPythonOccurrences = occurrenceChoices.filter((item) =>
    `${item.schedule_id} ${pythonOccurrenceStatusLabel(item.status)}`
      .toLocaleLowerCase()
      .includes(pythonRunQuery.trim().toLocaleLowerCase()),
  );

  const pythonProgramDirty = pythonDraftEdited;
  const pythonDelegationDirty = Boolean(
    section === "authorities" &&
      ["create", "replace"].includes(authorityView) &&
      (pythonDelegationId ||
        pythonDelegationSubject ||
        pythonDelegationValidFrom ||
        pythonDelegationValidUntil ||
        !pythonDelegationBuild ||
        !pythonDelegationRun),
  );
  const pythonScheduleDirty = Boolean(
    pythonScheduleOpen &&
      (pythonScheduleProgramChoice ||
        pythonScheduleAuthorityChoice ||
        (!pythonSchedule && selectedPythonProgram) ||
        (pythonSchedule
          ? pythonScheduleId !== pythonSchedule.schedule_id ||
            pythonScheduleInterval !==
              String(pythonSchedule.interval_seconds) ||
            pythonScheduleFirstDue !==
              utcDateTimeInput(pythonSchedule.first_due_at) ||
            pythonScheduleCatchUp !== pythonSchedule.catch_up_policy ||
            pythonScheduleMaxCatchUp !== String(pythonSchedule.max_catch_up) ||
            pythonScheduleParameters !==
              JSON.stringify(pythonSchedule.parameter_values || {}, null, 2)
          : pythonScheduleId ||
            pythonScheduleInterval !== "3600" ||
            pythonScheduleFirstDue ||
            pythonScheduleCatchUp !== "latest" ||
            pythonScheduleMaxCatchUp !== "1" ||
            pythonScheduleParameters !== "{}")),
  );
  const pythonScheduleEditor = useRef({
    open: pythonScheduleOpen,
    id: pythonSchedule?.schedule_id,
    dirty: pythonScheduleDirty,
    authorityId: pythonDelegationId,
    authorityVerified: pythonDelegationReadVerified,
  });
  pythonScheduleEditor.current = {
    open: pythonScheduleOpen,
    id: pythonSchedule?.schedule_id,
    dirty: pythonScheduleDirty,
    authorityId: pythonDelegationId,
    authorityVerified: pythonDelegationReadVerified,
  };
  usePreservedDraft(
    app?.workspaceId || "",
    app?.applicationId || "",
    "capability-python-program",
    "Unsaved Python program",
    pythonProgramDirty,
    {
      programId: pythonDraftId,
      entry: pythonDraftEntry,
      environment: pythonDraftEnvironment,
      parameters: pythonDraftParameters,
      source: pythonDraftSource,
      origin: pythonDraftOrigin,
    },
    (draft) => {
      setPythonDraftId(draft.programId);
      setPythonDraftEntry(draft.entry);
      setPythonDraftEnvironment(draft.environment);
      setPythonDraftParameters(draft.parameters);
      setPythonDraftSource(draft.source);
      setPythonDraftOrigin(draft.origin ?? null);
      setPythonDraftEdited(true);
      setPythonAuthoringOpen(true);
      setPythonValidation(null);
      setPythonSourceDiagnostics(null);
    },
  );
  useUnsavedWork(
    "capability-python-delegation",
    "Unsubmitted Python execution delegation",
    pythonDelegationDirty && !authorityChange.pending,
  );
  useUnsavedWork(
    "capability-python-schedule",
    "Unsubmitted Python schedule action",
    pythonScheduleDirty,
  );

  useEffect(() => {
    setTasks([]);
    setTaskError("");
    if (area !== "data" || section !== "activity" || !app) return;
    let active = true;
    void request<{ tasks: TaskSummary[] }>(
      "/api/tasks",
      capabilityTaskListBody(app.workspaceId, app.applicationId),
    )
      .then((result) => {
        if (active) setTasks(result.tasks || []);
      })
      .catch((reason) => {
        if (active)
          setTaskError(
            reason instanceof Error
              ? reason.message
              : "Unable to read recent data activity",
          );
      });
    return () => {
      active = false;
    };
  }, [area, section, app?.workspaceId, app?.applicationId]);

  const canReadPythonPrograms = Boolean(
    catalog?.functions["python.program.list"] &&
      catalog?.functions["python.program.read"],
  );
  const canSavePythonProgram = Boolean(
    catalog?.functions["python.program.save"] &&
      catalog.revisions.schemaEpoch !== undefined,
  );
  const pythonInputsFirst = Boolean(
    selectedPythonProgram?.declaredOutput === null &&
      catalog?.functions["python.program.build"] &&
      catalog?.functions["python.program.run"] &&
      !canSavePythonProgram &&
      !catalog?.functions["python.program.validate"] &&
      !catalog?.functions["python.program.activate"] &&
      !catalog?.functions["python.program.deactivate"],
  );
  const canCreatePythonProgram =
    canSavePythonProgram &&
    Boolean(catalog?.functions["python.environment.list"]);
  const pythonGuidanceBinding =
    pythonAuthoringOpen &&
    canSavePythonProgram &&
    (pythonDraftOrigin || (!pythonEnvironmentBusy && !pythonEnvironmentError))
      ? pythonSaveEnvironment(
          pythonDraftEnvironment,
          pythonDraftOrigin ? null : pythonEnvironments,
          pythonDraftOrigin,
        )
      : undefined;
  const pythonEnvironmentCompletions = usePythonEnvironmentGuidance(
    app,
    pythonContextKey,
    pythonGuidanceBinding,
    Boolean(catalog?.functions["python.environment.authoring.read"]),
    pythonDraftOrigin && pythonDraftGuidance?.contextKey === pythonContextKey
      ? pythonDraftGuidance.value
      : undefined,
  );
  useEffect(() => {
    if (
      pythonAuthoringOpen &&
      (!canSavePythonProgram || (!pythonDraftOrigin && !canCreatePythonProgram))
    )
      closePythonEditor(Boolean(selectedPythonProgram));
  }, [
    pythonAuthoringOpen,
    canSavePythonProgram,
    canCreatePythonProgram,
    Boolean(pythonDraftOrigin),
  ]);
  useEffect(() => {
    if (
      area === "rules" &&
      section === "python" &&
      pythonAuthoringOpen &&
      !pythonDraftOrigin &&
      canCreatePythonProgram
    )
      void readPythonEnvironments();
    else {
      pythonEnvironmentRequest.current?.abort();
      setPythonEnvironmentBusy(false);
      if (!canCreatePythonProgram) {
        setPythonEnvironments([]);
        if (!pythonDraftOrigin) setPythonDraftEnvironment("");
      }
    }
    return () => pythonEnvironmentRequest.current?.abort();
  }, [
    area,
    section,
    pythonAuthoringOpen,
    Boolean(pythonDraftOrigin),
    canCreatePythonProgram,
    pythonContextKey,
  ]);
  useEffect(() => {
    if (
      !app ||
      !canReadPythonPrograms ||
      area !== "rules" ||
      !needsProgramChoices
    )
      return;
    void readPythonPrograms();
  }, [
    app?.workspaceId,
    app?.applicationId,
    area,
    needsProgramChoices,
    canReadPythonPrograms,
    pythonContextKey,
  ]);
  useEffect(() => {
    authorityListRequest.current?.abort();
    authorityReadRequest.current?.abort();
    setAuthorityListBusy(false);
    setAuthorityReadBusy(false);
    setAuthorityListRead(false);
    setAuthorityListError("");
    setExecutionDelegations([]);
    setExecutionDelegationAfter(null);
    setPythonDelegationReadVerified(false);
    setPythonDelegationStateToken("");

    if (
      !app ||
      area !== "rules" ||
      managementUnavailable ||
      !["python", "python-schedules", "authorities"].includes(section) ||
      !canReadExecutionAuthorities
    )
      return;
    void readExecutionDelegations(false);
    return () => {
      authorityListRequest.current?.abort();
      authorityReadRequest.current?.abort();
    };
  }, [
    app?.workspaceId,
    app?.applicationId,
    area,
    section,
    pythonContextKey,
    delegationInventoryRefresh,
    canReadExecutionAuthorities,
    managementUnavailable,
  ]);
  useEffect(() => {
    if (
      !app ||
      !catalog ||
      area !== "rules" ||
      section !== "python" ||
      !catalog.functions["metadata.authoring.context"]
    )
      return;
    const controller = new AbortController();
    setPythonMetadataError("");
    void readProgram<unknown>(
      app,
      "metadata.authoring.context",
      {},
      controller.signal,
    )
      .then((context) => {
        if (!controller.signal.aborted)
          setPythonMetadata({
            contextKey: pythonContextKey,
            completions: authoringCompletions(context, app, catalog),
          });
      })
      .catch((reason) => {
        if (!controller.signal.aborted) {
          setPythonMetadata(null);
          setPythonMetadataError(
            reason instanceof Error
              ? reason.message
              : "Unable to read metadata suggestions.",
          );
        }
      });
    return () => controller.abort();
  }, [
    pythonContextKey,
    Boolean(catalog?.functions["metadata.authoring.context"]),
    area,
    section,
    pythonMetadataRefresh,
  ]);

  useEffect(() => {
    setPythonPrograms([]);
    setSelectedPythonProgram(null);
    setPythonProgramError("");

    setPythonProgramResult("");
    setPythonEnvironments([]);
    setPythonDraftEnvironment("");
    setPythonDraftId("");
    setPythonDraftEntry("build");
    setPythonDraftParameters('{"type":"object"}');
    setPythonDraftSource("");
    setPythonDraftOrigin(null);
    setPythonDraftGuidance(null);
    setPythonAuthoringOpen(false);
    setPythonDraftEdited(false);
    setPythonValidation(null);
    setPythonSourceDiagnostics(null);
    setPythonMetadata(null);
    setPythonDelegation(null);
    setPythonDelegationReadVerified(false);
    setPythonDelegationId("");
    setPythonDelegationStateToken("");
    setPythonDelegationSubject("");
    setPythonDelegationValidFrom("");
    setPythonDelegationValidUntil("");
    setPythonDelegationBuild(true);
    setPythonDelegationRun(true);
    setExecutionDelegations([]);
    setExecutionDelegationAfter(null);

    setPythonDelegationResult("");
    setAuthorityView("library");
    setAuthorityQuery("");
    setPythonSchedules([]);
    setPythonSchedulesRead(false);
    setPythonScheduleAfter(null);
    setPythonSchedule(null);
    setPythonScheduleOpen(false);
    setPythonScheduleView("definition");
    setPythonScheduleReadVerified(false);
    setPythonScheduleReviewedAction(null);
    setPythonScheduleResult("");
    setPythonOccurrenceSelection(null);
  }, [app?.workspaceId, app?.applicationId]);

  useEffect(() => {
    if (!app || !executionDirectoryKey) {
      setExecutionDirectory(null);
      return;
    }
    const controller = new AbortController();
    setExecutionDirectory(null);
    const scope = {
      workspaceId: app.workspaceId,
      applicationId: app.applicationId,
    };
    void Promise.all([
      collectSecuritySubjectOptions((arguments_) =>
        readSecurityProgram(
          scope,
          "security.application.subject.list",
          arguments_,
          controller.signal,
        ),
      ),
      readProgram<{ issuer: string; subjectId: string }>(
        scope,
        "security.identity.current.read",
        {},
        controller.signal,
      ),
    ])
      .then(([directory, identity]) => {
        if (controller.signal.aborted) return;
        setExecutionDirectory({
          key: executionDirectoryKey,
          status: "ready",
          issuer: identity.issuer,
          subjects: [...directory.rows].sort(
            (left, right) =>
              left.displayName.localeCompare(right.displayName, undefined, {
                sensitivity: "base",
              }) ||
              left.username.localeCompare(right.username, undefined, {
                sensitivity: "base",
              }),
          ),
        });
      })
      .catch((reason: Error) => {
        if (controller.signal.aborted) return;
        setExecutionDirectory({
          key: executionDirectoryKey,
          status: "failed",
          error: reason.message || "Unable to read authorized execution users.",
        });
      });
    return () => controller.abort();
  }, [executionDirectoryKey, executionDirectoryRetry]);

  useEffect(() => {
    setPythonProgramDetailBusy(false);
    return () => pythonProgramDetailRequest.current?.abort();
  }, [pythonContextKey]);

  useLayoutEffect(() => {
    const target = authorityFocus.current;
    if (!target) return;
    if (target === "detail" && authorityView !== "library") {
      authorityFocus.current = null;
      if (
        document.activeElement === document.body ||
        document.activeElement === authorityOrigin.current
      )
        authorityDetailHeading.current?.focus();
    } else if (target === "library" && authorityView === "library") {
      authorityFocus.current = null;
      (authorityOrigin.current?.isConnected
        ? authorityOrigin.current
        : authorityHeading.current
      )?.focus();
    }
  }, [authorityView, pythonDelegation?.delegation_id]);

  useLayoutEffect(() => {
    const pending = pythonScheduleFocus.current;
    if (!pending) return;
    if (
      pending.identity !== pythonScheduleFocusKey ||
      !pythonScheduleFocusKey ||
      !canReadPythonSchedules
    ) {
      pythonScheduleFocus.current = null;
      return;
    }
    const detail = pending.target === "detail" && pythonScheduleOpen;
    const library = pending.target !== "detail" && !pythonScheduleOpen;
    if (!detail && !library) return;
    const origin = pythonScheduleOrigin.current;
    const target = detail
      ? pythonScheduleDetailHeading.current
      : pending.target === "origin" &&
          origin?.isConnected &&
          !origin.matches(":disabled") &&
          !origin.closest("[hidden]")
        ? origin
        : scheduleHeading.current;
    // A recorded save closes the editor before the shell's current-access
    // refresh releases inert. Its catalogue rows will also be replaced, so
    // a recorded change returns to the stable heading. Manual back navigation
    // can restore its surviving origin. Retain the return until interactive.
    if (!target || target.closest("[inert]")) return;
    pythonScheduleFocus.current = null;
    if (
      document.activeElement === document.body ||
      document.activeElement === origin ||
      (library &&
        pythonScheduleDetail.current?.contains(document.activeElement))
    )
      target.focus();
  });

  useEffect(() => {
    if (
      !app ||
      !pythonScheduleOpen ||
      !pythonScheduleReadVerified ||
      !pythonSchedule ||
      pythonScheduleProgramChoice ||
      !canReadPythonPrograms
    )
      return;
    const program = pythonPrograms.find(
      (item) => item.programId === pythonSchedule.program_id,
    );
    if (!program) return;
    const key = JSON.stringify([
      pythonContextKey,
      pythonSchedule.schedule_id,
      pythonSchedule.state_token,
      program.programId,
      program.sourceToken,
    ]);
    if (pythonScheduleProgramLookup.current === key) return;
    pythonScheduleProgramLookup.current = key;
    void readPythonProgram(program);
  }, [
    pythonContextKey,
    pythonScheduleOpen,
    pythonScheduleReadVerified,
    pythonSchedule,
    pythonScheduleProgramChoice,
    pythonPrograms,
    canReadPythonPrograms,
  ]);

  useEffect(() => {
    if (pythonScheduleReadVerified || !pythonScheduleOpen) {
      pythonScheduleRefreshAttempt.current = null;
      return;
    }
    if (
      !pythonSchedule ||
      pythonScheduleView !== "definition" ||
      pythonScheduleEditorIdentity.current !== pythonScheduleFocusKey ||
      !canReadPythonSchedules ||
      pythonScheduleReadBusy ||
      scheduleChangeLocked
    )
      return;
    const key = JSON.stringify([
      pythonContextKey,
      pythonSchedule.schedule_id,
      pythonSchedule.state_token,
    ]);
    if (pythonScheduleRefreshAttempt.current === key) return;
    pythonScheduleRefreshAttempt.current = key;
    void readPythonSchedule(pythonSchedule.schedule_id, "refresh");
  }, [
    pythonContextKey,
    pythonSchedule,
    pythonScheduleOpen,
    pythonScheduleView,
    pythonScheduleFocusKey,
    pythonScheduleReadVerified,
    pythonScheduleReadBusy,
    scheduleChangeLocked,
    canReadPythonSchedules,
  ]);

  useEffect(() => {
    pythonScheduleListRequest.current?.abort();
    pythonScheduleReadRequest.current?.abort();
    setPythonScheduleListBusy(false);
    setPythonScheduleReadBusy(false);
    setPythonScheduleReadVerified(false);
    setPythonSchedules([]);
    setPythonSchedulesRead(false);
    setPythonScheduleAfter(null);
    setPythonScheduleListError("");
    if (
      app &&
      area === "rules" &&
      section === "python-schedules" &&
      canReadPythonSchedules
    )
      void readPythonSchedules(false);
    return () => {
      pythonScheduleListRequest.current?.abort();
      pythonScheduleReadRequest.current?.abort();
    };
  }, [area, section, pythonContextKey, canReadPythonSchedules]);

  useLayoutEffect(() => {
    const pending = pythonRunFocus.current;
    if (!pending) return;
    if (
      pending.context !== pythonContextKey ||
      !canReadPythonOccurrence ||
      pythonScheduleView !== "runs" ||
      section !== "python-schedules"
    ) {
      pythonRunFocus.current = null;
      return;
    }
    const target =
      pending.target === "detail"
        ? pythonRunHeading.current
        : (pythonRunLinks.current.get(pending.id) ??
          pythonRunListHeading.current);
    if (!target || target.closest("[inert], [hidden]")) return;
    pythonRunFocus.current = null;
    if (
      document.activeElement === document.body ||
      document.activeElement === pending.origin
    ) {
      target.focus({ preventScroll: true });
      target.scrollIntoView?.({ block: "nearest" });
    }
  });

  async function readPythonPrograms() {
    if (!app || !canReadPythonPrograms) return;
    const generation = ++pythonListGeneration.current;
    setPythonProgramBusy(true);
    setPythonProgramError("");
    setPythonScheduleReviewedAction(null);
    try {
      const collected = await collectPythonPrograms((arguments_) =>
        request<PythonProgramListResponse>("/api/python-program", {
          workspaceId: app.workspaceId,
          applicationId: app.applicationId,
          program: {
            languageVersion: 2,
            function: "python.program.list",
            arguments: arguments_,
          },
        }),
      );
      if (generation !== pythonListGeneration.current) return;
      setPythonPrograms(collected.rows);
      setSelectedPythonProgram(null);
      setPythonSelectedValidation(null);
    } catch (reason) {
      if (generation !== pythonListGeneration.current) return;
      setPythonProgramError(
        reason instanceof Error
          ? reason.message
          : "Unable to read Python programs",
      );
    } finally {
      if (generation === pythonListGeneration.current)
        setPythonProgramBusy(false);
    }
  }

  async function readPythonEnvironments() {
    if (!app || !canCreatePythonProgram) return;
    pythonEnvironmentRequest.current?.abort();
    const controller = new AbortController();
    pythonEnvironmentRequest.current = controller;
    const contextKey = pythonContextKey;
    const current = () =>
      !controller.signal.aborted && pythonContextKeyRef.current === contextKey;
    setPythonEnvironmentBusy(true);
    setPythonEnvironmentError("");
    setPythonEnvironments([]);
    try {
      const collected = await collectPythonEnvironments((arguments_) =>
        request<PythonEnvironmentListResponse>(
          "/api/python-environment",
          {
            workspaceId: app.workspaceId,
            applicationId: app.applicationId,
            program: {
              languageVersion: 2,
              function: "python.environment.list",
              arguments: arguments_,
            },
          },
          controller.signal,
        ),
      );
      if (!current()) return;
      const found = collected.rows;
      const active = found.filter(
        (environment) => environment.status === "Active",
      );
      setPythonEnvironments(active);
      setPythonDraftEnvironment((current) =>
        active.some(
          (environment) => pythonEnvironmentSelection(environment) === current,
        )
          ? current
          : active.length
            ? pythonEnvironmentSelection(active[0])
            : "",
      );
    } catch (reason) {
      if (!current()) return;
      setPythonDraftEnvironment("");
      setPythonEnvironmentError(
        reason instanceof Error
          ? reason.message
          : "Unable to read approved Python environments",
      );
    } finally {
      if (current()) setPythonEnvironmentBusy(false);
    }
  }

  function changePythonDraft(change: () => void, _explicitIdentity = false) {
    change();
    setPythonDraftEdited(true);
    setPythonSourceDiagnostics(null);
    setPythonProgramResult("");
  }

  function exactPythonDraft() {
    const programId = pythonDraftId.trim();
    const entryPoint = pythonDraftEntry.trim();
    const origin = pythonDraftOrigin;
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(programId))
      throw new Error(
        "Program ID must be a stable 1-200 character identifier.",
      );
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(entryPoint))
      throw new Error("Entry point must be a Python identifier.");
    if (origin && origin.programId !== programId)
      throw new Error("Reopen the saved source before editing it.");
    const environment = pythonSaveEnvironment(
      pythonDraftEnvironment,
      origin ? null : pythonEnvironments,
      origin,
    );
    if (!environment)
      throw new Error("Select an active approved Python environment.");
    const bytes = new TextEncoder().encode(pythonDraftSource).length;
    if (!bytes || bytes > 1048576 || pythonDraftSource.includes("\0"))
      throw new Error("Python source must contain 1 byte to 1 MiB of UTF-8.");
    let parameterSchema: unknown;
    try {
      parameterSchema = JSON.parse(pythonDraftParameters);
    } catch {
      throw new Error("Parameter schema must be valid JSON.");
    }
    if (
      !parameterSchema ||
      Array.isArray(parameterSchema) ||
      typeof parameterSchema !== "object"
    )
      throw new Error("Parameter schema must be a JSON object.");
    const declaredOutput =
      origin?.declaredOutput ??
      (groupDesign
        ? newDefinitionOutput("ApplicationRule", programId)
        : undefined);
    return {
      programId,
      entryPoint,
      ...environment,
      parameterSchema: parameterSchema as Record<string, unknown>,
      sourceText: pythonDraftSource,
      ...(declaredOutput ? { declaredOutput } : {}),
      ...(origin ? { expectedStateToken: origin.stateToken } : {}),
    };
  }

  function pythonDraftIsValid() {
    try {
      exactPythonDraft();
      return true;
    } catch {
      return false;
    }
  }

  async function savePythonProgram() {
    if (
      !app ||
      !catalog ||
      !canSavePythonProgram ||
      (!pythonDraftOrigin && !canCreatePythonProgram) ||
      pythonProgramBusy
    )
      return;
    let draft;
    try {
      draft = exactPythonDraft();
    } catch (reason) {
      setPythonProgramError(
        reason instanceof Error ? reason.message : "Invalid Python program",
      );
      return;
    }
    const generation = ++authoringGeneration.current;
    setPythonProgramBusy(true);
    setPythonProgramError("");
    setPythonProgramResult("");
    setPythonSourceDiagnostics(null);
    setPythonValidation(null);
    try {
      const response = await requestAdmittedEffect<{
        result: {
          status?: string;
          operationId?: string;
          stateToken?: string;
          validation?: PythonBuildStatus;
        };
      }>(
        "/api/python-program",
        pythonProgramSaveBody(
          app,
          catalog,
          draft,
          mutationKey({
            operation: "python-program-save",
            draft,
            contextKey: pythonContextKey,
          }),
        ),
      );
      if (generation !== authoringGeneration.current) return;
      setPythonProgramResult(
        pythonDraftOrigin
          ? `Saved ${pythonProgramDisplayName(pythonDraftOrigin)}.`
          : "Saved the new Python program.",
      );
      if (response.result.stateToken)
        setPythonDraftOrigin({
          programId: draft.programId,
          stateToken: response.result.stateToken,
          environmentId: draft.environmentId,
          environmentStateToken: draft.environmentStateToken,
          declaredOutput: draft.declaredOutput ?? null,
        });
      setPythonDraftEdited(false);
      if (response.result.validation?.purpose === "Validation")
        setPythonValidation({
          build: response.result.validation,
          contextKey: pythonContextKey,
        });
      else
        setPythonProgramError(
          "The saved source has no validation task. Reopen it to check validation.",
        );
      await readPythonPrograms();
      await onRefreshCatalog?.();
    } catch (reason) {
      if (generation !== authoringGeneration.current) return;
      const diagnostics =
        reason instanceof ApiError
          ? pythonDiagnostics(reason.details)
          : undefined;
      if (diagnostics)
        setPythonSourceDiagnostics({
          diagnostics,
          contextKey: pythonContextKey,
        });
      setPythonProgramError(pythonSourceSaveError(reason));
    } finally {
      if (generation === authoringGeneration.current)
        setPythonProgramBusy(false);
    }
  }

  function editCurrentPythonProgram(program: PythonProgramDetail) {
    const edit = () => {
      pythonAuthoringFocusOrigin.current = document.activeElement;
      pythonReturnFocus.current = "editor";
      setPythonDraftId(program.programId);
      setPythonDraftEntry(program.entryPoint);
      setPythonDraftEnvironment(
        JSON.stringify([program.environmentId, program.environmentStateToken]),
      );
      setPythonDraftParameters(
        JSON.stringify(program.parameterSchema, null, 2),
      );
      setPythonDraftSource(program.sourceText);
      setPythonDraftGuidance({
        contextKey: pythonContextKey,
        value: program.environmentAuthoring,
      });
      setPythonDraftOrigin({
        programId: program.programId,
        stateToken: program.stateToken,
        environmentId: program.environmentId,
        environmentStateToken: program.environmentStateToken,
        declaredOutput: program.declaredOutput,
      });
      setPythonDraftEdited(false);
      setPythonValidation(null);
      setPythonSourceDiagnostics(null);
      setPythonAuthoringOpen(true);
      setPythonProgramResult("");
    };
    if (pythonDraftEdited && onRequestTransition) onRequestTransition(edit);
    else edit();
  }

  function startNewPythonProgram() {
    const start = () => {
      pythonAuthoringFocusOrigin.current = document.activeElement;
      pythonReturnFocus.current = "editor";
      setSelectedPythonProgram(null);
      setPythonSelectedValidation(null);
      setPythonDraftOrigin(null);
      setPythonDraftGuidance(null);
      setPythonDraftId("");
      setPythonDraftEntry("build");
      setPythonDraftEnvironment("");
      setPythonDraftParameters('{"type":"object"}');
      setPythonDraftSource("");
      setPythonDraftEdited(false);
      setPythonValidation(null);
      setPythonSourceDiagnostics(null);
      setPythonProgramResult("");
      setPythonAuthoringOpen(true);
    };
    if (pythonDraftEdited && onRequestTransition) onRequestTransition(start);
    else start();
  }

  function closePythonEditor(returnToSource: boolean) {
    // The existing identity-scoped draft owner retains the edit while the user
    // inspects another source. Starting a different edit still uses its guard.
    setPythonAuthoringOpen(false);
    pythonReturnFocus.current = returnToSource ? "source" : "library";
    if (!returnToSource) {
      setSelectedPythonProgram(null);
      setPythonSelectedValidation(null);
    }
  }

  function resumePythonEditor() {
    pythonAuthoringFocusOrigin.current = document.activeElement;
    pythonReturnFocus.current = "editor";
    setSelectedPythonProgram(null);
    setPythonSelectedValidation(null);
    setPythonAuthoringOpen(true);
  }

  async function readPythonProgram(
    program: PythonProgramSummary,
    {
      currentCatalog,
      focusOrigin,
      scheduleChoice = false,
    }: {
      currentCatalog?: ApplicationCatalog;
      focusOrigin?: HTMLButtonElement;
      scheduleChoice?: boolean;
    } = {},
  ) {
    if (!app || !canReadPythonPrograms) return;
    pythonProgramDetailRequest.current?.abort();
    const controller = new AbortController();
    pythonProgramDetailRequest.current = controller;
    const requestContext = pythonContextKey;
    const isCurrent = () =>
      !controller.signal.aborted &&
      pythonContextKeyRef.current === requestContext;
    const originDocument = focusOrigin?.ownerDocument;
    const initialFocus = originDocument?.activeElement;
    setPythonProgramDetailBusy(true);
    setPythonProgramError("");
    try {
      const detail = await request<{ result: PythonProgramDetail }>(
        "/api/python-program",
        {
          workspaceId: app.workspaceId,
          applicationId: app.applicationId,
          program: {
            languageVersion: 2,
            function: "python.program.read",
            arguments: pythonProgramReadArguments(program.programId),
          },
        },
        controller.signal,
      );
      if (!isCurrent()) return;
      validatedPythonProgram(detail.result, true);
      if (
        !detail.result.defined ||
        detail.result.programId !== program.programId ||
        detail.result.sourceToken !== program.sourceToken ||
        detail.result.sourceDigest !== program.sourceDigest
      )
        throw new Error("That current program source is unavailable.");
      if (
        selectedPythonProgram?.programId !== detail.result.programId ||
        selectedPythonProgram?.sourceToken !== detail.result.sourceToken
      )
        setPythonBuildParameters("{}");
      pythonDetailFocus.current =
        section === "python"
          ? { detail: detail.result, originDocument, initialFocus }
          : null;
      setSelectedPythonProgram(detail.result);
      if (scheduleChoice)
        setPythonScheduleProgramChoice(
          JSON.stringify([detail.result.programId, detail.result.sourceToken]),
        );
      const contextKey = currentCatalog
        ? authoringContextKey(app, currentCatalog)
        : pythonContextKey;
      setPythonSelectedContextKey(contextKey);
      setPythonSelectedValidation(
        detail.result.validation?.purpose === "Validation" &&
          detail.result.validation.ownedByCaller !== false
          ? { build: detail.result.validation, contextKey }
          : null,
      );

      setPythonProgramResult("");
    } catch (reason) {
      if (!isCurrent()) return;
      setPythonProgramError(
        reason instanceof Error ? reason.message : "Unable to read program",
      );
    } finally {
      if (isCurrent()) setPythonProgramDetailBusy(false);
    }
  }

  async function changePythonActivation(action: "activate" | "deactivate") {
    const validationBuildId =
      action === "activate" ? activationArtifact?.buildId : undefined;
    if (
      !app ||
      !catalog ||
      !selectedPythonProgram ||
      pythonProgramBusy ||
      (action === "activate" && !pythonActivationReady) ||
      catalog.revisions.schemaEpoch === undefined ||
      !catalog.functions[`python.program.${action}`]
    )
      return;
    setPythonProgramBusy(true);
    setPythonProgramError("");
    setPythonProgramResult("");
    try {
      const response = await requestAdmittedEffect<{
        result?: { status?: string; operationId?: string };
      }>(
        "/api/python-program",
        pythonProgramActionBody(
          app,
          catalog,
          selectedPythonProgram,
          action,
          mutationKey({
            operation: "python-program-activation",
            programId: selectedPythonProgram.programId,
            sourceToken: selectedPythonProgram.sourceToken,
            action,
            contextKey: pythonContextKey,
            validationBuildId,
          }),
          validationBuildId,
        ),
      );
      const refreshed = await onRefreshCatalog?.();
      await readPythonPrograms();
      await readPythonProgram(selectedPythonProgram, {
        currentCatalog: refreshed,
      });
      setPythonProgramResult(
        `Program is ${response.result?.status || action}.`,
      );
    } catch (reason) {
      setPythonProgramError(
        reason instanceof Error
          ? reason.message
          : "Unable to change Python program activation",
      );
    } finally {
      setPythonProgramBusy(false);
    }
  }

  const pythonParameterSchema =
    selectedPythonProgram && pythonSelectedContextKey === pythonContextKey
      ? parameterObject(selectedPythonProgram.parameterSchema)
      : undefined;
  const pythonScheduleParameterSchema =
    !pythonSchedule ||
    (pythonSchedule.program_id === selectedPythonProgram?.programId &&
      pythonSchedule.program_source_token ===
        selectedPythonProgram?.sourceToken) ||
    (selectedPythonProgram &&
      pythonScheduleProgramChoice ===
        JSON.stringify([
          selectedPythonProgram.programId,
          selectedPythonProgram.sourceToken,
        ]))
      ? pythonParameterSchema
      : undefined;

  function exactActiveBuildDelegation() {
    const stateToken = pythonDelegationStateToken;
    if (
      !pythonDelegation ||
      pythonDelegation.delegation_id !== pythonDelegationId.trim() ||
      pythonDelegation.status !== "Active" ||
      pythonDelegation.state_token !== stateToken ||
      !pythonDelegation.operation_scope.includes("python.program.build") ||
      Date.parse(pythonDelegation.valid_from) > Date.now() ||
      Date.parse(pythonDelegation.valid_until) <= Date.now()
    )
      throw new Error("Read the current active build authority.");
    return stateToken;
  }

  function openExecutionDelegation(
    delegation: ExecutionDelegation,
    verified: boolean,
  ) {
    setPythonDelegation(delegation);
    setPythonDelegationReadVerified(verified);
    setPythonDelegationId(delegation.delegation_id);
    setPythonDelegationStateToken(verified ? delegation.state_token : "");
    setPythonDelegationSubject(delegation.subject_id);
    setPythonDelegationValidFrom(utcDateTimeInput(delegation.valid_from));
    setPythonDelegationValidUntil(utcDateTimeInput(delegation.valid_until));
    setPythonDelegationBuild(
      delegation.operation_scope.includes("python.program.build"),
    );
    setPythonDelegationRun(
      delegation.operation_scope.includes("python.program.run"),
    );

    setPythonScheduleReviewedAction(null);
  }

  async function readExecutionDelegations(next: boolean) {
    if (!app) return;
    if (next && !executionDelegationAfter) return;
    authorityListRequest.current?.abort();
    const controller = new AbortController();
    authorityListRequest.current = controller;
    const generation = ++executionDelegationListGeneration.current;
    const contextKey = pythonContextKey;
    setAuthorityListBusy(true);
    setAuthorityListError("");
    try {
      const response = await request<{
        result: {
          delegations: ExecutionDelegation[];
          nextAfterDelegationId: string | null;
        };
      }>(
        "/api/execution-delegation",
        executionDelegationListBody(
          app,
          next ? executionDelegationAfter : null,
        ),
        controller.signal,
      );
      if (
        controller.signal.aborted ||
        generation !== executionDelegationListGeneration.current ||
        contextKey !== pythonContextKeyRef.current
      )
        return;
      setAuthorityListRead(true);
      setExecutionDelegations((current) =>
        next
          ? [...current, ...response.result.delegations]
          : response.result.delegations,
      );
      setExecutionDelegationAfter(response.result.nextAfterDelegationId);
    } catch (reason) {
      if (
        !controller.signal.aborted &&
        generation === executionDelegationListGeneration.current &&
        contextKey === pythonContextKeyRef.current
      )
        setAuthorityListError(
          reason instanceof Error
            ? reason.message
            : "Unable to read authorities",
        );
    } finally {
      if (
        !controller.signal.aborted &&
        generation === executionDelegationListGeneration.current &&
        contextKey === pythonContextKeyRef.current
      )
        setAuthorityListBusy(false);
    }
  }

  function transitionAuthority(action: () => void) {
    if (authorityEditorLocked || authorityReadBusy) return;
    if (pythonDelegationDirty && onRequestTransition)
      onRequestTransition(action);
    else action();
  }

  function createExecutionAuthority() {
    transitionAuthority(() => {
      setPythonDelegation(null);
      setPythonDelegationReadVerified(false);
      setPythonDelegationId("");
      setPythonDelegationStateToken("");
      setPythonDelegationSubject("");
      setPythonDelegationValidFrom("");
      setPythonDelegationValidUntil("");
      setPythonDelegationBuild(true);
      setPythonDelegationRun(true);

      setPythonDelegationResult("");
      setPythonProgramError("");
      authorityFocus.current = "detail";
      setAuthorityView("create");
    });
  }

  function changeExecutionDelegationDraft(change: () => void) {
    change();

    setPythonDelegationResult("");
  }

  function executionSubject(subjectId: string) {
    return executionSubjects.find(
      (subject) => subject.selectionKey === subjectId,
    );
  }

  function executionSubjectLabel(subjectId: string) {
    const subject = executionSubject(subjectId);
    if (subject) return `${subject.displayName} (${subject.username})`;
    return executionDirectoryPending
      ? "Loading directory identity…"
      : "Directory identity unavailable";
  }

  function executionScopeLabel(operationScope: string[]) {
    if (!operationScope.length) return "No permitted functions";
    return operationScope
      .map((operation) =>
        operation === "python.program.build"
          ? "Build sealed plans"
          : operation === "python.program.run"
            ? "Run sealed plans"
            : operation === "application.rule.run"
              ? "Run calculation rules"
              : operation,
      )
      .join(", ");
  }

  function exactExecutionDelegationDraft() {
    const replacing = authorityView === "replace";
    const original = replacing ? pythonDelegation : null;
    const delegationId = pythonDelegationId.trim();
    const issuer = executionDirectoryIssuer.trim();
    const subjectId = pythonDelegationSubject.trim();
    if (
      replacing &&
      (!original ||
        !pythonDelegationReadVerified ||
        original.state_token !== pythonDelegationStateToken ||
        original.delegation_id !== delegationId ||
        original.issuer !== issuer)
    )
      throw new Error("Read the current authority before replacing it.");
    const validFrom = utcDateTimeValue(
      pythonDelegationValidFrom,
      original?.valid_from,
    );
    const validUntil = utcDateTimeValue(
      pythonDelegationValidUntil,
      original?.valid_until,
    );
    const operationScope = [
      ...(pythonDelegationBuild ? ["python.program.build"] : []),
      ...(pythonDelegationRun ? ["python.program.run"] : []),
      ...(original?.operation_scope.filter(
        (operation) =>
          !["python.program.build", "python.program.run"].includes(operation),
      ) || []),
    ];
    if (!/^[A-Za-z0-9._-]{1,200}$/.test(delegationId))
      throw new Error(
        "Authority code must use 1-200 letters, numbers, dots, underscores or hyphens.",
      );
    if (
      !issuer ||
      issuer.length > 300 ||
      !subjectId ||
      subjectId.length > 300 ||
      !executionSubject(subjectId)
    )
      throw new Error("Choose a current authorized user from the directory.");
    if (!operationScope.length)
      throw new Error("Select at least one permitted function.");
    if (Date.parse(validUntil) <= Date.parse(validFrom))
      throw new Error("Enter an increasing valid UTC time window.");
    return {
      delegationId,
      ...(original ? { expectedStateToken: original.state_token } : {}),
      issuer,
      subjectId,
      operationScope,
      validFrom,
      validUntil,
      scheduleId: original?.schedule_id ?? null,
    };
  }

  function executionDelegationDraftValid() {
    try {
      if (!["create", "replace"].includes(authorityView)) return false;
      exactExecutionDelegationDraft();
      return true;
    } catch {
      return false;
    }
  }

  async function readPythonDelegation(
    authorityName = pythonDelegationId.trim(),
    scheduleChoice = false,
  ) {
    if (!app || !authorityName) return;
    authorityReadRequest.current?.abort();
    const controller = new AbortController();
    authorityReadRequest.current = controller;
    const generation = ++executionDelegationReadGeneration.current;
    const contextKey = pythonContextKey;
    setAuthorityReadBusy(true);
    setPythonProgramError("");
    setPythonDelegationStateToken("");
    setPythonDelegationReadVerified(false);

    setPythonScheduleReviewedAction(null);
    try {
      const response = await request<{
        result: { defined: boolean; delegation: ExecutionDelegation };
      }>(
        "/api/execution-delegation",
        executionDelegationReadBody(app, authorityName),
        controller.signal,
      );
      if (
        controller.signal.aborted ||
        generation !== executionDelegationReadGeneration.current ||
        contextKey !== pythonContextKeyRef.current
      )
        return;
      if (!response.result.defined)
        throw new Error("That execution authority is unavailable.");
      if (response.result.delegation?.delegation_id !== authorityName)
        throw new Error("That exact execution authority is unavailable.");
      openExecutionDelegation(response.result.delegation, true);
      if (section === "authorities") {
        authorityFocus.current = "detail";
        setAuthorityView("inspect");
      }
      if (scheduleChoice)
        setPythonScheduleAuthorityChoice(
          JSON.stringify([
            response.result.delegation.delegation_id,
            response.result.delegation.state_token,
          ]),
        );
    } catch (reason) {
      if (
        !controller.signal.aborted &&
        generation === executionDelegationReadGeneration.current &&
        contextKey === pythonContextKeyRef.current
      )
        setPythonProgramError(
          reason instanceof Error ? reason.message : "Unable to read authority",
        );
    } finally {
      if (
        !controller.signal.aborted &&
        generation === executionDelegationReadGeneration.current &&
        contextKey === pythonContextKeyRef.current
      )
        setAuthorityReadBusy(false);
    }
  }

  const filteredExecutionDelegations = executionDelegations.filter(
    (delegation) =>
      `${delegation.delegation_id} ${delegation.status} ${executionSubjectLabel(delegation.subject_id)} ${executionScopeLabel(delegation.operation_scope)}`
        .toLocaleLowerCase()
        .includes(authorityQuery.trim().toLocaleLowerCase()),
  );

  const currentExecutionDelegations = executionDelegations.filter(
    (delegation) =>
      delegation.status === "Active" &&
      Date.parse(delegation.valid_from) <= Date.now() &&
      Date.parse(delegation.valid_until) > Date.now(),
  );
  const buildExecutionDelegations = currentExecutionDelegations.filter(
    (delegation) => delegation.operation_scope.includes("python.program.build"),
  );
  const scheduleExecutionDelegations = buildExecutionDelegations.filter(
    (delegation) => delegation.operation_scope.includes("python.program.run"),
  );

  const directExecutionAuthority = (delegation: ExecutionDelegation) =>
    delegation.schedule_id === null &&
    Boolean(
      catalog?.applicationAccess.issuer && catalog.applicationAccess.subjectId,
    ) &&
    delegation.issuer === catalog?.applicationAccess.issuer &&
    delegation.subject_id === catalog?.applicationAccess.subjectId;
  const programExecutionDelegations = scheduleExecutionDelegations.filter(
    directExecutionAuthority,
  );

  function chooseExecutionDelegation(
    authorityName: string,
    scheduleChoice = false,
  ) {
    executionDelegationReadGeneration.current += 1;
    authorityReadRequest.current?.abort();
    setAuthorityReadBusy(false);
    setPythonDelegationStateToken("");
    setPythonDelegationId(authorityName);
    setPythonDelegation(null);
    setPythonDelegationReadVerified(false);
    setPythonScheduleReviewedAction(null);
    if (authorityName) void readPythonDelegation(authorityName, scheduleChoice);
  }

  async function mutateExecutionDelegation(action: "create" | "revoke") {
    if (
      !app ||
      !catalog ||
      catalog.revisions.schemaEpoch === undefined ||
      authorityEditorLocked
    )
      return;
    let draft;
    try {
      if (action === "create") {
        if (!executionDelegationDraftValid()) return;
        draft = exactExecutionDelegationDraft();
      } else {
        if (
          !pythonDelegationReadVerified ||
          pythonDelegation?.status !== "Active" ||
          pythonDelegation.delegation_id !== pythonDelegationId.trim() ||
          pythonDelegation.state_token !== pythonDelegationStateToken
        )
          return;
        draft = {
          delegationId: pythonDelegation.delegation_id,
          expectedStateToken: pythonDelegation.state_token,
        };
      }
    } catch (reason) {
      setPythonProgramError(
        reason instanceof Error
          ? reason.message
          : "Invalid execution authority",
      );
      return;
    }
    const consequence =
      action === "revoke"
        ? `Revoke ${draft.delegationId} for future execution?`
        : authorityView === "replace"
          ? `Replace ${draft.delegationId} with these permissions and validity dates? The replacement will be active.`
          : `Create ${draft.delegationId} with these permissions and validity dates?`;
    if (!window.confirm(consequence)) return;
    setPythonProgramError("");
    setPythonDelegationResult("");

    await authorityChange.submit(
      executionDelegationMutationBody(
        app,
        catalog,
        action,
        draft,
        mutationKey({
          operation: "execution-delegation",
          action,
          draft,
          revisions: catalog.revisions,
        }),
      ),
      draft.delegationId,
      action,
    );
  }

  function invalidatePythonScheduleDraft(
    change: () => void,
    identityChanged = false,
  ) {
    pythonScheduleDraftGeneration.current += 1;
    change();
    if (identityChanged) setPythonScheduleReadVerified(false);
    setPythonScheduleReviewedAction(null);
    setPythonScheduleResult("");
  }

  function openPythonSchedule(
    schedule: PythonSchedule,
    verified: boolean,
    preserveView = false,
  ) {
    pythonScheduleDraftGeneration.current += 1;
    pythonScheduleEditorIdentity.current = pythonScheduleFocusKey;
    setPythonScheduleReadProblem(null);
    setPythonScheduleOpen(true);
    if (!preserveView) setPythonScheduleView("definition");
    setPythonScheduleProgramChoice("");
    setPythonScheduleAuthorityChoice("");
    pythonScheduleProgramLookup.current = "";
    setSelectedPythonProgram(null);
    setPythonSchedule(schedule);
    setPythonScheduleReadVerified(verified);
    setPythonScheduleId(schedule.schedule_id);
    setPythonScheduleInterval(String(schedule.interval_seconds));
    setPythonScheduleFirstDue(utcDateTimeInput(schedule.first_due_at));
    setPythonScheduleCatchUp(schedule.catch_up_policy);
    setPythonScheduleMaxCatchUp(String(schedule.max_catch_up));
    setPythonScheduleParameters(
      JSON.stringify(schedule.parameter_values || {}, null, 2),
    );
    setPythonScheduleReviewedAction(null);
    setPythonDelegationId(schedule.delegation_id);
    setPythonDelegationStateToken(schedule.delegation_state_token);
    if (catalog?.functions["execution.delegation.read"])
      void readPythonDelegation(schedule.delegation_id);
  }

  function transitionPythonSchedule(action: () => void) {
    if (scheduleChangeLocked) return;
    if (pythonScheduleDirty && onRequestTransition) onRequestTransition(action);
    else action();
  }
  function createPythonSchedule() {
    transitionPythonSchedule(() => {
      pythonScheduleDraftGeneration.current += 1;
      pythonScheduleEditorIdentity.current = pythonScheduleFocusKey;
      pythonScheduleReadRequest.current?.abort();
      setPythonScheduleReadBusy(false);
      setPythonScheduleReadProblem(null);
      pythonScheduleFocus.current = {
        target: "detail",
        identity: pythonScheduleFocusKey,
      };
      setPythonSchedule(null);
      setPythonScheduleReadVerified(false);
      setPythonScheduleId("");
      setPythonScheduleInterval("3600");
      setPythonScheduleFirstDue("");
      setPythonScheduleCatchUp("latest");
      setPythonScheduleMaxCatchUp("1");
      setPythonScheduleParameters("{}");
      setPythonScheduleReviewedAction(null);
      setPythonScheduleProgramChoice("");
      setPythonScheduleAuthorityChoice("");
      setSelectedPythonProgram(null);
      setPythonDelegation(null);
      setPythonDelegationId("");
      setPythonDelegationStateToken("");
      setPythonDelegationSubject("");
      setPythonDelegationValidFrom("");
      setPythonDelegationValidUntil("");
      setPythonDelegationBuild(true);
      setPythonDelegationRun(true);
      setPythonDelegationReadVerified(false);
      setPythonScheduleOpen(true);
      setPythonScheduleView("definition");
    });
  }

  async function readPythonSchedules(next: boolean) {
    if (!app || !canReadPythonSchedules || (next && !pythonScheduleAfter))
      return;
    pythonScheduleListRequest.current?.abort();
    const controller = new AbortController();
    pythonScheduleListRequest.current = controller;
    const contextKey = pythonContextKey;
    const current = () =>
      !controller.signal.aborted && pythonContextKeyRef.current === contextKey;
    setPythonScheduleListBusy(true);
    setPythonScheduleListError("");
    try {
      const response = await request<{
        result: {
          schedules: PythonSchedule[];
          nextAfterScheduleId: string | null;
        };
      }>(
        "/api/python-schedule",
        pythonScheduleListBody(app, next ? pythonScheduleAfter : null),
        controller.signal,
      );
      if (!current()) return;
      if (!Array.isArray(response.result.schedules))
        throw new Error("The schedule list is unavailable.");
      setPythonSchedules((current) =>
        next
          ? [...current, ...response.result.schedules]
          : response.result.schedules,
      );
      setPythonSchedulesRead(true);
      setPythonScheduleAfter(response.result.nextAfterScheduleId);
    } catch (reason) {
      if (!current()) return;
      setPythonScheduleListError(
        reason instanceof Error ? reason.message : "Unable to read schedules",
      );
    } finally {
      if (current()) setPythonScheduleListBusy(false);
    }
  }

  async function readPythonSchedule(
    requestedId = pythonScheduleId.trim(),
    purpose: "open" | "refresh" = "open",
  ) {
    if (!app || !canReadPythonSchedules || !requestedId || scheduleChangeLocked)
      return;
    pythonScheduleReadRequest.current?.abort();
    const controller = new AbortController();
    pythonScheduleReadRequest.current = controller;
    const contextKey = pythonContextKey;
    const scheduleId = requestedId;
    const baselineToken = pythonSchedule?.state_token;
    const generation = pythonScheduleDraftGeneration.current;
    const dirty = pythonScheduleDirty;
    pythonScheduleRefreshAttempt.current = JSON.stringify([
      contextKey,
      scheduleId,
      baselineToken,
    ]);
    const current = () =>
      !controller.signal.aborted && pythonContextKeyRef.current === contextKey;
    setPythonScheduleReadBusy(true);
    if (purpose === "open") setPythonProgramError("");
    setPythonScheduleReadProblem(null);
    setPythonScheduleReadVerified(false);
    try {
      const response = await request<{
        result: { defined: boolean; schedule: PythonSchedule };
      }>(
        "/api/python-schedule",
        pythonScheduleReadBody(app, scheduleId),
        controller.signal,
      );
      if (!current()) return;
      if (
        !response.result.defined ||
        response.result.schedule?.schedule_id !== scheduleId ||
        !/^[0-9a-f]{64}$/.test(response.result.schedule.state_token)
      )
        throw new Error("That Python schedule is unavailable.");
      const saved = response.result.schedule;
      if (purpose === "refresh") {
        const editor = pythonScheduleEditor.current;
        if (!editor.open || editor.id !== scheduleId) return;
        if (saved.state_token === baselineToken) {
          // Revalidate the saved baseline without replacing in-progress edits.
          setPythonSchedule(saved);
          setPythonScheduleReadVerified(true);
          if (!editor.authorityVerified && editor.authorityId)
            void readPythonDelegation(editor.authorityId);
        } else if (
          dirty ||
          editor.dirty ||
          generation !== pythonScheduleDraftGeneration.current
        ) {
          setPythonScheduleReadProblem({
            kind: "changed",
            message:
              "The saved schedule changed. Your edits are kept. Reload the saved schedule to review its current version.",
          });
        } else {
          openPythonSchedule(saved, true, true);
        }
      } else if (generation === pythonScheduleDraftGeneration.current) {
        pythonScheduleFocus.current = {
          target: "detail",
          identity: pythonScheduleFocusKey,
        };
        openPythonSchedule(saved, true);
      } else {
        setPythonScheduleReadProblem({
          kind: "error",
          message:
            "Your new edits were kept. Retry the read when you are ready to reload the saved schedule.",
        });
      }
    } catch (reason) {
      if (!current()) return;
      const message =
        reason instanceof Error ? reason.message : "Unable to read schedule";
      setPythonScheduleReadProblem({ kind: "error", message });
      if (purpose === "open" && !pythonScheduleEditor.current.open)
        setPythonProgramError(message);
    } finally {
      if (current()) setPythonScheduleReadBusy(false);
    }
  }

  function exactPythonScheduleDraft() {
    const scheduleId = pythonScheduleId.trim();
    const intervalSeconds = Number(pythonScheduleInterval);
    const maxCatchUp = Number(pythonScheduleMaxCatchUp);
    const firstDueAt = utcDateTimeValue(
      pythonScheduleFirstDue,
      pythonSchedule?.first_due_at,
    );
    const firstDue = Date.parse(firstDueAt);
    const inputError = parameterInputError(
      pythonScheduleParameters,
      pythonScheduleParameterSchema,
    );
    if (inputError) throw new Error(inputError);
    let parameters: unknown;
    try {
      parameters = JSON.parse(pythonScheduleParameters);
    } catch {
      throw new Error("Schedule parameters must be valid JSON.");
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(scheduleId))
      throw new Error(
        "Schedule code must use 1-200 letters, numbers, dots, colons, underscores or hyphens.",
      );
    if (
      !Number.isInteger(intervalSeconds) ||
      intervalSeconds < 60 ||
      intervalSeconds > 2678400
    )
      throw new Error("Interval must be between 60 and 2,678,400 seconds.");
    if (!Number.isInteger(maxCatchUp) || maxCatchUp < 1 || maxCatchUp > 36)
      throw new Error("Maximum catch-up must be between 1 and 36.");
    if (!Number.isFinite(firstDue))
      throw new Error("Enter the first due time.");
    if (
      !parameters ||
      Array.isArray(parameters) ||
      typeof parameters !== "object"
    )
      throw new Error("Schedule parameters must be a JSON object.");
    if (!selectedPythonProgram || selectedPythonProgram.status !== "Active")
      throw new Error("Open the active current program first.");
    if (
      pythonSchedule &&
      (selectedPythonProgram.programId !== pythonSchedule.program_id ||
        selectedPythonProgram.sourceToken !==
          pythonSchedule.program_source_token) &&
      pythonScheduleProgramChoice !==
        JSON.stringify([
          selectedPythonProgram.programId,
          selectedPythonProgram.sourceToken,
        ])
    )
      throw new Error(
        "The program version changed. Choose the current program version before saving.",
      );
    const delegationStateToken = exactActiveBuildDelegation();
    if (
      pythonSchedule &&
      (pythonDelegationId !== pythonSchedule.delegation_id ||
        delegationStateToken !== pythonSchedule.delegation_state_token) &&
      pythonScheduleAuthorityChoice !==
        JSON.stringify([pythonDelegationId, delegationStateToken])
    )
      throw new Error(
        "The authority version changed. Choose the current authority before saving.",
      );
    if (!pythonDelegation?.operation_scope.includes("python.program.run"))
      throw new Error("The exact authority must permit build and run.");
    return {
      scheduleId,
      expectedStateToken:
        pythonScheduleReadVerified && pythonSchedule
          ? pythonSchedule.state_token
          : undefined,
      programId: selectedPythonProgram.programId,
      programSourceToken: selectedPythonProgram.sourceToken,
      parameters: parameters as Record<string, unknown>,
      intervalSeconds,
      firstDueAt,
      catchUpPolicy: pythonScheduleCatchUp,
      maxCatchUp,
      delegationId: pythonDelegationId.trim(),
      delegationStateToken,
    };
  }

  function pythonScheduleActionAllowed(
    action: "save" | "activate" | "deactivate" | "run",
  ) {
    if (scheduleChangeLocked || pythonScheduleReadBusy) return false;
    if (action === "save") {
      try {
        exactPythonScheduleDraft();
        return (
          (pythonScheduleReadVerified || !pythonSchedule) &&
          Boolean(catalog?.functions["python.schedule.save"])
        );
      } catch {
        return false;
      }
    }
    if (!pythonScheduleReadVerified || !pythonSchedule) return false;
    const exact =
      pythonSchedule.schedule_id === pythonScheduleId.trim() &&
      /^[0-9a-f]{64}$/.test(pythonSchedule.state_token);
    if (!exact) return false;
    if (action === "activate")
      return (
        pythonSchedule.status !== "Active" &&
        Boolean(catalog?.functions["python.schedule.activate"])
      );
    if (action === "deactivate")
      return (
        pythonSchedule.status === "Active" &&
        Boolean(catalog?.functions["python.schedule.deactivate"])
      );
    return (
      pythonSchedule.status === "Active" &&
      Boolean(catalog?.functions["python.schedule.run"])
    );
  }

  async function mutatePythonSchedule(
    action: "save" | "activate" | "deactivate" | "run",
  ) {
    if (
      !app ||
      !catalog ||
      !pythonScheduleActionAllowed(action) ||
      (pythonScheduleReviewedAction !== action &&
        (action !== "save" || pythonSchedule?.status === "Active"))
    )
      return;
    let draft;
    try {
      draft =
        action === "save"
          ? exactPythonScheduleDraft()
          : {
              scheduleId: pythonScheduleId.trim(),
              expectedStateToken: pythonSchedule?.state_token,
            };
    } catch (reason) {
      setPythonProgramError(
        reason instanceof Error ? reason.message : "Invalid Python schedule",
      );
      return;
    }
    setPythonProgramError("");
    setPythonScheduleResult("");
    setPythonScheduleReviewedAction(null);
    await scheduleChange.submit(
      pythonScheduleMutationBody(
        app,
        catalog,
        action,
        draft,
        `python-schedule-${crypto.randomUUID()}`,
      ),
      { action, scheduleId: draft.scheduleId },
    );
  }

  function choosePythonOccurrence(occurrenceId: string, fromHistory = false) {
    if (fromHistory) setPythonScheduleResult("");
    pythonRunFocus.current = {
      context: pythonContextKey,
      id: occurrenceId,
      target: "detail",
      origin: document.activeElement,
    };
    setPythonOccurrenceSelection(occurrenceId ? { id: occurrenceId } : null);
  }

  function pythonOccurrenceStatusLabel(status: string) {
    return status
      .split("_")
      .map((part) => part[0]?.toUpperCase() + part.slice(1))
      .join(" ");
  }

  async function cancelPythonOccurrence() {
    if (
      !app ||
      scheduleChangeLocked ||
      !cancellablePythonOccurrence ||
      !catalog?.functions["python.schedule.occurrence.cancel"]
    )
      return;
    if (!window.confirm("Request cancellation of this schedule run?")) return;
    setPythonProgramError("");
    setPythonScheduleResult("");

    const occurrenceId = cancellablePythonOccurrence.occurrence_id;
    await scheduleChange.submit(
      {
        ...pythonOccurrenceBody(app, "cancel", occurrenceId),
        confirmed: true,
        idempotencyKey: `python-occurrence-cancel-${crypto.randomUUID()}`,
      },
      {
        action: "cancel",
        occurrenceId,
        scheduleId: cancellablePythonOccurrence.schedule_id,
        dueAt: cancellablePythonOccurrence.due_at,
      },
    );
  }

  const pythonRunDetails =
    canReadPythonOccurrence && pythonOccurrenceSelection ? (
      <section
        className="program-run-details"
        id="program-run-details"
        aria-labelledby="program-run-details-heading"
      >
        <div className="section-heading-row">
          <h4
            id="program-run-details-heading"
            ref={pythonRunHeading}
            tabIndex={-1}
          >
            Run details
          </h4>
          <button
            type="button"
            onClick={() => {
              pythonRunFocus.current = {
                context: pythonContextKey,
                id: pythonOccurrenceId,
                target: "row",
                origin: document.activeElement,
              };
              setPythonOccurrenceSelection(null);
            }}
          >
            Close run details
          </button>
        </div>
        {canReadPythonOccurrence &&
          pythonOccurrenceSelection &&
          !currentPythonOccurrenceRead && (
            <p role="status">Checking the current schedule run…</p>
          )}
        {currentPythonOccurrenceRead?.error && (
          <div className="reviewed-inline-actions">
            <p role="alert">{currentPythonOccurrenceRead.error}</p>
            <button
              type="button"
              onClick={() => choosePythonOccurrence(pythonOccurrenceId)}
            >
              Read schedule run again
            </button>
          </div>
        )}
        {pythonOccurrence && (
          <div className="execution-status-card">
            <strong role="status" aria-atomic="true">
              Run {pythonOccurrenceStatusLabel(pythonOccurrence.status)}
            </strong>
            <span>Schedule {pythonOccurrence.schedule_id}</span>
            {pythonOccurrence.due_at && (
              <span>
                Due {new Date(pythonOccurrence.due_at).toLocaleString()}
              </span>
            )}
          </div>
        )}
        {pythonOccurrence?.error_code && (
          <ScheduleRunFailure code={pythonOccurrence.error_code} />
        )}
        {pythonOccurrence && app && catalog && (
          <PythonExecutionInspection
            key={JSON.stringify([pythonContextKey, pythonOccurrenceSelection])}
            scope={app}
            catalog={catalog}
            buildId={pythonOccurrence.build_id}
            workflowId={pythonOccurrence.workflow_id}
            active={pythonScheduleView === "runs"}
          />
        )}
        {cancellablePythonOccurrence && (
          <div className="reviewed-inline-actions">
            <button
              disabled={
                pythonProgramBusy ||
                scheduleChangeLocked ||
                !catalog?.functions["python.schedule.occurrence.cancel"]
              }
              onClick={() => void cancelPythonOccurrence()}
            >
              Cancel occurrence
            </button>
          </div>
        )}
      </section>
    ) : null;

  const operationHref = (taskId?: string) =>
    `#/monitor/${index}?${new URLSearchParams({ ...(app ? { workspace: app.workspaceId, application: app.applicationId } : {}), ...(taskId ? { task: taskId } : {}) })}`;
  const dataActivity = useMemo(
    () =>
      tasks
        .map((task) => ({
          task,
          journey: matchingJourney(task, definition.journeys),
        }))
        .filter((item): item is { task: TaskSummary; journey: Journey } =>
          Boolean(item.journey),
        )
        .slice(0, 6),
    [tasks, definition.journeys],
  );
  const availableSections = (
    area === "rules" &&
    catalog &&
    (catalog.applicationAccess.authorizationModel === "group_assignments" ||
      catalog.applicationAccess.role === "Reader")
      ? ruleSectionsFor(catalog.functions)
      : workspaceSections[area]
  )
    .filter((item) => !unavailableSecuritySection(item.id))
    .filter(
      (item) =>
        area !== "data" ||
        (["detail", "activity"].includes(section)
          ? item.id === section || item.id === "reference"
          : !["detail", "activity"].includes(item.id)),
    );
  const contentSections = availableSections.filter(
    (item) => item.id !== "reference",
  );
  const useWorkspaceHeading = Boolean(
    (contextHeading ||
      (area === "data" && section === "detail") ||
      (area === "rules" &&
        ([
          "rules",
          "python",
          "authorities",
          "python-schedules",
          "reference",
        ].includes(section) ||
          (section === "schedules" &&
            Boolean(catalog?.functions["schedule.read"])) ||
          (section === "calculations" &&
            Boolean(catalog?.functions["calculated.member.read"]))))) &&
      catalog &&
      !unavailableSecuritySection(section),
  );
  const headingActions = (
    <WorkspaceGuidance
      key={JSON.stringify([
        app?.workspaceId,
        app?.applicationId,
        catalog?.applicationAccess.issuer,
        catalog?.applicationAccess.subjectId,
        area,
        section,
      ])}
      description={workspace.description || definition.description}
      referenceCurrent={section === "reference"}
      onReference={
        availableSections.some((item) => item.id === "reference")
          ? () => onNavigateSection("reference")
          : undefined
      }
    />
  );
  const workspaceNavigation =
    area === "rules"
      ? [
          { label: "Logic", ids: ["rules", "calculations", "python"] },
          {
            label: "Automation",
            ids: ["schedules", "python-schedules", "authorities"],
          },
        ].map((group) => {
          const items = group.ids.flatMap((id) =>
            contentSections.filter((item) => item.id === id),
          );
          return items.length ? (
            <div
              className="calculation-nav-group"
              role="group"
              aria-label={group.label}
              key={group.label}
            >
              <span>{group.label}</span>
              {items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-current={section === item.id ? "page" : undefined}
                  onClick={() => onNavigateSection(item.id)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          ) : null;
        })
      : contentSections.map((item) => (
          <button
            key={item.id}
            type="button"
            aria-current={section === item.id ? "page" : undefined}
            onClick={() => onNavigateSection(item.id)}
          >
            {item.label}
          </button>
        ));
  const WorkspaceHeading = useWorkspaceHeading ? "h1" : "h2";
  const pythonAuthoringEditor = section === "python" &&
    canSavePythonProgram &&
    (canCreatePythonProgram || pythonDraftOrigin) && (
      <article
        ref={pythonAuthoringRef}
        className="program-inspector python-authoring"
        aria-label={
          pythonDraftOrigin ? "Edit saved Python source" : "New Python program"
        }
        tabIndex={-1}
      >
        <div className="section-heading-row">
          <div>
            {selectedPythonProgram ? (
              <h3>Edit source</h3>
            ) : (
              <WorkspaceHeading>
                {pythonDraftOrigin
                  ? `Edit ${pythonProgramDisplayName(pythonDraftOrigin)}`
                  : "New Python program"}
              </WorkspaceHeading>
            )}
            <p>Save and validate this source before activation.</p>
            {groupDesign && !pythonDraftOrigin && (
              <p>Return an ApplicationRule with the rule key entered below.</p>
            )}
            {pythonDraftOrigin && (
              <details className="workspace-help">
                <summary>What happens when I save?</summary>
                <p>
                  Saving changed source makes its owner Inactive and retires the
                  previous compiled definition. Validate the saved source before
                  activating it.
                </p>
              </details>
            )}
          </div>
          <button
            disabled={pythonProgramBusy}
            onClick={() => closePythonEditor(Boolean(selectedPythonProgram))}
          >
            {selectedPythonProgram ? "Back to saved source" : "All programs"}
          </button>
          {pythonDraftOrigin && canCreatePythonProgram && (
            <button
              disabled={pythonProgramBusy}
              onClick={startNewPythonProgram}
            >
              Create a program
            </button>
          )}
          {!selectedPythonProgram && useWorkspaceHeading && headingActions}
          {!pythonDraftOrigin && (
            <button
              disabled={pythonProgramBusy || pythonEnvironmentBusy}
              onClick={() => void readPythonEnvironments()}
            >
              {pythonEnvironmentBusy
                ? "Loading environments…"
                : pythonEnvironmentError
                  ? "Retry environments"
                  : "Refresh environments"}
            </button>
          )}
        </div>
        {!pythonDraftOrigin && pythonEnvironmentError && (
          <p role="alert">{pythonEnvironmentError}</p>
        )}
        <fieldset
          disabled={pythonProgramBusy}
          className="python-authoring-form"
        >
          {pythonDraftOrigin && (
            <p>Python environment: {pythonDraftOrigin.environmentId}</p>
          )}
          {!pythonDraftOrigin && (
            <>
              <div className="python-authoring-fields">
                <label>
                  Rule key
                  <input
                    aria-label="Python rule key"
                    value={pythonDraftId}
                    onChange={(event) =>
                      changePythonDraft(
                        () => setPythonDraftId(event.target.value),
                        true,
                      )
                    }
                    placeholder="cube-calculation"
                  />
                </label>
                <label>
                  Entry point
                  <input
                    aria-label="Python program entry point"
                    value={pythonDraftEntry}
                    onChange={(event) =>
                      changePythonDraft(() =>
                        setPythonDraftEntry(event.target.value),
                      )
                    }
                  />
                </label>
                <label>
                  Python environment
                  <select
                    aria-label="Python program environment"
                    value={pythonDraftEnvironment}
                    onChange={(event) =>
                      changePythonDraft(() =>
                        setPythonDraftEnvironment(event.target.value),
                      )
                    }
                    disabled={!pythonEnvironments.length}
                  >
                    {!pythonEnvironments.length && (
                      <option value="">
                        {pythonEnvironmentBusy
                          ? "Loading environments…"
                          : pythonEnvironmentError
                            ? "Unable to load environments"
                            : "No active environments"}
                      </option>
                    )}
                    {pythonEnvironments.map((environment) => (
                      <option
                        key={`${environment.environment_id}:${environment.state_token}`}
                        value={pythonEnvironmentSelection(environment)}
                      >
                        {environment.environment_id}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {app && catalog && (
                <PythonEnvironmentSetup
                  app={app}
                  catalog={catalog}
                  needed={
                    !pythonEnvironmentBusy &&
                    !pythonEnvironmentError &&
                    !pythonEnvironments.length
                  }
                  onSelected={async (binding) => {
                    pythonAuthoringRef.current?.focus();
                    changePythonDraft(() =>
                      setPythonDraftEnvironment(
                        pythonEnvironmentSelection(binding),
                      ),
                    );
                    const context = pythonContextKeyRef.current;
                    await readPythonEnvironments();
                    if (context !== pythonContextKeyRef.current) return;
                    try {
                      await onRefreshCatalog?.();
                    } catch {
                      if (context === pythonContextKeyRef.current)
                        setPythonEnvironmentError(
                          "Environment configured. Current application details could not be refreshed; your draft is preserved.",
                        );
                    }
                  }}
                />
              )}
              <label>
                Input definition
                <textarea
                  aria-label="Python input definition"
                  rows={5}
                  value={pythonDraftParameters}
                  onChange={(event) =>
                    changePythonDraft(() =>
                      setPythonDraftParameters(event.target.value),
                    )
                  }
                />
              </label>
            </>
          )}
          <label>
            Python source
            <PythonRuleEditor
              ariaLabel="Python program source"
              value={pythonDraftSource}
              readOnly={pythonProgramBusy}
              diagnostics={pythonEditorDiagnostics}
              completions={[
                ...(catalog?.functions["metadata.authoring.context"] &&
                pythonMetadata?.contextKey === pythonContextKey
                  ? pythonMetadata.completions
                  : []),
                ...pythonEnvironmentCompletions,
              ]}
              onChange={(value) =>
                changePythonDraft(() => setPythonDraftSource(value))
              }
            />
          </label>
          <div className="reviewed-inline-actions">
            <button
              disabled={
                pythonProgramBusy ||
                (!pythonDraftOrigin && pythonEnvironmentBusy) ||
                !pythonDraftEdited ||
                !pythonDraftIsValid()
              }
              onClick={() => void savePythonProgram()}
            >
              Save and validate
            </button>
          </div>
        </fieldset>
        {pythonMetadataError && (
          <p role="status">
            {pythonMetadataError}{" "}
            <button
              onClick={() => setPythonMetadataRefresh((value) => value + 1)}
            >
              Refresh metadata suggestions
            </button>
          </p>
        )}
        {pythonValidation && (
          <p role="status">
            Validation: {pythonBuildStatusLabel(pythonValidation.build)}
            {!pythonValidationCurrent
              ? " · application context changed; save the program again to validate the current application"
              : ""}
            {pythonValidation.build.errorCode
              ? ` · ${pythonValidation.build.errorCode}`
              : ""}
          </p>
        )}
        {pythonValidationError && (
          <p role="alert">
            {pythonValidationError}{" "}
            <button
              disabled={!pythonValidationCurrent}
              onClick={refreshPythonValidation}
            >
              Refresh validation status
            </button>
          </p>
        )}
      </article>
    );
  const filteredPythonPrograms =
    section === "python"
      ? pythonPrograms.filter((program) =>
          `${pythonProgramDisplayName(program)} ${program.programId} ${pythonProgramTypeLabel(program)}`
            .toLocaleLowerCase()
            .includes(pythonProgramQuery.trim().toLocaleLowerCase()),
        )
      : pythonPrograms;
  return (
    <div
      className={`page capability-page${contextHeading ? " administration-context-heading" : ""}${area === "rules" && useWorkspaceHeading ? " calculation-context-heading" : ""}`}
    >
      {!useWorkspaceHeading && (
        <div className="page-heading capability-heading">
          <div>
            <h1>
              {contextHeading || area === "rules"
                ? workspace.label
                : area === "data" && section === "detail"
                  ? "Supporting detail"
                  : area === "data" && section === "activity"
                    ? "Transfer activity"
                    : definition.title}
            </h1>
          </div>
          {headingActions}
        </div>
      )}
      {!contextHeading &&
        !(area === "data" && section === "detail") &&
        (area !== "lists" ||
          contentSections.length > 1 ||
          section === "reference") &&
        (area === "rules" ? (
          <WorkspaceMenu
            area="calculation"
            label="Calculations"
            selectedLabel={workspace.label}
            selectionKey={section}
            navClassName="workspace-section-nav grouped-calculation-nav"
          >
            {workspaceNavigation}
          </WorkspaceMenu>
        ) : (
          <nav
            className="workspace-section-nav"
            aria-label={`${definition.title} workspaces`}
          >
            {workspaceNavigation}
          </nav>
        ))}
      {!catalog ? (
        <p className="workspace-pending" role="status">
          Checking current access…
        </p>
      ) : (
        <>
          {section === "groups" && !canReadGroupAccess && (
            <p className="workspace-unavailable" role="status">
              Group access is unavailable in the current application catalogue.
              Choose another workspace or inspect Function reference.
            </p>
          )}
          {section !== "groups" && unavailableSecuritySection(section) && (
            <p className="workspace-unavailable" role="status">
              This security view is unavailable in the current application
              catalogue. Choose an available view above.
            </p>
          )}
          {section !== "groups" &&
            !unavailableSecuritySection(section) &&
            section !== "reference" &&
            ![
              "activity",
              "lifecycle",
              "authorities",
              "python-schedules",
            ].includes(section) &&
            !matchingFunctions(catalog.functions, workspace.prefixes)
              .length && (
              <p className="workspace-unavailable" role="status">
                This workspace has no matching functions in the current
                application catalogue. Choose another workspace or inspect
                Function reference.
              </p>
            )}
          {section === "reference" && (
            <section
              className="panel workspace-function-reference"
              aria-labelledby="workspace-reference-heading"
            >
              <div className="section-heading-row">
                <div>
                  <small>CURRENT ROLE</small>
                  <WorkspaceHeading id="workspace-reference-heading">
                    Function reference
                  </WorkspaceHeading>
                  <p>
                    Published function contracts for{" "}
                    {definition.title.toLowerCase()}. Opening this reference
                    does not perform an operation.
                  </p>
                </div>
                {useWorkspaceHeading && headingActions}
              </div>
              <FunctionReference
                catalog={catalog}
                names={matchingFunctions(
                  catalog.functions,
                  workspaceSections[area].find(
                    (item) => item.id === "reference",
                  )!.prefixes,
                )}
              />
            </section>
          )}
          {area === "rules" &&
            ["python", "authorities", "python-schedules"].includes(section) && (
              <section
                className="panel capability-activity python-workspace"
                aria-labelledby={
                  section === "authorities" && canReadExecutionAuthorities
                    ? "execution-authorities-heading"
                    : section === "python-schedules" && canReadPythonSchedules
                      ? "program-schedule-workspace-heading"
                      : "python-program-explorer-heading"
                }
              >
                <div
                  className="section-heading-row python-library-heading"
                  hidden={
                    (section === "authorities" &&
                      canReadExecutionAuthorities) ||
                    (section === "python-schedules" &&
                      canReadPythonSchedules) ||
                    (section === "python" &&
                      Boolean(selectedPythonProgram || pythonAuthoringOpen))
                  }
                >
                  <div>
                    <WorkspaceHeading
                      id="python-program-explorer-heading"
                      ref={pythonInventoryHeading}
                      tabIndex={-1}
                    >
                      {section === "python"
                        ? "Python programs"
                        : section === "authorities"
                          ? "Execution authorities"
                          : "Program schedules"}
                    </WorkspaceHeading>
                  </div>
                  {section === "python" && canCreatePythonProgram && (
                    <button
                      disabled={pythonProgramBusy}
                      onClick={(event) => {
                        pythonDetailTrigger.current = event.currentTarget;
                        startNewPythonProgram();
                      }}
                    >
                      Create a program
                    </button>
                  )}
                  {showProgramInventory && (
                    <button
                      disabled={pythonProgramBusy || !canReadPythonPrograms}
                      onClick={() => void readPythonPrograms()}
                    >
                      {pythonProgramBusy ? "Loading…" : "Refresh programs"}
                    </button>
                  )}
                  {useWorkspaceHeading && headingActions}
                </div>
                {managementUnavailable && (
                  <p className="workspace-unavailable" role="status">
                    {workspace.label} are unavailable in the current application
                    catalogue. Choose another workspace or inspect Function
                    reference.
                  </p>
                )}
                {!managementUnavailable && pythonProgramError && (
                  <div className="inline-error" role="alert">
                    {pythonProgramError}
                  </div>
                )}
                {currentExecutionDirectory?.status === "failed" && (
                  <div className="inline-error">
                    <p role="alert">{currentExecutionDirectory.error}</p>
                    <button
                      onClick={() =>
                        setExecutionDirectoryRetry((value) => value + 1)
                      }
                    >
                      Retry authorized users
                    </button>
                  </div>
                )}
                {section === "python" &&
                  pythonDraftEdited &&
                  !pythonAuthoringOpen && (
                    <div className="python-draft-resume">
                      <span>
                        Unsaved source:{" "}
                        {pythonDraftOrigin
                          ? pythonProgramDisplayName(pythonDraftOrigin)
                          : pythonDraftId || "New program"}
                      </span>
                      <button
                        disabled={
                          !canSavePythonProgram ||
                          (!pythonDraftOrigin && !canCreatePythonProgram)
                        }
                        onClick={resumePythonEditor}
                      >
                        Resume editing
                      </button>
                    </div>
                  )}
                {!managementUnavailable && pythonProgramResult && (
                  <p role="status">{pythonProgramResult}</p>
                )}
                {section === "python" &&
                  !selectedPythonProgram &&
                  pythonAuthoringOpen &&
                  pythonAuthoringEditor}
                {section === "authorities" && canReadExecutionAuthorities && (
                  <article
                    className="program-inspector execution-authorities"
                    aria-label="Execution authority management"
                  >
                    <div className="section-heading-row authority-workspace-heading">
                      <WorkspaceHeading
                        id="execution-authorities-heading"
                        ref={authorityHeading}
                        tabIndex={-1}
                      >
                        Execution authorities
                      </WorkspaceHeading>
                      {Boolean(
                        catalog.functions["execution.delegation.create"],
                      ) &&
                        !["create", "replace"].includes(authorityView) && (
                          <button
                            disabled={
                              authorityEditorLocked || authorityReadBusy
                            }
                            onClick={(event) => {
                              authorityOrigin.current = event.currentTarget;
                              createExecutionAuthority();
                            }}
                          >
                            Create an authority
                          </button>
                        )}
                      {useWorkspaceHeading && headingActions}
                    </div>
                    <div
                      className="authority-library"
                      hidden={authorityView !== "library"}
                    >
                      <div className="program-schedule-toolbar">
                        <label>
                          Find authority
                          <input
                            type="search"
                            value={authorityQuery}
                            onChange={(event) =>
                              setAuthorityQuery(event.target.value)
                            }
                          />
                        </label>
                        <span>
                          {executionDelegations.length} loaded
                          {executionDelegationAfter ? "; more available" : ""}
                        </span>
                        <button
                          disabled={authorityListBusy}
                          onClick={() => void readExecutionDelegations(false)}
                        >
                          {authorityListBusy
                            ? "Loading authorities…"
                            : authorityListError
                              ? "Retry authorities"
                              : "Refresh authorities"}
                        </button>
                      </div>
                      {authorityListError && (
                        <p role="alert">{authorityListError}</p>
                      )}
                      {executionDelegations.length > 0 ? (
                        <div className="react-grid-scroll">
                          <table className="react-cube-grid authority-grid">
                            <thead>
                              <tr>
                                <th>Authority</th>
                                <th>State</th>
                                <th>Authorized user</th>
                                <th>Permitted operations</th>
                                <th>Validity (UTC)</th>
                                <th>Inspect</th>
                              </tr>
                            </thead>
                            <tbody>
                              {filteredExecutionDelegations.map(
                                (delegation) => (
                                  <tr key={delegation.delegation_id}>
                                    <th scope="row">
                                      {delegation.delegation_id}
                                    </th>
                                    <td>{delegation.status}</td>
                                    <td>
                                      {executionSubjectLabel(
                                        delegation.subject_id,
                                      )}
                                    </td>
                                    <td>
                                      {executionScopeLabel(
                                        delegation.operation_scope,
                                      )}
                                      {delegation.schedule_id && (
                                        <small className="authority-schedule-binding">
                                          Schedule: {delegation.schedule_id}
                                        </small>
                                      )}
                                    </td>
                                    <td className="authority-validity">
                                      <div>
                                        <span>From </span>
                                        <time dateTime={delegation.valid_from}>
                                          {utcDateTimeLabel(
                                            delegation.valid_from,
                                          )}
                                        </time>
                                      </div>
                                      <div>
                                        <span>Until </span>
                                        <time dateTime={delegation.valid_until}>
                                          {utcDateTimeLabel(
                                            delegation.valid_until,
                                          )}
                                        </time>
                                      </div>
                                    </td>
                                    <td>
                                      <button
                                        disabled={
                                          authorityEditorLocked ||
                                          authorityReadBusy
                                        }
                                        onClick={(event) => {
                                          authorityOrigin.current =
                                            event.currentTarget;
                                          transitionAuthority(
                                            () =>
                                              void readPythonDelegation(
                                                delegation.delegation_id,
                                              ),
                                          );
                                        }}
                                      >
                                        Open
                                      </button>
                                    </td>
                                  </tr>
                                ),
                              )}
                              {!filteredExecutionDelegations.length && (
                                <tr>
                                  <td colSpan={6}>
                                    No loaded authorities match this search.
                                  </td>
                                </tr>
                              )}
                            </tbody>
                          </table>
                        </div>
                      ) : (
                        <p>
                          {authorityListError
                            ? "Authority list unavailable."
                            : authorityListRead
                              ? "No execution authorities are defined for this application."
                              : "Loading execution authorities…"}
                        </p>
                      )}
                      {executionDelegationAfter && (
                        <button
                          disabled={authorityListBusy}
                          onClick={() => void readExecutionDelegations(true)}
                        >
                          Load more authorities
                        </button>
                      )}
                      <details className="workspace-help">
                        <summary>Open by authority code</summary>
                        <label>
                          Authority code
                          <input
                            aria-label="Open authority code"
                            value={pythonDelegationId}
                            onChange={(event) =>
                              setPythonDelegationId(event.target.value)
                            }
                          />
                        </label>
                        <button
                          disabled={
                            authorityReadBusy ||
                            authorityEditorLocked ||
                            !pythonDelegationId.trim()
                          }
                          onClick={(event) => {
                            authorityOrigin.current = event.currentTarget;
                            transitionAuthority(
                              () => void readPythonDelegation(),
                            );
                          }}
                        >
                          Open authority
                        </button>
                      </details>
                    </div>
                    <section
                      className="authority-detail"
                      aria-label="Authority details"
                      hidden={authorityView === "library"}
                    >
                      <div className="section-heading-row">
                        <h3 ref={authorityDetailHeading} tabIndex={-1}>
                          {authorityView === "create"
                            ? "Create an execution authority"
                            : authorityView === "replace"
                              ? `Replace ${pythonDelegation?.delegation_id || "authority"}`
                              : pythonDelegation?.delegation_id ||
                                "Execution authority"}
                        </h3>
                        <button
                          disabled={authorityEditorLocked || authorityReadBusy}
                          onClick={() =>
                            transitionAuthority(() => {
                              setAuthorityView("library");

                              authorityFocus.current = "library";
                            })
                          }
                        >
                          All authorities
                        </button>
                      </div>
                      <div
                        hidden={!["create", "replace"].includes(authorityView)}
                        className="authority-create"
                      >
                        <p>
                          Choose the user, permitted operations and validity
                          period for this application.
                        </p>
                        <div className="python-authoring-fields">
                          <label>
                            Authority code
                            <input
                              aria-label="Execution authority code"
                              readOnly={authorityView === "replace"}
                              disabled={
                                authorityEditorLocked ||
                                !catalog.functions[
                                  "execution.delegation.create"
                                ]
                              }
                              value={pythonDelegationId}
                              onChange={(event) =>
                                changeExecutionDelegationDraft(() =>
                                  setPythonDelegationId(event.target.value),
                                )
                              }
                              placeholder="budget-planning-operator"
                            />
                          </label>
                          <label>
                            Authorized user
                            <select
                              aria-label="Execution authority user"
                              disabled={
                                authorityEditorLocked ||
                                currentExecutionDirectory?.status !== "ready"
                              }
                              value={pythonDelegationSubject}
                              onChange={(event) =>
                                changeExecutionDelegationDraft(() =>
                                  setPythonDelegationSubject(
                                    event.target.value,
                                  ),
                                )
                              }
                            >
                              <option value="">
                                {executionDirectoryPending
                                  ? "Loading authorized users…"
                                  : "Choose a current user"}
                              </option>
                              {pythonDelegationSubject &&
                                !executionSubject(pythonDelegationSubject) && (
                                  <option
                                    value={pythonDelegationSubject}
                                    disabled
                                  >
                                    {executionSubjectLabel(
                                      pythonDelegationSubject,
                                    )}
                                  </option>
                                )}
                              {executionSubjects.map((subject) => (
                                <option
                                  key={subject.selectionKey}
                                  value={subject.selectionKey}
                                >
                                  {subject.displayName} ({subject.username})
                                </option>
                              ))}
                            </select>
                          </label>
                          <label>
                            Valid from (UTC)
                            <input
                              aria-label="Execution authority valid from"
                              disabled={
                                authorityEditorLocked ||
                                !catalog.functions[
                                  "execution.delegation.create"
                                ]
                              }
                              type="datetime-local"
                              step="any"
                              value={pythonDelegationValidFrom}
                              onChange={(event) =>
                                changeExecutionDelegationDraft(() =>
                                  setPythonDelegationValidFrom(
                                    event.target.value,
                                  ),
                                )
                              }
                            />
                          </label>
                          <label>
                            Valid until (UTC)
                            <input
                              aria-label="Execution authority valid until"
                              disabled={
                                authorityEditorLocked ||
                                !catalog.functions[
                                  "execution.delegation.create"
                                ]
                              }
                              type="datetime-local"
                              step="any"
                              value={pythonDelegationValidUntil}
                              onChange={(event) =>
                                changeExecutionDelegationDraft(() =>
                                  setPythonDelegationValidUntil(
                                    event.target.value,
                                  ),
                                )
                              }
                            />
                          </label>
                        </div>
                        <fieldset
                          className="authority-scope"
                          disabled={
                            authorityEditorLocked ||
                            !catalog.functions["execution.delegation.create"]
                          }
                        >
                          <legend>Permitted functions</legend>
                          <label>
                            <input
                              type="checkbox"
                              checked={pythonDelegationBuild}
                              onChange={(event) =>
                                changeExecutionDelegationDraft(() =>
                                  setPythonDelegationBuild(
                                    event.target.checked,
                                  ),
                                )
                              }
                            />
                            Build sealed plans
                          </label>
                          <label>
                            <input
                              type="checkbox"
                              checked={pythonDelegationRun}
                              onChange={(event) =>
                                changeExecutionDelegationDraft(() =>
                                  setPythonDelegationRun(event.target.checked),
                                )
                              }
                            />
                            Run sealed plans
                          </label>
                        </fieldset>

                        {authorityView === "replace" &&
                          !pythonDelegationReadVerified && (
                            <div className="inline-error">
                              <p>
                                The application context changed. Reload the
                                saved authority before preparing a replacement.
                              </p>
                              <button
                                disabled={
                                  authorityReadBusy || authorityEditorLocked
                                }
                                onClick={() =>
                                  transitionAuthority(
                                    () =>
                                      void readPythonDelegation(
                                        pythonDelegation?.delegation_id,
                                      ),
                                  )
                                }
                              >
                                Reload saved authority
                              </button>
                            </div>
                          )}
                        {authorityView === "replace" && pythonDelegation && (
                          <div className="authority-retained-scope">
                            <p>
                              Saving replaces this authority and makes the new
                              version active. Existing schedules keep their
                              saved version until explicitly rebound.
                            </p>
                            {pythonDelegation.operation_scope.some(
                              (operation) =>
                                ![
                                  "python.program.build",
                                  "python.program.run",
                                ].includes(operation),
                            ) && (
                              <p>
                                Additional operations retained:{" "}
                                {executionScopeLabel(
                                  pythonDelegation.operation_scope.filter(
                                    (operation) =>
                                      ![
                                        "python.program.build",
                                        "python.program.run",
                                      ].includes(operation),
                                  ),
                                )}
                              </p>
                            )}
                            {pythonDelegation.schedule_id && (
                              <p>
                                Restricted to schedule:{" "}
                                {pythonDelegation.schedule_id}
                              </p>
                            )}
                          </div>
                        )}
                        <div className="authority-action-review">
                          <button
                            className="primary"
                            disabled={
                              pythonProgramBusy ||
                              authorityEditorLocked ||
                              !executionDelegationDraftValid() ||
                              !catalog.functions["execution.delegation.create"]
                            }
                            onClick={() =>
                              void mutateExecutionDelegation("create")
                            }
                          >
                            {authorityView === "replace"
                              ? "Save replacement"
                              : "Create authority"}
                          </button>
                        </div>
                      </div>
                      {authorityView === "inspect" && pythonDelegation && (
                        <div className="authority-inspection">
                          <dl className="authority-facts">
                            <div>
                              <dt>Authorized user</dt>
                              <dd>
                                {executionSubjectLabel(
                                  pythonDelegation.subject_id,
                                )}
                              </dd>
                            </div>
                            <div>
                              <dt>Status</dt>
                              <dd>{pythonDelegation.status}</dd>
                            </div>
                            <div>
                              <dt>Permitted operations</dt>
                              <dd>
                                {executionScopeLabel(
                                  pythonDelegation.operation_scope,
                                )}
                              </dd>
                            </div>
                            <div>
                              <dt>Schedule restriction</dt>
                              <dd>
                                {pythonDelegation.schedule_id ||
                                  "No schedule restriction"}
                              </dd>
                            </div>
                            <div>
                              <dt>Valid from (UTC)</dt>
                              <dd>
                                <time dateTime={pythonDelegation.valid_from}>
                                  {utcDateTimeLabel(
                                    pythonDelegation.valid_from,
                                  )}
                                </time>
                              </dd>
                            </div>
                            <div>
                              <dt>Valid until (UTC)</dt>
                              <dd>
                                <time dateTime={pythonDelegation.valid_until}>
                                  {utcDateTimeLabel(
                                    pythonDelegation.valid_until,
                                  )}
                                </time>
                              </dd>
                            </div>
                          </dl>
                          {Boolean(
                            catalog.functions["execution.delegation.create"],
                          ) && (
                            <button
                              disabled={
                                authorityEditorLocked ||
                                authorityReadBusy ||
                                !pythonDelegationReadVerified ||
                                pythonDelegation.issuer !==
                                  executionDirectoryIssuer
                              }
                              onClick={() => {
                                authorityFocus.current = "detail";
                                setAuthorityView("replace");
                              }}
                            >
                              Replace authority
                            </button>
                          )}
                          {!pythonDelegationReadVerified && (
                            <p role="status">
                              Read this authority again before revoking it; the
                              application context has changed.
                            </p>
                          )}
                          <button
                            disabled={
                              authorityReadBusy || authorityEditorLocked
                            }
                            onClick={() =>
                              void readPythonDelegation(
                                pythonDelegation.delegation_id,
                              )
                            }
                          >
                            {authorityReadBusy
                              ? "Loading authority…"
                              : "Reload authority"}
                          </button>
                          {Boolean(
                            catalog.functions["execution.delegation.revoke"],
                          ) &&
                            pythonDelegation.status === "Active" && (
                              <div className="authority-action-review">
                                <button
                                  disabled={
                                    pythonProgramBusy ||
                                    authorityReadBusy ||
                                    authorityEditorLocked ||
                                    !pythonDelegationReadVerified ||
                                    pythonDelegation.state_token !==
                                      pythonDelegationStateToken
                                  }
                                  onClick={() =>
                                    void mutateExecutionDelegation("revoke")
                                  }
                                >
                                  Revoke authority
                                </button>
                              </div>
                            )}
                        </div>
                      )}
                    </section>
                    {pythonDelegationResult && (
                      <p role="status">{pythonDelegationResult}</p>
                    )}
                    {authorityChange.pending && (
                      <div
                        className="authority-summary"
                        role="region"
                        aria-label="Original authority change"
                      >
                        <p role="status">
                          {authorityChange.message ||
                            (authorityChange.busy
                              ? "Checking the original authority change…"
                              : "The original authority change is unconfirmed.")}
                        </p>
                        {authorityChange.review && (
                          <p>
                            {authorityChange.review.action === "create"
                              ? "Create authority "
                              : "Revoke authority "}
                            <strong>
                              {authorityChange.review.delegationId}
                            </strong>
                          </p>
                        )}
                        <p>
                          Retry uses the same request. After it expires, the
                          server can only return an existing receipt.
                        </p>
                        <div className="reviewed-inline-actions">
                          <button
                            ref={retryAuthorityButton}
                            disabled={!authorityChange.retryReady}
                            aria-disabled={
                              authorityChange.busy ||
                              !authorityChange.retryReady
                            }
                            onClick={() => void authorityChange.retry()}
                          >
                            Retry original change
                          </button>
                          {authorityChange.review && (
                            <button
                              disabled={authorityChange.busy}
                              onClick={() =>
                                void authorityChange.copyOriginal()
                              }
                            >
                              Copy original change for MCP
                            </button>
                          )}
                          {authorityChange.canCloseRecovery && (
                            <button
                              onClick={() => {
                                const delegationId =
                                  authorityChange.closeRecovery();
                                if (!delegationId) return;
                                authorityHeading.current?.focus();
                                setPythonDelegationId(delegationId);
                                void readPythonDelegation(delegationId);
                              }}
                            >
                              Close recovery and read current authority
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                    {!authorityChange.pending && authorityChange.message && (
                      <p role="status">{authorityChange.message}</p>
                    )}
                  </article>
                )}
                <div
                  className="python-program-library"
                  hidden={
                    section === "python" &&
                    Boolean(selectedPythonProgram || pythonAuthoringOpen)
                  }
                >
                  {section === "python" && canReadPythonPrograms && (
                    <div className="workspace-list-toolbar">
                      <label>
                        Find a program
                        <input
                          value={pythonProgramQuery}
                          onChange={(event) =>
                            setPythonProgramQuery(event.target.value)
                          }
                          placeholder="Name, identifier or type"
                        />
                      </label>
                      <span>
                        {filteredPythonPrograms.length} of{" "}
                        {pythonPrograms.length} programs
                      </span>
                    </div>
                  )}
                  {showProgramInventory &&
                    (pythonPrograms.length ? (
                      <div className="react-grid-scroll">
                        <table className="react-cube-grid python-program-grid">
                          <thead>
                            <tr>
                              <th>Program</th>
                              <th>Status</th>
                              <th>Availability</th>
                              <th>Type</th>
                            </tr>
                          </thead>
                          <tbody>
                            {filteredPythonPrograms.map((program) => (
                              <tr key={program.programId}>
                                <th>
                                  <button
                                    className="table-link"
                                    aria-disabled={
                                      pythonProgramBusy || undefined
                                    }
                                    aria-label={`${section === "python" ? "View code for" : "Use"} ${pythonProgramDisplayName(program)}`}
                                    onClick={(event) => {
                                      if (pythonProgramBusy) return;
                                      pythonDetailTrigger.current =
                                        event.currentTarget;
                                      setPythonScheduleReviewedAction(null);
                                      void readPythonProgram(program, {
                                        focusOrigin: event.currentTarget,
                                      });
                                    }}
                                  >
                                    {pythonProgramDisplayName(program)}
                                  </button>
                                </th>
                                <td>{program.status}</td>
                                <td>
                                  {pythonProgramAvailabilityLabel(program)}
                                </td>
                                <td>{pythonProgramTypeLabel(program)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <p className="muted-copy">
                        {canReadPythonPrograms
                          ? pythonProgramBusy
                            ? "Loading permitted programs…"
                            : pythonProgramError
                              ? "Program catalogue unavailable."
                              : "No Python programs are available in this application."
                          : "Python programs are unavailable in the current application context."}
                      </p>
                    ))}
                  {section === "python" &&
                    pythonPrograms.length > 0 &&
                    !filteredPythonPrograms.length && (
                      <p>No programs match your search.</p>
                    )}
                </div>
                {section === "python" && selectedPythonProgram && (
                  <article
                    ref={pythonDetailRef}
                    className="program-inspector python-program-detail"
                    aria-label="Python program detail"
                    tabIndex={-1}
                  >
                    <div className="section-heading-row python-object-heading">
                      <WorkspaceHeading>
                        {pythonProgramDisplayName(selectedPythonProgram)}
                      </WorkspaceHeading>
                      <button
                        disabled={pythonProgramBusy}
                        onClick={() => closePythonEditor(false)}
                      >
                        All programs
                      </button>
                      {useWorkspaceHeading && headingActions}
                    </div>
                    <p>
                      {selectedPythonProgram.status} ·{" "}
                      {pythonProgramTypeLabel(selectedPythonProgram)}
                    </p>
                    {!pythonInputsFirst && (
                      <p>
                        {pythonProgramAvailabilityLabel(selectedPythonProgram)}
                      </p>
                    )}
                    <div className="python-object-layout">
                      <div className="python-object-source">
                        {pythonAuthoringOpen && pythonAuthoringEditor}
                        <div hidden={pythonAuthoringOpen}>
                          {!pythonInputsFirst && <h3>Current source</h3>}
                          <PythonRuleEditor
                            ariaLabel="Authorized Python source"
                            sourceDisclosure={
                              pythonInputsFirst
                                ? "Inspect program source"
                                : undefined
                            }
                            value={selectedPythonProgram.sourceText}
                            onChange={() => undefined}
                            readOnly
                            diagnostics={
                              pythonSelectedContextKey === pythonContextKey &&
                              selectedValidationObserver.current
                                ? pythonDiagnostics(
                                    selectedValidation?.diagnostics,
                                  )
                                : undefined
                            }
                          />
                          {pythonProgramHasParameters(
                            selectedPythonProgram.parameterSchema,
                          ) ? (
                            <details>
                              <summary>Parameters</summary>
                              <pre
                                className="program-code"
                                role="region"
                                aria-label="Python parameter schema"
                                tabIndex={0}
                              >
                                {JSON.stringify(
                                  selectedPythonProgram.parameterSchema,
                                  null,
                                  2,
                                )}
                              </pre>
                            </details>
                          ) : (
                            <p className="muted-copy">
                              This program does not require parameters.
                            </p>
                          )}
                          {canSavePythonProgram &&
                            (!groupDesign ||
                              selectedPythonProgram.status === "Inactive") && (
                              <button
                                disabled={pythonProgramBusy}
                                onClick={() =>
                                  editCurrentPythonProgram(
                                    selectedPythonProgram,
                                  )
                                }
                              >
                                Edit current source
                              </button>
                            )}
                          {selectedPythonProgram.declaredOutput !== null && (
                            <details className="python-source-records">
                              <summary>Source details</summary>
                              <p className="muted-copy">
                                This source defines a{" "}
                                {pythonProgramTypeLabel(
                                  selectedPythonProgram,
                                ).toLowerCase()}
                                . Use its current definition in{" "}
                                {selectedPythonProgram.declaredOutput.kind ===
                                "ApplicationRule"
                                  ? "Rules"
                                  : selectedPythonProgram.declaredOutput
                                        .kind === "CalculatedMember"
                                    ? "Calculated members"
                                    : "Member lists"}
                                . A technical build's expiry does not turn a
                                typed definition into a general execution Plan.
                              </p>
                            </details>
                          )}
                        </div>
                      </div>
                      {app && catalog && canReadPythonPrograms && (
                        <PythonSourceValidation
                          sidebar
                          feedback={
                            (selectedValidation ||
                              selectedValidationObserver.error) && (
                              <>
                                {selectedValidation && (
                                  <>
                                    <p role="status" aria-atomic="true">
                                      Validation:{" "}
                                      {pythonBuildStatusLabel(
                                        selectedValidation,
                                      )}
                                      {selectedValidation.ownedByCaller ===
                                      false
                                        ? " · belongs to another user"
                                        : !selectedValidationObserver.current
                                          ? " · stale application context"
                                          : ""}
                                    </p>
                                    <details className="workspace-help">
                                      <summary>
                                        About validation records
                                      </summary>
                                      <p>{DEFINITION_VALIDATION_EXPLANATION}</p>
                                    </details>
                                  </>
                                )}
                                {selectedValidationObserver.error && (
                                  <p role="alert">
                                    {selectedValidationObserver.error}{" "}
                                    <button
                                      onClick={
                                        selectedValidationObserver.refresh
                                      }
                                    >
                                      Refresh saved validation
                                    </button>
                                  </p>
                                )}
                              </>
                            )
                          }
                          key={selectedPythonProgram.sourceToken}
                          app={app}
                          catalog={catalog}
                          source={{
                            ...selectedPythonProgram,
                            validation: selectedValidation,
                          }}
                          contextKey={pythonContextKey}
                          suspended={
                            pythonProgramBusy ||
                            pythonSelectedContextKey !== pythonContextKey
                          }
                          onAccepted={(build) => {
                            setSelectedPythonProgram((current) =>
                              current?.sourceToken ===
                              selectedPythonProgram.sourceToken
                                ? { ...current, validation: build }
                                : current,
                            );
                            setPythonSelectedValidation({
                              build,
                              contextKey: pythonContextKey,
                            });
                          }}
                        />
                      )}

                      <div className="python-test-workspace">
                        {app && catalog && canReadPythonPrograms && (
                          <PythonProgramTest
                            key={`${selectedPythonProgram.programId}:${selectedPythonProgram.sourceToken}:${selectedPythonProgram.latestImpactTest?.buildId}:${selectedPythonProgram.latestImpactTest?.status}:${selectedPythonProgram.latestImpactTest?.current}`}
                            app={app}
                            catalog={catalog}
                            program={{
                              ...selectedPythonProgram,
                              validation:
                                pythonSelectedContextKey === pythonContextKey &&
                                selectedValidationObserver.current &&
                                selectedValidation?.buildId ===
                                  selectedPythonProgram.validation?.buildId
                                  ? selectedValidation
                                  : null,
                            }}
                            parameters={pythonBuildParameters}
                            onParametersChange={setPythonBuildParameters}
                            inputsUsedForRun={
                              selectedPythonProgram.declaredOutput === null
                            }
                            definitionContextKey={
                              pythonSelectedContextKey === pythonContextKey
                                ? pythonSelectedContextKey
                                : undefined
                            }
                            onSealedTest={setPythonSealedTest}
                          />
                        )}
                        {Boolean(
                          catalog?.functions["python.program.activate"],
                        ) &&
                          activationArtifact?.definition && (
                            <p>
                              Ready to activate as a validated{" "}
                              {pythonProgramTypeLabel(
                                selectedPythonProgram,
                              ).toLowerCase()}
                              .
                            </p>
                          )}
                        {Boolean(
                          catalog?.functions["python.program.activate"] ||
                            catalog?.functions["python.program.deactivate"],
                        ) && (
                          <div className="reviewed-inline-actions">
                            {Boolean(
                              catalog?.functions["python.program.activate"],
                            ) && (
                              <button
                                disabled={
                                  pythonProgramBusy ||
                                  selectedPythonProgram.status === "Active" ||
                                  !pythonActivationReady ||
                                  catalog?.revisions.schemaEpoch ===
                                    undefined ||
                                  !catalog?.functions["python.program.activate"]
                                }
                                onClick={() =>
                                  void changePythonActivation("activate")
                                }
                              >
                                Activate source
                              </button>
                            )}
                            {Boolean(
                              catalog?.functions["python.program.deactivate"],
                            ) && (
                              <button
                                disabled={
                                  pythonProgramBusy ||
                                  selectedPythonProgram.status !== "Active" ||
                                  catalog?.revisions.schemaEpoch ===
                                    undefined ||
                                  !catalog?.functions[
                                    "python.program.deactivate"
                                  ]
                                }
                                onClick={() =>
                                  void changePythonActivation("deactivate")
                                }
                              >
                                Deactivate source
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                      <section
                        className="python-execution-workspace"
                        aria-label="Run program"
                      >
                        {app &&
                          catalog &&
                          selectedPythonProgram.declaredOutput === null &&
                          Boolean(catalog.functions["python.program.build"]) &&
                          Boolean(catalog.functions["python.program.run"]) &&
                          canReadExecutionAuthorities && (
                            <div className="python-run-authority">
                              <label>
                                Execution authority for this run
                                <select
                                  value={
                                    pythonDelegationReadVerified
                                      ? pythonDelegationId
                                      : ""
                                  }
                                  disabled={
                                    pythonProgramBusy || authorityReadBusy
                                  }
                                  onChange={(event) =>
                                    chooseExecutionDelegation(
                                      event.target.value,
                                    )
                                  }
                                >
                                  <option value="">
                                    Choose an execution authority
                                  </option>
                                  {programExecutionDelegations.map(
                                    (delegation) => (
                                      <option
                                        key={delegation.delegation_id}
                                        value={delegation.delegation_id}
                                      >
                                        {delegation.delegation_id}
                                      </option>
                                    ),
                                  )}
                                </select>
                              </label>
                              {authorityReadBusy && (
                                <p role="status">
                                  Checking selected authority…
                                </p>
                              )}
                              {authorityListBusy && (
                                <p role="status">
                                  Loading execution authorities…
                                </p>
                              )}
                              {authorityListError ? (
                                <p role="alert">
                                  {authorityListError}{" "}
                                  <button
                                    onClick={() =>
                                      void readExecutionDelegations(false)
                                    }
                                  >
                                    Retry authorities
                                  </button>
                                </p>
                              ) : authorityListRead &&
                                !authorityListBusy &&
                                !programExecutionDelegations.length ? (
                                <p>
                                  No loaded authorities allow you to build and
                                  run a program directly.
                                </p>
                              ) : null}
                              {executionDelegationAfter && (
                                <button
                                  disabled={authorityListBusy}
                                  onClick={() =>
                                    void readExecutionDelegations(true)
                                  }
                                >
                                  Load more authorities
                                </button>
                              )}
                            </div>
                          )}
                        {app && catalog && (
                          <PythonProgramRun
                            runNavigation={runNavigation}
                            app={app}
                            catalog={catalog}
                            program={selectedPythonProgram}
                            parameters={pythonBuildParameters}
                            suspended={pythonProgramBusy}
                            authority={
                              pythonDelegationReadVerified &&
                              pythonDelegation?.delegation_id ===
                                pythonDelegationId.trim() &&
                              pythonDelegation.status === "Active" &&
                              directExecutionAuthority(pythonDelegation) &&
                              pythonDelegation.state_token ===
                                pythonDelegationStateToken
                                ? pythonDelegation
                                : null
                            }
                            onSetupAuthority={
                              canReadExecutionAuthorities
                                ? () => onNavigateSection("authorities")
                                : undefined
                            }
                          />
                        )}
                      </section>
                    </div>
                  </article>
                )}
                {section === "python-schedules" && canReadPythonSchedules && (
                  <article
                    className="program-inspector python-schedules"
                    aria-label="Python schedule management"
                  >
                    <div className="section-heading-row program-schedules-heading">
                      <div>
                        <WorkspaceHeading
                          id="program-schedule-workspace-heading"
                          ref={scheduleHeading}
                          tabIndex={-1}
                        >
                          Program schedules
                        </WorkspaceHeading>
                      </div>
                      <div className="reviewed-inline-actions">
                        {Boolean(catalog.functions["python.schedule.save"]) && (
                          <button
                            disabled={
                              scheduleChangeLocked || pythonScheduleReadBusy
                            }
                            onClick={(event) => {
                              pythonScheduleOrigin.current =
                                event.currentTarget;
                              createPythonSchedule();
                            }}
                          >
                            Create a schedule
                          </button>
                        )}
                      </div>
                      {useWorkspaceHeading && headingActions}
                    </div>
                    <div
                      className="calculation-detail-tabs"
                      role="tablist"
                      aria-label="Program schedule views"
                    >
                      {(["definition", "runs"] as const).map((view, index) => (
                        <button
                          key={view}
                          id={`program-schedule-view-${view}`}
                          type="button"
                          role="tab"
                          aria-selected={pythonScheduleView === view}
                          aria-controls={`program-schedule-panel-${view}`}
                          tabIndex={pythonScheduleView === view ? 0 : -1}
                          onClick={() => setPythonScheduleView(view)}
                          onKeyDown={(event) => {
                            if (
                              ![
                                "ArrowLeft",
                                "ArrowRight",
                                "Home",
                                "End",
                              ].includes(event.key)
                            )
                              return;
                            event.preventDefault();
                            const next =
                              event.key === "Home"
                                ? "definition"
                                : event.key === "End"
                                  ? "runs"
                                  : index === 0
                                    ? "runs"
                                    : "definition";
                            setPythonScheduleView(next);
                            document
                              .getElementById(`program-schedule-view-${next}`)
                              ?.focus();
                          }}
                        >
                          {view === "definition"
                            ? "Schedules"
                            : "Scheduled runs"}
                        </button>
                      ))}
                    </div>
                    <div
                      id="program-schedule-panel-definition"
                      role="tabpanel"
                      aria-labelledby="program-schedule-view-definition"
                      hidden={pythonScheduleView !== "definition"}
                    >
                      <div
                        className="management-catalog"
                        hidden={pythonScheduleOpen}
                      >
                        <div className="program-schedule-toolbar">
                          <label>
                            Find schedule
                            <input
                              type="search"
                              value={pythonScheduleQuery}
                              onChange={(event) =>
                                setPythonScheduleQuery(event.target.value)
                              }
                            />
                          </label>
                          <span>
                            {pythonSchedules.length} loaded
                            {pythonScheduleAfter ? "; more available" : ""}
                          </span>
                          <button
                            disabled={pythonScheduleListBusy}
                            onClick={() => void readPythonSchedules(false)}
                          >
                            {pythonScheduleListBusy
                              ? "Loading schedules…"
                              : pythonScheduleListError
                                ? "Retry schedules"
                                : "Refresh schedules"}
                          </button>
                        </div>
                        {pythonScheduleListError && (
                          <p role="alert">{pythonScheduleListError}</p>
                        )}
                        {pythonSchedules.length ? (
                          <div className="react-grid-scroll">
                            <table className="react-cube-grid python-program-grid">
                              <thead>
                                <tr>
                                  <th>Schedule</th>
                                  <th>Status</th>
                                  <th>Program</th>
                                  <th>Interval</th>
                                  <th>Last due</th>
                                  <th>Inspect</th>
                                </tr>
                              </thead>
                              <tbody>
                                {filteredPythonSchedules.map((schedule) => (
                                  <tr key={schedule.schedule_id}>
                                    <th scope="row">{schedule.schedule_id}</th>
                                    <td>{schedule.status}</td>
                                    <td>{schedule.program_id}</td>
                                    <td>
                                      {scheduleIntervalLabel(
                                        schedule.interval_seconds,
                                      )}
                                    </td>
                                    <td>
                                      {schedule.last_due_at
                                        ? new Date(
                                            schedule.last_due_at,
                                          ).toLocaleString()
                                        : "Never"}
                                    </td>
                                    <td>
                                      <button
                                        disabled={
                                          pythonScheduleReadBusy ||
                                          scheduleChangeLocked
                                        }
                                        onClick={(event) => {
                                          pythonScheduleOrigin.current =
                                            event.currentTarget;
                                          transitionPythonSchedule(
                                            () =>
                                              void readPythonSchedule(
                                                schedule.schedule_id,
                                              ),
                                          );
                                        }}
                                      >
                                        Open
                                      </button>
                                    </td>
                                  </tr>
                                ))}
                                {!filteredPythonSchedules.length && (
                                  <tr>
                                    <td colSpan={6}>
                                      No loaded schedules match this search.
                                    </td>
                                  </tr>
                                )}
                              </tbody>
                            </table>
                          </div>
                        ) : (
                          <p className="muted-copy">
                            {pythonScheduleListError
                              ? "Schedule list unavailable."
                              : pythonSchedulesRead
                                ? "No Python schedules are defined for this application."
                                : "Loading program schedules…"}
                          </p>
                        )}
                        {pythonScheduleAfter && (
                          <button
                            disabled={pythonScheduleListBusy}
                            onClick={() => void readPythonSchedules(true)}
                          >
                            Load more schedules
                          </button>
                        )}
                        <details className="workspace-help">
                          <summary>Open by schedule code</summary>
                          <label>
                            Schedule code
                            <input
                              aria-label="Open schedule code"
                              value={pythonScheduleId}
                              onChange={(event) =>
                                setPythonScheduleId(event.target.value)
                              }
                            />
                          </label>
                          <button
                            disabled={
                              pythonScheduleReadBusy || !pythonScheduleId.trim()
                            }
                            onClick={(event) => {
                              pythonScheduleOrigin.current =
                                event.currentTarget;
                              transitionPythonSchedule(
                                () => void readPythonSchedule(),
                              );
                            }}
                          >
                            Open schedule
                          </button>
                        </details>
                      </div>
                      <section
                        ref={pythonScheduleDetail}
                        className="management-detail program-schedule-detail"
                        aria-label="Schedule details"
                        hidden={!pythonScheduleOpen}
                      >
                        <div className="section-heading-row">
                          <h3 ref={pythonScheduleDetailHeading} tabIndex={-1}>
                            {pythonSchedule
                              ? pythonSchedule.schedule_id
                              : "Create a program schedule"}
                          </h3>
                          <button
                            disabled={scheduleChangeLocked}
                            onClick={() =>
                              transitionPythonSchedule(() => {
                                setPythonScheduleOpen(false);
                                setPythonScheduleReviewedAction(null);
                                pythonScheduleFocus.current = {
                                  target: "origin",
                                  identity: pythonScheduleFocusKey,
                                };
                              })
                            }
                          >
                            All program schedules
                          </button>
                        </div>
                        {pythonSchedule && (
                          <p className="program-schedule-saved-context">
                            Saved program: {pythonSchedule.program_id} ·{" "}
                            {pythonSchedule.status}
                            {pythonScheduleDirty ? " · Unsaved changes" : ""}
                          </p>
                        )}
                        <div className="program-schedule-form">
                          <div className="program-schedule-inputs">
                            <h4>Program and inputs</h4>
                            <label
                              className="parameter-field"
                              hidden={Boolean(pythonSchedule)}
                            >
                              Schedule name
                              <input
                                aria-label="Python schedule code"
                                readOnly={
                                  Boolean(pythonSchedule) ||
                                  !catalog.functions["python.schedule.save"]
                                }
                                value={pythonScheduleId}
                                onChange={(event) =>
                                  invalidatePythonScheduleDraft(
                                    () =>
                                      setPythonScheduleId(event.target.value),
                                    true,
                                  )
                                }
                              />
                            </label>

                            <label className="parameter-field">
                              Program
                              <select
                                aria-label="Schedule program"
                                disabled={
                                  pythonProgramBusy ||
                                  !catalog.functions["python.schedule.save"]
                                }
                                value={
                                  selectedPythonProgram?.programId ||
                                  pythonSchedule?.program_id ||
                                  ""
                                }
                                onChange={(event) => {
                                  const program = pythonPrograms.find(
                                    (item) =>
                                      item.programId === event.target.value,
                                  );
                                  invalidatePythonScheduleDraft(() => {
                                    setPythonScheduleProgramChoice("");
                                    setSelectedPythonProgram(null);
                                    if (program)
                                      void readPythonProgram(program, {
                                        scheduleChoice: true,
                                      });
                                  });
                                }}
                              >
                                <option value="">
                                  Choose an active program
                                </option>
                                {pythonSchedule &&
                                  !pythonPrograms.some(
                                    (item) =>
                                      item.programId ===
                                      pythonSchedule.program_id,
                                  ) && (
                                    <option value={pythonSchedule.program_id}>
                                      {pythonSchedule.program_id} (saved
                                      binding)
                                    </option>
                                  )}
                                {pythonPrograms.map((program) => (
                                  <option
                                    key={program.programId}
                                    value={program.programId}
                                    disabled={program.status !== "Active"}
                                  >
                                    {pythonProgramDisplayName(program)} ·{" "}
                                    {program.programId} · {program.status}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <button
                              disabled={
                                pythonProgramBusy || !canReadPythonPrograms
                              }
                              onClick={() => void readPythonPrograms()}
                            >
                              Refresh program choices
                            </button>
                            {pythonSchedule &&
                              selectedPythonProgram &&
                              (selectedPythonProgram.programId !==
                                pythonSchedule.program_id ||
                                selectedPythonProgram.sourceToken !==
                                  pythonSchedule.program_source_token) &&
                              pythonScheduleProgramChoice !==
                                JSON.stringify([
                                  selectedPythonProgram.programId,
                                  selectedPythonProgram.sourceToken,
                                ]) && (
                                <div className="inline-error">
                                  <p>
                                    The saved program version has changed. Its
                                    original binding is retained until you
                                    choose a replacement and save.
                                  </p>
                                  <button
                                    onClick={() =>
                                      invalidatePythonScheduleDraft(() =>
                                        setPythonScheduleProgramChoice(
                                          JSON.stringify([
                                            selectedPythonProgram.programId,
                                            selectedPythonProgram.sourceToken,
                                          ]),
                                        ),
                                      )
                                    }
                                  >
                                    Use current program version
                                  </button>
                                </div>
                              )}

                            <ParameterFields
                              label="Schedule parameters"
                              advancedLabel="Python schedule parameters"
                              value={pythonScheduleParameters}
                              schema={pythonScheduleParameterSchema}
                              disabled={pythonProgramBusy}
                              onChange={(value) =>
                                invalidatePythonScheduleDraft(() =>
                                  setPythonScheduleParameters(value),
                                )
                              }
                            />
                            {!pythonScheduleParameterSchema && (
                              <p>
                                Choose a program to load its named inputs. Saved
                                input values remain available in the advanced
                                object.
                              </p>
                            )}
                            <div className="python-authoring-fields">
                              <label>
                                Execution authority
                                <select
                                  aria-label="Schedule execution authority"
                                  value={pythonDelegationId}
                                  disabled={pythonProgramBusy}
                                  onChange={(event) => {
                                    invalidatePythonScheduleDraft(() =>
                                      chooseExecutionDelegation(
                                        event.target.value,
                                        true,
                                      ),
                                    );
                                  }}
                                >
                                  <option value="">Choose an authority</option>
                                  {scheduleExecutionDelegations.map(
                                    (delegation) => (
                                      <option
                                        key={delegation.delegation_id}
                                        value={delegation.delegation_id}
                                      >
                                        {delegation.delegation_id} ·{" "}
                                        {executionSubjectLabel(
                                          delegation.subject_id,
                                        )}{" "}
                                        ·{" "}
                                        {executionScopeLabel(
                                          delegation.operation_scope,
                                        )}{" "}
                                        · until{" "}
                                        {new Date(
                                          delegation.valid_until,
                                        ).toLocaleString()}
                                      </option>
                                    ),
                                  )}
                                </select>
                              </label>
                            </div>
                            {pythonDelegation && (
                              <p className="authority-summary">
                                Authorized user:{" "}
                                {executionSubjectLabel(
                                  pythonDelegation.subject_id,
                                )}
                                {" · "}
                                {executionScopeLabel(
                                  pythonDelegation.operation_scope,
                                )}
                                {" · Expires "}
                                {new Date(
                                  pythonDelegation.valid_until,
                                ).toLocaleString()}
                              </p>
                            )}
                          </div>
                          <div className="program-schedule-timing">
                            <h4>Timing</h4>
                            <div className="python-authoring-fields">
                              <label>
                                Interval seconds
                                <input
                                  aria-label="Python schedule interval seconds"
                                  inputMode="numeric"
                                  value={pythonScheduleInterval}
                                  onChange={(event) =>
                                    invalidatePythonScheduleDraft(() =>
                                      setPythonScheduleInterval(
                                        event.target.value,
                                      ),
                                    )
                                  }
                                />
                              </label>
                              <label>
                                First due (UTC)
                                <input
                                  aria-label="Python schedule first due"
                                  type="datetime-local"
                                  step="any"
                                  value={pythonScheduleFirstDue}
                                  onChange={(event) =>
                                    invalidatePythonScheduleDraft(() =>
                                      setPythonScheduleFirstDue(
                                        event.target.value,
                                      ),
                                    )
                                  }
                                />
                              </label>
                              <label>
                                Catch-up policy
                                <select
                                  aria-label="Python schedule catch-up policy"
                                  value={pythonScheduleCatchUp}
                                  onChange={(event) =>
                                    invalidatePythonScheduleDraft(() =>
                                      setPythonScheduleCatchUp(
                                        event.target.value as
                                          | "skip"
                                          | "latest"
                                          | "all",
                                      ),
                                    )
                                  }
                                >
                                  <option value="skip">
                                    Skip missed occurrences
                                  </option>
                                  <option value="latest">
                                    Run latest missed occurrence
                                  </option>
                                  <option value="all">
                                    Run bounded missed occurrences
                                  </option>
                                </select>
                              </label>
                              <label>
                                Maximum catch-up
                                <input
                                  aria-label="Python schedule maximum catch-up"
                                  inputMode="numeric"
                                  value={pythonScheduleMaxCatchUp}
                                  onChange={(event) =>
                                    invalidatePythonScheduleDraft(() =>
                                      setPythonScheduleMaxCatchUp(
                                        event.target.value,
                                      ),
                                    )
                                  }
                                />
                              </label>
                            </div>
                          </div>
                        </div>
                        {pythonSchedule &&
                          pythonDelegation &&
                          (pythonDelegation.delegation_id !==
                            pythonSchedule.delegation_id ||
                            pythonDelegation.state_token !==
                              pythonSchedule.delegation_state_token) &&
                          pythonScheduleAuthorityChoice !==
                            JSON.stringify([
                              pythonDelegation.delegation_id,
                              pythonDelegation.state_token,
                            ]) && (
                            <div className="inline-error">
                              <p>
                                The execution authority differs from the saved
                                binding.
                              </p>
                              <button
                                onClick={() =>
                                  invalidatePythonScheduleDraft(() =>
                                    setPythonScheduleAuthorityChoice(
                                      JSON.stringify([
                                        pythonDelegation.delegation_id,
                                        pythonDelegation.state_token,
                                      ]),
                                    ),
                                  )
                                }
                              >
                                Use current authority version
                              </button>
                            </div>
                          )}
                        <div
                          className="program-schedule-actions"
                          aria-label="Schedule actions"
                        >
                          {(
                            ["save", "activate", "deactivate", "run"] as const
                          ).map((action) => (
                            <button
                              key={action}
                              disabled={
                                !pythonScheduleActionAllowed(action) ||
                                pythonProgramBusy ||
                                pythonScheduleReadBusy
                              }
                              aria-pressed={
                                action === "save" &&
                                pythonSchedule?.status !== "Active"
                                  ? undefined
                                  : pythonScheduleReviewedAction === action
                              }
                              onClick={(event) => {
                                scheduleActionLaunch.current =
                                  event.currentTarget;
                                if (
                                  action === "save" &&
                                  pythonSchedule?.status !== "Active"
                                )
                                  void mutatePythonSchedule("save");
                                else setPythonScheduleReviewedAction(action);
                              }}
                            >
                              {action === "run"
                                ? "Dispatch due run…"
                                : action === "save"
                                  ? pythonSchedule?.status === "Active"
                                    ? "Save changes…"
                                    : "Save schedule"
                                  : action === "activate"
                                    ? "Activate"
                                    : "Deactivate"}
                            </button>
                          ))}
                        </div>
                        {pythonScheduleReviewedAction && (
                          <section
                            className="program-schedule-review"
                            aria-label="Schedule change"
                          >
                            <h4 ref={scheduleActionHeading} tabIndex={-1}>
                              {pythonScheduleReviewedAction === "run"
                                ? "Dispatch due work"
                                : pythonScheduleReviewedAction === "save"
                                  ? "Save and deactivate schedule"
                                  : `${pythonScheduleReviewedAction[0].toUpperCase()}${pythonScheduleReviewedAction.slice(1)} schedule`}{" "}
                              · {pythonScheduleId}
                            </h4>
                            <p>
                              {pythonScheduleReviewedAction === "run"
                                ? "Dispatch eligible work due under the saved schedule. If nothing is due, no run is created."
                                : pythonScheduleReviewedAction === "activate"
                                  ? "Enable future dispatch using the saved program, inputs and authority."
                                  : pythonScheduleReviewedAction ===
                                      "deactivate"
                                    ? "Stop future dispatch. Pending runs are cancelled where possible; recorded results remain."
                                    : "Saving these changes deactivates this schedule and stops future dispatch. Pending runs are cancelled where possible; recorded results remain. Activate it again to run the new inputs and timing."}
                            </p>
                            <button
                              className="primary"
                              disabled={
                                pythonProgramBusy ||
                                !pythonScheduleActionAllowed(
                                  pythonScheduleReviewedAction,
                                )
                              }
                              onClick={() =>
                                void mutatePythonSchedule(
                                  pythonScheduleReviewedAction,
                                )
                              }
                            >
                              {pythonScheduleReviewedAction === "run"
                                ? "Dispatch due run"
                                : pythonScheduleReviewedAction === "save"
                                  ? "Save and deactivate"
                                  : pythonScheduleReviewedAction === "activate"
                                    ? "Activate schedule"
                                    : "Deactivate schedule"}
                            </button>
                            <button
                              disabled={scheduleChangeLocked}
                              onClick={() => {
                                setPythonScheduleReviewedAction(null);
                                scheduleActionLaunch.current?.focus();
                              }}
                            >
                              Keep editing
                            </button>
                          </section>
                        )}
                        {pythonSchedule && !pythonScheduleReadVerified && (
                          <div className="program-schedule-reload">
                            <p
                              role={
                                pythonScheduleReadProblem ? "alert" : "status"
                              }
                            >
                              {pythonScheduleReadBusy
                                ? "Checking saved schedule…"
                                : pythonScheduleReadProblem?.message ||
                                  (scheduleChangeLocked
                                    ? "Waiting for the current schedule request…"
                                    : "Preparing saved schedule…")}
                            </p>
                            {pythonScheduleReadProblem && (
                              <button
                                disabled={
                                  pythonScheduleReadBusy || scheduleChangeLocked
                                }
                                onClick={() =>
                                  pythonScheduleReadProblem.kind === "changed"
                                    ? transitionPythonSchedule(
                                        () =>
                                          void readPythonSchedule(
                                            pythonSchedule.schedule_id,
                                          ),
                                      )
                                    : void readPythonSchedule(
                                        pythonSchedule.schedule_id,
                                        "refresh",
                                      )
                                }
                              >
                                {pythonScheduleReadProblem.kind === "changed"
                                  ? "Reload saved schedule"
                                  : "Retry schedule read"}
                              </button>
                            )}
                          </div>
                        )}
                      </section>
                    </div>
                    <section
                      id="program-schedule-panel-runs"
                      role="tabpanel"
                      aria-labelledby="program-schedule-view-runs"
                      hidden={pythonScheduleView !== "runs"}
                      className="program-schedule-runs"
                      ref={pythonRunListHeading}
                      tabIndex={-1}
                    >
                      <p>
                        Program runs across this application, latest due first.
                      </p>
                      {pythonRunPage.history && (
                        <p>
                          Older runs stay in place. Show latest runs to resume
                          automatic updates.
                        </p>
                      )}
                      {!filteredPythonOccurrences.some(
                        (item) => item.occurrence_id === pythonOccurrenceId,
                      ) && pythonRunDetails}
                      <div className="program-schedule-toolbar">
                        <label>
                          Find loaded run
                          <input
                            type="search"
                            value={pythonRunQuery}
                            onChange={(event) =>
                              setPythonRunQuery(event.target.value)
                            }
                          />
                        </label>
                        <span role="status" aria-atomic="true">
                          {occurrenceChoices.length} loaded
                          <span className="sr-only">
                            ;{" "}
                            {
                              occurrenceChoices.filter(pythonOccurrencePending)
                                .length
                            }{" "}
                            in progress;{" "}
                            {
                              occurrenceChoices.filter((item) =>
                                ["failed", "needs_inspection"].includes(
                                  item.status,
                                ),
                              ).length
                            }{" "}
                            need attention
                          </span>
                          {pythonOccurrenceAfter ? "; more available" : ""}
                        </span>
                        <button
                          disabled={
                            pythonOccurrenceBusy || !canListPythonOccurrences
                          }
                          onClick={() => void readPythonOccurrences(false)}
                        >
                          {pythonOccurrenceBusy
                            ? "Loading scheduled runs…"
                            : pythonOccurrenceListError
                              ? "Retry scheduled runs"
                              : pythonRunPage.history
                                ? "Show latest runs"
                                : "Refresh scheduled runs"}
                        </button>
                      </div>
                      {pythonOccurrenceListError && (
                        <p role="alert">{pythonOccurrenceListError}</p>
                      )}
                      {occurrenceChoices.length > 0 && (
                        <div className="react-grid-scroll">
                          <table className="react-cube-grid program-runs-table">
                            <thead>
                              <tr>
                                <th>Schedule</th>
                                <th>Due (local time)</th>
                                <th>Status</th>
                                <th>Inspect</th>
                              </tr>
                            </thead>
                            <tbody>
                              {filteredPythonOccurrences.map((item) => (
                                <Fragment key={item.occurrence_id}>
                                  <tr
                                    aria-selected={
                                      pythonOccurrenceId === item.occurrence_id
                                    }
                                  >
                                    <th scope="row">{item.schedule_id}</th>
                                    <td>
                                      <time dateTime={item.due_at}>
                                        {new Date(item.due_at).toLocaleString()}
                                      </time>
                                    </td>
                                    <td>
                                      {pythonOccurrenceStatusLabel(item.status)}
                                    </td>
                                    <td>
                                      <button
                                        disabled={
                                          !canReadPythonOccurrence ||
                                          scheduleChangeLocked
                                        }
                                        ref={(element) => {
                                          if (element)
                                            pythonRunLinks.current.set(
                                              item.occurrence_id,
                                              element,
                                            );
                                          else
                                            pythonRunLinks.current.delete(
                                              item.occurrence_id,
                                            );
                                        }}
                                        aria-expanded={
                                          pythonOccurrenceId ===
                                            item.occurrence_id &&
                                          canReadPythonOccurrence
                                        }
                                        aria-controls={
                                          pythonOccurrenceId ===
                                            item.occurrence_id &&
                                          canReadPythonOccurrence
                                            ? "program-run-details"
                                            : undefined
                                        }
                                        onClick={() => {
                                          choosePythonOccurrence(
                                            item.occurrence_id,
                                            true,
                                          );
                                        }}
                                      >
                                        Inspect run
                                      </button>
                                    </td>
                                  </tr>
                                  {pythonOccurrenceId === item.occurrence_id &&
                                    pythonRunDetails && (
                                      <tr className="program-run-detail-row">
                                        <td
                                          colSpan={4}
                                          className="program-run-detail-cell"
                                        >
                                          {pythonRunDetails}
                                        </td>
                                      </tr>
                                    )}
                                </Fragment>
                              ))}
                              {!filteredPythonOccurrences.length && (
                                <tr>
                                  <td colSpan={4}>
                                    No loaded runs match this search.
                                  </td>
                                </tr>
                              )}
                            </tbody>
                          </table>
                        </div>
                      )}
                      {pythonOccurrenceAfter && (
                        <button
                          disabled={pythonOccurrenceBusy}
                          onClick={() => void readPythonOccurrences(true)}
                        >
                          Load more scheduled runs
                        </button>
                      )}
                      {!pythonProgramBusy &&
                        !pythonOccurrenceBusy &&
                        !occurrenceChoices.length && (
                          <p className="muted-copy">
                            {pythonOccurrenceListError
                              ? "Scheduled runs could not be loaded."
                              : "No schedule runs are available."}
                          </p>
                        )}
                    </section>
                    {scheduleChange.review && (
                      <div
                        ref={scheduleRecoveryControls}
                        role="region"
                        aria-label="Original Python schedule change"
                      >
                        <p role="status">
                          {scheduleChange.message ||
                            (scheduleChange.busy
                              ? "Waiting for the server to confirm the original request…"
                              : "The original schedule change is unconfirmed.")}
                        </p>
                        <p>
                          {scheduleChange.review.action === "cancel"
                            ? `Cancel the ${scheduleChange.review.scheduleId} run due ${new Date(scheduleChange.review.dueAt).toLocaleString()}`
                            : `${scheduleChange.review.action} schedule ${scheduleChange.review.scheduleId}`}
                        </p>
                        <p>
                          Retry uses the same request. After admission expires,
                          the server can only return its recorded outcome.
                        </p>
                        <div className="reviewed-inline-actions">
                          <button
                            disabled={!scheduleChange.retryReady}
                            aria-disabled={
                              scheduleChange.busy || !scheduleChange.retryReady
                            }
                            onClick={() => void scheduleChange.retry()}
                          >
                            Retry original schedule change
                          </button>
                          <button
                            disabled={scheduleChange.busy}
                            onClick={() => void scheduleChange.copyOriginal()}
                          >
                            Copy original schedule change for MCP
                          </button>
                          {scheduleChange.canCloseRecovery && (
                            <button
                              onClick={() => {
                                const original = scheduleChange.closeRecovery();
                                if (!original) return;
                                scheduleHeading.current?.focus();
                                if (original.action === "cancel") {
                                  choosePythonOccurrence(original.occurrenceId);
                                } else {
                                  setPythonScheduleId(original.scheduleId);
                                  setPythonScheduleReadVerified(false);
                                }
                              }}
                            >
                              Close expired schedule request
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                    {!scheduleChange.pending && scheduleChange.message && (
                      <p role="status">{scheduleChange.message}</p>
                    )}
                    {pythonScheduleResult && (
                      <p role="status">{pythonScheduleResult}</p>
                    )}
                  </article>
                )}
              </section>
            )}
          {area === "rules" &&
            section === "rules" &&
            targetApplicationSequence && (
              <div role="status">
                <p>
                  This saved sequence is a retired artifact. It is not opened as
                  an ApplicationRule. Author new ordered work in Calculation
                  rules; inspect a historical result through its original job or
                  operation ID under current access.
                </p>
                {Boolean(catalog?.functions["application.rule.list"]) && (
                  <button
                    type="button"
                    onClick={() => onNavigateSection("rules")}
                  >
                    Open Calculation rules
                  </button>
                )}
                {canReadPythonPrograms && (
                  <button
                    type="button"
                    onClick={() => onNavigateSection("python")}
                  >
                    Open Python programs
                  </button>
                )}
              </div>
            )}
          {area === "rules" && section === "rules" && (
            <BuildRules
              runNavigation={runNavigation}
              headingActions={useWorkspaceHeading ? headingActions : undefined}
              onRefreshCatalog={onRefreshCatalog}
              onRequestTransition={onRequestTransition}
              app={app}
              catalog={catalog}
              targetApplicationRule={targetApplicationRule}
              currentRuleId={currentRuleId}
              onRuleLocationChange={onRuleLocationChange}
            />
          )}
          {area === "rules" && section === "calculations" && (
            <CalculatedMembers
              headingActions={useWorkspaceHeading ? headingActions : undefined}
              onRefreshCatalog={onRefreshCatalog}
              onRequestTransition={onRequestTransition}
              app={app}
              catalog={catalog}
              target={targetCalculatedMember}
            />
          )}
          {area === "rules" && section === "schedules" && (
            <BuildSchedules
              headingActions={useWorkspaceHeading ? headingActions : undefined}
              onRefreshCatalog={onRefreshCatalog}
              onRequestTransition={onRequestTransition}
              app={app}
              catalog={catalog}
              target={targetApplicationSchedule}
              onReturnToLibrary={
                targetApplicationSchedule
                  ? () => onNavigateSection("schedules")
                  : undefined
              }
            />
          )}
          {area === "lists" && section === "lists" && (
            <MemberLists
              filterDimensionId={memberListDimensionId}
              currentMemberListId={currentMemberListId}
              onReturnToDataView={
                memberListReturnView &&
                onOpenRunView &&
                catalog?.functions["grid.definition.read"]
                  ? () => onOpenRunView(memberListReturnView)
                  : undefined
              }
              onMemberListLocationChange={onMemberListLocationChange}
              onFilterDimension={onMemberListDimensionChange}
              embedded
              onRefreshCatalog={onRefreshCatalog}
              app={app}
              catalog={catalog}
              onRequestTransition={onRequestTransition}
            />
          )}
          {area === "administration" && section === "lifecycle" && (
            <ApplicationLifecycleSummary
              headingActions={useWorkspaceHeading ? headingActions : undefined}
              app={app}
              catalog={catalog}
              index={index}
            />
          )}
          {area === "security" &&
            section === "effective-access" &&
            canReviewAccess &&
            app && (
              <EffectiveApplicationAccess
                app={app}
                catalog={catalog}
                targetSubjectId={targetAccessPersonId}
                onNavigatePerson={onNavigateAccessPerson}
                onOpenAssignment={onNavigateAuthorizationAssignment}
                onOpenGrant={onNavigateAccessGrant}
                headingActions={
                  useWorkspaceHeading ? headingActions : undefined
                }
              />
            )}
          {area === "security" &&
            (["security", "policy", "audit"].includes(section) ||
              (section === "groups" && canReadGroupAccess)) && (
              <AdministrationSecurity
                targetGrantId={targetAccessGrantId}
                onCloseTarget={onCloseAccessGrant}
                onGrantLocationChange={onAccessGrantLocationChange}
                onReturnToPerson={
                  canReviewAccess ? onReturnToAccessPerson : undefined
                }
                headingActions={
                  useWorkspaceHeading ? headingActions : undefined
                }
                app={app}
                catalog={catalog}
                canReadDirectoryGroups={canReadDirectoryGroups}
                view={
                  section === "groups" ||
                  section === "policy" ||
                  section === "audit"
                    ? section
                    : "access"
                }
                onRequestTransition={onRequestTransition}
              />
            )}
          {area === "security" &&
            section === "planning-policies" &&
            app &&
            catalog.functions[securitySectionReads["planning-policies"]] && (
              <PlanningPolicies
                app={app}
                catalog={catalog}
                headingActions={
                  useWorkspaceHeading ? headingActions : undefined
                }
              />
            )}
          {area === "security" &&
            section === "assignments" &&
            app &&
            catalog.functions[securitySectionReads.assignments] && (
              <AuthorizationAssignments
                app={app}
                catalog={catalog}
                onRefreshCatalog={onRefreshCatalog}
                targetAssignmentId={targetAuthorizationAssignmentId}
                onCloseTarget={onCloseAuthorizationAssignment}
                onReturnToPerson={
                  canReviewAccess ? onReturnToAccessPerson : undefined
                }
                headingActions={
                  useWorkspaceHeading ? headingActions : undefined
                }
              />
            )}
          {area === "data" && section === "import" && (
            <DataLoad app={app} catalog={catalog} />
          )}
          {area === "data" && section === "export" && (
            <DataExport app={app} catalog={catalog} />
          )}
          {area === "data" && section === "detail" && (
            <SupportingDetail
              app={app}
              catalog={catalog}
              headingActions={useWorkspaceHeading ? headingActions : undefined}
              onRequestTransition={onRequestTransition}
            />
          )}
          {area === "data" && section === "activity" && (
            <section
              className="panel capability-activity"
              aria-labelledby="data-activity-heading"
            >
              <div className="section-heading-row">
                <div>
                  <h2 id="data-activity-heading">Recent transfer activity</h2>
                  <p>
                    Loads, exports and supporting-detail work from the existing
                    durable task record.
                  </p>
                </div>
                <a className="secondary-link" href={operationHref()}>
                  Open Activity →
                </a>
              </div>
              {taskError && (
                <div className="inline-error" role="alert">
                  {taskError}
                </div>
              )}
              {!taskError && !dataActivity.length ? (
                <p className="muted-copy">
                  No recent transfer activity is visible.
                </p>
              ) : (
                <div className="capability-activity-list">
                  {dataActivity.map(({ task, journey }) => (
                    <article key={task.taskId}>
                      <div>
                        <a href={operationHref(task.taskId)}>{journey.title}</a>
                        <span>{task.function}</span>
                      </div>
                      <div>
                        <span className="task-state neutral">
                          {task.status}
                        </span>
                        <small>
                          {activityInitiator(task)} ·{" "}
                          {activityTime(task.updatedAt)}
                        </small>
                      </div>
                    </article>
                  ))}
                </div>
              )}
              <p className="authority-note">
                Open an operation to inspect its progress and result.
              </p>
            </section>
          )}
        </>
      )}
    </div>
  );
}
