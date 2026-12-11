import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MetadataDimensionRow } from "./MetadataDimensionRow";

const dimension = {
  dimension_id: "Market",
  name: "Commercial reporting by legal entity and operating market — Actual",
  model_role: "Custom",
  status: "Active",
  short_description:
    "Planning scope\nKeep the full second line and its final qualifier: statutory.",
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
function row(openHierarchy?: () => void) {
  const openMembers = vi.fn();
  const openProperties = vi.fn();
  const result = render(
    <table>
      <tbody>
        <MetadataDimensionRow
          dimension={dimension}
          selected={false}
          onOpenMembers={openMembers}
          onOpenProperties={openProperties}
          onOpenHierarchy={openHierarchy}
        />
      </tbody>
    </table>,
  );
  return { ...result, openMembers, openProperties };
}
it("keeps full text and navigation distinct, including without resize observation", () => {
  vi.stubGlobal("ResizeObserver", undefined);
  const { openMembers, openProperties } = row();
  const toggle = screen.getByRole("button", { name: "Full text for Market" });
  toggle.focus();
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  const reading = screen.getByRole("region", { name: "Full text for Market" });
  expect(reading.querySelector("p")?.textContent).toBe(
    dimension.short_description,
  );
  expect(within(reading).getByText(dimension.name)).toBeInTheDocument();
  expect(openMembers).not.toHaveBeenCalled();
  expect(openProperties).not.toHaveBeenCalled();
  fireEvent.click(toggle);
  expect(
    screen.queryByRole("region", { name: "Full text for Market" }),
  ).toBeNull();
  expect(toggle).toHaveFocus();
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(
    screen.getByRole("button", { name: dimension.name + " Market" }),
  );
  expect(openMembers).toHaveBeenCalledOnce();
  fireEvent.click(
    screen.getByRole("button", { name: "Properties for " + dimension.name }),
  );
  expect(openProperties).toHaveBeenCalledOnce();
});
it("only offers disclosure for overflow and retains its control while reading after resize", () => {
  let measure: () => void = () => {};
  const disconnect = vi.fn();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        measure = callback;
      }
      observe() {}
      disconnect = disconnect;
    },
  );
  let height = 20;
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(20);
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(
    () => height,
  );
  const { unmount } = row();
  expect(
    screen.queryByRole("button", { name: "Full text for Market" }),
  ).toBeNull();
  height = 80;
  act(() => measure());
  const toggle = screen.getByRole("button", { name: "Full text for Market" });
  fireEvent.click(toggle);
  height = 20;
  act(() => measure());
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  expect(
    screen.getByRole("region", { name: "Full text for Market" }),
  ).toBeInTheDocument();
  fireEvent.click(toggle);
  expect(
    screen.queryByRole("button", { name: "Full text for Market" }),
  ).toBeNull();
  expect(
    screen.getByRole("button", { name: "Properties for " + dimension.name }),
  ).toHaveFocus();
  unmount();
  expect(disconnect).toHaveBeenCalled();
});

it("keeps hierarchy navigation distinct from member and property navigation", () => {
  const openHierarchy = vi.fn();
  const { openMembers, openProperties } = row(openHierarchy);
  fireEvent.click(
    screen.getByRole("button", { name: "Hierarchy for " + dimension.name }),
  );
  expect(openHierarchy).toHaveBeenCalledOnce();
  expect(openMembers).not.toHaveBeenCalled();
  expect(openProperties).not.toHaveBeenCalled();
});
