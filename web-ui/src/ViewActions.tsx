import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { UiIcon } from "./UiIcon";
import "./view-actions.css";

export function ViewActions({
  contextKey,
  blocked,
  onPrint,
  onCopyReferences,
  onBrowseDataViews,
}: {
  contextKey: string;
  blocked: boolean;
  onPrint: () => void;
  onCopyReferences?: () => void;
  onBrowseDataViews?: () => void;
}) {
  const panelId = useId();
  const returnHintId = useId();
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  const open = !blocked && openedFor === contextKey;
  const wasOpen = useRef(false);

  // Obsolete object actions disappear in the same render as their context.
  useLayoutEffect(() => {
    if (
      wasOpen.current &&
      !open &&
      !blocked &&
      document.activeElement === document.body
    )
      trigger.current?.focus();
    wasOpen.current = open;
  }, [open, blocked]);
  useEffect(() => setOpenedFor(null), [contextKey, blocked]);
  useEffect(() => {
    if (!open) return;
    function closeOutside(event: MouseEvent) {
      if (
        event.target instanceof Node &&
        !container.current?.contains(event.target)
      )
        setOpenedFor(null);
    }
    document.addEventListener("click", closeOutside);
    return () => document.removeEventListener("click", closeOutside);
  }, [open]);

  function perform(action: () => void) {
    // Navigation's existing discard guard needs a persistent return target.
    trigger.current?.focus();
    setOpenedFor(null);
    action();
  }

  return (
    <div
      className="view-actions"
      ref={container}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget))
          setOpenedFor(null);
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        event.preventDefault();
        event.stopPropagation();
        setOpenedFor(null);
        trigger.current?.focus();
      }}
    >
      <button
        type="button"
        className="view-actions-trigger"
        ref={trigger}
        aria-label="View actions"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpenedFor(open ? null : contextKey)}
      >
        <UiIcon name="more" />
      </button>
      {open && (
        <div
          className="view-actions-panel"
          id={panelId}
          role="group"
          aria-label="View actions"
        >
          <button type="button" onClick={() => perform(onPrint)}>
            <UiIcon name="print" />
            <span>Print current view</span>
          </button>
          {onCopyReferences && (
            <button type="button" onClick={() => perform(onCopyReferences)}>
              <UiIcon name="link" />
              <span>Copy client references</span>
            </button>
          )}
          {onBrowseDataViews && (
            <div className="view-actions-described">
              <button
                type="button"
                aria-describedby={returnHintId}
                onClick={() => perform(onBrowseDataViews)}
              >
                <UiIcon name="grid" />
                <span>Browse data views</span>
              </button>
              <small id={returnHintId}>Keeps a return to this task.</small>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
