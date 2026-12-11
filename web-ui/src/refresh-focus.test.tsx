import { act, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, expect, it, vi } from "vitest";
import {
  RefreshFocusProvider,
  useRefreshFocus,
  useRefreshFocusTarget,
} from "./refresh-focus";

afterEach(() => vi.useRealTimers());

it.each(["focus", "pointerdown", "keydown", "different-control"])(
  "retains a field handoff through expected recovery interaction: %s",
  (interaction) => {
    let controller!: ReturnType<typeof useRefreshFocus>;
    function Field() {
      const ref = useRefreshFocusTarget<HTMLInputElement>(
        "authority",
        "name",
        true,
      );
      return <input ref={ref} aria-label="Name" defaultValue="Current name" />;
    }
    function Workspace({ phase }: { phase: number }) {
      controller = useRefreshFocus();
      const root = useRef<HTMLDivElement>(null),
        fallback = useRef<HTMLElement>(null),
        blockingRoot = useRef<HTMLElement>(null);
      controller.configure({
        root,
        fallback,
        blockingRoot,
        scope: "app",
        route: "route",
        ready: phase !== 1,
      });
      return (
        <RefreshFocusProvider value={controller}>
          {phase === 1 && (
            <aside ref={blockingRoot}>
              <button>Retry recovery</button>
            </aside>
          )}
          <button>Different control</button>
          <div ref={root}>
            <main ref={fallback} tabIndex={-1}>
              {phase === 1 ? (
                <p>Reading current field</p>
              ) : (
                <Field key={phase} />
              )}
            </main>
          </div>
        </RefreshFocusProvider>
      );
    }
    const view = render(<Workspace phase={0} />);
    const original = screen.getByLabelText("Name") as HTMLInputElement;
    original.focus();
    original.setSelectionRange(2, 7, "backward");
    act(() => controller.capture());
    view.rerender(<Workspace phase={1} />);
    const recovery = screen.getByRole("button", { name: "Retry recovery" });
    recovery.focus();
    if (interaction === "pointerdown") fireEvent.pointerDown(recovery);
    if (interaction === "keydown") fireEvent.keyDown(recovery, { key: "Tab" });
    const other = screen.getByRole("button", { name: "Different control" });
    if (interaction === "different-control") {
      other.focus();
      fireEvent.pointerDown(other);
    }
    view.rerender(<Workspace phase={2} />);
    const replacement = screen.getByLabelText("Name") as HTMLInputElement;
    expect(replacement).not.toBe(original);
    if (interaction === "different-control") {
      expect(other).toHaveFocus();
      expect(replacement).not.toHaveFocus();
    } else {
      expect(replacement).toHaveFocus();
      expect([
        replacement.selectionStart,
        replacement.selectionEnd,
        replacement.selectionDirection,
      ]).toEqual([2, 7, "backward"]);
    }
  },
);

it.each(["timeout", "application", "route", "owner"])(
  "abandons a remounted field handoff after %s changes",
  (reason) => {
    vi.useFakeTimers();
    let controller!: ReturnType<typeof useRefreshFocus>;
    function Field({ owner }: { owner: string }) {
      const ref = useRefreshFocusTarget<HTMLInputElement>(owner, "name", true);
      return <input ref={ref} aria-label="Name" defaultValue="Current name" />;
    }
    function Workspace({ phase }: { phase: number }) {
      controller = useRefreshFocus();
      const root = useRef<HTMLDivElement>(null);
      const fallback = useRef<HTMLElement>(null);
      controller.configure({
        root,
        fallback,
        ready: true,
        scope: phase === 2 && reason === "application" ? "other-app" : "app",
        route: phase === 2 && reason === "route" ? "other-route" : "route",
      });
      return (
        <RefreshFocusProvider value={controller}>
          <div ref={root}>
            <main ref={fallback} tabIndex={-1}>
              {phase === 1 ? (
                <p>Loading current field</p>
              ) : (
                <Field
                  key={phase}
                  owner={
                    phase === 2 && reason === "owner"
                      ? "new-authority"
                      : "authority"
                  }
                />
              )}
            </main>
          </div>
        </RefreshFocusProvider>
      );
    }
    const view = render(<Workspace phase={0} />);
    const original = screen.getByRole("textbox", { name: "Name" });
    original.focus();
    act(() => controller.capture());
    view.rerender(<Workspace phase={1} />);
    expect(original.isConnected).toBe(false);
    if (reason === "timeout") act(() => vi.advanceTimersByTime(15_001));
    view.rerender(<Workspace phase={2} />);
    expect(screen.getByRole("textbox", { name: "Name" })).not.toHaveFocus();
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue(
      "Current name",
    );
  },
);
