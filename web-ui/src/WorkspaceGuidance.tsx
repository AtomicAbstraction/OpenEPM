import { useRef } from "react";
import "./workspace-guidance.css";

/** Workspace explanation and reference share a labelled secondary disclosure. */
export function WorkspaceGuidance({
  description,
  onReference,
  referenceCurrent = false,
}: {
  description: string;
  onReference?: () => void;
  referenceCurrent?: boolean;
}) {
  const details = useRef<HTMLDetailsElement>(null);
  const summary = useRef<HTMLElement>(null);
  return (
    <div className="capability-heading-actions">
      <details
        ref={details}
        className="workspace-guidance"
        onKeyDown={(event) => {
          if (event.key !== "Escape" || !details.current?.open) return;
          event.preventDefault();
          event.stopPropagation();
          details.current.open = false;
          summary.current?.focus();
        }}
      >
        <summary ref={summary}>
          {onReference ? "Help & reference" : "About this workspace"}
        </summary>
        <p>{description}</p>
        {onReference && (
          <button
            type="button"
            aria-current={referenceCurrent ? "page" : undefined}
            onClick={onReference}
          >
            Function reference
          </button>
        )}
      </details>
    </div>
  );
}
