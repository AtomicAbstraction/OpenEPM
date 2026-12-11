import { useEffect, useRef } from "react";
import type { GovernedEffectActivity } from "./governed-effect-recovery";

type ReceiptRecovery = {
  pending: boolean;
  busy: boolean;
  activity: GovernedEffectActivity | null;
  message: string;
  supportsReceiptCheck: boolean;
  canCheckReceipt: boolean;
  retryReady: boolean;
  canCloseRecovery: boolean;
  checkReceipt: () => Promise<void>;
  retry: () => Promise<void>;
};

export function focusWhenInteractive(element: HTMLElement | null) {
  if (!element) return;
  if (!element.closest("[inert]")) {
    element.focus();
    return;
  }
  const document = element.ownerDocument;
  const previous = document.activeElement;
  const observer = new MutationObserver(() => {
    if (!element.isConnected) {
      observer.disconnect();
    } else if (!element.closest("[inert]")) {
      observer.disconnect();
      const active = document.activeElement;
      if (active === previous || active === document.body) element.focus();
    }
  });
  for (
    let ancestor = element.parentElement;
    ancestor;
    ancestor = ancestor.parentElement
  ) {
    observer.observe(ancestor, {
      attributes: true,
      attributeFilter: ["inert"],
    });
  }
  return () => observer.disconnect();
}

export function MetadataReceiptRecovery({
  object,
  recovery,
  onClose,
  copyReceiptCheck,
  target,
}: {
  object:
    | "planning policy"
    | "hierarchy"
    | "hierarchy build"
    | "placement"
    | "relationship"
    | "security string"
    | "security tag"
    | "dimension creation"
    | "member creation"
    | "metadata";
  target?: { name: string; id: string } | null;
  recovery: ReceiptRecovery;
  onClose: () => void;
  copyReceiptCheck?: () => Promise<void>;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (recovery.pending && !recovery.busy)
      return focusWhenInteractive(heading.current);
  }, [recovery.pending, recovery.busy]);

  if (recovery.activity === "submitting")
    return (
      <p className="context-note" role="status">
        {object === "dimension creation"
          ? "Creating dimension…"
          : object === "member creation"
            ? "Creating member…"
            : object === "hierarchy build"
              ? "Building hierarchy…"
              : object === "security string"
                ? "Saving access tags…"
                : object === "planning policy"
                  ? "Applying policy change…"
                  : "Saving changes…"}
      </p>
    );

  if (!recovery.pending)
    return recovery.message ? (
      <div className="inline-error" role="alert">
        {recovery.message}
      </div>
    ) : null;

  const subject =
    object === "hierarchy build" || object.endsWith(" creation")
      ? object
      : `${object} change`;
  const label = subject[0].toUpperCase() + subject.slice(1);
  return (
    <section
      className="metadata-changeset-review"
      aria-label={`${label} status`}
    >
      <h4 tabIndex={-1} ref={heading}>
        {label} awaiting confirmation
      </h4>
      {target && (
        <p className="metadata-creation-target">
          <strong>{target.name}</strong>
          <code>{target.id}</code>
        </p>
      )}
      <p role="status">
        {recovery.activity === "retrying"
          ? `Retrying the original ${subject}…`
          : recovery.activity === "checking"
            ? `Checking the original ${object} receipt…`
            : recovery.message ||
              (recovery.canCheckReceipt
                ? `Check the original receipt to confirm whether the ${subject} was applied.`
                : recovery.retryReady
                  ? "Retry the original request to recover its result."
                  : "The original request is retained until its result can be confirmed.")}
      </p>
      {recovery.supportsReceiptCheck && (
        <button
          type="button"
          disabled={recovery.busy || !recovery.canCheckReceipt}
          onClick={() => void recovery.checkReceipt()}
        >
          Check original {object} receipt
        </button>
      )}
      {copyReceiptCheck && recovery.supportsReceiptCheck && (
        <button
          type="button"
          disabled={recovery.busy || !recovery.canCheckReceipt}
          onClick={() => void copyReceiptCheck()}
        >
          Copy receipt check for MCP
        </button>
      )}
      {recovery.retryReady && (
        <button
          type="button"
          disabled={recovery.busy}
          onClick={() => void recovery.retry()}
        >
          Retry original {subject}
        </button>
      )}
      {recovery.canCloseRecovery && (
        <button type="button" disabled={recovery.busy} onClick={onClose}>
          Close unconfirmed {subject}
        </button>
      )}
    </section>
  );
}
