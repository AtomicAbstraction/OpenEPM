import {
  useMetadataMutationRecovery,
  type MetadataMutationRecord,
} from "./metadata-mutation-recovery";
import type { ApplicationCatalog, ApplicationSummary } from "./types";

const creationRefusals = new Set([
  "APPLICATION_ACTION_REQUIRED",
  "DIMENSION_ID_RETIRED",
  "MODEL_ROLE_ALREADY_ACTIVE",
  "POPULATED_AXIS_REBUILD_REQUIRED",
  "ACTIVE_DIMENSION_REQUIRED",
]);

export function useMetadataCreationRecovery<
  Details extends {
    actorId: string;
    metadataRevision: number;
  },
>(
  app: ApplicationSummary | undefined,
  catalog: ApplicationCatalog | null,
  context: string,
  kind: "dimension" | "member",
  onRecorded: (details: Details, source: MetadataMutationRecord) => void,
  dimensionId = "",
) {
  return useMetadataMutationRecovery(
    app,
    catalog,
    context,
    {
      editor: `metadata-${kind}-create-request:${dimensionId}`,
      pendingLabel: `${kind === "dimension" ? "Dimension" : "Member"} creation with an unconfirmed outcome`,
      functions: [`metadata.${kind}.create`],
      subject: `${kind} creation`,
      closePrompt: `Close this expired ${kind} creation request and return to its draft?`,
      refuses: (code) => creationRefusals.has(code),
    },
    onRecorded,
  );
}
