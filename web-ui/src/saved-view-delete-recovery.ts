import { isDefiniteEffectRefusal, type AdmittedEffectPacket } from "./api";
import { canonicalProgramDigest } from "./canonical-program-digest";
import { useGovernedEffectRecovery } from "./governed-effect-recovery";
import { receiptForActorAfterRevision } from "./ReceiptInspector";
import type { ApplicationCatalog, Scope } from "./types";

const functionName = "grid.definition.delete";
export type ViewDeletion = {
  gridId: string;
  stateToken: string;
  name: string;
  issuer: string;
  actorId: string;
  previousCommit: number;
  authoringVersion: number;
  viewGeneration: number;
  componentInstance: string;
};
type Original = { packet: AdmittedEffectPacket; details: ViewDeletion };

function exactReply(value: unknown, { packet, details }: Original) {
  const reply = value as {
    languageVersion?: unknown;
    function?: unknown;
    result?: { operationId?: unknown; gridId?: unknown; status?: unknown };
  } | null;
  return reply?.languageVersion === 2 &&
    reply.function === functionName &&
    reply.result?.operationId === packet.body.idempotencyKey &&
    reply.result.gridId === details.gridId &&
    reply.result.status === "Deleted"
    ? ("Deleted" as const)
    : null;
}

async function exactReceipt(value: unknown, { packet, details }: Original) {
  const body = packet.body;
  const receipt = receiptForActorAfterRevision(
    value,
    body.idempotencyKey,
    details.actorId,
    details.previousCommit,
  );
  // The safe receipt omits the grid ID. Its command digest binds the complete
  // original program, including target/state token, application and identity.
  return receipt?.outcome.status === "Deleted" &&
    receipt.commandDigest ===
      (await canonicalProgramDigest({
        scope: [body.workspaceId, body.applicationId],
        identity: [details.issuer, details.actorId],
        program: body.program,
      }))
    ? ("Deleted" as const)
    : null;
}

const refusalCodes = new Set([
  "APPLICATION_ACTION_REQUIRED",
  "APPLICATION_GRANT_REQUIRED",
  "APPLICATION_UNAVAILABLE",
  "APPLICATION_NOT_WRITABLE",
  "WORKSPACE_UNAVAILABLE",
  "WORKSPACE_NOT_WRITABLE",
  "METADATA_ACTION_CONFIRMATION_REQUIRED",
  "OPERATION_ADMISSION_EXPIRED",
  "OPERATION_ADMISSION_MISMATCH",
  "SAVED_GRID_NOT_FOUND",
  "SAVED_GRID_STATE_CONFLICT",
  "SAVED_GRID_SCOPE_UNAVAILABLE",
  "SAVED_GRID_AUTHORIZATION_STALE",
  "SAVED_GRID_AUTHORIZATION_SCOPE_IN_USE",
  "SAVED_GRID_ARGUMENTS_INVALID",
  "SAVED_GRID_STATE_TOKEN_INVALID",
]);

export function useSavedViewDeleteRecovery(
  scope: Scope | undefined,
  catalog: ApplicationCatalog | null,
  context: string,
  subject: string,
  onRecorded: (change: ViewDeletion) => void,
) {
  // Group-assigned receipt reads currently support planning-policy receipts,
  // not view deletions. Use exact replay there; do not expand read authority.
  const receiptSupported = Boolean(
    catalog?.functions["application.operation.receipt.read"] &&
      catalog.applicationAccess.authorizationModel !== "group_assignments",
  );
  const recovery = useGovernedEffectRecovery(
    scope,
    catalog
      ? {
          ...catalog,
          applicationAccess: {
            ...catalog.applicationAccess,
            subjectId: catalog.applicationAccess.subjectId || subject,
          },
        }
      : null,
    context,
    {
      path: "/api/metadata-action",
      tool: "execute_v2_metadata_program",
      editor: "grid-view-delete-recovery",
      pendingLabel: "Saved-view deletion with an unconfirmed outcome",
      subject: "view deletion",
      functions: [functionName],
      closePrompt:
        "Close this unconfirmed deletion? Check the current saved views before starting another change.",
      initialRefusal: (reason) => isDefiniteEffectRefusal(reason, refusalCodes),
      result: exactReply,
      ...(receiptSupported ? { receiptResult: exactReceipt } : {}),
    },
    onRecorded,
  );
  const messages: Record<string, string> = {
    SAVED_GRID_STATE_CONFLICT:
      "This saved view changed. Refresh the list before deleting it.",
    SAVED_GRID_NOT_FOUND:
      "This saved view is no longer available. Refresh the list.",
    SAVED_GRID_AUTHORIZATION_SCOPE_IN_USE:
      "This view is used by an access scope. Remove that reference before deleting the view.",
  };
  return {
    ...recovery,
    message: messages[recovery.message] || recovery.message,
  };
}
