import type { ApplicationCatalog, ApplicationSummary } from "./types";

/** Presentation ownership only; current reads still establish available records. */
export function metadataViewOwner(
  app: ApplicationSummary | undefined,
  catalog: ApplicationCatalog | null,
  dimensionId: string,
  hierarchyId = "",
) {
  return JSON.stringify([
    app?.workspaceId,
    app?.applicationId,
    // This context owns preferences only. A catalogue without it retains the
    // stricter read-context behavior; no read token is reinterpreted.
    catalog?.metadataViewContext ?? catalog?.accessContext,
    catalog?.applicationAccess.issuer,
    catalog?.applicationAccess.subjectId,
    catalog?.applicationAccess.role,
    catalog?.applicationAccess.workspaceAdministrator,
    catalog?.revisions.security,
    catalog?.revisions.capability,
    catalog?.applicationAccess.authorizationModel,
    catalog?.revisions.policy,
    catalog?.revisions.schemaEpoch,
    catalog &&
      Object.keys(catalog.functions)
        .filter((name) => name.startsWith("metadata."))
        .sort(),
    dimensionId,
    hierarchyId,
  ]);
}
