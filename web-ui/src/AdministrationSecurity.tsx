import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ApiError, readSecurityProgram, request } from "./api";
import {
  RequesterBenefitAudit,
  requesterBenefitSummary,
  requesterBenefitEvidence,
} from "./RequesterBenefit";
import type { RequesterBenefit, Configuration } from "./authorization-config";
import { SecurityChangeOutcome } from "./SecurityChangeOutcome";
import { useApplicationSecurityChange } from "./application-security-change";
import type { ApplicationCatalog, ApplicationSummary } from "./types";
import { useUnsavedWork } from "./unsaved-work";
import { useStableMutationIntentKey } from "./mutation-intent";
import { outcomeAuthorityKey } from "./ReceiptInspector";
import { useViewMemory } from "./view-memory";
import { SecurityTableViewport } from "./SecurityTableViewport";
import "./security-workspaces.css";
import { DimensionalAccessTags } from "./DimensionalAccessTags";
import {
  ACCESS_FUNCTIONS,
  type PrincipalKind,
} from "./security-access-functions";
import { collectAllContinuations } from "./continuation";
import { prepareAuditWorkbook } from "./audit-export";
import {
  collectSecuritySubjectOptions,
  readDirectoryGroups,
  type SecuritySubject,
} from "./security-directory";

type Grant = {
  principalId: string;
  displayName: string | null;
  username: string | null;
  directoryStatus?: "Active" | "Inactive" | null;
  role: string;
  readTags: Record<string, string[]>;
  writeTags: Record<string, string[]>;
  rulePermissions: Record<string, boolean> | null;
  grantedAt: string;
};

type UserGrant = Omit<Grant, "principalId"> & { subjectId: string };
type GroupGrant = Omit<Grant, "principalId" | "username"> & {
  groupId: string;
  groupName: string | null;
};

function principalSelection(kind: PrincipalKind, id: string) {
  return kind === "group" ? { groupId: id } : { subjectId: id };
}

type Policy = {
  stateToken: string | null;
  policyDigest: string | null;
  policy: Record<string, string> | null;
  securityRevision: number;
  authorizationEffect: boolean;
  status: string;
};

const POLICY_CHOICES = {
  acrossDimensions: ["every_protected", "any_protected"],
  withinDimension: ["any_tag", "all_tags"],
  untaggedMember: ["allow", "deny"],
  untaggedDenyPrecedence: ["absolute", "dimension_result"],
  memberTagCardinality: ["multiple", "exactly_one_when_protected"],
  hierarchyTags: ["selected_member_only", "effective_tags_resolved_by_server"],
  writeReadRelationship: ["require_read", "independent"],
  mixedSelection: [
    "filter_reads_reject_writes",
    "filter_reads_and_writes",
    "reject_all",
  ],
  administratorTreatment: ["require_assignment", "bypass"],
  factSideAuthority: ["derived_query_aid_only"],
} as const;

type PolicyKey = keyof typeof POLICY_CHOICES;
type PolicyAction = "save" | "activate" | "deactivate";

const POLICY_LABELS: Record<PolicyKey, string> = {
  acrossDimensions: "Across protected dimensions",
  withinDimension: "Tags within a dimension",
  untaggedMember: "Members without tags",
  untaggedDenyPrecedence: "When an untagged member is denied",
  memberTagCardinality: "Tags on a protected member",
  hierarchyTags: "Hierarchy tag source",
  writeReadRelationship: "Read access before writing",
  mixedSelection: "Selections with allowed and denied cells",
  administratorTreatment: "Administrator access",
  factSideAuthority: "Fact-side security fields",
};
const POLICY_VALUE_LABELS: Record<string, string> = {
  every_protected: "Require a match in every protected dimension",
  any_protected: "Require a match in at least one protected dimension",
  any_tag: "Match at least one member tag",
  all_tags: "Match every member tag",
  allow: "Allow untagged members",
  deny: "Deny untagged members",
  absolute: "Deny the whole coordinate",
  dimension_result: "Include the denial in the dimension-combination rule",
  multiple: "Allow multiple tags",
  exactly_one_when_protected: "Require exactly one tag when protected",
  selected_member_only: "Use the selected member's own tags",
  effective_tags_resolved_by_server:
    "Use server-resolved effective tags (cannot activate)",
  require_read: "Require read access as well as write access",
  independent: "Evaluate write access independently",
  filter_reads_reject_writes: "Filter denied reads; reject mixed writes",
  filter_reads_and_writes: "Filter denied cells from reads and writes",
  reject_all: "Reject mixed reads and writes",
  require_assignment: "Require dimensional assignments",
  bypass: "Bypass dimensional checks for administrators",
  derived_query_aid_only: "Query aid only; never an authorization source",
};
const POLICY_GROUPS: { name: string; fields: PolicyKey[] }[] = [
  {
    name: "Matching dimensions and tags",
    fields: [
      "acrossDimensions",
      "withinDimension",
      "memberTagCardinality",
      "hierarchyTags",
    ],
  },
  {
    name: "Untagged members",
    fields: ["untaggedMember", "untaggedDenyPrecedence"],
  },
  {
    name: "Reading and writing",
    fields: ["writeReadRelationship", "mixedSelection"],
  },
  {
    name: "Administrator and query behavior",
    fields: ["administratorTreatment", "factSideAuthority"],
  },
];

type DimensionAccess = Pick<
  Grant,
  "principalId" | "displayName" | "username" | "role" | "readTags" | "writeTags"
> & {
  securityRevision: number;
};

type DimensionTag = {
  order: number;
  dimensionId: string;
  name: string;
  modelRole: string | null;
  readTags: string[];
  writeTags: string[];
};

type SecurityAuditEvent = {
  auditId: number;
  occurredAt: string;
  actorName: string;
  action: string;
  targetName: string;
  outcome: "Accepted" | "Rejected" | "Failed";
  detailsKey: string | null;
  authorizationMode?: Configuration["authorizationMode"];
  requesterBenefit?: RequesterBenefit;
};

type SecurityAuditPage = {
  events: SecurityAuditEvent[];
  nextBeforeAuditId: number | null;
};

const MAX_AUDIT_EXPORT_EVENTS = 10_000;
const MAX_AUDIT_EXPORT_PAGES = 100;

export function accessListArguments(afterSubjectId?: string | null) {
  return afterSubjectId ? { afterSubjectId, limit: 100 } : { limit: 100 };
}

type AccessPage = { grants: UserGrant[]; nextAfterSubjectId: string | null };
type GroupAccessPage = {
  grants: GroupGrant[];
  nextAfterGroupId: string | null;
};

export function collectSecuritySubjects(
  readPage: (
    arguments_: ReturnType<typeof accessListArguments>,
  ) => Promise<AccessPage>,
) {
  return collectAllContinuations<AccessPage, UserGrant>({
    label: "Application security subjects",
    readPage: (cursor) => readPage(accessListArguments(cursor)),
    rows: (page) => page.grants,
    nextCursor: (page) => page.nextAfterSubjectId,
    rowIdentity: (grant) => grant.subjectId,
  });
}

export function auditListArguments(beforeAuditId?: number | null) {
  return beforeAuditId ? { beforeAuditId, limit: 100 } : { limit: 100 };
}

function validatedAuditPage(
  value: SecurityAuditPage,
  beforeAuditId: number | null,
) {
  if (!value || !Array.isArray(value.events) || value.events.length > 100)
    throw new Error("Security audit page is invalid.");
  let prior = beforeAuditId;
  for (const event of value.events) {
    if (
      !event ||
      !Number.isSafeInteger(event.auditId) ||
      event.auditId < 1 ||
      (prior !== null && event.auditId >= prior) ||
      typeof event.occurredAt !== "string" ||
      !event.occurredAt ||
      typeof event.actorName !== "string" ||
      !event.actorName ||
      typeof event.action !== "string" ||
      !event.action ||
      typeof event.targetName !== "string" ||
      !event.targetName ||
      !["Accepted", "Rejected", "Failed"].includes(event.outcome) ||
      (event.requesterBenefit != null &&
        !requesterBenefitEvidence(
          event.authorizationMode,
          event.requesterBenefit,
        )) ||
      (event.detailsKey !== null &&
        (typeof event.detailsKey !== "string" ||
          !event.detailsKey ||
          event.detailsKey.length > 200))
    )
      throw new Error("Security audit page contains an invalid event.");
    prior = event.auditId;
  }
  const cursor = value.nextBeforeAuditId;
  if (
    cursor !== null &&
    (!Number.isSafeInteger(cursor) ||
      cursor < 1 ||
      !value.events.length ||
      cursor !== value.events.at(-1)?.auditId)
  )
    throw new Error("Security audit page returned an invalid cursor.");
  return value;
}

export async function collectCompleteSecurityAudit(
  readPage: (
    arguments_: ReturnType<typeof auditListArguments>,
  ) => Promise<SecurityAuditPage>,
) {
  const events: SecurityAuditEvent[] = [];
  const seen = new Set<number>();
  let cursor: number | null = null;
  for (let pageNumber = 0; pageNumber < MAX_AUDIT_EXPORT_PAGES; pageNumber++) {
    const page = validatedAuditPage(
      await readPage(auditListArguments(cursor)),
      cursor,
    );
    for (const event of page.events) {
      if (seen.has(event.auditId))
        throw new Error("Security audit continuation repeated an event.");
      seen.add(event.auditId);
      events.push(event);
      if (events.length > MAX_AUDIT_EXPORT_EVENTS)
        throw new Error(
          "Security audit export exceeds the 10,000-event bound.",
        );
    }
    if (page.nextBeforeAuditId === null) return events;
    if (events.length === MAX_AUDIT_EXPORT_EVENTS)
      throw new Error("Security audit export exceeds the 10,000-event bound.");
    cursor = page.nextBeforeAuditId;
  }
  throw new Error("Security audit export exceeds the 100-page bound.");
}

function csvValue(value: string | number | null) {
  const text = value === null ? "" : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function securityAuditCsv(events: SecurityAuditEvent[]) {
  return securityAuditRows(events)
    .map((row) => row.map(csvValue).join(","))
    .join("\r\n");
}

export function securityAuditRows(events: SecurityAuditEvent[]) {
  const rows = events.map((event) => [
    event.occurredAt,
    event.actorName,
    event.requesterBenefit
      ? [
          event.action,
          event.authorizationMode === "legacy" ? "Staged" : "Applied",
          requesterBenefitSummary(event.requesterBenefit),
        ].join(" · ")
      : event.action,
    event.targetName,
    event.outcome,
  ]);
  return [["occurredAt", "actor", "action", "target", "outcome"], ...rows];
}

function grantLabel(
  grant: Pick<Grant, "displayName" | "username">,
  kind: PrincipalKind,
) {
  if (kind === "group" && grant.displayName && grant.username)
    return securitySubjectLabel({
      displayName: grant.displayName,
      username: grant.username,
    });
  return (
    grant.displayName || grant.username || "Unavailable directory identity"
  );
}

function GrantIdentity({
  grant,
  kind,
}: {
  grant: Pick<Grant, "displayName" | "username">;
  kind: PrincipalKind;
}) {
  if (kind !== "group" || !grant.displayName || !grant.username)
    return grantLabel(grant, kind);
  return (
    <>
      <span className="security-record-name">{grant.displayName}</span>{" "}
      <span className="security-record-alias">({grant.username})</span>
    </>
  );
}

function securitySubjectLabel(
  subject: Pick<SecuritySubject, "displayName" | "username">,
) {
  return subject.username && subject.username !== subject.displayName
    ? `${subject.displayName} (${subject.username})`
    : subject.displayName;
}

export function accessMutationBody(
  app: ApplicationSummary,
  subjectId: string,
  action: "grant" | "revoke",
  role: "Reader" | "Editor" | "Administrator",
  idempotencyKey: string,
  kind: PrincipalKind = "user",
) {
  return {
    workspaceId: app.workspaceId,
    applicationId: app.applicationId,
    confirmed: true,
    idempotencyKey,
    program: {
      languageVersion: 2,
      function: ACCESS_FUNCTIONS[kind].write,
      arguments: {
        ...principalSelection(kind, subjectId),
        action,
        role: action === "grant" ? role : null,
      },
    },
  };
}

export function ruleAccessMutationBody(
  app: ApplicationSummary,
  subjectId: string,
  action: "set" | "revoke",
  permissions: { design: boolean; publish: boolean; run: boolean },
  idempotencyKey: string,
  kind: PrincipalKind = "user",
) {
  return {
    workspaceId: app.workspaceId,
    applicationId: app.applicationId,
    confirmed: true,
    idempotencyKey,
    program: {
      languageVersion: 2,
      function: ACCESS_FUNCTIONS[kind].ruleWrite,
      arguments: {
        ...principalSelection(kind, subjectId),
        action,
        permissions: action === "set" ? permissions : null,
      },
    },
  };
}

function securityTagTokens(value: string) {
  return value
    .split(";")
    .map((tag) => tag.trim())
    .filter(Boolean)
    .sort();
}

export function parseSecurityTags(value: string, available: string[]) {
  const tags = securityTagTokens(value);
  if (tags.length !== new Set(tags).size)
    throw new Error("Duplicate dimensional-security tag.");
  const unknown = tags.filter((tag) => !available.includes(tag));
  if (unknown.length)
    throw new Error(`Unknown dimensional-security tag: ${unknown.join(", ")}.`);
  return tags;
}

export function dimensionAccessMutationBody(
  app: ApplicationSummary,
  subjectId: string,
  readTags: Record<string, string[]>,
  writeTags: Record<string, string[]>,
  expectedSecurityRevision: number,
  idempotencyKey: string,
  kind: PrincipalKind = "user",
) {
  return {
    workspaceId: app.workspaceId,
    applicationId: app.applicationId,
    confirmed: true,
    idempotencyKey,
    program: {
      languageVersion: 2,
      function: ACCESS_FUNCTIONS[kind].dimensionWrite,
      arguments: {
        ...principalSelection(kind, subjectId),
        readTags,
        writeTags,
        expectedSecurityRevision,
      },
    },
  };
}

export function dimensionPolicyMutationBody(
  app: ApplicationSummary,
  action: PolicyAction,
  stateToken: string | null,
  policy: Record<string, string> | null,
  expectedSecurityRevision: number,
  idempotencyKey: string,
) {
  const functionName =
    action === "save"
      ? "security.application.dimension-policy.save"
      : `security.application.dimension-policy.${action}`;
  const args =
    action === "save"
      ? stateToken
        ? { expectedStateToken: stateToken, policy }
        : { policy }
      : action === "activate"
        ? { expectedStateToken: stateToken, expectedSecurityRevision }
        : { expectedStateToken: stateToken, expectedSecurityRevision };
  return {
    workspaceId: app.workspaceId,
    applicationId: app.applicationId,
    confirmed: true,
    idempotencyKey,
    program: {
      languageVersion: 2,
      function: functionName,
      arguments: args,
    },
  };
}

function enabledPermissions(grant: Grant) {
  const enabled = Object.entries(grant.rulePermissions || {})
    .filter(([, value]) => value)
    .map(([name]) => name);
  return enabled.length ? enabled.join(", ") : "None";
}

type SecurityView = "access" | "groups" | "policy" | "audit";
type SecurityProps = {
  headingActions?: ReactNode;
  app?: ApplicationSummary;
  catalog: ApplicationCatalog | null;
  view?: SecurityView;
  canReadDirectoryGroups?: boolean;
  onRequestTransition?: (action: () => void) => void;
  targetGrantId?: string;
  onCloseTarget?: () => void;
  onGrantLocationChange?: (principalId?: string) => void;
  onReturnToPerson?: () => void;
};

export function AdministrationSecurity(props: SecurityProps) {
  const view = props.view || "access";
  const readFunction = {
    access: ACCESS_FUNCTIONS.user.list,
    groups: ACCESS_FUNCTIONS.group.list,
    policy: "security.application.dimension-policy.read",
    audit: "security.application.audit.list",
  }[view];
  if (!props.catalog?.functions[readFunction]) return null;
  return (
    <SecurityWorkspace
      key={JSON.stringify([
        props.app?.workspaceId,
        props.app?.applicationId,
        view,
        props.catalog.applicationAccess.issuer,
        props.catalog.applicationAccess.subjectId,
      ])}
      {...props}
    />
  );
}

function SecurityWorkspace({
  app,
  catalog,
  view = "access",
  canReadDirectoryGroups = false,
  onRequestTransition,
  headingActions,
  targetGrantId,
  onCloseTarget,
  onGrantLocationChange,
  onReturnToPerson,
}: SecurityProps) {
  const Heading = headingActions ? "h1" : "h2";
  const kind = view === "groups" ? "group" : "user";
  const accessView = view === "access" || view === "groups";
  const functions = ACCESS_FUNCTIONS[kind];
  const [editor, setEditor] = useState<"grant" | "dimensions" | "rules" | null>(
    null,
  );
  const [policyOpen, setPolicyOpen] = useState(false);
  const [readState, setReadState] = useState<
    "idle" | "loading" | "ready" | "error"
  >("idle");
  const readContext = JSON.stringify([
    catalog?.accessContext,
    catalog?.revisions.security,
    catalog?.revisions.metadata,
  ]);
  const currentContext = useRef(readContext);
  const previousContext = useRef(readContext);
  useLayoutEffect(() => {
    currentContext.current = readContext;
  }, [readContext]);
  const [snapshotContext, setSnapshotContext] = useState<string | null>(null);
  const snapshotStale =
    snapshotContext !== null && snapshotContext !== readContext;
  const snapshotReady = readState === "ready" && !snapshotStale;
  const [operationResult, setOperationResult] = useState("");
  const [rosterView, setRosterView] = useViewMemory(
    app && catalog
      ? JSON.stringify([
          outcomeAuthorityKey(app, catalog),
          catalog.revisions.metadata,
          catalog.revisions.policy,
        ])
      : "",
    `application-security-roster:${view}`,
    { query: "", page: 0 },
  );
  const { query, page } = rosterView;
  function setQuery(query: string) {
    setRosterView({ query, page: 0 });
  }
  function setPage(page: number) {
    setRosterView((current) => ({ ...current, page }));
  }
  const readButton = useRef<HTMLButtonElement | null>(null);
  const editorHeading = useRef<HTMLHeadingElement | null>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const restoreReturnFocus = useRef(false);
  const scopeGeneration = useRef(0);
  const readController = useRef<AbortController | null>(null);
  const exportController = useRef<AbortController | null>(null);
  const [grants, setGrants] = useState<Grant[]>([]);
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [policyDraft, setPolicyDraft] = useState<Record<string, string>>({});

  const [selected, setSelected] = useState<DimensionAccess | null>(null);
  const [dimensions, setDimensions] = useState<DimensionTag[]>([]);
  const [dimensionDraft, setDimensionDraft] = useState<{
    readTags: Record<string, string>;
    writeTags: Record<string, string>;
  }>({ readTags: {}, writeTags: {} });

  const [reading, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [accessSubject, setAccessSubject] = useState("");
  const [accessAction, setAccessAction] = useState<"grant" | "revoke">("grant");
  const [accessRole, setAccessRole] = useState<
    "Reader" | "Editor" | "Administrator"
  >("Reader");

  const [accessOriginal, setAccessOriginal] = useState<{
    subject: string;
    action: "grant" | "revoke";
    role: string;
  } | null>(null);
  const accessChanged =
    Boolean(accessSubject.trim()) &&
    (!accessOriginal ||
      accessSubject !== accessOriginal.subject ||
      accessAction !== accessOriginal.action ||
      accessRole !== accessOriginal.role);

  const [ruleSubject, setRuleSubject] = useState("");
  const rulePermissionId = useId();
  const [rulePermissions, setRulePermissions] = useState({
    design: false,
    publish: false,
    run: false,
  });
  const hasRulePermissions = Object.values(rulePermissions).some(Boolean);
  const ruleAction = hasRulePermissions ? "set" : "revoke";

  const [auditEvents, setAuditEvents] = useState<SecurityAuditEvent[]>([]);
  const [securitySubjects, setSecuritySubjects] = useState<SecuritySubject[]>(
    [],
  );
  const [directoryGroups, setDirectoryGroups] = useState<SecuritySubject[]>([]);
  const [auditCursor, setAuditCursor] = useState<number | null>(null);
  const [exportingAudit, setExportingAudit] = useState(false);
  const [auditFormat, setAuditFormat] = useState<"xlsx" | "csv">("xlsx");
  const mutationKey = useStableMutationIntentKey("security-ui");
  const securityChange = useApplicationSecurityChange(
    app,
    catalog,
    (notice) => {
      setOperationResult(notice);
      resetDrafts();
      void readSecurity();
    },
    (reason, original) => {
      if (
        view !== "policy" ||
        typeof original.program.function !== "string" ||
        !original.program.function.startsWith(
          "security.application.dimension-policy.",
        ) ||
        ![
          "STALE_DIMENSIONAL_SECURITY_POLICY_STATE_TOKEN",
          "SECURITY_REVISION_CHANGED",
        ].includes(reason.code)
      )
        return false;
      setReadState("error");
      setError(
        "The policy or application access changed since it was read. Your change was not applied. " +
          (policyOpen ? "Your draft is retained. " : "") +
          "Reload current policy to continue.",
      );
      return true;
    },
  );
  const busy = reading || securityChange.busy;
  const changeLocked = busy || securityChange.original || !snapshotReady;

  const canListSubjects = Boolean(
    catalog?.functions["security.application.subject.list"],
  );
  const canReadAssignments = Boolean(
    catalog?.functions[functions.dimensionRead] &&
      catalog?.functions["security.application.dimension-tags.read"],
  );
  const canWriteAccess = Boolean(catalog?.functions[functions.write]);
  const canWriteRuleAccess = Boolean(catalog?.functions[functions.ruleWrite]);
  const canWriteDimensionAccess = Boolean(
    catalog?.functions[functions.dimensionWrite],
  );
  const canSavePolicy = Boolean(
    catalog?.functions["security.application.dimension-policy.save"],
  );
  const canActivatePolicy = Boolean(
    catalog?.functions["security.application.dimension-policy.activate"],
  );
  const canDeactivatePolicy = Boolean(
    catalog?.functions["security.application.dimension-policy.deactivate"],
  );
  const policyBaseline = policy?.policy || {};
  const policyActivationUnsupported =
    policyBaseline.hierarchyTags === "effective_tags_resolved_by_server";
  const policyChanged =
    Boolean(policy) &&
    (Object.keys(POLICY_CHOICES) as PolicyKey[]).some(
      (name) => policyDraft[name] !== policyBaseline[name],
    );
  const dimensionBaseline = selected
    ? {
        readTags: Object.fromEntries(
          dimensions.map((dimension) => [
            dimension.dimensionId,
            (selected.readTags[dimension.dimensionId] || []).join("; "),
          ]),
        ),
        writeTags: Object.fromEntries(
          dimensions.map((dimension) => [
            dimension.dimensionId,
            (selected.writeTags[dimension.dimensionId] || []).join("; "),
          ]),
        ),
      }
    : { readTags: {}, writeTags: {} };
  const dimensionChanged =
    Boolean(selected) &&
    dimensions.some((dimension) =>
      (["readTags", "writeTags"] as const).some(
        (kind) =>
          JSON.stringify(
            securityTagTokens(
              dimensionDraft[kind][dimension.dimensionId] || "",
            ),
          ) !==
          JSON.stringify(
            securityTagTokens(
              dimensionBaseline[kind][dimension.dimensionId] || "",
            ),
          ),
      ),
    );
  const ruleGrant = grants.find((grant) => grant.principalId === ruleSubject);
  const inspectedGrant =
    editor === "dimensions"
      ? grants.find((grant) => grant.principalId === selected?.principalId)
      : editor === "rules"
        ? ruleGrant
        : editor === "grant"
          ? grants.find((grant) => grant.principalId === accessSubject)
          : undefined;
  const canSetRule = kind === "user" || ruleGrant?.directoryStatus === "Active";
  const groupOptions = grants
    .filter((grant) => grant.displayName && grant.username)
    .filter(
      (grant) =>
        accessAction === "revoke" || grant.directoryStatus === "Active",
    )
    .map((grant) => ({
      selectionKey: grant.principalId,
      displayName: grant.displayName || "",
      username: grant.username || "",
    }));
  const accessOptions =
    kind === "user"
      ? securitySubjects
      : [
          ...groupOptions,
          ...(canReadDirectoryGroups && accessAction === "grant"
            ? directoryGroups.filter(
                (group) =>
                  !groupOptions.some(
                    (option) => option.selectionKey === group.selectionKey,
                  ),
              )
            : []),
        ];
  const accessSubjectOption = accessOptions.find(
    (subject) => subject.selectionKey === accessSubject,
  );
  const canChooseAccess =
    kind === "user"
      ? canListSubjects
      : grants.some((grant) => grant.displayName && grant.username) ||
        canReadDirectoryGroups;
  const reviewAccessReady = Boolean(
    accessSubject.trim() && (kind === "user" || accessSubjectOption),
  );
  const accessGrant = grants.find(
    (grant) => grant.principalId === accessSubject,
  );
  const accessHasChange =
    accessAction === "revoke" ||
    !accessGrant ||
    accessGrant.role !== accessRole;
  const ruleBaseline = {
    design: Boolean(ruleGrant?.rulePermissions?.design),
    publish: Boolean(ruleGrant?.rulePermissions?.publish),
    run: Boolean(ruleGrant?.rulePermissions?.run),
  };
  const ruleChanged = Boolean(
    ruleSubject &&
      JSON.stringify(rulePermissions) !== JSON.stringify(ruleBaseline),
  );
  useUnsavedWork(
    `application-security:${app?.workspaceId || "none"}:${app?.applicationId || "none"}`,
    "Unsaved application security changes",
    !securityChange.original &&
      Boolean(
        policyChanged || dimensionChanged || accessChanged || ruleChanged,
      ),
  );

  const dirty = Boolean(
    policyChanged || dimensionChanged || accessChanged || ruleChanged,
  );
  const filteredGrants = useMemo(
    () =>
      grants.filter((grant) =>
        `${grantLabel(grant, kind)} ${grant.username || ""} ${grant.role}`
          .toLocaleLowerCase()
          .includes(query.trim().toLocaleLowerCase()),
      ),
    [grants, kind, query],
  );
  const first = Math.min(
    page * 50,
    Math.max(0, Math.ceil(filteredGrants.length / 50) - 1) * 50,
  );
  const visibleGrants = filteredGrants.slice(first, first + 50);
  const targetOpened = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!targetGrantId) {
      targetOpened.current = undefined;
      return;
    }
    if (targetOpened.current === targetGrantId || changeLocked || !accessView)
      return;
    targetOpened.current = targetGrantId;
    transition(() => {
      const grant = grants.find((row) => row.principalId === targetGrantId);
      if (
        !grant ||
        (kind === "group" && (!grant.displayName || !grant.username))
      ) {
        setError(
          `The requested ${kind} grant is not available in the current application access list.`,
        );
        return;
      }
      if (kind === "user" && canReadAssignments) void readAssignments(grant);
      else if (canWriteAccess && canChooseAccess) chooseGrant(grant);
      else if (canReadAssignments) void readAssignments(grant);
      else if (canWriteRuleAccess) {
        chooseRuleGrant(grant);
        setEditor("rules");
      } else
        setError(
          `Inspection of this ${kind} grant is not available with current access.`,
        );
    }, false);
  }, [
    targetGrantId,
    snapshotReady,
    busy,
    accessView,
    grants,
    kind,
    canReadAssignments,
    canWriteAccess,
    canChooseAccess,
    canWriteRuleAccess,
    changeLocked,
  ]);
  useEffect(() => {
    const generation = ++scopeGeneration.current;
    void readSecurity();
    return () => {
      if (scopeGeneration.current === generation) scopeGeneration.current += 1;
      readController.current?.abort();
      exportController.current?.abort();
    };
  }, []);
  useEffect(() => {
    if (previousContext.current === readContext) return;
    previousContext.current = readContext;
    readController.current?.abort();
    exportController.current?.abort();
    setBusy(false);
    setExportingAudit(false);
    if (!editor && !policyOpen) {
      void readSecurity();
      return;
    }
    setReadState("error");
    setError(
      "Access or model context changed. Reload the current information before continuing; unsaved fields are retained until you choose to discard them.",
    );
  }, [readContext]);
  useEffect(() => {
    if (editor || policyOpen) editorHeading.current?.focus();
    else if (restoreReturnFocus.current) {
      restoreReturnFocus.current = false;
      if (returnFocus.current?.isConnected) returnFocus.current.focus();
    }
  }, [editor, policyOpen, selected?.principalId, ruleSubject]);

  function resetDrafts() {
    setEditor(null);
    setPolicyOpen(false);
    setPolicyDraft(policyBaseline);

    setSelected(null);
    setDimensions([]);
    setDimensionDraft({ readTags: {}, writeTags: {} });

    setAccessSubject("");
    setAccessOriginal(null);
    setAccessAction("grant");
    setAccessRole("Reader");

    setRuleSubject("");
    setRulePermissions({ design: false, publish: false, run: false });
  }

  function transition(action: () => void, rememberFocus = true) {
    if (busy || exportingAudit) return;
    if (rememberFocus && !editor && !policyOpen)
      returnFocus.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
    const accepted = () => {
      setOperationResult("");
      resetDrafts();
      setError("");
      action();
    };
    if (dirty && onRequestTransition) onRequestTransition(accepted);
    else if (!dirty || window.confirm("Discard the unsaved security changes?"))
      accepted();
  }

  function closeEditor() {
    transition(() => {
      restoreReturnFocus.current = true;
      onCloseTarget?.();
    }, false);
  }

  function beginRead() {
    readController.current?.abort();
    const controller = new AbortController();
    readController.current = controller;
    const generation = scopeGeneration.current;
    const context = currentContext.current;
    return {
      signal: controller.signal,
      current: () =>
        generation === scopeGeneration.current &&
        context === currentContext.current &&
        !controller.signal.aborted &&
        readController.current === controller,
    };
  }

  function reportReadFailure(
    reason: unknown,
    fallback: string,
    replacesSnapshot = false,
  ) {
    const signInChanged =
      reason instanceof ApiError &&
      (reason.kind === "authentication" ||
        reason.code === "BROWSER_IDENTITY_CHANGED");
    const accessDenied =
      reason instanceof ApiError && reason.kind === "authorization";
    const accessChanged =
      reason instanceof ApiError &&
      reason.code === "SECURITY_READ_AUTHORIZATION_STALE";
    const discardSnapshot =
      replacesSnapshot || signInChanged || accessDenied || accessChanged;
    if (discardSnapshot) {
      setReadState("error");
      setGrants([]);
      setSecuritySubjects([]);
      setDirectoryGroups([]);
      setPolicy(null);
      setPolicyDraft({});
      setAuditEvents([]);
      setAuditCursor(null);
    }
    if (signInChanged) {
      setError("Confirm your sign-in, then read security information again.");
    } else if (accessDenied) {
      setError(
        "This security information is unavailable under your current access.",
      );
    } else if (accessChanged) {
      setError(
        "Security access changed while loading. Read the current information again.",
      );
    } else {
      setError(reason instanceof Error ? reason.message : fallback);
    }
    return discardSnapshot;
  }

  async function readSecurity() {
    if (!app) return;
    const owned = beginRead();
    const scope = {
      workspaceId: app.workspaceId,
      applicationId: app.applicationId,
    };
    setBusy(true);
    setReadState("loading");
    setError("");
    try {
      if (kind === "group") {
        const groupResult = await collectAllContinuations<
          GroupAccessPage,
          GroupGrant
        >({
          label: "Application security groups",
          readPage: (cursor) =>
            readSecurityProgram(
              scope,
              functions.list,
              cursor ? { afterGroupId: cursor, limit: 100 } : { limit: 100 },
              owned.signal,
            ),
          rows: (page) => page.grants,
          nextCursor: (page) => page.nextAfterGroupId,
          rowIdentity: (grant) => grant.groupId,
        });
        if (!owned.current()) return;
        setGrants(
          groupResult.rows.map(({ groupId, groupName, ...grant }) => ({
            ...grant,
            principalId: groupId,
            username: groupName,
          })),
        );
        setDirectoryGroups([]);
      } else if (accessView) {
        const [subjectResult, directoryResult] = await Promise.all([
          collectSecuritySubjects((arguments_) =>
            readSecurityProgram(
              scope,
              "security.application.access.list",
              arguments_,
              owned.signal,
            ),
          ),
          canListSubjects
            ? collectSecuritySubjectOptions((arguments_) =>
                readSecurityProgram(
                  scope,
                  "security.application.subject.list",
                  arguments_,
                  owned.signal,
                ),
              )
            : Promise.resolve({ rows: [] as SecuritySubject[] }),
        ]);
        if (!owned.current()) return;
        setGrants(
          subjectResult.rows.map(({ subjectId, ...grant }) => ({
            ...grant,
            principalId: subjectId,
          })),
        );
        setSecuritySubjects(
          [...directoryResult.rows].sort(
            (left, right) =>
              left.displayName.localeCompare(right.displayName, undefined, {
                sensitivity: "base",
              }) ||
              left.username.localeCompare(right.username, undefined, {
                sensitivity: "base",
              }),
          ),
        );
      } else if (view === "policy") {
        const current = await readSecurityProgram<Policy>(
          scope,
          "security.application.dimension-policy.read",
          {},
          owned.signal,
        );
        if (!owned.current()) return;
        setPolicy(current);
        setPolicyDraft(current.policy || {});
      } else {
        const result = validatedAuditPage(
          await readSecurityProgram<SecurityAuditPage>(
            scope,
            "security.application.audit.list",
            auditListArguments(),
            owned.signal,
          ),
          null,
        );
        if (!owned.current()) return;
        setAuditEvents(result.events);
        setAuditCursor(result.nextBeforeAuditId);
      }
      setReadState("ready");
      setSnapshotContext(readContext);
    } catch (reason) {
      if (!owned.current()) return;
      reportReadFailure(reason, "Unable to read application security", true);
    } finally {
      if (owned.current()) setBusy(false);
    }
  }

  async function loadOlderAudit(trigger: HTMLButtonElement) {
    if (!app || !auditCursor || busy || exportingAudit) return;
    const owned = beginRead();
    setBusy(true);
    setError("");
    try {
      const page = validatedAuditPage(
        await readSecurityProgram<SecurityAuditPage>(
          { workspaceId: app.workspaceId, applicationId: app.applicationId },
          "security.application.audit.list",
          auditListArguments(auditCursor),
          owned.signal,
        ),
        auditCursor,
      );
      if (!owned.current()) return;
      setAuditEvents((current) => [...current, ...page.events]);
      setAuditCursor(page.nextBeforeAuditId);
    } catch (reason) {
      if (!owned.current()) return;
      const discarded = reportReadFailure(
        reason,
        "Unable to read older security audit events",
      );
      if (discarded && document.activeElement === trigger)
        readButton.current?.focus();
    } finally {
      if (owned.current()) setBusy(false);
    }
  }

  async function exportCompleteAudit() {
    if (!app || busy || exportingAudit) return;
    const controller = new AbortController();
    exportController.current?.abort();
    exportController.current = controller;
    const generation = scopeGeneration.current;
    const context = currentContext.current;
    const current = () =>
      generation === scopeGeneration.current &&
      context === currentContext.current &&
      exportController.current === controller &&
      !controller.signal.aborted;
    setExportingAudit(true);
    setOperationResult("");
    setError("");
    try {
      const scope = {
        workspaceId: app.workspaceId,
        applicationId: app.applicationId,
      };
      const events = await collectCompleteSecurityAudit((arguments_) =>
        readSecurityProgram<SecurityAuditPage>(
          scope,
          "security.application.audit.list",
          arguments_,
          controller.signal,
        ),
      );
      if (!current()) return;
      const blob =
        auditFormat === "xlsx"
          ? new Blob(
              [
                await prepareAuditWorkbook(
                  securityAuditRows(events),
                  controller.signal,
                ),
              ],
              {
                type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
              },
            )
          : new Blob([securityAuditCsv(events)], {
              type: "text/csv;charset=utf-8",
            });
      if (!current()) return;
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `${app.name.replace(/[^A-Za-z0-9._-]+/g, "-")}-security-audit.${auditFormat}`;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (reason) {
      if (!current()) return;
      reportReadFailure(reason, "Unable to export the complete security audit");
    } finally {
      if (current()) setExportingAudit(false);
    }
  }

  function policyDraftValid() {
    return (Object.keys(POLICY_CHOICES) as PolicyKey[]).every((name) =>
      (POLICY_CHOICES[name] as readonly string[]).includes(policyDraft[name]),
    );
  }

  function updatePolicyDraft(name: PolicyKey, value: string) {
    if (changeLocked || !canSavePolicy) return;
    setPolicyDraft((current) => ({ ...current, [name]: value }));
  }

  async function applyPolicyMutation(action: PolicyAction) {
    if (changeLocked || !app || !policy) return;
    if (
      (action === "save" &&
        (!canSavePolicy || !policyChanged || !policyDraftValid())) ||
      (action !== "save" && (policyOpen || policyChanged)) ||
      (action === "activate" &&
        (!canActivatePolicy ||
          policyActivationUnsupported ||
          !policy.stateToken ||
          policy.status !== "Saved")) ||
      (action === "deactivate" &&
        (!canDeactivatePolicy ||
          !policy.stateToken ||
          policy.status !== "Active"))
    )
      return;
    if (
      (action !== "save" || policy.status === "Active") &&
      !window.confirm(
        action === "save"
          ? `Save these changes and deactivate the dimensional policy for ${app.name}?`
          : `${action === "activate" ? "Activate" : "Deactivate"} the dimensional policy for ${app.name}?`,
      )
    )
      return;
    setOperationResult("");
    setError("");
    await securityChange.submit(
      dimensionPolicyMutationBody(
        app,
        action,
        policy.stateToken,
        action === "save" ? policyDraft : null,
        policy.securityRevision,
        mutationKey({
          operation: "dimension-policy",
          action,
          stateToken: policy.stateToken,
          policy: action === "save" ? policyDraft : null,
          securityRevision: policy.securityRevision,
        }),
      ),
      "policy",
    );
  }

  async function readAssignments(grant: Grant) {
    if (!app || !canReadAssignments) return;
    const trigger = returnFocus.current;
    const scope = {
      workspaceId: app.workspaceId,
      applicationId: app.applicationId,
    };
    const owned = beginRead();
    setEditor("dimensions");
    setBusy(true);
    setError("");
    try {
      const [access, tags] = await Promise.all([
        readSecurityProgram<
          Omit<DimensionAccess, "principalId" | "displayName" | "username"> & {
            subjectId?: string;
            groupId?: string;
          }
        >(
          scope,
          functions.dimensionRead,
          principalSelection(kind, grant.principalId),
          owned.signal,
        ),
        readSecurityProgram<{
          dimensions: DimensionTag[];
          securityRevision: number;
        }>(scope, "security.application.dimension-tags.read", {}, owned.signal),
      ]);
      if (!owned.current()) return;
      if (access.securityRevision !== tags.securityRevision)
        throw new Error("Security revision changed while reading assignments.");
      if (
        (kind === "group" ? access.groupId : access.subjectId) !==
        grant.principalId
      )
        throw new Error(
          "Dimensional assignments returned a different identity.",
        );
      setSelected({
        ...access,
        principalId: grant.principalId,
        displayName: grant.displayName,
        username: grant.username,
      });
      setEditor("dimensions");
      setDimensions(tags.dimensions);
      setDimensionDraft({
        readTags: Object.fromEntries(
          tags.dimensions.map((dimension) => [
            dimension.dimensionId,
            (access.readTags[dimension.dimensionId] || []).join("; "),
          ]),
        ),
        writeTags: Object.fromEntries(
          tags.dimensions.map((dimension) => [
            dimension.dimensionId,
            (access.writeTags[dimension.dimensionId] || []).join("; "),
          ]),
        ),
      });
    } catch (reason) {
      if (!owned.current()) return;
      setEditor(null);
      restoreReturnFocus.current = true;
      const discarded = reportReadFailure(
        reason,
        "Unable to read dimensional assignments",
      );
      if (discarded && document.activeElement === trigger)
        readButton.current?.focus();
    } finally {
      if (owned.current()) setBusy(false);
    }
  }

  function updateDimensionDraft(
    kind: "readTags" | "writeTags",
    dimensionId: string,
    value: string,
  ) {
    if (busy) return;
    setDimensionDraft((current) => ({
      ...current,
      [kind]: { ...current[kind], [dimensionId]: value },
    }));
  }

  function collectDimensionDraft() {
    const readTags: Record<string, string[]> = {};
    const writeTags: Record<string, string[]> = {};
    for (const dimension of dimensions) {
      const reads = parseSecurityTags(
        dimensionDraft.readTags[dimension.dimensionId] || "",
        dimension.readTags,
      );
      const writes = parseSecurityTags(
        dimensionDraft.writeTags[dimension.dimensionId] || "",
        dimension.writeTags,
      );
      if (reads.length) readTags[dimension.dimensionId] = reads;
      if (writes.length) writeTags[dimension.dimensionId] = writes;
    }
    return { readTags, writeTags };
  }

  function dimensionDraftValid() {
    if (!selected || !dimensions.length) return false;
    try {
      collectDimensionDraft();
      return true;
    } catch {
      return false;
    }
  }

  async function applyDimensionMutation() {
    if (
      changeLocked ||
      !app ||
      !selected ||
      !canWriteDimensionAccess ||
      !dimensionDraftValid()
    )
      return;
    setOperationResult("");
    setError("");
    const assignments = collectDimensionDraft();
    await securityChange.submit(
      dimensionAccessMutationBody(
        app,
        selected.principalId,
        assignments.readTags,
        assignments.writeTags,
        selected.securityRevision,
        mutationKey({
          operation: functions.dimensionWrite,
          ...principalSelection(kind, selected.principalId),
          ...assignments,
          securityRevision: selected.securityRevision,
        }),
        kind,
      ),
      "dimensional assignments",
    );
  }

  function updateAccessSubject(value: string) {
    if (busy || changeLocked || value === accessSubject) return;
    transition(() => {
      const grant = grants.find((item) => item.principalId === value);
      if (grant) chooseGrant(grant);
      else {
        setAccessSubject(value);
        setAccessAction("grant");
        setAccessRole("Reader");
        setAccessOriginal(null);
        setEditor("grant");
      }
      if (targetGrantId && onGrantLocationChange) {
        targetOpened.current = grant?.principalId;
        onGrantLocationChange(grant?.principalId);
      }
    });
  }

  async function loadGroupChoices() {
    if (busy || kind !== "group" || !canReadDirectoryGroups) return;
    const owned = beginRead();
    setBusy(true);
    setError("");
    setDirectoryGroups([]);

    try {
      const { rows } = await readDirectoryGroups(owned.signal);
      if (!owned.current()) return;
      setDirectoryGroups(
        rows
          .filter((group) => group.status === "Active" && group.displayName)
          .map((group) => ({
            selectionKey: group.groupId,
            displayName: group.displayName,
            username: group.groupName,
          })),
      );
      if (!rows.some((group) => group.status === "Active" && group.displayName))
        setOperationResult("The server directory returned no eligible groups.");
    } catch (reason) {
      if (!owned.current()) return;
      setError(
        reason instanceof Error
          ? reason.message
          : "Unable to read directory groups.",
      );
    } finally {
      if (owned.current()) setBusy(false);
    }
  }

  function chooseGrant(grant: Grant) {
    const action =
      kind === "group" && grant.directoryStatus !== "Active"
        ? "revoke"
        : "grant";
    setAccessSubject(grant.principalId);
    setAccessAction(action);
    setAccessRole(grant.role as "Reader" | "Editor" | "Administrator");
    setAccessOriginal({ subject: grant.principalId, action, role: grant.role });
    setEditor("grant");
  }

  async function applyAccessMutation() {
    const subjectId = accessSubject.trim();
    if (
      changeLocked ||
      !app ||
      !canWriteAccess ||
      !accessHasChange ||
      !subjectId ||
      (kind === "group" && !accessSubjectOption)
    )
      return;
    const wording =
      accessAction === "grant"
        ? `Give ${kind} ${subjectId} ${accessRole} access to ${app.name}?`
        : `Remove ${kind} ${subjectId}'s application access to ${app.name}?`;
    if (!window.confirm(wording)) return;
    setOperationResult("");
    setError("");
    await securityChange.submit(
      accessMutationBody(
        app,
        subjectId,
        accessAction,
        accessRole,
        mutationKey({
          operation: functions.write,
          ...principalSelection(kind, subjectId),
          action: accessAction,
          role: accessRole,
        }),
        kind,
      ),
      "application access",
    );
  }

  function chooseRuleGrant(grant: Grant) {
    setRuleSubject(grant.principalId);
    setRulePermissions({
      design: Boolean(grant.rulePermissions?.design),
      publish: Boolean(grant.rulePermissions?.publish),
      run: Boolean(grant.rulePermissions?.run),
    });
  }

  function updateRulePermission(
    name: "design" | "publish" | "run",
    value: boolean,
  ) {
    if (changeLocked || !canSetRule) return;
    setRulePermissions((current) => ({ ...current, [name]: value }));
  }

  async function applyRuleMutation() {
    if (
      changeLocked ||
      !app ||
      !canWriteRuleAccess ||
      !ruleSubject ||
      !ruleChanged ||
      (ruleAction === "set" && !canSetRule)
    )
      return;
    if (
      ruleAction !== "set" &&
      !window.confirm(
        `Remove all rule permissions for ${ruleGrant ? securitySubjectLabel({ displayName: ruleGrant.displayName || "", username: ruleGrant.username || "" }) || `this ${kind}` : `this ${kind}`} in ${app.name}?`,
      )
    )
      return;
    setOperationResult("");
    setError("");
    await securityChange.submit(
      ruleAccessMutationBody(
        app,
        ruleSubject,
        ruleAction,
        rulePermissions,
        mutationKey({
          operation: functions.ruleWrite,
          ...principalSelection(kind, ruleSubject),
          action: ruleAction,
          permissions: rulePermissions,
        }),
        kind,
      ),
      "rule permissions",
    );
  }

  return (
    <section
      className="panel capability-activity security-workspace"
      aria-labelledby="application-security-heading"
    >
      <div className="section-heading-row">
        <div>
          <Heading id="application-security-heading" tabIndex={-1}>
            {accessView && inspectedGrant
              ? grantLabel(inspectedGrant, kind)
              : accessView
                ? kind === "group"
                  ? "Application groups and roles"
                  : "Application users and roles"
                : view === "policy"
                  ? "Dimensional policy"
                  : "Security audit"}
          </Heading>
          {accessView && inspectedGrant?.username && (
            <p>{inspectedGrant.username}</p>
          )}
        </div>
        <div className="security-heading-actions">
          {accessView && onReturnToPerson && (
            <button
              disabled={busy || exportingAudit}
              onClick={onReturnToPerson}
            >
              Return to access report
            </button>
          )}
          <button
            ref={readButton}
            aria-disabled={busy || exportingAudit}
            onClick={() =>
              transition(() => {
                // An explicit refresh retries the selected location after a
                // failed inspection. Automatic post-change reads keep it consumed.
                if (targetGrantId) targetOpened.current = undefined;
                void readSecurity();
              })
            }
          >
            {view === "policy" && policy && readState === "error"
              ? "Reload current policy"
              : `${readState === "error" ? "Retry" : "Refresh"} ${accessView ? "access" : view === "policy" ? "policy" : "audit"}`}
          </button>
          {accessView && canWriteAccess && canChooseAccess && (
            <button
              className="primary"
              hidden={editor !== null}
              disabled={changeLocked || exportingAudit || readState !== "ready"}
              aria-expanded={editor === "grant"}
              aria-controls="application-access-editor"
              onClick={() =>
                transition(() => {
                  setEditor("grant");
                  if (kind === "group" && canReadDirectoryGroups)
                    void loadGroupChoices();
                })
              }
            >
              {kind === "group" ? "Review group access" : "Grant access"}
            </button>
          )}
        </div>
        {headingActions}
      </div>
      <SecurityChangeOutcome securityChange={securityChange} busy={busy} />
      {operationResult && (
        <p className="operation-notice" role="status">
          {operationResult}
        </p>
      )}
      {readState === "loading" && (
        <p role="status">
          Loading{" "}
          {accessView
            ? "application access"
            : view === "policy"
              ? "dimensional policy"
              : "security audit"}
          …
        </p>
      )}
      {reading && readState !== "loading" && (
        <p role="status">Loading selected access…</p>
      )}
      {error && (
        <div className="inline-error" role="alert">
          {error}
        </div>
      )}
      {view === "policy" && !policy && readState !== "loading" && (
        <p className="empty-state">
          {readState === "error"
            ? "The policy could not be loaded. Use Retry policy."
            : "Loading dimensional policy…"}
        </p>
      )}
      {view === "policy" &&
        (snapshotReady || policyOpen || readState === "error") &&
        policy && (
          <div role="group" aria-label="Dimensional policy state">
            <div className="security-policy-state">
              <strong>
                {(!snapshotReady || securityChange.original) && "Last read: "}
                {policy.status === "Absent" ? "No saved policy" : policy.status}
              </strong>
              <span>
                {!snapshotReady || securityChange.original
                  ? "Current status is unconfirmed."
                  : policy.authorizationEffect
                    ? "Used to evaluate dimensional access"
                    : "Not active for dimensional access"}
              </span>
            </div>
            <div className="security-policy-actions" hidden={policyOpen}>
              {canSavePolicy && (
                <button
                  disabled={changeLocked || readState !== "ready"}
                  aria-expanded={false}
                  aria-controls="dimensional-policy-editor"
                  onClick={() => transition(() => setPolicyOpen(true))}
                >
                  Change dimensional policy
                </button>
              )}
              {canActivatePolicy &&
                policy.stateToken &&
                policy.status === "Saved" && (
                  <button
                    disabled={
                      changeLocked ||
                      policyChanged ||
                      policyActivationUnsupported
                    }
                    onClick={() => void applyPolicyMutation("activate")}
                  >
                    Activate saved policy
                  </button>
                )}
              {canDeactivatePolicy &&
                policy.stateToken &&
                policy.status === "Active" && (
                  <button
                    className="danger"
                    disabled={changeLocked || policyChanged}
                    onClick={() => void applyPolicyMutation("deactivate")}
                  >
                    Deactivate policy
                  </button>
                )}
            </div>
            {!policyOpen &&
              policy.status === "Saved" &&
              policyActivationUnsupported && (
                <p role="status">
                  The saved hierarchy tag source cannot be activated by the
                  current engine. Change the policy to use the selected member's
                  own tags.
                </p>
              )}
            {policy.policy && !policyOpen && (
              <div className="security-policy-definition">
                {POLICY_GROUPS.map((group) => (
                  <section key={group.name}>
                    <h3>{group.name}</h3>
                    <dl>
                      {group.fields.map((name) => (
                        <div key={name}>
                          <dt>{POLICY_LABELS[name]}</dt>
                          <dd>
                            {POLICY_VALUE_LABELS[policy.policy?.[name] || ""] ||
                              policy.policy?.[name] ||
                              "Not specified"}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </section>
                ))}
              </div>
            )}
            {canSavePolicy && policyOpen && (
              <article
                id="dimensional-policy-editor"
                className="program-inspector access-editor"
              >
                <div className="section-heading-row">
                  <h3 tabIndex={-1} ref={editorHeading}>
                    Edit policy definition
                  </h3>
                  <button disabled={busy} onClick={closeEditor}>
                    Close policy editor
                  </button>
                </div>
                <fieldset
                  className="security-editor-fields"
                  disabled={changeLocked}
                >
                  <p>
                    {policy.status === "Active"
                      ? "Saving changes deactivates this policy. Activate the saved definition to use it again."
                      : "Save the definition, then activate the saved policy."}
                  </p>
                  <div className="security-policy-editor-groups">
                    {POLICY_GROUPS.map((group) => (
                      <fieldset key={group.name}>
                        <legend>{group.name}</legend>
                        <div className="policy-choice-grid">
                          {group.fields.map((name) => (
                            <label
                              key={name}
                              data-changed={
                                policyDraft[name] !== policyBaseline[name] ||
                                undefined
                              }
                            >
                              {POLICY_LABELS[name]}
                              <select
                                aria-label={`Policy ${name}`}
                                value={policyDraft[name] || ""}
                                onChange={(event) =>
                                  updatePolicyDraft(name, event.target.value)
                                }
                              >
                                <option value="">Choose…</option>
                                {POLICY_CHOICES[name].map((value) => (
                                  <option key={value} value={value}>
                                    {POLICY_VALUE_LABELS[value] || value}
                                  </option>
                                ))}
                              </select>
                              {policyDraft[name] !== policyBaseline[name] &&
                                policyBaseline[name] && (
                                  <small className="policy-previous-value">
                                    Saved:{" "}
                                    {POLICY_VALUE_LABELS[
                                      policyBaseline[name]
                                    ] || policyBaseline[name]}
                                  </small>
                                )}
                              {policyDraft[name] && (
                                <span
                                  className="policy-selected-value"
                                  aria-hidden="true"
                                >
                                  {POLICY_VALUE_LABELS[policyDraft[name]] ||
                                    policyDraft[name]}
                                </span>
                              )}
                            </label>
                          ))}
                        </div>
                      </fieldset>
                    ))}
                  </div>
                  {policyDraft.hierarchyTags ===
                    "effective_tags_resolved_by_server" && (
                    <p role="status">
                      This hierarchy option can be saved, but the current engine
                      cannot activate it.
                    </p>
                  )}
                  <div className="security-policy-actions">
                    <button
                      disabled={
                        changeLocked || !policyChanged || !policyDraftValid()
                      }
                      onClick={() => void applyPolicyMutation("save")}
                    >
                      {policy.status === "Active"
                        ? "Save and deactivate"
                        : "Save changes"}
                    </button>
                    {policyChanged ? (
                      <button
                        type="button"
                        disabled={changeLocked}
                        onClick={() => {
                          if (!changeLocked) setPolicyDraft(policyBaseline);
                        }}
                      >
                        Reset changes
                      </button>
                    ) : (
                      <span className="muted-copy">No changes</span>
                    )}
                  </div>
                </fieldset>
              </article>
            )}
          </div>
        )}
      {accessView && (
        <div className="security-access-catalogue" hidden={editor !== null}>
          {snapshotReady && grants.length > 0 && (
            <label className="form-field security-catalog-search">
              Find an application {kind}
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={
                  kind === "group" ? "Group name or role" : "User name or role"
                }
              />
            </label>
          )}
          {snapshotReady && grants.length ? (
            <SecurityTableViewport>
              <table
                className={`react-cube-grid security-grant-grid ${kind === "group" ? "security-group-grid" : ""}`}
                aria-label={
                  kind === "group"
                    ? "Application group access"
                    : "Application access"
                }
              >
                <thead>
                  <tr>
                    <th scope="col">{kind === "group" ? "Group" : "User"}</th>
                    <th scope="col" className="security-grant-role">
                      Role
                    </th>
                    <th scope="col" className="security-grant-rules">
                      Rule permissions
                    </th>
                    {kind === "group" && (
                      <th scope="col" className="security-grant-directory">
                        Directory status
                      </th>
                    )}
                    <th scope="col" className="security-grant-time">
                      Granted
                    </th>
                    {kind === "user" && (
                      <th scope="col" className="security-grant-action">
                        Dimensional access
                      </th>
                    )}
                    {kind === "user" && canWriteRuleAccess && (
                      <th scope="col" className="security-grant-action">
                        Rule access
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {visibleGrants.map((grant) => (
                    <tr key={grant.principalId}>
                      <th
                        scope="row"
                        aria-label={
                          kind === "group" ? grantLabel(grant, kind) : undefined
                        }
                      >
                        {kind === "group" &&
                        (canWriteAccess ||
                          canReadAssignments ||
                          canWriteRuleAccess) ? (
                          <button
                            className="security-record-link"
                            aria-label={`Open access for ${grantLabel(grant, kind)}`}
                            disabled={
                              busy ||
                              !snapshotReady ||
                              !grant.displayName ||
                              !grant.username
                            }
                            onClick={() =>
                              transition(() => {
                                if (canWriteAccess) chooseGrant(grant);
                                else if (canReadAssignments)
                                  void readAssignments(grant);
                                else {
                                  chooseRuleGrant(grant);
                                  setEditor("rules");
                                }
                              })
                            }
                          >
                            <GrantIdentity grant={grant} kind={kind} />
                          </button>
                        ) : (
                          <GrantIdentity grant={grant} kind={kind} />
                        )}
                        {kind === "user" && grant.username && (
                          <span className="security-identity-secondary">
                            {grant.username}
                          </span>
                        )}
                      </th>
                      <td className="security-grant-role">{grant.role}</td>
                      <td className="security-grant-rules">
                        {enabledPermissions(grant)}
                      </td>
                      {kind === "group" && (
                        <td className="security-grant-directory">
                          {grant.directoryStatus || "Unavailable"}
                        </td>
                      )}
                      <td className="security-grant-time">
                        {new Date(grant.grantedAt).toLocaleString()}
                      </td>
                      {kind === "user" && (
                        <td>
                          <button
                            aria-disabled={busy}
                            disabled={!canReadAssignments}
                            onClick={() =>
                              transition(() => void readAssignments(grant))
                            }
                          >
                            Inspect
                          </button>
                        </td>
                      )}
                      {kind === "user" && canWriteRuleAccess && (
                        <td>
                          <button
                            disabled={busy || readState !== "ready"}
                            onClick={() =>
                              transition(() => {
                                chooseRuleGrant(grant);
                                setEditor("rules");
                              })
                            }
                          >
                            Manage
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </SecurityTableViewport>
          ) : (
            readState !== "loading" && (
              <p className="empty-state">
                {readState === "ready"
                  ? `No application ${kind}s were returned.`
                  : readState === "error"
                    ? "Application access could not be loaded. Use Retry access."
                    : "Loading application access…"}
              </p>
            )
          )}
          {snapshotReady && grants.length > 0 && (
            <div className="workspace-window-controls">
              <span>
                {filteredGrants.length
                  ? `${first + 1}–${first + visibleGrants.length} of ${filteredGrants.length} ${kind}s`
                  : `No ${kind}s match this search`}
              </span>
              <button
                disabled={first === 0}
                onClick={() => setPage(first / 50 - 1)}
              >
                Previous {kind}s
              </button>
              <button
                disabled={first + 50 >= filteredGrants.length}
                onClick={() => setPage(first / 50 + 1)}
              >
                Next {kind}s
              </button>
            </div>
          )}
          {kind === "group" &&
            readState === "ready" &&
            !canReadDirectoryGroups &&
            !grants.length && (
              <p>
                New groups can be chosen by an administrator with access to both
                this application and the server directory.
              </p>
            )}
        </div>
      )}
      {view === "audit" && (
        <article className="program-inspector" aria-label="Security audit">
          <div className="section-heading-row">
            <div>
              <h3>Application security audit</h3>
              <p>Security actions and their outcomes, newest first.</p>
            </div>
            <div className="security-heading-actions">
              <label>
                Export format
                <select
                  aria-label="Audit export format"
                  value={auditFormat}
                  disabled={exportingAudit}
                  onChange={(event) =>
                    setAuditFormat(event.target.value as "xlsx" | "csv")
                  }
                >
                  <option value="xlsx">Excel workbook (.xlsx)</option>
                  <option value="csv">CSV for data tools (.csv)</option>
                </select>
              </label>
              <button
                aria-disabled={busy || exportingAudit}
                onClick={() => void exportCompleteAudit()}
              >
                {exportingAudit
                  ? "Exporting complete audit…"
                  : "Export complete audit"}
              </button>
              {exportingAudit && (
                <button
                  onClick={() => {
                    exportController.current?.abort();
                    setExportingAudit(false);
                    setOperationResult("Audit export cancelled.");
                  }}
                >
                  Cancel export
                </button>
              )}
            </div>
          </div>
          {auditFormat === "csv" && (
            <p>
              Choose Excel workbook for spreadsheet viewing. CSV preserves raw
              values for data tools; a spreadsheet may interpret them as
              formulas.
            </p>
          )}
          {snapshotReady && auditEvents.length ? (
            <div
              className="react-grid-scroll"
              role="region"
              aria-label="Scrollable security records"
              tabIndex={0}
            >
              <table className="react-cube-grid security-audit-grid">
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Person</th>
                    <th>Action</th>
                    <th>Object</th>
                    <th>Outcome</th>
                  </tr>
                </thead>
                <tbody>
                  {auditEvents.map((event) => (
                    <tr key={event.auditId}>
                      <td>{new Date(event.occurredAt).toLocaleString()}</td>
                      <td>{event.actorName}</td>
                      <td>{event.action}</td>
                      <td>{event.targetName}</td>
                      <td>
                        {event.outcome}
                        {app &&
                          event.requesterBenefit &&
                          event.authorizationMode && (
                            <RequesterBenefitAudit
                              key={JSON.stringify([
                                event.auditId,
                                event.detailsKey,
                                catalog?.accessContext,
                                catalog?.revisions.security,
                                catalog?.applicationAccess.subjectId,
                                Boolean(
                                  catalog?.functions[
                                    "security.application.receipt.read"
                                  ],
                                ),
                              ])}
                              scope={app}
                              receiptKey={
                                catalog?.functions[
                                  "security.application.receipt.read"
                                ]
                                  ? event.detailsKey
                                  : null
                              }
                              evidence={{
                                authorizationMode: event.authorizationMode,
                                requesterBenefit: event.requesterBenefit,
                              }}
                            />
                          )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : readState !== "loading" ? (
            <p>
              {snapshotReady
                ? "No application security audit events were returned."
                : readState === "error"
                  ? "Security audit could not be loaded. Use Retry audit."
                  : "Loading security audit…"}
            </p>
          ) : null}
          {snapshotReady && auditCursor && (
            <button
              aria-disabled={busy || exportingAudit}
              onClick={(event) => void loadOlderAudit(event.currentTarget)}
            >
              Load older security events
            </button>
          )}
        </article>
      )}
      {accessView && inspectedGrant && (
        <nav
          className="security-person-navigation"
          aria-label={`Access for ${grantLabel(inspectedGrant, kind)}`}
        >
          <div>
            {canWriteAccess && canChooseAccess && (
              <button
                aria-current={editor === "grant" ? "page" : undefined}
                disabled={busy}
                onClick={() =>
                  editor !== "grant" &&
                  transition(() => chooseGrant(inspectedGrant))
                }
              >
                Application role
              </button>
            )}
            {canReadAssignments && (
              <button
                aria-current={editor === "dimensions" ? "page" : undefined}
                disabled={busy}
                onClick={() =>
                  editor !== "dimensions" &&
                  transition(() => void readAssignments(inspectedGrant))
                }
              >
                Data scope
              </button>
            )}
            {canWriteRuleAccess && (
              <button
                aria-current={editor === "rules" ? "page" : undefined}
                disabled={busy}
                onClick={() =>
                  editor !== "rules" &&
                  transition(() => {
                    chooseRuleGrant(inspectedGrant);
                    setEditor("rules");
                  })
                }
              >
                Rule permissions
              </button>
            )}
          </div>
        </nav>
      )}
      {accessView && editor === "dimensions" && selected && (
        <article className="program-inspector" aria-label="Dimensional access">
          <div className="section-heading-row">
            <h3 tabIndex={-1} ref={editorHeading}>
              Data scope
            </h3>
            <span className="dimensional-access-role">
              Current role: {selected.role}
            </span>
            <button disabled={busy} onClick={closeEditor}>
              Close dimensional access
            </button>
          </div>
          <fieldset className="security-editor-fields" disabled={changeLocked}>
            {dimensions.length ? (
              <DimensionalAccessTags
                key={JSON.stringify([
                  kind,
                  selected.principalId,
                  selected.securityRevision,
                ])}
                dimensions={dimensions}
                value={dimensionDraft}
                current={selected}
                readOnly={!canWriteDimensionAccess}
                disabled={changeLocked}
                onChange={updateDimensionDraft}
              />
            ) : (
              <p className="muted-copy">No tagged dimensions are configured.</p>
            )}
            {canWriteDimensionAccess && dimensions.length > 0 && (
              <div className="reviewed-inline-action">
                <button
                  disabled={busy || !dimensionDraftValid()}
                  onClick={() => void applyDimensionMutation()}
                >
                  Apply dimensional access
                </button>
              </div>
            )}
          </fieldset>
        </article>
      )}
      {accessView &&
        editor === "grant" &&
        canWriteAccess &&
        canChooseAccess && (
          <article
            className="program-inspector access-editor"
            id="application-access-editor"
          >
            <div className="section-heading-row">
              <h3 tabIndex={-1} ref={editorHeading}>
                Application access
              </h3>
              <button disabled={busy} onClick={closeEditor}>
                Close access editor
              </button>
            </div>
            <fieldset
              className="security-editor-fields"
              disabled={changeLocked}
            >
              {kind === "group" ? (
                <p>
                  A group grant applies to current members. Other grants can
                  still apply after you revoke it.
                </p>
              ) : (
                <p>Grant, update or revoke access for one person.</p>
              )}
              {kind === "group" &&
                canReadDirectoryGroups &&
                accessAction === "grant" && (
                  <button onClick={() => void loadGroupChoices()}>
                    Read eligible groups
                  </button>
                )}
              <div className="form-grid security-access-identity-grid">
                <label>
                  Application {kind}
                  <select
                    value={accessSubject}
                    onChange={(event) =>
                      updateAccessSubject(event.target.value)
                    }
                  >
                    <option value="">Choose a current {kind}</option>
                    {accessOptions.map((subject) => (
                      <option
                        key={subject.selectionKey}
                        value={subject.selectionKey}
                      >
                        {securitySubjectLabel(subject)}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Action
                  <select
                    value={accessAction}
                    onChange={(event) => {
                      setAccessAction(event.target.value as "grant" | "revoke");
                    }}
                  >
                    <option value="grant">Grant or update</option>
                    <option value="revoke">Revoke</option>
                  </select>
                </label>
                <label>
                  Role
                  <select
                    disabled={accessAction === "revoke"}
                    value={accessRole}
                    onChange={(event) => {
                      setAccessRole(
                        event.target.value as
                          | "Reader"
                          | "Editor"
                          | "Administrator",
                      );
                    }}
                  >
                    <option>Reader</option>
                    <option>Editor</option>
                    <option>Administrator</option>
                  </select>
                </label>
              </div>
              <p className="review-intent">
                {accessSubject.trim() && reviewAccessReady
                  ? accessAction === "grant"
                    ? `${accessSubjectOption ? securitySubjectLabel(accessSubjectOption) : "Current user"} · ${accessRole}`
                    : `${accessSubjectOption ? securitySubjectLabel(accessSubjectOption) : "Current user"} · ${kind === "group" ? "revoke this group grant" : "revoke all application access"}`
                  : `Choose a current ${kind} to review.`}
              </p>

              {reviewAccessReady && !accessHasChange && (
                <p className="muted">No changes to apply</p>
              )}
              <button
                disabled={busy || !reviewAccessReady || !accessHasChange}
                onClick={() => void applyAccessMutation()}
              >
                Apply access
              </button>
            </fieldset>
          </article>
        )}
      {accessView &&
        editor === "rules" &&
        ruleSubject &&
        canWriteRuleAccess && (
          <article
            className="program-inspector access-editor"
            aria-labelledby="role-data-security-heading"
          >
            <div className="section-heading-row">
              <h3
                id="role-data-security-heading"
                aria-label={`Rule permissions · ${ruleGrant ? grantLabel(ruleGrant, kind) : `Current ${kind}`}`}
                tabIndex={-1}
                ref={editorHeading}
              >
                Rule permissions
              </h3>
              <button disabled={busy} onClick={closeEditor}>
                Close rule permissions
              </button>
            </div>
            <fieldset
              className="security-editor-fields"
              disabled={changeLocked}
            >
              {!canSetRule && (
                <p className="muted-copy">
                  This group is inactive. Existing permissions can be removed.
                </p>
              )}
              <div
                className="security-rule-permissions"
                role="group"
                aria-label="Rule permissions"
              >
                {(
                  [
                    ["design", "Design", "Rule authoring"],
                    ["publish", "Publish", "Rule publication"],
                    ["run", "Run", "Rule execution"],
                  ] as const
                ).map(([name, title, description]) => (
                  <div
                    className="security-rule-permission"
                    key={name}
                    data-change={
                      rulePermissions[name] !== ruleBaseline[name] || undefined
                    }
                  >
                    <label>
                      <input
                        type="checkbox"
                        checked={rulePermissions[name]}
                        disabled={!canSetRule}
                        aria-describedby={`${rulePermissionId}-${name}`}
                        onChange={(event) =>
                          updateRulePermission(name, event.target.checked)
                        }
                      />
                      {title}
                    </label>
                    <span id={`${rulePermissionId}-${name}`}>
                      {description}
                    </span>
                    {rulePermissions[name] !== ruleBaseline[name] && (
                      <small>
                        {rulePermissions[name] ? "Added" : "Removed"}
                      </small>
                    )}
                  </div>
                ))}
              </div>
              <div className="security-rule-actions">
                <button
                  disabled={
                    changeLocked ||
                    !ruleChanged ||
                    (hasRulePermissions && !canSetRule)
                  }
                  onClick={() => void applyRuleMutation()}
                >
                  {hasRulePermissions
                    ? "Apply rule permissions"
                    : "Remove rule permissions"}
                </button>
                <button
                  type="button"
                  disabled={changeLocked || !hasRulePermissions}
                  onClick={() => {
                    if (!changeLocked)
                      setRulePermissions({
                        design: false,
                        publish: false,
                        run: false,
                      });
                  }}
                >
                  Clear permissions
                </button>
                {ruleChanged && (
                  <button
                    type="button"
                    disabled={changeLocked}
                    onClick={() => {
                      if (!changeLocked) setRulePermissions(ruleBaseline);
                    }}
                  >
                    Reset changes
                  </button>
                )}
              </div>
            </fieldset>
          </article>
        )}
    </section>
  );
}
