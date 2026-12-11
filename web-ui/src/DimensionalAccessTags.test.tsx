import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { DimensionalAccessTags } from "./DimensionalAccessTags";

const dimensions = [
  {
    dimensionId: "Entity",
    name: "Entity",
    readTags: ["North", "South", "ReadOnly"],
    writeTags: ["North", "South"],
  },
  {
    dimensionId: "Account",
    name: "Account",
    readTags: ["North"],
    writeTags: [],
  },
];
const current = { readTags: { Entity: ["North"] }, writeTags: {} };
const initial = { readTags: { Entity: "North" }, writeTags: {} };
const common = { dimensions, current, disabled: false, readOnly: false };

it("edits one exact dimension and action and retains removals for comparison", () => {
  function Editor() {
    const [value, setValue] = useState(initial);
    return (
      <DimensionalAccessTags
        {...common}
        value={value}
        onChange={(kind, id, text) =>
          setValue((old) => ({ ...old, [kind]: { ...old[kind], [id]: text } }))
        }
      />
    );
  }
  render(<Editor />);
  fireEvent.click(screen.getByRole("button", { name: "Assigned" }));
  fireEvent.click(screen.getByRole("button", { name: "All tags" }));
  fireEvent.click(
    screen.getByRole("checkbox", {
      name: "Entity (Entity) write tag South",
    }),
  );
  expect(screen.getByLabelText("Entity assigned write tags")).toHaveValue(
    "South",
  );
  expect(screen.getByLabelText("Entity assigned read tags")).toHaveValue(
    "North",
  );
  expect(screen.getByLabelText("Account assigned read tags")).toHaveValue("");
  fireEvent.click(screen.getByRole("button", { name: "Changed" }));
  const undo = screen.getByRole("checkbox", {
    name: "Entity (Entity) write tag South",
  });
  undo.focus();
  fireEvent.click(undo);
  expect(
    screen.getByRole("region", { name: "Dimensional tag assignments" }),
  ).toHaveFocus();
  expect(
    screen.getByText("No tag assignments have changed."),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Assigned" }));
  fireEvent.click(
    screen.getByRole("checkbox", {
      name: "Entity (Entity) read tag North",
    }),
  );
  expect(screen.getByText("Removed", { exact: true })).toBeInTheDocument();
  expect(screen.getByLabelText("Entity assigned read tags")).toHaveValue("");
});

it("preserves invalid exact drafts and never invents an available action or splits an ID into multiple selections", () => {
  const onChange = vi.fn();
  const props = {
    ...common,
    dimensions: [
      ...dimensions,
      { dimensionId: "Bad", name: "Bad", readTags: ["a;b"], writeTags: [] },
    ],
  };
  const { rerender } = render(
    <DimensionalAccessTags {...props} value={initial} onChange={onChange} />,
  );
  expect(
    screen.queryByRole("checkbox", {
      name: "Entity (Entity) write tag ReadOnly",
    }),
  ).toBeNull();
  expect(
    screen.queryByRole("checkbox", { name: "Bad (Bad) read tag a;b" }),
  ).toBeNull();
  expect(onChange).not.toHaveBeenCalled();
  rerender(
    <DimensionalAccessTags
      {...props}
      value={{ readTags: { Entity: "North; North" }, writeTags: {} }}
      onChange={onChange}
    />,
  );
  expect(screen.getByLabelText("Entity assigned read tags")).toHaveValue(
    "North; North",
  );
  expect(
    screen.getByRole("checkbox", { name: "Entity (Entity) read tag South" }),
  ).toBeDisabled();
  expect(screen.getByText(/A tag is repeated/)).toBeInTheDocument();
  expect(onChange).not.toHaveBeenCalled();
  rerender(
    <DimensionalAccessTags
      {...common}
      value={{ readTags: { Entity: "Retired" }, writeTags: {} }}
      onChange={onChange}
    />,
  );
  fireEvent.click(
    screen.getByRole("checkbox", { name: "Entity (Entity) read tag Retired" }),
  );
  expect(onChange).toHaveBeenCalledExactlyOnceWith("readTags", "Entity", "");
});

it("pages large sets, searches all loaded rows, and preserves identity where dimensions share a name or tag", () => {
  const many = Array.from(
    { length: 101 },
    (_, i) => `R${String(i).padStart(3, "0")}`,
  );
  const onChange = vi.fn();
  render(
    <DimensionalAccessTags
      {...common}
      dimensions={[
        {
          ...dimensions[0],
          name: "Regional scope",
          readTags: many,
          writeTags: many,
        },
        { ...dimensions[1], name: "Regional scope" },
      ]}
      value={initial}
      onChange={onChange}
    />,
  );
  expect(screen.getAllByRole("row")).toHaveLength(51);
  fireEvent.click(screen.getByRole("button", { name: "Next tags" }));
  fireEvent.change(screen.getByLabelText("Find a tag or dimension"), {
    target: { value: "R100" },
  });
  fireEvent.click(
    screen.getByRole("checkbox", {
      name: "Regional scope (Entity) read tag R100",
    }),
  );
  expect(onChange).toHaveBeenCalledExactlyOnceWith(
    "readTags",
    "Entity",
    "North; R100",
  );
  fireEvent.change(screen.getByLabelText("Find a tag or dimension"), {
    target: { value: "" },
  });
  fireEvent.change(screen.getByLabelText("Dimension", { exact: true }), {
    target: { value: "Account" },
  });
  expect(
    screen.getByRole("checkbox", {
      name: "Regional scope (Account) read tag North",
    }),
  ).toBeEnabled();
  expect(
    screen.queryByRole("checkbox", {
      name: "Regional scope (Entity) read tag North",
    }),
  ).toBeNull();
});

it("renders read-only assignments without editing controls and locks all drafts during an unresolved change", () => {
  const onChange = vi.fn();
  const { rerender } = render(
    <DimensionalAccessTags
      {...common}
      readOnly
      value={initial}
      onChange={onChange}
    />,
  );
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.queryByLabelText("Entity assigned read tags")).toBeNull();
  expect(
    screen.getAllByText("Assigned", { exact: true }).length,
  ).toBeGreaterThan(1);
  rerender(
    <DimensionalAccessTags
      {...common}
      disabled
      value={initial}
      onChange={onChange}
    />,
  );
  expect(
    screen.getByRole("checkbox", { name: "Entity (Entity) read tag South" }),
  ).toBeDisabled();
  expect(screen.getByLabelText("Entity assigned read tags")).toBeDisabled();
  expect(onChange).not.toHaveBeenCalled();
});
