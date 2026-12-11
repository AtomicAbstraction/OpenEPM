import { useEffect, useRef } from "react";
import { ApiError, type AdmittedEffectPacket } from "./api";
import { useGovernedEffectRecovery } from "./governed-effect-recovery";
import { focusWhenInteractive } from "./MetadataReceiptRecovery";
import type { ApplicationCatalog, Scope } from "./types";
import "./attribute-recovery.css";

export type AttributeAttempt = {
  kind?: "single" | "batch";
  metadataRevision: number;
  commitRevision: number;
};
// Each explicit new save gets a fresh admission. Unknown outcomes replay the
// retained signed packet through useGovernedEffectRecovery, never this builder.
export function attributeChange(
  scope: Scope,
  functionName:
    | "metadata.attribute-value.set"
    | "metadata.attribute-values.patch"
    | "metadata.attribute-definition.create"
    | "metadata.attribute-definition.update"
    | "metadata.attribute-definition.status.set",
  arguments_: Record<string, unknown>,
) {
  return {
    workspaceId: scope.workspaceId,
    applicationId: scope.applicationId,
    confirmed: true,
    idempotencyKey: `attribute-value-${crypto.randomUUID()}`,
    program: {
      languageVersion: 2,
      function: functionName,
      arguments: arguments_,
    },
  };
}

const functions = [
  "metadata.attribute-value.set",
  "metadata.attribute-values.patch",
  "metadata.attribute-definition.create",
  "metadata.attribute-definition.update",
  "metadata.attribute-definition.status.set",
];
const refusals = new Set([
  "STALE_METADATA_REVISION",
  "APPLICATION_NOT_WRITABLE",
  "APPLICATION_GRANT_REQUIRED",
  "APPLICATION_ACTION_REQUIRED",
  "OPERATION_ADMISSION_MISMATCH",
  "OPERATION_ADMISSION_EXPIRED",
  "ACTIVE_ATTRIBUTE_DEFINITION_REQUIRED",
  "ACTIVE_ATTRIBUTE_OBJECT_REQUIRED",
  "ATTRIBUTE_VALUES_UNCHANGED",
  "ATTRIBUTE_VALUE_UNCHANGED",
  "ATTRIBUTE_TEXT_INVALID",
  "ATTRIBUTE_ID_INVALID",
  "ATTRIBUTE_VALUE_CHOICE_INVALID",
  "ATTRIBUTE_VALUE_DECIMAL_STRING_REQUIRED",
  "ATTRIBUTE_VALUE_BELOW_MINIMUM",
  "ATTRIBUTE_VALUE_ABOVE_MAXIMUM",
  "ATTRIBUTE_REFERENCE_MEMBER_UNAVAILABLE",
  "ATTRIBUTE_VALUE_TYPE_INVALID",
  "ATTRIBUTE_PATCH_ROWS_INVALID",
  "ATTRIBUTE_PATCH_ROW_INVALID",
  "ATTRIBUTE_PATCH_OBJECT_DUPLICATE",
  "ATTRIBUTE_PATCH_DEFINITIONS_INVALID",
  "ATTRIBUTE_PATCH_VALUE_LIMIT",
  "ATTRIBUTE_PATCH_BYTES_LIMIT",
  "ATTRIBUTE_VALUE_BOOLEAN_INVALID",
  "ATTRIBUTE_VALUE_DECIMAL_INVALID",
  "ATTRIBUTE_SCOPE_INVALID",
  "ATTRIBUTE_DIMENSION_CONTEXT_FORBIDDEN",
  "ATTRIBUTE_PROGRAM_INVALID",
  "ATTRIBUTE_CONSTRAINTS_INVALID",
  "ATTRIBUTE_ALLOWED_VALUES_INVALID",
  "ATTRIBUTE_REFERENCE_DIMENSION_INVALID",
  "ATTRIBUTE_MAXIMUM_LENGTH_INVALID",
  "ATTRIBUTE_DECIMAL_BOUND_INVALID",
  "ATTRIBUTE_DECIMAL_RANGE_INVALID",
  "ATTRIBUTE_STATE_TOKEN_INVALID",
  "ATTRIBUTE_STATUS_INVALID",
  "ATTRIBUTE_DEFINITION_EXISTS",
  "ATTRIBUTE_DISPLAY_NAME_EXISTS",
  "ATTRIBUTE_DEFINITION_LIMIT",
  "ACTIVE_DIMENSION_REQUIRED",
  "ATTRIBUTE_REFERENCE_DIMENSION_UNAVAILABLE",
  "ATTRIBUTE_DEFINITION_UNAVAILABLE",
  "STALE_ATTRIBUTE_STATE_TOKEN",
  "ATTRIBUTE_DEFINITION_IN_USE_TYPE_IMMUTABLE",
  "ATTRIBUTE_STATUS_UNCHANGED",
  "ATTRIBUTE_DEFINITION_IN_USE",
]);
const digest = (value: unknown) =>
  typeof value === "string" && /^[0-9a-f]{64}$/.test(value);

export function useAttributeRecovery<
  Attempt extends AttributeAttempt = AttributeAttempt,
>(
  scope: Scope | undefined,
  catalog: ApplicationCatalog | null,
  context: string,
  editor: string,
  onRecorded: (details: Attempt) => void,
) {
  return useGovernedEffectRecovery<Attempt, true>(
    scope,
    catalog,
    context,
    {
      path: "/api/metadata-action",
      tool: "execute_v2_metadata_program",
      editor,
      functions,
      pendingLabel: "Unconfirmed attribute save",
      subject: "attribute save",
      closePrompt:
        "Close recovery of this unconfirmed save? Your proposed changes stay in the editor. Read the current state before reviewing another save.",
      initialRefusal: (reason) =>
        reason instanceof ApiError &&
        reason.retryable !== true &&
        ((reason.status === 413 && reason.code === "REQUEST_TOO_LARGE") ||
          ([400, 403, 409, 422].includes(reason.status) &&
            refusals.has(reason.code))),
      result: (
        value: unknown,
        { packet, details }: { packet: AdmittedEffectPacket; details: Attempt },
      ) => {
        const reply = value as {
          languageVersion?: unknown;
          function?: unknown;
          result?: Record<string, unknown>;
        } | null;
        const result = reply?.result;
        const functionName = packet.body.program.function;
        return reply?.languageVersion === 2 &&
          reply.function === functionName &&
          result !== undefined &&
          result !== null &&
          result.function === functionName &&
          result.operationId === packet.body.idempotencyKey &&
          result.metadataRevision === details.metadataRevision + 1 &&
          Number.isSafeInteger(result.committedRevision) &&
          Number(result.committedRevision) > details.commitRevision &&
          Number(result.committedRevision) >= Number(result.metadataRevision) &&
          digest(result.payloadDigest) &&
          digest(result.impactDigest) &&
          digest(
            result[
              functionName === "metadata.attribute-values.patch"
                ? "contentDigest"
                : "stateToken"
            ],
          ) &&
          typeof result.duplicate === "boolean"
          ? true
          : null;
      },
    },
    onRecorded,
  );
}

export function AttributeSaveRecovery({
  recovery,
  onClose,
  onRefresh,
  refreshBusy = false,
}: {
  recovery: Pick<
    ReturnType<typeof useAttributeRecovery>,
    | "pending"
    | "busy"
    | "activity"
    | "message"
    | "refusalCode"
    | "retryReady"
    | "retry"
    | "canCloseRecovery"
    | "review"
    | "copyOriginal"
  >;
  onClose: () => void;
  onRefresh?: () => void;
  refreshBusy?: boolean;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (recovery.pending && !recovery.busy)
      return focusWhenInteractive(heading.current);
  }, [recovery.pending, recovery.busy]);
  if (recovery.activity === "submitting")
    return (
      <p className="context-note" role="status">
        Saving attribute changes…
      </p>
    );
  if (!recovery.pending)
    return recovery.message ? (
      <div className="attribute-save-feedback">
        <p className="inline-error" role="alert">
          {recovery.refusalCode === "STALE_METADATA_REVISION"
            ? "The model changed before this save. Your edits are still here."
            : recovery.message}
        </p>
        {recovery.refusalCode === "STALE_METADATA_REVISION" && onRefresh && (
          <button
            type="button"
            disabled={refreshBusy || recovery.busy}
            onClick={onRefresh}
          >
            {refreshBusy ? "Loading current values…" : "Load current values"}
          </button>
        )}
      </div>
    ) : null;
  return (
    <section
      className="attribute-save-recovery"
      aria-label="Attribute save status"
    >
      <h4 ref={heading} tabIndex={-1}>
        Save awaiting confirmation
      </h4>
      <p role="status">
        {recovery.activity === "retrying"
          ? "Retrying the original save…"
          : recovery.message ||
            "Check the original save before making another change."}
      </p>
      <button
        type="button"
        disabled={recovery.busy || !recovery.retryReady}
        onClick={() => void recovery.retry()}
      >
        Retry original save
      </button>
      {recovery.canCloseRecovery && (
        <button type="button" disabled={recovery.busy} onClick={onClose}>
          Close unconfirmed save
        </button>
      )}
      <details>
        <summary>Request details</summary>
        <button
          type="button"
          disabled={recovery.busy || !recovery.review}
          onClick={() => void recovery.copyOriginal()}
        >
          Copy original request for MCP
        </button>
      </details>
    </section>
  );
}
