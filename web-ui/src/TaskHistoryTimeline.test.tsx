import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { TaskHistoryTimeline, type TaskEvent } from "./TaskHistoryTimeline";

it("keeps transitions, failures and receipts visible while retaining every running claim and timestamp", () => {
  const events: TaskEvent[] = [
    { event: 1, status: "Accepted" },
    { event: 2, status: "Running", claimGeneration: 1 },
    { event: 3, status: "Running", claimGeneration: 1 },
    { event: 4, status: "Running", claimGeneration: 2 },
    { event: 5, status: "Running", claimGeneration: 2, receiptRevision: 1 },
    { event: 6, status: "Running", claimGeneration: 2, receiptRevision: 1 },
    { event: 7, status: "Running", errorCode: "RECOVERY_REQUIRED" },
    { event: 8, status: "PartiallySucceeded" },
  ].map((event) => ({ ...event, occurredAt: `time-${event.event}` }));
  const view = render(
    <TaskHistoryTimeline
      events={events}
      latestEvent={8}
      formatTime={(value) => value ?? "—"}
    />,
  );
  expect(view.container.querySelectorAll(".task-timeline > li")).toHaveLength(
    5,
  );
  expect(screen.getByText("RECOVERY_REQUIRED")).toBeVisible();
  expect(view.container.querySelector(".current")).toHaveTextContent(
    "Partially succeeded",
  );
  const groups = view.container.querySelectorAll("details");
  expect(groups).toHaveLength(2);
  groups.forEach((group) => {
    expect(group).not.toHaveAttribute("open");
    fireEvent.click(group.querySelector("summary")!);
    expect(group).toHaveAttribute("open");
  });
  expect(within(groups[0]).getByText("time-2")).toBeVisible();
  expect(within(groups[0]).getByText("time-3")).toBeVisible();
  expect(within(groups[0]).getByText("Event 4 · Claim 2")).toBeVisible();
  expect(within(groups[0]).getByText("time-4")).toBeVisible();
  expect(within(groups[1]).getByText("time-5")).toBeVisible();
  expect(within(groups[1]).getByText("time-6")).toBeVisible();
});

it("preserves an expanded progress group and its focus when the next loaded page continues it", () => {
  const events = [1, 2].map((event) => ({
    event,
    status: "Running",
    occurredAt: `time-${event}`,
  }));
  const formatTime = (value?: string) => value ?? "—";
  const view = render(
    <TaskHistoryTimeline events={events} formatTime={formatTime} />,
  );
  const summary = view.container.querySelector("summary")!;
  fireEvent.click(summary);
  summary.focus();
  view.rerender(
    <TaskHistoryTimeline
      events={[
        ...events,
        { event: 3, status: "Running", occurredAt: "time-3" },
      ]}
      latestEvent={3}
      formatTime={formatTime}
    />,
  );
  expect(summary).toHaveFocus();
  expect(summary.parentElement).toHaveAttribute("open");
  expect(summary).toHaveTextContent("3 updates");
  expect(screen.getByText("Event 3")).toBeVisible();
  expect(view.container.querySelector(".current")).toHaveTextContent(
    "Latest recorded",
  );
});

it("does not hide repeated failures or invent continuity for missing or nonconsecutive event ordinals", () => {
  const events = [
    { status: "Running" },
    { status: "Running" },
    { event: 3, status: "Running" },
    { event: 5, status: "Running" },
    { event: 6, status: "Failed" },
    { event: 7, status: "Failed" },
  ];
  const view = render(
    <TaskHistoryTimeline events={events} formatTime={() => "—"} />,
  );
  expect(view.container.querySelectorAll(".task-timeline > li")).toHaveLength(
    6,
  );
  expect(view.container.querySelector("details")).toBeNull();
});
