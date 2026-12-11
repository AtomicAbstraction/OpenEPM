import type { ApplicationSummary } from "./types";

export const metadataModelRoles = [
  "Custom",
  "Account",
  "Entity",
  "Scenario",
  "DataType",
  "Period",
  "Year",
  "View",
  "Value",
  "ICP",
  "Currency",
];

export function validMetadataText(value: string) {
  return Boolean(
    value &&
      value === value.trim() &&
      metadataTextProblem(value, 200) === null &&
      ![...value].some((character) => character.charCodeAt(0) < 32),
  );
}

export const metadataCreateBody = (
  app: ApplicationSummary,
  kind: "dimension" | "member",
  args: Record<string, unknown>,
  idempotencyKey: string,
) => ({
  workspaceId: app.workspaceId,
  applicationId: app.applicationId,
  confirmed: true,
  idempotencyKey,
  program: {
    languageVersion: 2,
    function: `metadata.${kind}.create`,
    arguments: args,
  },
});

/** Count the same Unicode code points as the fixed metadata contract. */
export function metadataTextProblem(
  value: string,
  limit: number,
): string | null {
  const length = Array.from(value).length;
  if (length > limit) return `${length} characters; use ${limit} or fewer.`;
  if (/[\u0000\uD800-\uDFFF]/u.test(value))
    return "Remove the invalid character.";
  return null;
}

export function validMetadataDescription(value: string, limit: number) {
  // Description length is checked before the core trims its stored value.
  return metadataTextProblem(value, limit) === null;
}
