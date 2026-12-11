import { useState } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { AssignmentScopeChoices } from "./AssignmentScopeChoices";
import type { ResourceScope } from "./authorization-config";

const scopes: ResourceScope[] = Array.from({ length: 24 }, (_, i) => ({
  scopeId: `scope-${i}`,
  name: `Region ${i}`,
  scopeKind: "dimension_tags",
  selector: { Entity: [`region-${i}`] },
}));
function editor(selected = ["scope-1"], disabled = false, canDelegate = true) {
  const changed = vi.fn();
  function Controlled() {
    const [ids, setIds] = useState(selected);
    return (
      <AssignmentScopeChoices
        label="Write planning data"
        available={scopes}
        selectedIds={ids}
        disabled={disabled}
        canDelegate={canDelegate}
        onToggle={(id, checked) => {
          changed(id, checked);
          setIds((current) =>
            checked
              ? [...current, id]
              : current.filter((value) => value !== id),
          );
        }}
      />
    );
  }
  render(<Controlled />);
  return changed;
}
it("keeps selected scope meaning visible and bounds searchable choices without changing selection", () => {
  const changed = editor();
  expect(
    screen.getByRole("list", { name: "Selected resource scopes" }),
  ).toHaveTextContent("Region 1");
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Change scopes" }));
  expect(screen.getAllByRole("checkbox")).toHaveLength(8);
  fireEvent.click(screen.getByRole("button", { name: "Next scopes" }));
  expect(screen.getByText("9–16 of 24 scopes")).toBeInTheDocument();
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "scope-23" },
  });
  expect(screen.getAllByRole("checkbox")).toHaveLength(1);
  fireEvent.click(screen.getByRole("checkbox", { name: /Region 23/ }));
  expect(changed).toHaveBeenCalledExactlyOnceWith("scope-23", true);
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "no region" },
  });
  expect(
    screen.getByText("No resource scopes match this search."),
  ).toBeInTheDocument();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Selected scopes (2)" }));
  expect(screen.getAllByRole("checkbox")).toHaveLength(2);
  expect(screen.getByRole("checkbox", { name: /Region 1 / })).toBeChecked();
  expect(screen.getByRole("checkbox", { name: /Region 23/ })).toBeChecked();
  expect(changed).toHaveBeenCalledTimes(1);
});
it("keeps keyboard focus after removing filtered selections and returns it when closing choices", () => {
  editor(["scope-1", "scope-23"]);
  fireEvent.click(screen.getByRole("button", { name: "Change scopes" }));
  fireEvent.click(screen.getByRole("button", { name: "Selected scopes (2)" }));
  const first = screen.getByRole("checkbox", { name: /Region 1 / });
  first.focus();
  fireEvent.click(first);
  expect(screen.getByRole("checkbox", { name: /Region 23/ })).toHaveFocus();
  fireEvent.click(screen.getByRole("checkbox"));
  expect(screen.getByRole("searchbox")).toHaveFocus();
  fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Escape" });
  expect(screen.getByRole("button", { name: "Choose scopes" })).toHaveFocus();
  expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
});
it.each([
  [true, true],
  [false, false],
])(
  "allows inspection without enabling edits: disabled %s, delegation %s",
  (disabled, canDelegate) => {
    const changed = editor(["scope-1"], disabled, canDelegate);
    fireEvent.click(screen.getByRole("button", { name: "Change scopes" }));
    const search = screen.getByRole("searchbox");
    expect(search).toBeEnabled();
    fireEvent.change(search, { target: { value: "scope-23" } });
    expect(screen.getByRole("checkbox")).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox"));
    expect(changed).not.toHaveBeenCalled();
  },
);
it("offers all selected identities beyond the compact summary", () => {
  editor(Array.from({ length: 12 }, (_, i) => `scope-${i}`));
  expect(
    within(screen.getByRole("list")).getAllByRole("listitem"),
  ).toHaveLength(3);
  fireEvent.click(screen.getByRole("button", { name: "View all 12 selected" }));
  expect(
    screen.getByRole("button", { name: "Selected scopes (12)" }),
  ).toHaveAttribute("aria-pressed", "true");
  expect(screen.getAllByRole("checkbox")).toHaveLength(8);
  fireEvent.click(screen.getByRole("button", { name: "Next scopes" }));
  expect(screen.getAllByRole("checkbox")).toHaveLength(4);
});
it("keeps small lists direct and unavailable selections explicit and immutable", () => {
  const changed = vi.fn();
  render(
    <AssignmentScopeChoices
      label="Read planning data"
      available={scopes.slice(0, 2)}
      selectedIds={["missing-scope"]}
      disabled={false}
      canDelegate
      onToggle={changed}
    />,
  );
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
  const missing = screen.getByRole("checkbox", {
    name: /Unavailable resource scope.*missing-scope/,
  });
  expect(missing).toBeChecked();
  expect(missing).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox", { name: /Region 0/ }));
  expect(changed).toHaveBeenCalledExactlyOnceWith("scope-0", true);
});
