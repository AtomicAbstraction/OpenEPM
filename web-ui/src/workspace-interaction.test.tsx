import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import {
  WorkspaceInteractionContext,
  useWorkspaceDialog,
} from "./workspace-interaction";

afterEach(cleanup);

function Picker({ opened }: { opened: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [choice, setChoice] = useState("pending member");
  const blocked = useWorkspaceDialog(dialog, () => {
    opened();
    input.current?.focus();
  });
  return (
    <dialog
      ref={dialog}
      inert={blocked || undefined}
      aria-label="Pending picker"
    >
      <input
        ref={input}
        aria-label="Choice"
        value={choice}
        onChange={(event) => setChoice(event.target.value)}
      />
    </dialog>
  );
}

it("keeps an open picker's state and stack position across required recovery", () => {
  const opened = vi.fn();
  const view = render(
    <WorkspaceInteractionContext value={false}>
      <Picker opened={opened} />
    </WorkspaceInteractionContext>,
  );
  const picker = screen.getByRole("dialog");
  fireEvent.change(screen.getByLabelText("Choice"), {
    target: { value: "different pending member" },
  });
  view.rerender(
    <WorkspaceInteractionContext value={true}>
      <Picker opened={opened} />
    </WorkspaceInteractionContext>,
  );
  expect(picker).toHaveAttribute("open");
  expect(picker).toHaveAttribute("inert");
  const recovery = document.createElement("button");
  document.body.append(recovery);
  recovery.focus();
  view.rerender(
    <WorkspaceInteractionContext value={false}>
      <Picker opened={opened} />
    </WorkspaceInteractionContext>,
  );
  expect(picker).not.toHaveAttribute("inert");
  expect(screen.getByLabelText("Choice")).toHaveValue(
    "different pending member",
  );
  expect(screen.getByLabelText("Choice")).toHaveFocus();
  expect(opened).toHaveBeenCalledTimes(1);
  recovery.remove();
});

it("defers a late picker until required recovery has finished", () => {
  const opened = vi.fn();
  const view = render(
    <WorkspaceInteractionContext value={true}>
      <Picker opened={opened} />
    </WorkspaceInteractionContext>,
  );
  const picker = view.container.querySelector("dialog")!;
  expect(picker).not.toHaveAttribute("open");
  expect(picker).toHaveAttribute("inert");
  expect(opened).not.toHaveBeenCalled();
  view.rerender(
    <WorkspaceInteractionContext value={false}>
      <Picker opened={opened} />
    </WorkspaceInteractionContext>,
  );
  expect(picker).toHaveAttribute("open");
  expect(screen.getByLabelText("Choice")).toHaveFocus();
  expect(opened).toHaveBeenCalledTimes(1);
});

it("does not restore stale opener focus when a picker retires during recovery", () => {
  const origin = document.createElement("button");
  document.body.append(origin);
  origin.focus();
  const opened = vi.fn();
  const view = render(
    <WorkspaceInteractionContext value={false}>
      <Picker opened={opened} />
    </WorkspaceInteractionContext>,
  );
  view.rerender(
    <WorkspaceInteractionContext value={true}>
      <Picker opened={opened} />
    </WorkspaceInteractionContext>,
  );
  const recovery = document.createElement("button");
  document.body.append(recovery);
  recovery.focus();
  view.unmount();
  expect(recovery).toHaveFocus();
  origin.remove();
  recovery.remove();
});
