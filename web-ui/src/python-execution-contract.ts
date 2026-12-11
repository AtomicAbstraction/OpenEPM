import type { PythonBuildStatus } from "./python-authoring";
import type { ApplicationSummary, ApplicationCatalog } from "./types";
import type { AdmittedEffectPacket } from "./api";

/** Historical inspection selects the original native record, without admitting
 * or dispatching another effect. The retained packet owns all reference fields. */
export function pythonOriginalRequestReadBody(packet: AdmittedEffectPacket) {
  return {
    workspaceId: packet.body.workspaceId,
    applicationId: packet.body.applicationId,
    action: "read",
    originalRequest: {
      program: structuredClone(packet.body.program),
      idempotencyKey: packet.body.idempotencyKey,
    },
  };
}

export function pythonBuildRequestBody(
  app: ApplicationSummary,
  catalog: ApplicationCatalog,
  program: { programId: string; sourceToken: string },
  parameters: Record<string, unknown>,
  delegationId: string,
  delegationStateToken: string,
  idempotencyKey: string,
) {
  return {
    workspaceId: app.workspaceId,
    applicationId: app.applicationId,
    action: "request",
    idempotencyKey,
    confirmed: true,
    program: {
      languageVersion: 2,
      function: "python.program.build",
      arguments: {
        programId: program.programId,
        programSourceToken: program.sourceToken,
        parameters,
        expectedMetadataRevision: catalog.revisions.metadata,
        expectedPolicyRevision: catalog.revisions.policy,
        expectedSchemaEpoch: catalog.revisions.schemaEpoch,
        delegationId,
        delegationStateToken,
        scheduleId: null,
        scheduleStateToken: null,
      },
    },
  };
}

export function pythonRunRequestBody(
  app: ApplicationSummary,
  buildId: string,
  idempotencyKey: string,
) {
  return {
    workspaceId: app.workspaceId,
    applicationId: app.applicationId,
    action: "request",
    idempotencyKey,
    confirmed: true,
    program: {
      languageVersion: 2,
      function: "python.program.run",
      arguments: { buildId },
    },
  };
}

export type PythonPlanBuild = PythonBuildStatus & { planDigest?: string };
export const planBuildStopped = (value: PythonPlanBuild) =>
  ["expired", "failed", "cancelled"].includes(value.status);

/** One Plan identity/status validator for execution and historical inspection. */
export function exactPlanBuild(
  value: PythonPlanBuild,
  prior?: PythonPlanBuild,
): PythonPlanBuild {
  if (!value || value.purpose !== "Plan")
    throw new Error("Run requires a Plan build.");
  if (
    typeof value.buildId !== "string" ||
    !/^[a-f0-9]{32}$/.test(value.buildId) ||
    ![
      "accepted",
      "ready",
      "running",
      "cancel_requested",
      "sealed",
      "expired",
      "failed",
      "cancelled",
    ].includes(value.status) ||
    (value.status === "sealed" &&
      !/^[a-f0-9]{64}$/.test(value.planDigest || "")) ||
    (prior &&
      (value.buildId !== prior.buildId ||
        (prior.planDigest && value.planDigest !== prior.planDigest) ||
        (planBuildStopped(prior) && value.status !== prior.status)))
  )
    throw new Error(
      "The worker returned an invalid or different build identity or purpose.",
    );
  return value;
}
