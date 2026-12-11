import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { expect, it } from "vitest";
import { MetadataColumnPicker } from "./MetadataColumnPicker";

const attributes = [
  { attribute_id: "Region", display_name: "Reporting region" },
  { attribute_id: "Owner", display_name: "Planning owner" },
  { attribute_id: "ReviewOwner", display_name: "Planning owner" },
  { attribute_id: "Confidence", display_name: "Forecast confidence" },
];

function Picker() {
  const [selected, setSelected] = useState(["Region", "Owner"]);
  return (
    <MetadataColumnPicker
      attributes={attributes}
      selected={selected}
      maximum={2}
      onChange={setSelected}
      searchable
      status={null}
    />
  );
}

it("makes room for a searched field without losing the query or existing selections", () => {
  render(<Picker />);
  fireEvent.click(screen.getByText("Columns", { exact: true }));
  const search = screen.getByRole("searchbox", {
    name: "Find attribute columns",
  });
  const target = screen.getByRole("checkbox", { name: "Forecast confidence" });
  expect(target).toBeDisabled();
  expect(target).toHaveAccessibleDescription(
    "Confidence Hide an attribute column to show another.",
  );
  fireEvent.change(search, { target: { value: "confidence" } });
  expect(
    screen.getByRole("group", { name: "Shown columns outside this search" }),
  ).toBeVisible();
  expect(
    screen.getByRole("checkbox", { name: "Planning owner Owner" }),
  ).toBeChecked();
  expect(target).not.toBeChecked();
  const region = screen.getByRole("checkbox", { name: "Reporting region" });
  region.focus();
  fireEvent.click(region);
  expect(search).toHaveFocus();
  expect(search).toHaveValue("confidence");
  expect(target).toBeEnabled();
  target.focus();
  fireEvent.click(target);
  expect(target).toBeChecked();
  expect(target).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
  expect(search).toHaveFocus();
  expect(
    screen.getByRole("checkbox", { name: "Planning owner Owner" }),
  ).toBeChecked();
  expect(
    screen.getByRole("checkbox", { name: "Planning owner ReviewOwner" }),
  ).not.toBeChecked();
  expect(
    screen.getByRole("checkbox", { name: "Reporting region" }),
  ).not.toBeChecked();
  expect(
    screen.getByRole("checkbox", { name: "Reporting region" }),
  ).toBeDisabled();
});

it("finds duplicate display names by ID and retains a search when closing with Escape", () => {
  render(<Picker />);
  const summary = screen.getByText("Columns", { exact: true });
  fireEvent.click(summary);
  const search = screen.getByRole("searchbox", {
    name: "Find attribute columns",
  });
  fireEvent.change(search, { target: { value: "ReviewOwner" } });
  expect(
    screen.getByRole("checkbox", { name: "Planning owner ReviewOwner" }),
  ).toBeVisible();
  expect(
    screen.getByRole("checkbox", { name: "Planning owner Owner" }),
  ).toBeChecked();
  fireEvent.keyDown(search, { key: "Escape" });
  expect(summary.closest("details")).not.toHaveAttribute("open");
  expect(summary).toHaveFocus();
  fireEvent.click(summary);
  expect(search).toHaveValue("ReviewOwner");
  fireEvent.change(search, { target: { value: "No matching field" } });
  expect(
    screen.getByText("No matching attributes. Try another name or ID."),
  ).toBeVisible();
  expect(
    screen.getByRole("checkbox", { name: "Planning owner Owner" }),
  ).toBeChecked();
  expect(
    screen.getByRole("checkbox", { name: "Reporting region" }),
  ).toBeChecked();
});
