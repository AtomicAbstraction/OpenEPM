import { useState } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import {
  AssignmentIdentityChoice,
  type AssignmentIdentityOption,
} from "./AssignmentIdentityChoice";

const choices: AssignmentIdentityOption[] = Array.from(
  { length: 26 },
  (_, i) => ({
    id: `role-${i}`,
    name: i > 23 ? "Regional reviewer" : `Role ${i}`,
    detail: "Read planning data",
  }),
);
function editor(value = "role-0") {
  const changed = vi.fn();
  function Controlled() {
    const [selected, setSelected] = useState(value);
    return (
      <AssignmentIdentityChoice
        label="Application role"
        noun="role"
        choices={choices}
        value={selected}
        disabled={false}
        onChange={(id) => {
          changed(id);
          setSelected(id);
        }}
      />
    );
  }
  render(<Controlled />);
  return changed;
}
it("keeps the selection while finding later-page or duplicate identities and changes only on choice", () => {
  const changed = editor();
  fireEvent.click(screen.getByRole("button", { name: "Change role" }));
  const search = screen.getByRole("searchbox", { name: "Find roles" });
  expect(search).toHaveFocus();
  expect(screen.getAllByRole("listitem")).toHaveLength(8);
  fireEvent.click(screen.getByRole("button", { name: "Next roles" }));
  expect(screen.getByRole("status")).toHaveTextContent("9–16 of 26 roles");
  fireEvent.change(search, { target: { value: "no such role" } });
  expect(screen.getByRole("status")).toHaveTextContent("No roles match");
  expect(screen.getByText("Role 0")).toBeVisible();
  expect(changed).not.toHaveBeenCalled();
  fireEvent.change(search, { target: { value: "regional reviewer" } });
  expect(screen.getAllByRole("listitem")).toHaveLength(2);
  fireEvent.click(
    screen.getByRole("button", {
      name: "Regional reviewer Read planning data role-25",
    }),
  );
  expect(changed).toHaveBeenCalledExactlyOnceWith("role-25");
  expect(screen.getByRole("button", { name: "Change role" })).toHaveFocus();
  expect(screen.getByText("role-25")).toBeVisible();
});
it("does not clear scopes by reselecting the current role, and closes with Escape without editing", () => {
  const changed = editor("role-25");
  fireEvent.click(screen.getByRole("button", { name: "Change role" }));
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "role-25" },
  });
  fireEvent.click(
    screen.getByRole("button", {
      name: "Regional reviewer Read planning data role-25 Selected",
    }),
  );
  expect(changed).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Change role" }));
  fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Escape" });
  expect(screen.queryByRole("searchbox")).toBeNull();
  expect(screen.getByRole("button", { name: "Change role" })).toHaveFocus();
  expect(changed).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Change role" }));
  fireEvent.click(screen.getByRole("button", { name: "Clear role" }));
  expect(changed).toHaveBeenCalledExactlyOnceWith("");
  expect(screen.getByText("No role selected")).toBeVisible();
});
it("preserves an unavailable selection and disables unresolved or withdrawn choices", () => {
  const changed = vi.fn();
  const props = {
    label: "Eligible group",
    noun: "group" as const,
    value: "missing",
    choices: [
      { id: "unresolved", name: "Unresolved group", disabled: true },
      ...choices,
    ],
    onChange: changed,
  };
  const view = render(<AssignmentIdentityChoice {...props} disabled={false} />);
  expect(screen.getByText("Group unavailable")).toBeVisible();
  expect(screen.getByText("missing")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Change group" }));
  const unresolved = screen.getByRole("button", {
    name: "Unresolved group",
  });
  expect(unresolved).toBeDisabled();
  fireEvent.click(unresolved);
  view.rerender(<AssignmentIdentityChoice {...props} disabled />);
  expect(screen.getByRole("searchbox")).toBeDisabled();
  for (const button of within(screen.getByRole("list")).getAllByRole("button"))
    expect(button).toBeDisabled();
  fireEvent.click(
    screen.getByRole("button", { name: "Role 0 Read planning data" }),
  );
  expect(changed).not.toHaveBeenCalled();
});
it("keeps short lists native and distinguishes duplicate names there too", () => {
  const changed = vi.fn();
  render(
    <AssignmentIdentityChoice
      label="Application role"
      noun="role"
      value=""
      choices={choices.slice(24)}
      disabled={false}
      onChange={changed}
    />,
  );
  expect(
    screen.getByRole("combobox", { name: "Application role" }),
  ).toHaveValue("");
  expect(
    screen.getByRole("option", { name: "Regional reviewer · role-25" }),
  ).toHaveValue("role-25");
  fireEvent.change(screen.getByRole("combobox"), {
    target: { value: "role-25" },
  });
  expect(changed).toHaveBeenCalledExactlyOnceWith("role-25");
});
