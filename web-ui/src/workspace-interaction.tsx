import { createContext, useContext, useLayoutEffect, useRef } from "react";
import type { RefObject } from "react";

// Presentation blocking belongs to App, including catalogue and identity gates
// which cannot be inferred from an individual request's lifecycle state.
export const WorkspaceInteractionContext = createContext(false);

export function useWorkspaceInteractionBlocked() {
  return useContext(WorkspaceInteractionContext);
}

export function useWorkspaceDialog(
  ref: RefObject<HTMLDialogElement | null>,
  onOpened: () => void,
  origin?: HTMLElement | null,
) {
  const blocked = useWorkspaceInteractionBlocked();
  const blockedRef = useRef(blocked);
  blockedRef.current = blocked;
  const opened = useRef(onOpened);
  opened.current = onOpened;
  const previousFocus = useRef<HTMLElement | null>(origin ?? null);
  const lastFocus = useRef<HTMLElement | null>(null);
  const previouslyBlocked = useRef(blocked);

  useLayoutEffect(() => {
    const dialog = ref.current;
    const returning = previouslyBlocked.current && !blocked;
    previouslyBlocked.current = blocked;
    // Keep an existing native modal in its original stack position. A required
    // global modal temporarily covers it; closing/reopening would reorder
    // nested pickers and lose their browser-managed focus return.
    if (!dialog || blocked) return;
    if (dialog.open) {
      const target = lastFocus.current;
      if (returning && target?.isConnected && dialog.contains(target))
        target.focus({ preventScroll: true });
      return;
    }
    if (!previousFocus.current && document.activeElement instanceof HTMLElement)
      previousFocus.current = document.activeElement;
    dialog.showModal();
    opened.current();
    if (document.activeElement instanceof HTMLElement)
      lastFocus.current = document.activeElement;
  }, [blocked, ref]);

  useLayoutEffect(() => {
    const dialog = ref.current;
    function rememberFocus(event: FocusEvent) {
      const target = event.target;
      if (
        !blockedRef.current &&
        !previouslyBlocked.current &&
        target instanceof HTMLElement &&
        target.closest("dialog") === dialog
      )
        lastFocus.current = target;
    }
    dialog?.addEventListener("focusin", rememberFocus);
    return () => {
      dialog?.removeEventListener("focusin", rememberFocus);
      if (dialog?.open) dialog.close();
      const origin = previousFocus.current;
      if (
        !blockedRef.current &&
        origin?.isConnected &&
        !origin.closest("[inert], [hidden]")
      )
        origin.focus({ preventScroll: true });
    };
  }, [ref]);

  return blocked;
}
