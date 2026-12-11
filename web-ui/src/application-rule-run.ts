import type { AdmittedEffectPacket } from "./api";
import {
  canonicalProgramDigest as ruleValueDigest,
  canonicalProgramJson as canonical,
} from "./canonical-program-digest";
import { exactWorkflowOutcome, type WorkflowOutcome } from "./workflow-outcome";

export { ruleValueDigest };

export type RuleRunRequest = {
  workspaceId: string;
  applicationId: string;
  program: {
    languageVersion: number;
    function: string;
    arguments: {
      ruleId: string;
      bindings: Record<string, unknown>;
      expectedStateToken: string;
      expectedProgramDigest: string;
    };
  };
  idempotencyKey: string;
  confirmed: boolean;
};
export type RuleRunPacket = AdmittedEffectPacket & { body: RuleRunRequest };
export type RuleMemberListPin = {
  parameter: string;
  dimensionId: string;
  listId: string;
  stateToken: string;
  canonicalDigest: string;
  memberIdsDigest: string;
  resolutionDigest: string;
  parameters: Record<string, unknown>;
  metadataRevision: number;
  memberCount: number;
};
export type RuleRunOutcome = WorkflowOutcome & {
  errorCode?: string;
  ruleId: string;
  stateToken: string;
  bindings: Record<string, unknown>;
  bindingDigest: string;
  argumentsDigest: string;
  memberListPins?: RuleMemberListPin[];
  publishedRule?: { ruleId: string; stateToken: string; programDigest: string };
  sealedPlanDigest?: string;
  freshness?: { current: boolean; staleReasons: string[] };
  lineage?: Array<{
    ordinal: number;
    unitName: string;
    function: string;
    jobId: string | null;
    jobStatus: string;
    committed: boolean;
    receiptId: string | null;
    receiptRevision: number | null;
    errorCode?: string | null;
  }>;
};

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
const digest = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const identifier = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(value);

/** Acknowledgement and lineage are distinct native projections. The sealed
 * plan digest is not the source's compiled program digest. Normalized returned
 * bindings can differ from the original Decimal spelling without changing it. */
async function validateRuleRun(
  value: unknown,
  prior?: RuleRunOutcome,
  lineage = false,
): Promise<RuleRunOutcome> {
  if (!object(value))
    throw new Error("The server returned an invalid rule workflow.");
  const run = exactWorkflowOutcome(value as RuleRunOutcome, prior);
  if (
    run.errorCode !== undefined &&
    (typeof run.errorCode !== "string" ||
      run.errorCode.length === 0 ||
      run.errorCode.length > 200)
  )
    throw new Error("The server returned an invalid rule failure.");
  if (
    !identifier(run.ruleId) ||
    !digest(run.stateToken) ||
    !object(run.bindings) ||
    !digest(run.bindingDigest) ||
    !digest(run.argumentsDigest) ||
    run.bindingDigest !== (await ruleValueDigest(run.bindings)) ||
    (prior &&
      (run.ruleId !== prior.ruleId ||
        run.stateToken !== prior.stateToken ||
        run.argumentsDigest !== prior.argumentsDigest ||
        run.bindingDigest !== prior.bindingDigest))
  )
    throw new Error(
      "Run returned a different rule, definition or parameter identity.",
    );
  if (
    run.memberListPins !== undefined &&
    (!Array.isArray(run.memberListPins) ||
      run.memberListPins.some(
        (pin) =>
          !object(pin) ||
          !identifier(pin.parameter) ||
          !identifier(pin.dimensionId) ||
          !identifier(pin.listId) ||
          !digest(pin.stateToken) ||
          !digest(pin.canonicalDigest) ||
          !digest(pin.memberIdsDigest) ||
          !digest(pin.resolutionDigest) ||
          !object(pin.parameters) ||
          !Number.isSafeInteger(pin.metadataRevision) ||
          Number(pin.metadataRevision) < 0 ||
          !Number.isSafeInteger(pin.memberCount) ||
          Number(pin.memberCount) < 0 ||
          !Object.hasOwn(run.bindings, pin.parameter) ||
          !object(run.bindings[pin.parameter]) ||
          (run.bindings[pin.parameter] as Record<string, unknown>).listId !==
            pin.listId ||
          !object(
            (run.bindings[pin.parameter] as Record<string, unknown>).parameters,
          ) ||
          canonical(
            (run.bindings[pin.parameter] as Record<string, unknown>).parameters,
          ) !== canonical(pin.parameters),
      ) ||
      new Set(run.memberListPins.map((pin) => pin.parameter)).size !==
        run.memberListPins.length)
  )
    throw new Error("Run returned invalid member-list resolution pins.");
  if (
    prior &&
    canonical(run.memberListPins ?? []) !==
      canonical(prior.memberListPins ?? [])
  )
    throw new Error("Run returned different member-list resolution pins.");
  if (
    lineage &&
    (run.publishedRule?.ruleId !== run.ruleId ||
      run.publishedRule?.stateToken !== run.stateToken ||
      !digest(run.publishedRule?.programDigest) ||
      run.sealedPlanDigest !== run.planDigest ||
      !object(run.freshness) ||
      typeof run.freshness.current !== "boolean" ||
      !Array.isArray(run.freshness.staleReasons) ||
      run.freshness.staleReasons.some((reason) => typeof reason !== "string"))
  )
    throw new Error(
      "Status returned a different original rule or invalid lineage identity.",
    );
  if (lineage) {
    const chain = value.lineage;
    if (
      !Array.isArray(chain) ||
      chain.length !== run.unitCount ||
      typeof value.lineageComplete !== "boolean" ||
      (run.status === "published" && value.lineageComplete !== true) ||
      chain.some((item, index) => {
        if (
          !object(item) ||
          item.ordinal !== index + 1 ||
          typeof item.unitName !== "string" ||
          typeof item.function !== "string" ||
          typeof item.jobStatus !== "string" ||
          typeof item.committed !== "boolean" ||
          (item.errorCode != null && typeof item.errorCode !== "string") ||
          (item.jobId !== null && !identifier(item.jobId)) ||
          (item.receiptRevision !== null &&
            (!Number.isSafeInteger(item.receiptRevision) ||
              Number(item.receiptRevision) < 1)) ||
          (item.receiptId !== null && !identifier(item.receiptId))
        )
          return true;
        const checkpoint = run.checkpoints[index];
        return (
          item.committed !== Boolean(checkpoint?.committed) ||
          (checkpoint && item.jobId !== checkpoint.jobId) ||
          (item.committed &&
            (item.receiptId !== checkpoint?.receiptId ||
              item.receiptId !== item.jobId ||
              item.receiptRevision === null ||
              item.jobStatus !== "published")) ||
          (run.status === "published" && !item.committed)
        );
      })
    )
      throw new Error(
        "Status returned incomplete or inconsistent workflow receipt lineage.",
      );
  }
  return lineage ? run : { ...run, lineage: undefined };
}

/** Inspect an existing authorized run without manufacturing an original request.
 * Normalized bindings are verified; the original spelling's digest stays opaque. */
export async function exactRuleRunRead(
  value: unknown,
  workflowId: string,
  prior?: RuleRunOutcome,
): Promise<RuleRunOutcome> {
  const run = await validateRuleRun(value, prior, true);
  if (run.workflowId !== workflowId)
    throw new Error("The rule result does not match the selected run.");
  return run;
}

export async function exactRuleRunOutcome(
  value: unknown,
  packet: RuleRunPacket,
  prior?: RuleRunOutcome,
  lineage = false,
): Promise<RuleRunOutcome> {
  const run = await validateRuleRun(value, prior, lineage);
  const expected = packet.body.program.arguments;
  if (
    run.ruleId !== expected.ruleId ||
    run.stateToken !== expected.expectedStateToken ||
    run.argumentsDigest !==
      (await ruleValueDigest({
        ruleId: expected.ruleId,
        bindings: expected.bindings,
      }))
  )
    throw new Error(
      "Run returned a different rule, definition or parameter identity.",
    );
  if (
    lineage &&
    run.publishedRule?.programDigest !== expected.expectedProgramDigest
  )
    throw new Error(
      "Status returned a different original rule or invalid lineage identity.",
    );
  return run;
}
