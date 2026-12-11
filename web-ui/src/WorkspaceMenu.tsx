import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import "./workspace-menu.css";

/** Keep navigation visible on wide screens and in a named disclosure on narrow ones. */
export function WorkspaceMenu({
  area,
  label,
  selectedLabel,
  selectionKey,
  children,
  navClassName,
  navigationLabel,
  alwaysCollapsed = false,
  current = false,
}: {
  area: "administration" | "calculation" | "metadata";
  label: string;
  selectedLabel: string;
  selectionKey?: string;
  children: ReactNode;
  navClassName?: string;
  navigationLabel?: string;
  alwaysCollapsed?: boolean;
  current?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const links = useRef<HTMLElement>(null);
  const interruptedFocus = useRef<"toggle" | "links" | null>(null);
  const id = useId();
  useEffect(() => setOpen(false), [selectionKey, selectedLabel]);
  useEffect(() => {
    if (!alwaysCollapsed || !open) return;
    const leave = (event: Event) => {
      if (
        event.target instanceof Node &&
        !root.current?.contains(event.target)
      ) {
        // A navigation guard must retain its visible return-focus target.
        if (
          event.target instanceof Element &&
          event.target.closest('dialog,[role="dialog"],[role="alertdialog"]')
        )
          return;
        interruptedFocus.current = null;
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", leave);
    document.addEventListener("focusin", leave);
    return () => {
      document.removeEventListener("pointerdown", leave);
      document.removeEventListener("focusin", leave);
    };
  }, [alwaysCollapsed, open]);
  useEffect(() => {
    const narrow = window.matchMedia(
      area === "calculation" ? "(max-width: 700px)" : "(max-width: 1100px)",
    );
    const changed = () => {
      const active = document.activeElement;
      const previousFocus = interruptedFocus.current;
      // A focus transfer below fires onFocus synchronously. Preserve that new
      // location for a subsequent resize whose CSS hides it before this event.
      interruptedFocus.current = null;
      if (
        (alwaysCollapsed || narrow.matches) &&
        !open &&
        (links.current?.contains(active) ||
          (active === document.body && previousFocus === "links"))
      ) {
        toggle.current?.focus();
      } else if (
        !alwaysCollapsed &&
        !narrow.matches &&
        (active === toggle.current ||
          (active === document.body && previousFocus === "toggle"))
      ) {
        (
          links.current?.querySelector<HTMLElement>('[aria-current="page"]') ??
          links.current?.querySelector<HTMLElement>("a,button")
        )?.focus();
      }
    };
    narrow.addEventListener("change", changed);
    return () => narrow.removeEventListener("change", changed);
  }, [area, open, alwaysCollapsed]);
  return (
    <div
      ref={root}
      className={`workspace-menu ${area}-area-menu`}
      data-open={open}
      data-always-collapsed={alwaysCollapsed || undefined}
      onKeyDown={(event) => {
        if (
          event.key === "Escape" &&
          open &&
          toggle.current &&
          getComputedStyle(toggle.current).display !== "none"
        ) {
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
          toggle.current.focus();
        }
      }}
    >
      <button
        ref={toggle}
        type="button"
        className={`${area}-area-toggle`}
        aria-expanded={open}
        aria-controls={id}
        aria-current={current ? "page" : undefined}
        onFocus={() => {
          interruptedFocus.current = "toggle";
        }}
        onBlur={() => {
          if (
            toggle.current &&
            getComputedStyle(toggle.current).display !== "none"
          )
            interruptedFocus.current = null;
        }}
        onClick={() => setOpen(!open)}
      >
        <span>{label}</span> {selectedLabel && <strong>{selectedLabel}</strong>}
        <span aria-hidden="true">{open ? "▴" : "▾"}</span>
      </button>
      <nav
        id={id}
        ref={links}
        className={navClassName}
        aria-label={navigationLabel ?? `${label} workspaces`}
        hidden={alwaysCollapsed && !open}
        onClick={(event) => {
          if (
            alwaysCollapsed &&
            (event.target as HTMLElement).closest('[aria-current="page"]')
          ) {
            setOpen(false);
            toggle.current?.focus();
          }
        }}
        onFocusCapture={() => {
          interruptedFocus.current = "links";
        }}
        onBlurCapture={() => {
          // CSS may hide a focused item before the media-query event runs.
          if (
            links.current &&
            getComputedStyle(links.current).display !== "none"
          )
            interruptedFocus.current = null;
        }}
      >
        {children}
      </nav>
    </div>
  );
}
