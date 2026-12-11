import { useState } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import {
  AssignmentPermissions,
  assignmentPrivilegeLimit,
} from "./AssignmentPermissions";
import type { Action, Privilege, ResourceScope } from "./authorization-config";

const actions: Action[] = [
  {
    action: "application.enter",
    scopeKinds: ["entire_application"],
    canDelegate: true,
  },
  {
    action: "facts.read",
    scopeKinds: ["entire_application", "dimension_tags"],
    canDelegate: true,
  },
  {
    action: "facts.write",
    scopeKinds: ["entire_application", "dimension_tags"],
    canDelegate: true,
  },
  { action: "views.read", scopeKinds: ["exact_object"], canDelegate: true },
  {
    action: "delegate.facts.write",
    scopeKinds: ["dimension_tags"],
    canDelegate: false,
  },
];
const scopes: ResourceScope[] = [
  {
    scopeId: "all",
    name: "Whole application",
    scopeKind: "entire_application",
    selector: {},
  },
  {
    scopeId: "emea",
    name: "Europe",
    scopeKind: "dimension_tags",
    selector: { Entity: ["EMEA"] },
  },
  {
    scopeId: "view",
    name: "Budget view",
    scopeKind: "exact_object",
    selector: { objectType: "saved_view", objectId: "budget" },
  },
];
function editor(
  initial: Privilege[] = [],
  limit: number | undefined = 256,
  disabled = false,
  resources = scopes,
) {
  const changed = vi.fn();
  function Editor() {
    const [value, setValue] = useState(initial);
    return (
      <AssignmentPermissions
        roleActions={actions.map((a) => a.action)}
        actions={actions}
        scopes={resources}
        privileges={value}
        disabled={disabled}
        privilegeLimit={limit}
        onChange={(next) => {
          changed(next);
          setValue(next);
        }}
      />
    );
  }
  return { ...render(<Editor />), changed };
}
function choose(scope: string) {
  fireEvent.click(screen.getByText("Use a scope for multiple permissions"));
  fireEvent.change(screen.getByLabelText("Common resource scope"), {
    target: { value: scope },
  });
}
function selection(label: string, scope: RegExp) {
  return within(screen.getByRole("group", { name: label })).getByRole(
    "checkbox",
    { name: scope },
  );
}

it("keeps a new assignment empty and adds only explicitly chosen, compatible and delegable pairs", () => {
  const { changed } = editor();
  expect(changed).not.toHaveBeenCalled();
  expect(screen.getByRole("status")).toHaveTextContent(
    "0 of 5 permissions assigned",
  );
  choose("emea");
  expect(changed).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("button", { name: "Add scope to 2 permissions" }),
  );
  expect(changed).toHaveBeenCalledExactlyOnceWith([
    { action: "facts.read", scopeId: "emea" },
    { action: "facts.write", scopeId: "emea" },
  ]);
  expect(
    selection("Open the application", /Whole application/),
  ).not.toBeChecked();
  expect(
    selection("Read saved view definitions", /Budget view/),
  ).not.toBeChecked();
  expect(
    selection("Delegate permission: Write planning data", /Europe/),
  ).toBeDisabled();
  expect(
    screen.getByRole("button", { name: "Add scope to 0 permissions" }),
  ).toBeDisabled();
  expect(screen.getByRole("status")).toHaveTextContent(
    "2 of 5 permissions assigned",
  );
});

it("preserves mixed scopes and unavailable retained pairs, and permits individual exceptions without duplicates", () => {
  const initial = [
    { action: "facts.read", scopeId: "emea" },
    { action: "facts.write", scopeId: "old-scope" },
  ];
  const { changed } = editor(initial);
  choose("all");
  fireEvent.click(
    screen.getByRole("button", { name: "Add scope to 3 permissions" }),
  );
  expect(changed).toHaveBeenLastCalledWith([
    ...initial,
    { action: "application.enter", scopeId: "all" },
    { action: "facts.read", scopeId: "all" },
    { action: "facts.write", scopeId: "all" },
  ]);
  fireEvent.click(selection("Write planning data", /Whole application/));
  expect(changed).toHaveBeenLastCalledWith([
    ...initial,
    { action: "application.enter", scopeId: "all" },
    { action: "facts.read", scopeId: "all" },
  ]);
  fireEvent.click(
    screen.getByRole("button", { name: "Add scope to 1 permission" }),
  );
  expect(changed.mock.lastCall![0]).toHaveLength(5);
  expect(
    selection("Write planning data", /Unavailable resource scope.*old-scope/),
  ).toBeChecked();
});

it("does not exceed the published limit or drop existing grants to make a bulk change fit", () => {
  const initial = [{ action: "facts.read", scopeId: "emea" }];
  const { changed } = editor(initial, 3);
  choose("all");
  expect(
    screen.getByRole("button", { name: "Add scope to 3 permissions" }),
  ).toBeDisabled();
  expect(
    screen.getByText(
      "This would create 4 scope grants. The application allows 3 per assignment.",
    ),
  ).toBeVisible();
  fireEvent.click(
    screen.getByRole("button", { name: "Add scope to 3 permissions" }),
  );
  expect(changed).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Common resource scope"), {
    target: { value: "emea" },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Add scope to 1 permission" }),
  );
  expect(changed).toHaveBeenCalledExactlyOnceWith([
    ...initial,
    { action: "facts.write", scopeId: "emea" },
  ]);
});

it("retains inspection and per-permission editing when no bulk contract is available", () => {
  const changed = vi.fn();
  render(
    <AssignmentPermissions
      roleActions={actions.map((a) => a.action)}
      actions={actions}
      scopes={scopes}
      privileges={[]}
      disabled={false}
      onChange={changed}
    />,
  );
  expect(
    screen.queryByText("Use a scope for multiple permissions"),
  ).not.toBeInTheDocument();
  fireEvent.click(selection("Read planning data", /Europe/));
  expect(changed).toHaveBeenCalledExactlyOnceWith([
    { action: "facts.read", scopeId: "emea" },
  ]);
});

it("locks all draft mutations while retaining selected scopes", () => {
  const { changed } = editor(
    [{ action: "facts.read", scopeId: "emea" }],
    256,
    true,
  );
  expect(
    screen.queryByText("Use a scope for multiple permissions"),
  ).not.toBeInTheDocument();
  const check = selection("Read planning data", /Europe/);
  expect(check).toBeChecked();
  expect(check).toBeDisabled();
  fireEvent.click(check);
  expect(changed).not.toHaveBeenCalled();
});

it("uses the existing bounded scope search and keeps selection from applying a grant", () => {
  const resources = [
    ...scopes,
    ...Array.from({ length: 18 }, (_, i) => ({
      scopeId: `region-${i}`,
      name: `Region ${i}`,
      scopeKind: "dimension_tags",
      selector: { Entity: [`Region${i}`] },
    })),
  ];
  const { changed } = editor([], 256, false, resources);
  fireEvent.click(screen.getByText("Use a scope for multiple permissions"));
  const picker = within(
    screen.getByRole("region", { name: "Common resource scope" }),
  );
  fireEvent.click(picker.getByRole("button", { name: "Choose scope" }));
  const search = picker.getByRole("searchbox", { name: "Find scopes" });
  expect(search).toHaveFocus();
  fireEvent.change(search, { target: { value: "region-17" } });
  fireEvent.click(picker.getByRole("button", { name: /Region 17/ }));
  expect(changed).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("button", { name: "Add scope to 2 permissions" }),
  );
  expect(changed).toHaveBeenCalledExactlyOnceWith([
    { action: "facts.read", scopeId: "region-17" },
    { action: "facts.write", scopeId: "region-17" },
  ]);
});

it("reads a single published putAssignment ceiling and rejects absent, ambiguous or malformed limits", () => {
  const branch = (limit: unknown) => ({
    properties: {
      op: { const: "putAssignment" },
      privileges: { type: "array", maxItems: limit },
    },
  });
  const spec = (branches: unknown[]) => ({
    programSchema: {
      properties: {
        arguments: { properties: { changes: { items: { oneOf: branches } } } },
      },
    },
  });
  expect(assignmentPrivilegeLimit(spec([branch(7)]))).toBe(7);
  for (const limit of [undefined, null, "256", 0, -1, 1.5])
    expect(assignmentPrivilegeLimit(spec([branch(limit)]))).toBeUndefined();
  expect(
    assignmentPrivilegeLimit(spec([branch(7), branch(8)])),
  ).toBeUndefined();
  expect(assignmentPrivilegeLimit({})).toBeUndefined();
});
