import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ViewActions } from "./ViewActions";

it("returns keyboard focus on Escape and closes when focus or a click leaves", () => {
  render(
    <>
      <ViewActions contextKey="task-one" blocked={false} onPrint={vi.fn()} />
      <button>Outside</button>
    </>,
  );
  const trigger = screen.getByRole("button", { name: "View actions" });
  const outside = screen.getByRole("button", { name: "Outside" });
  fireEvent.click(trigger);
  act(() => screen.getByRole("button", { name: "Print current view" }).focus());
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(trigger).toHaveFocus();
  expect(trigger).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(trigger);
  act(() => outside.focus());
  expect(trigger).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(trigger);
  fireEvent.click(outside);
  expect(screen.queryByRole("group", { name: "View actions" })).toBeNull();
});

it("withdraws actions when context or another overlay changes and never reopens an old context", () => {
  const print = vi.fn();
  const copy = vi.fn();
  const { rerender } = render(
    <ViewActions
      contextKey="task-one"
      blocked={false}
      onPrint={print}
      onCopyReferences={copy}
    />,
  );
  const trigger = screen.getByRole("button", { name: "View actions" });
  fireEvent.click(trigger);
  act(() =>
    screen.getByRole("button", { name: "Copy client references" }).focus(),
  );
  rerender(
    <ViewActions contextKey="task-two" blocked={false} onPrint={print} />,
  );
  expect(trigger).toHaveFocus();
  expect(screen.queryByRole("group", { name: "View actions" })).toBeNull();
  rerender(
    <ViewActions
      contextKey="task-one"
      blocked={false}
      onPrint={print}
      onCopyReferences={copy}
    />,
  );
  expect(trigger).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(trigger);
  rerender(
    <ViewActions
      contextKey="task-one"
      blocked={true}
      onPrint={print}
      onCopyReferences={copy}
    />,
  );
  expect(screen.queryByRole("group", { name: "View actions" })).toBeNull();
  rerender(
    <ViewActions
      contextKey="task-one"
      blocked={false}
      onPrint={print}
      onCopyReferences={copy}
    />,
  );
  expect(trigger).toHaveAttribute("aria-expanded", "false");
  expect(copy).not.toHaveBeenCalled();
});

it("provides a persistent focus target before an action opens the navigation guard", () => {
  let captured: Element | null = null;
  const browse = vi.fn(() => {
    captured = document.activeElement;
  });
  render(
    <ViewActions
      contextKey="task-one"
      blocked={false}
      onPrint={vi.fn()}
      onBrowseDataViews={browse}
    />,
  );
  const trigger = screen.getByRole("button", { name: "View actions" });
  fireEvent.click(trigger);
  const action = screen.getByRole("button", { name: "Browse data views" });
  expect(action).toHaveAccessibleDescription("Keeps a return to this task.");
  act(() => action.focus());
  fireEvent.click(action);
  expect(browse).toHaveBeenCalledOnce();
  expect(captured).toBe(trigger);
  expect(trigger).toHaveFocus();
  expect(trigger).toHaveAttribute("aria-expanded", "false");
});
