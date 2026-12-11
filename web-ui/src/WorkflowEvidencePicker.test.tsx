import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { expect, it, vi } from "vitest";
import {
  WorkflowEvidencePicker,
  type WorkflowEvidenceOption,
} from "./WorkflowEvidencePicker";

const context = {};
const options: WorkflowEvidenceOption[] = Array.from(
  { length: 12 },
  (_, index) => ({
    selectionKey: `receipt-${index + 1}`,
    label: "Application rule run",
    occurredAt: new Date(Date.UTC(2026, 10, 30, 9, index)).toISOString(),
    outcome: "Committed",
    current: index !== 1,
  }),
);
function Controlled({
  scope = context,
  rows = options,
  disabled = false,
  requireCurrent = false,
  change = vi.fn(),
}) {
  const [value, setValue] = useState("");
  return (
    <WorkflowEvidencePicker
      context={scope}
      options={rows}
      value={value}
      disabled={disabled}
      requireCurrent={requireCurrent}
      onChange={(next) => {
        setValue(next);
        change(next);
      }}
    />
  );
}

it("requires an explicit exact choice, retains focus when collapsing, and clears without choosing another receipt", () => {
  const change = vi.fn();
  render(<Controlled change={change} />);
  expect(change).not.toHaveBeenCalled();
  expect(screen.getAllByRole("listitem")).toHaveLength(5);
  fireEvent.click(
    screen.getByRole("button", { name: "Select receipt receipt-1" }),
  );
  expect(change).toHaveBeenLastCalledWith("receipt-1");
  expect(
    screen.getByRole("button", { name: "Change completed activity" }),
  ).toHaveFocus();
  expect(screen.queryByRole("list")).toBeNull();
  expect(
    screen.getByRole("status", { name: "Selected completed activity" }),
  ).toHaveTextContent("Application rule run");
  fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
  expect(change).toHaveBeenLastCalledWith("");
  expect(change).toHaveBeenCalledTimes(2);
  expect(
    screen.getByRole("button", { name: "Hide completed activities" }),
  ).toHaveFocus();
  expect(
    screen.getByRole("status", { name: "Selected completed activity" }),
  ).toHaveTextContent("No completed activity selected");
});

it("searches and pages only loaded options without changing the selected receipt; append preserves the choice", () => {
  const change = vi.fn();
  const { rerender } = render(
    <Controlled change={change} rows={options.slice(0, 10)} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Next choices" }));
  fireEvent.click(
    screen.getByRole("button", { name: "Select receipt receipt-9" }),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Change completed activity" }),
  );
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "receipt-1" },
  });
  expect(screen.getAllByRole("listitem")).toHaveLength(2);
  expect(change).toHaveBeenCalledExactlyOnceWith("receipt-9");
  rerender(<Controlled change={change} rows={options} />);
  expect(screen.getAllByRole("listitem")).toHaveLength(4);
  expect(change).toHaveBeenCalledTimes(1);
  const summary = screen.getByRole("status", {
    name: "Selected completed activity",
  });
  expect(summary.querySelector("time")).toHaveAttribute(
    "datetime",
    options[8].occurredAt,
  );
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "unmatched" },
  });
  expect(
    screen.getByText("No loaded completed activity matches this search."),
  ).toBeVisible();
  expect(summary.querySelector("time")).toHaveAttribute(
    "datetime",
    options[8].occurredAt,
  );
});

it("resets presentation with the request context and returns focus on Escape", () => {
  const change = vi.fn();
  const { rerender } = render(<Controlled change={change} />);
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "receipt-9" },
  });
  screen.getByRole("searchbox").focus();
  fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Escape" });
  expect(
    screen.getByRole("button", { name: "Choose completed activity" }),
  ).toHaveFocus();
  expect(screen.queryByRole("searchbox")).toBeNull();
  rerender(<Controlled change={change} scope={{}} />);
  expect(screen.getByRole("searchbox")).toHaveValue("");
  expect(screen.getAllByRole("listitem")).toHaveLength(5);
  expect(change).not.toHaveBeenCalled();
});

it("keeps existing numeric date searches while showing the recorded time consistently before and after selection", () => {
  const change = vi.fn();
  render(<Controlled change={change} />);
  const first = screen.getAllByRole("listitem")[0].querySelector("time")!;
  const displayed = first.textContent;
  expect(first).toHaveAttribute("title", options[0].occurredAt);
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: new Date(options[8].occurredAt).toLocaleString() },
  });
  expect(screen.getAllByRole("listitem")).toHaveLength(1);
  expect(change).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: displayed },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Select receipt receipt-1" }),
  );
  const selected = screen
    .getByRole("status", {
      name: "Selected completed activity",
    })
    .querySelector("time");
  expect(selected).toHaveTextContent(displayed!);
  expect(selected).toHaveAttribute("datetime", options[0].occurredAt);
  expect(selected).toHaveAttribute("title", options[0].occurredAt);
  expect(change).toHaveBeenCalledExactlyOnceWith("receipt-1");
});

it("enforces current-required and disabled states without taking over backend eligibility", () => {
  const change = vi.fn();
  const { rerender } = render(<Controlled change={change} requireCurrent />);
  const historical = screen.getByRole("button", {
    name: "Select receipt receipt-2",
  });
  expect(historical).toBeDisabled();
  fireEvent.click(historical);
  expect(change).not.toHaveBeenCalled();
  rerender(<Controlled change={change} disabled />);
  expect(
    within(
      screen.getByRole("group", { name: "Completion evidence" }),
    ).getByRole("button", {
      name: "Select receipt receipt-1",
    }),
  ).toBeDisabled();
  fireEvent.click(
    screen.getByRole("button", { name: "Select receipt receipt-1" }),
  );
  expect(change).not.toHaveBeenCalled();
  rerender(<Controlled change={change} />);
  fireEvent.click(
    screen.getByRole("button", { name: "Select receipt receipt-2" }),
  );
  expect(change).toHaveBeenCalledExactlyOnceWith("receipt-2");
});
