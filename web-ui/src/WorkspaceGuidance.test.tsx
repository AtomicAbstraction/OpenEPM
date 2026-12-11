import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { WorkspaceGuidance } from "./WorkspaceGuidance";

it("keeps reference secondary, preserves the current route callback and closes on Escape", () => {
  const navigate = vi.fn();
  render(
    <WorkspaceGuidance
      description="Inspect the selected planning scope."
      onReference={navigate}
    />,
  );
  const summary = screen.getByText("Help & reference");
  const reference = screen.getByRole("button", {
    name: "Function reference",
    hidden: true,
  });
  expect(reference).not.toBeVisible();
  fireEvent.click(summary);
  expect(reference).toBeVisible();
  fireEvent.click(reference);
  expect(navigate).toHaveBeenCalledOnce();
  // The caller can refuse a guarded navigation; this component must not erase
  // or close the current state before that decision.
  expect(reference).toBeVisible();
  reference.focus();
  fireEvent.keyDown(reference, { key: "Escape" });
  expect(reference).not.toBeVisible();
  expect(summary).toHaveFocus();
});

it("does not advertise a reference route when the current workspace has none", () => {
  render(<WorkspaceGuidance description="Current workspace guidance." />);
  fireEvent.click(screen.getByText("About this workspace"));
  expect(screen.getByText("Current workspace guidance.")).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "Function reference", hidden: true }),
  ).not.toBeInTheDocument();
});

it("identifies the current reference and resets expanded guidance for a new workspace owner", () => {
  const props = {
    description: "Read published contracts.",
    onReference: vi.fn(),
    referenceCurrent: true,
  };
  const view = render(<WorkspaceGuidance key="app:rules" {...props} />);
  fireEvent.click(screen.getByText("Help & reference"));
  expect(
    screen.getByRole("button", { name: "Function reference" }),
  ).toHaveAttribute("aria-current", "page");
  view.rerender(
    <WorkspaceGuidance
      key="app:security"
      {...props}
      description="Inspect application access."
    />,
  );
  expect(
    screen.getByRole("button", { name: "Function reference", hidden: true }),
  ).not.toBeVisible();
});
