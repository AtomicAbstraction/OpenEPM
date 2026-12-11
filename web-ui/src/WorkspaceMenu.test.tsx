import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WorkspaceMenu } from "./WorkspaceMenu";

afterEach(() => vi.restoreAllMocks());

function menu() {
  return render(
    <>
      <WorkspaceMenu
        area="metadata"
        label="Model actions"
        selectedLabel=""
        alwaysCollapsed
      >
        <button>Model access</button>
      </WorkspaceMenu>
      <button>Outside</button>
    </>,
  );
}

it("keeps collapsed controls out of the accessible navigation until requested", () => {
  menu();
  const toggle = screen.getByRole("button", { name: "Model actions" });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByRole("button", { name: "Model access" })).toBeNull();
  fireEvent.click(toggle);
  expect(screen.getByRole("button", { name: "Model access" })).toBeVisible();
  expect(toggle).toHaveAttribute("aria-expanded", "true");
});

it("closes with Escape and returns keyboard focus to its visible control", () => {
  menu();
  const toggle = screen.getByRole("button", { name: "Model actions" });
  fireEvent.click(toggle);
  const item = screen.getByRole("button", { name: "Model access" });
  item.focus();
  fireEvent.keyDown(item, { key: "Escape" });
  expect(toggle).toHaveFocus();
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByRole("button", { name: "Model access" })).toBeNull();
});

it("closes on outside focus without moving it back into the menu", () => {
  menu();
  fireEvent.click(screen.getByRole("button", { name: "Model actions" }));
  screen.getByRole("button", { name: "Model access" }).focus();
  const outside = screen.getByRole("button", { name: "Outside" });
  act(() => outside.focus());
  expect(outside).toHaveFocus();
  expect(screen.getByRole("button", { name: "Model actions" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
});

it("does not treat a wide resize as permission to focus a permanently hidden link", () => {
  let changed: (() => void) | undefined;
  vi.spyOn(window, "matchMedia").mockImplementation(
    () =>
      ({
        matches: false,
        addEventListener: (_: string, listener: () => void) => {
          changed = listener;
        },
        removeEventListener: vi.fn(),
      }) as unknown as MediaQueryList,
  );
  menu();
  const toggle = screen.getByRole("button", { name: "Model actions" });
  toggle.focus();
  act(() => changed?.());
  expect(toggle).toHaveFocus();
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(toggle);
  const item = screen.getByRole("button", { name: "Model access" });
  item.focus();
  fireEvent.pointerDown(document.body);
  item.blur();
  act(() => changed?.());
  expect(document.body).toHaveFocus();
});

it("retains a visible return target while a navigation guard owns focus", () => {
  render(
    <>
      <WorkspaceMenu
        area="metadata"
        label="Setup"
        selectedLabel=""
        alwaysCollapsed
      >
        <button>Properties & access</button>
      </WorkspaceMenu>
      <div role="dialog" aria-label="Unsaved work">
        <button>Keep editing</button>
      </div>
    </>,
  );
  const toggle = screen.getByRole("button", { name: "Setup" });
  fireEvent.click(toggle);
  const origin = screen.getByRole("button", { name: "Properties & access" });
  origin.focus();
  const guard = screen.getByRole("button", { name: "Keep editing" });
  fireEvent.pointerDown(guard);
  act(() => guard.focus());
  expect(guard).toHaveFocus();
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  expect(origin).toBeVisible();
  act(() => origin.focus());
  expect(origin).toHaveFocus();
});
