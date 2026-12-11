import { useLayoutEffect, useRef, useState } from "react";
import { ApiError } from "./api";
import { useGovernedEffectRecovery } from "./governed-effect-recovery";
import { LayoutActivation } from "./LayoutActivation";
import {
  layoutReplacementRead,
  replacementStatuses,
} from "./layout-activation-contract";
import { useStableMutationIntentKey } from "./mutation-intent";
import type { ApplicationCatalog, Scope } from "./types";

export const layoutReplacementRequest =
  "metadata.layout.populated.replace.request";
const maxRequestBytes = 10_000_000;
const signedAdmissionLength = 94;

export type ReviewedLayoutReplacement = {
  dimensionName: string;
  plan: Record<string, unknown>;
  preview: {
    planDigest: string;
    previewDigest: string;
    impact: { coordinates: number };
  };
  dependencyDecisions: {
    kind: "rule" | "publication";
    id: string;
    decision: "Invalidate" | "Rebuild";
  }[];
  expectedDependencyDigest: string;
};

type Status = (typeof replacementStatuses)[number];
type Acknowledgement = {
  requestId: string;
  targetGenerationId: string;
  status: Status;
};
type RequestDetails = {
  dimensionName: string;
  planDigest: string;
  previewDigest: string;
  coordinateCount: number;
};
const definitiveRefusals = new Set([
  "APPLICATION_PROGRAM_INVALID",
  "APPLICATION_NOT_WRITABLE",
  "OPERATION_ADMISSION_REQUIRED",
  "OPERATION_ADMISSION_MISMATCH",
  "METADATA_ACTION_CONFIRMATION_REQUIRED",
  "REQUEST_TOO_LARGE",
  "STALE_LAYOUT_PINS",
  "STALE_LAYOUT_DEPENDENCIES",
  "LAYOUT_CHANGED_DURING_PREVIEW",
  "LAYOUT_PREVIEW_AUTHORIZATION_CHANGED",
  "LAYOUT_REPLACEMENT_AUTHORIZATION_SCOPE_CHANGED",
  "LAYOUT_REPLACEMENT_PREVIEW_MISMATCH",
  "LAYOUT_REPLACEMENT_IDEMPOTENCY_CONFLICT",
  "LAYOUT_SOURCE_INVENTORY_STALE",
  "LAYOUT_DEPENDENCY_INVENTORY_MISMATCH",
  "LAYOUT_DEPENDENCY_COMPATIBILITY_UNPROVEN",
  "LAYOUT_DEPENDENCY_CERTIFICATE_LIMIT",
  "LAYOUT_DEPENDENCY_LIMIT",
  "LAYOUT_REPLACEMENT_DEPENDENCY_DECISIONS_INVALID",
  "LAYOUT_REVIEWED_DEPENDENCY_DIGEST_INVALID",
]);

function isStatus(value: unknown): value is Status {
  return (
    typeof value === "string" &&
    replacementStatuses.some((status) => status === value)
  );
}

function acknowledgement(value: unknown): Acknowledgement | null {
  const reply = value as {
    languageVersion?: unknown;
    function?: unknown;
    result?: Partial<Acknowledgement> & { duplicate?: unknown };
  } | null;
  const result = reply?.result;
  if (
    reply?.languageVersion !== 2 ||
    reply.function !== layoutReplacementRequest ||
    !result ||
    typeof result.duplicate !== "boolean" ||
    typeof result.requestId !== "string" ||
    !/^[0-9a-f]{32}$/.test(result.requestId) ||
    typeof result.targetGenerationId !== "string" ||
    !/^[0-9a-f]{32}$/.test(result.targetGenerationId) ||
    !isStatus(result.status) ||
    (!result.duplicate && result.status !== "Accepted")
  )
    return null;
  return {
    requestId: result.requestId,
    targetGenerationId: result.targetGenerationId,
    status: result.status,
  };
}

const protocol = {
  path: "/api/metadata-action",
  tool: "execute_v2_metadata_program",
  editor: "metadata-layout-replacement-effect",
  pendingLabel: "Layout replacement with an unconfirmed outcome",
  functions: [layoutReplacementRequest],
  subject: "layout replacement",
  closePrompt:
    "Close this unconfirmed request? Check layout replacement builds in Activity before preparing another request.",
  initialRefusal(reason: unknown) {
    return (
      reason instanceof ApiError &&
      (reason.kind === "authorization" ||
        ([400, 409, 413, 422].includes(reason.status) &&
          definitiveRefusals.has(reason.code)))
    );
  },
  result: acknowledgement,
};

export function useLayoutReplacementRequest(
  scope: Scope | undefined,
  catalog: ApplicationCatalog | null,
) {
  const [savedRequest, setSavedRequest] = useState<{
    owner: string;
    details: RequestDetails;
    acknowledgement: Acknowledgement;
  }>();
  const [error, setError] = useState("");
  const owner = JSON.stringify([
    scope?.workspaceId,
    scope?.applicationId,
    catalog?.applicationAccess.issuer,
    catalog?.applicationAccess.subjectId,
  ]);
  const context = JSON.stringify([
    owner,
    catalog?.revisions,
    catalog?.applicationAccess.role,
  ]);
  const keyFor = useStableMutationIntentKey("layout-replacement");
  const recovery = useGovernedEffectRecovery<RequestDetails, Acknowledgement>(
    scope,
    catalog,
    context,
    protocol,
    (details, result) => {
      setSavedRequest({ owner, details, acknowledgement: result });
    },
  );
  const recorded =
    catalog?.functions[layoutReplacementRead] && savedRequest?.owner === owner
      ? savedRequest
      : undefined;
  const canSubmit = Boolean(
    scope &&
      catalog?.applicationAccess.subjectId &&
      catalog.functions[layoutReplacementRequest] &&
      catalog.functions[layoutReplacementRead],
  );

  useLayoutEffect(() => {
    setError("");
  }, [context]);

  function submit(intent: ReviewedLayoutReplacement) {
    if (!scope || !canSubmit || recorded || recovery.pending || recovery.busy)
      return;
    const {
      dimensionName,
      plan,
      preview,
      dependencyDecisions,
      expectedDependencyDigest,
    } = intent;
    const coordinateCount = preview.impact.coordinates;
    const details = {
      dimensionName,
      planDigest: preview.planDigest,
      previewDigest: preview.previewDigest,
      coordinateCount,
    };
    const idempotencyKey = keyFor([
      owner,
      preview.previewDigest,
      expectedDependencyDigest,
      dependencyDecisions,
    ]);
    const body = {
      workspaceId: scope.workspaceId,
      applicationId: scope.applicationId,
      confirmed: true,
      idempotencyKey,
      program: {
        languageVersion: 2,
        function: layoutReplacementRequest,
        arguments: {
          plan,
          preview,
          dependencyDecisions,
          expectedDependencyDigest,
          idempotencyKey,
        },
      },
    };
    setError("");
    const bytes = new TextEncoder().encode(
      JSON.stringify({
        ...body,
        idempotencyKey: "x".repeat(signedAdmissionLength),
      }),
    ).length;
    if (bytes > maxRequestBytes) {
      setError(
        "This mapping exceeds the browser request limit. Download it for your MCP client.",
      );
      return;
    }
    return recovery.submit(body, details);
  }

  return {
    ...recovery,
    canSubmit,
    recorded,
    context,
    message:
      error ||
      ([
        "STALE_LAYOUT_DEPENDENCIES",
        "STALE_LAYOUT_PINS",
        "LAYOUT_CHANGED_DURING_PREVIEW",
        "LAYOUT_SOURCE_INVENTORY_STALE",
      ].includes(recovery.message)
        ? "The model or its dependencies changed. Refresh the layout and review the replacement again."
        : recovery.message),
    submit,
    closeRecorded: () => setSavedRequest(undefined),
  };
}

export function LayoutReplacementRequestStatus({
  scope,
  catalog,
  operation,
  onClose,
  onActivated,
}: {
  scope: Scope | undefined;
  catalog: ApplicationCatalog | null;
  operation: ReturnType<typeof useLayoutReplacementRequest>;
  onClose: () => void;
  onActivated?: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const request = operation.recorded;
  useLayoutEffect(() => {
    heading.current?.focus();
  }, [request?.acknowledgement.requestId, operation.pending]);

  return (
    <section
      className="metadata-layout-review"
      aria-label="Layout replacement request"
    >
      <h3 ref={heading} tabIndex={-1}>
        {request
          ? `Adding ${request.details.dimensionName}`
          : "Layout replacement request"}
      </h3>
      {request ? (
        <>
          {scope && (
            <LayoutActivation
              scope={scope}
              catalog={catalog}
              replacementExpectation={request.details}
              onActivated={onActivated}
              target={{
                kind: "replacement",
                id: request.acknowledgement.requestId,
                generationId: request.acknowledgement.targetGenerationId,
              }}
            />
          )}
          <button type="button" onClick={onClose}>
            Close request view
          </button>
        </>
      ) : (
        <>
          <p role="status">
            {operation.busy
              ? "Checking the replacement request…"
              : operation.message ||
                "The original replacement request is unconfirmed."}
          </p>
          {operation.retryReady && (
            <button
              type="button"
              disabled={operation.busy}
              onClick={() => void operation.retry()}
            >
              Check original request
            </button>
          )}
          {operation.reviewedProgram && (
            <button
              type="button"
              disabled={operation.busy}
              onClick={() => void operation.copyOriginal()}
            >
              Copy original request for MCP
            </button>
          )}
          {operation.canCloseRecovery && (
            <button
              type="button"
              disabled={operation.busy}
              onClick={() => {
                if (operation.closeRecovery()) onClose();
              }}
            >
              Close unconfirmed request
            </button>
          )}
        </>
      )}
    </section>
  );
}
