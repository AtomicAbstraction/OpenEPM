import { useLayoutEffect, useRef, useState } from "react";
import {
  ApiError,
  prepareAdmittedProgramEffect,
  readSecurityProgram,
  replayAdmittedEffect,
  type AdmittedEffectPacket,
} from "./api";
import type { ApplicationCatalog, Scope } from "./types";
import { usePreservedDraft, type DraftRecoveryLease } from "./unsaved-work";

const receiptFunction = "security.application.receipt.read";
const securityPath = "/api/security";
const sha256 = /^[0-9a-f]{64}$/;

type ChangeBody = Scope & {
  idempotencyKey: string;
  confirmed: boolean;
  program: { function: string; languageVersion: number };
};
type OriginalChange = {
  packet: AdmittedEffectPacket;
  label: string;
  notApplied?: true;
};

function exactScope(value: Record<string, unknown>, scope: Scope) {
  return (
    value.workspaceId === scope.workspaceId &&
    value.applicationId === scope.applicationId
  );
}

function definitiveRejection(reason: unknown): reason is ApiError {
  return (
    reason instanceof ApiError &&
    [400, 401, 403, 409, 412, 422].includes(reason.status) &&
    !reason.code.startsWith("IDEMPOTENCY_")
  );
}

export function useApplicationSecurityChange(
  scope: Scope | undefined,
  catalog: ApplicationCatalog | null,
  onRecorded: (message: string, original: AdmittedEffectPacket["body"]) => void,
  onRejected?: (
    reason: ApiError,
    original: AdmittedEffectPacket["body"],
  ) => boolean,
) {
  const [original, setOriginal] = useState<OriginalChange | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [receiptAbsent, setReceiptAbsent] = useState(false);
  const active = useRef<AbortController | null>(null);
  const latest = useRef({ catalog, onRecorded, onRejected });
  useLayoutEffect(() => {
    latest.current = { catalog, onRecorded, onRejected };
  }, [catalog, onRecorded, onRejected]);
  useLayoutEffect(
    () => () => {
      active.current?.abort();
      active.current = null;
    },
    [],
  );

  const recovery = usePreservedDraft(
    scope?.workspaceId || "",
    scope?.applicationId || "",
    "application-security-change",
    original?.notApplied
      ? "Expired authorization change ready for review"
      : "Application security change with an unconfirmed outcome",
    Boolean(original),
    original,
    setOriginal,
  );

  const canReadReceipt = Boolean(catalog?.functions[receiptFunction]);
  const canReplay = Boolean(
    original &&
      catalog?.functions[String(original.packet.body.program.function)],
  );

  function start() {
    if (active.current) return null;
    const request = new AbortController();
    active.current = request;
    setBusy(true);
    setMessage("");
    return request;
  }

  function finish(request: AbortController) {
    if (active.current !== request) return;
    active.current = null;
    setBusy(false);
  }

  function recorded(
    attempt: OriginalChange,
    lease: DraftRecoveryLease,
    notice: string,
  ) {
    recovery.release(lease, null);
    setOriginal(null);
    setReceiptAbsent(false);
    latest.current.onRecorded(notice, attempt.packet.body);
  }

  function notApplied(attempt: OriginalChange, lease: DraftRecoveryLease) {
    const refused = { ...attempt, notApplied: true as const };
    recovery.retain(refused, lease);
    setOriginal(refused);
    setReceiptAbsent(false);
    setMessage(
      "This access change expired before it was applied. Review it again using current access.",
    );
  }

  async function send(
    attempt: OriginalChange,
    lease: DraftRecoveryLease,
    request: AbortController,
    firstDispatch: boolean,
  ) {
    const { packet, label } = attempt;
    const functionName = String(packet.body.program.function);
    try {
      const response = await replayAdmittedEffect<{
        languageVersion: number;
        function: string;
        result: Record<string, unknown>;
      }>(packet, request.signal);
      if (request.signal.aborted) return;
      if (
        response?.languageVersion !== 2 ||
        response.function !== functionName ||
        !response.result ||
        !exactScope(response.result, packet.body) ||
        (functionName.startsWith("security.application.dimension-policy.")
          ? typeof response.result.authorizationEffect !== "boolean"
          : typeof response.result.changed !== "boolean")
      ) {
        setMessage("The reply could not confirm the original security change.");
        return;
      }
      recorded(
        attempt,
        lease,
        response.result.changed === false
          ? `No change needed to ${label}.`
          : `Saved ${label}.`,
      );
    } catch (reason) {
      if (request.signal.aborted) return;
      if (
        functionName === "security.application.authorization.apply" &&
        reason instanceof ApiError &&
        reason.code === "APPLICATION_AUTHORIZATION_ADMISSION_EXPIRED"
      ) {
        notApplied(attempt, lease);
        return;
      }
      if (firstDispatch && definitiveRejection(reason)) {
        recovery.release(lease, null);
        setOriginal(null);
        setMessage(
          latest.current.onRejected?.(reason, packet.body)
            ? ""
            : reason.message,
        );
        return;
      }
      setMessage(
        firstDispatch
          ? "The reply did not confirm the security change."
          : "The retry could not confirm the original security change.",
      );
    }
  }

  async function submit(body: ChangeBody, label: string) {
    if (original || !catalog?.functions[body.program.function]) return;
    const request = start();
    if (!request) return;
    try {
      const packet = await prepareAdmittedProgramEffect(
        securityPath,
        body,
        body.idempotencyKey,
        request.signal,
      );
      if (
        request.signal.aborted ||
        !latest.current.catalog?.functions[body.program.function]
      )
        return;
      const attempt = { packet, label };
      const lease = recovery.retain(attempt);
      setOriginal(attempt);
      setReceiptAbsent(false);
      await send(attempt, lease, request, true);
    } catch (reason) {
      if (!request.signal.aborted)
        setMessage(
          definitiveRejection(reason) &&
            latest.current.onRejected?.(reason, body)
            ? ""
            : reason instanceof Error
              ? reason.message
              : String(reason),
        );
    } finally {
      finish(request);
    }
  }

  async function checkReceipt() {
    if (!original || !recovery.lease || !canReadReceipt) return;
    const request = start();
    if (!request) return;
    const body = original.packet.body;
    const lease = recovery.lease;
    setReceiptAbsent(false);
    try {
      const receipt = await readSecurityProgram<Record<string, unknown>>(
        body,
        receiptFunction,
        { operationId: body.idempotencyKey },
        request.signal,
      );
      if (
        request.signal.aborted ||
        !latest.current.catalog?.functions[receiptFunction]
      )
        return;
      if (
        !receipt ||
        !exactScope(receipt, body) ||
        receipt.operationId !== body.idempotencyKey ||
        !(
          (receipt.outcome === "Committed" &&
            receipt.refusalCode === undefined) ||
          (receipt.outcome === "NotApplied" &&
            body.program.function ===
              "security.application.authorization.apply" &&
            receipt.action === "application-authorization.apply" &&
            receipt.refusalCode ===
              "APPLICATION_AUTHORIZATION_ADMISSION_EXPIRED")
        ) ||
        !["actorDigest", "commandDigest", "payloadDigest"].every(
          (field) =>
            typeof receipt[field] === "string" && sha256.test(receipt[field]),
        ) ||
        typeof receipt.committedAt !== "string" ||
        !Number.isFinite(Date.parse(receipt.committedAt))
      ) {
        setMessage(
          "The receipt could not confirm the original security change.",
        );
        return;
      }
      if (receipt.outcome === "NotApplied") {
        notApplied(original, lease);
        return;
      }
      recorded(
        original,
        lease,
        `The original ${original.label} change was recorded.`,
      );
    } catch (reason) {
      if (request.signal.aborted) return;
      if (
        reason instanceof ApiError &&
        reason.code === "SECURITY_RECEIPT_UNAVAILABLE"
      ) {
        setReceiptAbsent(true);
        setMessage(
          "There is no visible receipt yet. The original outcome is still unknown.",
        );
      } else {
        setMessage(
          "The receipt check failed. The original outcome is still unknown.",
        );
      }
    } finally {
      finish(request);
    }
  }

  async function retry() {
    if (
      !original ||
      original.notApplied ||
      !recovery.lease ||
      !receiptAbsent ||
      !canReplay
    )
      return;
    const request = start();
    if (!request) return;
    setReceiptAbsent(false);
    try {
      const lease = recovery.retain(original, recovery.lease);
      await send(original, lease, request, false);
    } catch {
      if (!request.signal.aborted)
        setMessage(
          "The original request could not be restored. Check its receipt again.",
        );
    } finally {
      finish(request);
    }
  }

  async function copyReceiptCheck() {
    if (!original || !canReadReceipt || active.current) return;
    const { workspaceId, applicationId, idempotencyKey } = original.packet.body;
    try {
      await navigator.clipboard.writeText(
        JSON.stringify({
          workspace_id: workspaceId,
          application_id: applicationId,
          program: {
            languageVersion: 2,
            function: receiptFunction,
            arguments: { operationId: idempotencyKey },
          },
        }),
      );
      setMessage("Receipt check copied for your MCP client.");
    } catch {
      setMessage("The receipt check could not be copied.");
    }
  }

  function releaseNotApplied() {
    if (!original?.notApplied || !recovery.lease || active.current) return null;
    const body = original.packet.body;
    recovery.release(recovery.lease, null);
    setOriginal(null);
    setReceiptAbsent(false);
    setMessage("");
    return body;
  }

  return {
    original: Boolean(original),
    notAppliedRequest: original?.notApplied ? original.packet.body : null,
    releaseNotApplied,
    busy,
    message,
    canReadReceipt,
    canRetry: !original?.notApplied && receiptAbsent && canReplay,
    submit,
    checkReceipt,
    retry,
    copyReceiptCheck,
  };
}
