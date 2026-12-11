import { request } from "./api";
import { collectAllContinuations } from "./continuation";
import type { ApplicationSummary } from "./types";

// Source discovery is an authoring contract. It does not establish that the
// compiled rule is executable or that its targets are writable by this reader.
export type RuleSourceReference = {
  programId: string;
  sourceToken: string;
  sourceDigest: string;
};
export type RuleSourceSummary = RuleSourceReference & {
  stateToken: string;
  status: "Active" | "Inactive";
  declaredOutput: { kind: "ApplicationRule"; definitionId: string };
  validation?: { status: string } | null;
};
export function isRuleSourceSummary(
  value: unknown,
): value is RuleSourceSummary {
  if (!value || typeof value !== "object") return false;
  const source = value as RuleSourceSummary;
  return (
    typeof source.programId === "string" &&
    /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(source.programId) &&
    [source.stateToken, source.sourceToken, source.sourceDigest].every(
      (token) => typeof token === "string" && /^[a-f0-9]{64}$/.test(token),
    ) &&
    ["Active", "Inactive"].includes(source.status) &&
    source.declaredOutput?.kind === "ApplicationRule" &&
    typeof source.declaredOutput.definitionId === "string" &&
    /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(
      source.declaredOutput.definitionId,
    )
  );
}
export async function collectRuleSources(
  app: ApplicationSummary,
  signal: AbortSignal,
) {
  return collectAllContinuations<
    { result: { programs: unknown[]; nextAfterProgramId: string | null } },
    RuleSourceSummary
  >({
    label: "Rule sources",
    readPage: (after) =>
      request(
        "/api/python-program",
        {
          workspaceId: app.workspaceId,
          applicationId: app.applicationId,
          program: {
            languageVersion: 2,
            function: "python.program.list",
            arguments: {
              limit: 100,
              ...(after ? { afterProgramId: after } : {}),
            },
          },
        },
        signal,
      ),
    rows: (page) =>
      page.result.programs.map((source) => {
        if (!isRuleSourceSummary(source))
          throw new Error("The rule source list is invalid.");
        return source;
      }),
    nextCursor: (page) => page.result.nextAfterProgramId,
    rowIdentity: (source) => source.programId,
  });
}
