import type { ApplicationCatalog, Scope } from "./types";
import type {
  PythonCompletionDescriptor,
  PythonDiagnostics,
} from "./python-editor-contract";

export type PythonBuildStatus = {
  buildId: string;
  status: string;
  purpose: "Validation" | "ImpactTest" | "Plan";
  current?: boolean;
  ownedByCaller?: boolean;
  diagnostics?: PythonDiagnostics;
  errorCode?: string | null;
  definition?: {
    kind: "ApplicationRule" | "MemberList" | "CalculatedMember";
    definitionId: string;
    parameters?: Array<Record<string, unknown>>;
  };
};

export function authoringContextKey(scope: Scope, catalog: ApplicationCatalog) {
  return JSON.stringify([
    scope.workspaceId,
    scope.applicationId,
    catalog.accessContext,
    catalog.applicationAccess.issuer,
    catalog.applicationAccess.subjectId,
    catalog.revisions.metadata,
    catalog.revisions.policy,
    catalog.revisions.security,
    catalog.revisions.schemaEpoch,
  ]);
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Only the versioned server envelope may become editor markers. */
export function pythonDiagnostics(
  value: unknown,
): PythonDiagnostics | undefined {
  const envelope = record(value);
  if (
    !envelope ||
    envelope.format !== "openepm-diagnostics-v1" ||
    envelope.positionEncoding !== "utf-16" ||
    typeof envelope.sourceDigest !== "string" ||
    !/^[a-f0-9]{64}$/.test(envelope.sourceDigest) ||
    typeof envelope.truncated !== "boolean" ||
    !Array.isArray(envelope.diagnostics) ||
    envelope.diagnostics.length > 100
  )
    return undefined;
  for (const value of envelope.diagnostics) {
    const item = record(value);
    if (
      !item ||
      !["error", "warning", "info"].includes(String(item.severity)) ||
      !["code", "stage", "message"].every(
        (key) => typeof item[key] === "string",
      ) ||
      ["path", "hint"].some(
        (key) => item[key] !== undefined && typeof item[key] !== "string",
      )
    )
      return undefined;
    if (item.span !== undefined) {
      const span = record(item.span);
      if (
        !span ||
        !["startLine", "startColumn", "endLine", "endColumn"].every(
          (key) => Number.isSafeInteger(span[key]) && Number(span[key]) > 0,
        )
      )
        return undefined;
    }
  }
  return envelope as unknown as PythonDiagnostics;
}

/** Bind the symbolic metadata projection to the current application and actor. */
export function authorizedAuthoringContext(
  value: unknown,
  scope: Scope,
  catalog: ApplicationCatalog,
) {
  const context = record(value);
  const authority = record(context?.authority);
  const metadata = record(record(context?.references)?.metadata);
  const authoringContract = record(
    record(context?.references)?.authoringContract,
  );
  if (
    !context ||
    !metadata ||
    context.workspaceId !== scope.workspaceId ||
    context.applicationId !== scope.applicationId ||
    context.metadataRevision !== catalog.revisions.metadata ||
    context.policyRevision !== catalog.revisions.policy ||
    context.securityRevision !== catalog.revisions.security ||
    !catalog.applicationAccess.issuer ||
    !catalog.applicationAccess.subjectId ||
    authority?.issuer !== catalog.applicationAccess.issuer ||
    authority.subjectId !== catalog.applicationAccess.subjectId ||
    context.schemaEpoch !== catalog.revisions.schemaEpoch ||
    metadata.workspaceId !== scope.workspaceId ||
    metadata.applicationId !== scope.applicationId ||
    metadata.metadataRevision !== catalog.revisions.metadata ||
    typeof metadata.authorizationScopeDigest !== "string" ||
    !/^[a-f0-9]{64}$/.test(metadata.authorizationScopeDigest) ||
    !Array.isArray(metadata.dimensions) ||
    (authoringContract !== undefined &&
      (authoringContract.format !== "openepm-authoring-contract-v1" ||
        typeof authoringContract.digest !== "string" ||
        !/^[a-f0-9]{64}$/.test(authoringContract.digest)))
  )
    throw new Error(
      "Metadata suggestions are stale. Refresh the application context.",
    );
  const dimensions = metadata.dimensions.map((value) => {
    const dimension = record(value);
    if (
      !dimension ||
      typeof dimension.dimensionId !== "string" ||
      typeof dimension.name !== "string" ||
      typeof dimension.nameLookupAllowed !== "boolean" ||
      dimension.referenceMode !== "symbolic"
    )
      throw new Error("Invalid authorized metadata context.");
    return {
      dimensionId: dimension.dimensionId,
      name: dimension.name,
      nameLookupAllowed: dimension.nameLookupAllowed,
    };
  });
  return {
    dimensions,
    cubeGrainAvailable: metadata.cubeGrainAvailable === true,
    authoringContract,
  };
}

/** Grain names come from the authorized bootstrap; object references bind later. */
export function authoringCompletions(
  value: unknown,
  scope: Scope,
  catalog: ApplicationCatalog,
): PythonCompletionDescriptor[] {
  const { dimensions, authoringContract } = authorizedAuthoringContext(
    value,
    scope,
    catalog,
  );
  const completions: PythonCompletionDescriptor[] = [];
  const reference =
    record(authoringContract?.references)?.pythonAuthoring ||
    "/documentation/architecture/python-authoring/";
  if (typeof reference !== "string")
    throw new Error("Invalid authorized authoring contract.");
  for (const dimension of dimensions) {
    const lookup = dimension.nameLookupAllowed
      ? dimension.name
      : dimension.dimensionId;
    const expression = `context.app.dimension(${JSON.stringify(lookup)})`;
    completions.push({
      label: dimension.name,
      insertText: expression,
      kind: "field",
      detail: "Application dimension",
      referenceUrl: reference,
    });
  }
  return completions;
}

export type PythonEnvironmentBinding = {
  environmentId: string;
  environmentStateToken: string;
};

/** Method availability comes from the selected immutable SDK, never metadata. */
export function environmentAuthoringCompletions(
  value: unknown,
  binding: PythonEnvironmentBinding,
): PythonCompletionDescriptor[] {
  const envelope = record(value);
  if (
    !envelope ||
    envelope.environmentId !== binding.environmentId ||
    envelope.environmentStateToken !== binding.environmentStateToken
  )
    throw new Error("Python environment suggestions are stale.");
  if (envelope.available === false && envelope.inventory === null) return [];
  const inventory = record(envelope.inventory);
  const classes = record(inventory?.classes);
  const dimension = record(classes?.Dimension);
  const members = record(dimension?.members);
  if (
    envelope.available !== true ||
    inventory?.format !== "openepm-sdk-authoring-inventory-v1" ||
    typeof inventory.digest !== "string" ||
    !/^[a-f0-9]{64}$/.test(inventory.digest) ||
    typeof inventory.sourceDigest !== "string" ||
    !/^[a-f0-9]{64}$/.test(inventory.sourceDigest) ||
    !classes ||
    Object.keys(classes).length > 128 ||
    !members ||
    Object.keys(members).length > 128
  )
    throw new Error("Invalid Python environment suggestions.");
  const result: PythonCompletionDescriptor[] = [];
  for (const [name, value] of Object.entries(members)) {
    const member = record(value);
    if (
      !/^[A-Za-z][A-Za-z0-9_]{0,99}$/.test(name) ||
      !member ||
      !["method", "class", "static", "property"].includes(
        String(member.kind),
      ) ||
      typeof member.documentation !== "string" ||
      member.documentation.length > 512 ||
      (member.kind !== "property" &&
        (typeof member.signature !== "string" ||
          member.signature.length > 4096))
    )
      throw new Error("Invalid Python environment suggestions.");
    if (member.kind === "property") continue;
    result.push({
      label: name,
      insertText: name,
      kind: "function",
      detail: `Dimension.${name}${member.signature}`,
      documentation: member.documentation,
    });
  }
  return result;
}

export function buildIsPending(build: PythonBuildStatus) {
  return ["accepted", "ready", "running", "cancel_requested"].includes(
    build.status,
  );
}

/** Presentation only. Build state, currentness and activation authority remain separate. */
export function pythonBuildStatusLabel(build: PythonBuildStatus): string {
  switch (build.status) {
    case "accepted":
    case "ready":
      return "queued";
    case "sealed":
      return build.purpose === "Validation" ? "passed" : "complete";
    case "cancel_requested":
      return "cancellation requested";
    case "running":
    case "failed":
    case "cancelled":
    case "expired":
      return build.status;
    default:
      return "status unavailable";
  }
}
