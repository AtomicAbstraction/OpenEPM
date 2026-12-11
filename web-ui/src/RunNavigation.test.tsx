import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { RunNavigation } from "./RunNavigation";

const view = {
  name: "Forecast results",
  viewId: "forecast",
  viewDigest: "a".repeat(64),
  analyticalRead: { semantics: "stored" as const },
};

it("prioritizes the assigned work while preserving the exact remembered data view", () => {
  const onReturn = vi.fn();
  const onOpenView = vi.fn();
  render(
    <RunNavigation
      view={view}
      workReturn={{ label: "Return to activity", onReturn }}
      onOpenView={onOpenView}
      completed
    />,
  );
  const work = screen.getByRole("button", { name: "Return to activity" });
  const data = screen.getByRole("button", { name: "Open Forecast results" });
  expect(work).toHaveClass("primary");
  expect(data).not.toHaveClass("primary");
  fireEvent.click(work);
  expect(onReturn).toHaveBeenCalledOnce();
  expect(onOpenView).not.toHaveBeenCalled();
  fireEvent.click(data);
  const { name: _name, ...exact } = view;
  expect(onOpenView).toHaveBeenCalledWith(exact);
});

it("uses the current work origin and releases priority when the origin is cleared", () => {
  const previous = vi.fn();
  const current = vi.fn();
  const props = { view, onOpenView: vi.fn(), completed: true };
  const rendered = render(
    <RunNavigation
      {...props}
      workReturn={{ label: "Return to task", onReturn: previous }}
    />,
  );
  rendered.rerender(
    <RunNavigation
      {...props}
      workReturn={{ label: "Return to activity", onReturn: current }}
    />,
  );
  expect(screen.queryByRole("button", { name: "Return to task" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Return to activity" }));
  expect(previous).not.toHaveBeenCalled();
  expect(current).toHaveBeenCalledOnce();
  rendered.rerender(<RunNavigation {...props} />);
  expect(
    screen.queryByRole("button", { name: "Return to activity" }),
  ).toBeNull();
  expect(
    screen.getByRole("button", { name: "Return to Forecast results" }),
  ).toHaveClass("primary");
});

it("does not promote a pending run's return action or dispatch while disabled", () => {
  const onReturn = vi.fn();
  render(
    <RunNavigation
      view={null}
      workReturn={{ label: "Return to workflow", onReturn }}
      disabled
    />,
  );
  const button = screen.getByRole("button", { name: "Return to workflow" });
  expect(button).not.toHaveClass("primary");
  expect(button).toBeDisabled();
  fireEvent.click(button);
  expect(onReturn).not.toHaveBeenCalled();
});
