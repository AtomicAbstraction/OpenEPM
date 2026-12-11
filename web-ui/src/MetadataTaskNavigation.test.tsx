import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { MetadataTaskNavigation } from "./MetadataTaskNavigation";

function options(section: "members" | "tree" | "relationships" | "attributes") {
  return {
    dimensionName: "Accounts",
    scopeKey: "application-a:Account:user-a",
    section,
    onNavigate: vi.fn(),
  };
}

it("offers two main tasks and opens setup choices without first navigating away", () => {
  const props = options("members");
  render(<MetadataTaskNavigation {...props} />);
  const tasks = screen.getByRole("navigation", {
    name: "Accounts metadata views",
  });
  expect(
    within(tasks).getByRole("button", { name: "Members" }),
  ).toHaveAttribute("aria-current", "page");
  expect(screen.queryByRole("button", { name: "Attributes" })).toBeNull();
  fireEvent.click(within(tasks).getByRole("button", { name: "Setup" }));
  expect(props.onNavigate).not.toHaveBeenCalled();
  const setup = screen.getByRole("navigation", {
    name: "Accounts setup views",
  });
  expect(
    within(setup)
      .getAllByRole("button")
      .map((b) => b.textContent),
  ).toEqual(["Attributes", "Security tags", "Properties & access"]);
  fireEvent.click(within(setup).getByRole("button", { name: "Attributes" }));
  expect(props.onNavigate).toHaveBeenCalledExactlyOnceWith("attributes");
});

it("keeps the current table representation and leaves every other task directly reachable", () => {
  const props = options("relationships");
  render(<MetadataTaskNavigation {...props} />);
  const table = screen.getByRole("button", { name: "Table" });
  expect(table).toHaveAttribute("aria-current", "page");
  fireEvent.click(table);
  expect(props.onNavigate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Members" }));
  expect(props.onNavigate).toHaveBeenCalledExactlyOnceWith("members");
});

it("opens either hierarchy representation directly without an intermediate route", () => {
  const props = options("members");
  render(<MetadataTaskNavigation {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "Members" }));
  expect(props.onNavigate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Table" }));
  expect(props.onNavigate).toHaveBeenCalledExactlyOnceWith("relationships");
  props.onNavigate.mockClear();
  fireEvent.click(screen.getByRole("button", { name: "Tree" }));
  expect(props.onNavigate).toHaveBeenCalledExactlyOnceWith("tree");
});

it("marks the current setup destination and closes a no-op selection without invoking navigation guards", () => {
  const props = options("attributes");
  render(<MetadataTaskNavigation {...props} />);
  const toggle = screen.getByRole("button", { name: "Setup" });
  expect(toggle).toHaveAttribute("aria-current", "page");
  fireEvent.click(toggle);
  const current = screen.getByRole("button", { name: "Attributes" });
  expect(current).toHaveAttribute("aria-current", "page");
  current.focus();
  fireEvent.click(current);
  expect(props.onNavigate).not.toHaveBeenCalled();
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(toggle).toHaveFocus();
});

it("closes an open setup disclosure on an identity change even when the dimension name is identical", () => {
  const props = options("members");
  const { rerender } = render(<MetadataTaskNavigation {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "Setup" }));
  expect(screen.getByRole("button", { name: "Setup" })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  const navigate = vi.fn();
  rerender(
    <MetadataTaskNavigation
      {...props}
      scopeKey="application-b:Account:user-b"
      onNavigate={navigate}
    />,
  );
  expect(screen.getByRole("button", { name: "Setup" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  fireEvent.click(screen.getByRole("button", { name: "Setup" }));
  fireEvent.click(screen.getByRole("button", { name: "Properties & access" }));
  expect(navigate).toHaveBeenCalledExactlyOnceWith("settings");
  expect(props.onNavigate).not.toHaveBeenCalled();
});
