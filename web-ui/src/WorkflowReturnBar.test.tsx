import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WorkflowReturnBar } from "./WorkflowReturnBar";
import { currentWorkflowReturn, type Occurrence } from "./workflow-occurrence";
import type { ApplicationCatalog, Scope } from "./types";
import type { WorkflowReference } from "./reference-handoff";

const scope: Scope = { workspaceId: "ws", applicationId: "forecast" };
const target: WorkflowReference = {
  kind: "workflowActivity",
  occurrenceId: "1".repeat(32),
  activityId: "prepare",
};
const catalog: ApplicationCatalog = {
  applicationAccess: {
    role: "Editor",
    workspaceAdministrator: false,
    subjectId: "planner",
  },
  accessContext: "planner-current",
  enabledCapabilities: [],
  functions: { "application.workflow.occurrence.read": {} },
  revisions: { metadata: 1, policy: 1, data: 1, security: 1, commit: 1 },
};
const reason =
  "Revise Corporate / Revenue.\n\nKeep the entered parent balance unchanged.";
const returned = {
  ordinal: 103,
  eventType: "ActivityReturned",
  activityId: "review",
  operationId: "returned-current",
  evidence: { kind: "ReviewReturn", reason, targetActivityId: "prepare" },
  committedRevision: 19,
  createdAt: "2026-12-06T16:00:00Z",
};
const occurrence: Occurrence = {
  occurrenceId: target.occurrenceId,
  flowId: "forecast-review",
  flowStateToken: "a".repeat(64),
  definitionDigest: "b".repeat(64),
  occurrenceStateToken: "c".repeat(64),
  status: "Active",
  lastEventOrdinal: 103,
  activities: [
    {
      activityId: "prepare",
      kind: "Action",
      status: "Ready",
      activityStateToken: "d".repeat(64),
    },
    {
      activityId: "review",
      kind: "Review",
      status: "Returned",
      activityStateToken: "e".repeat(64),
      operationId: returned.operationId,
      returnedToActivityId: "prepare",
    },
  ],
  events: [
    {
      ...returned,
      ordinal: 1,
      operationId: "old",
      evidence: {
        kind: "ReviewReturn",
        reason: "Obsolete notes",
        targetActivityId: "prepare",
      },
    },
  ],
  nextEventOrdinal: 1,
  currentReturns: [returned],
};
const props = { scope, catalog, target, disabled: false, onReturn: vi.fn() };
afterEach(() => vi.unstubAllGlobals());

it("shows exact current feedback from a single bounded read, independently of event history", async () => {
  const fetcher = vi.fn(async (_url: unknown, _init?: RequestInit) =>
    Response.json({ result: occurrence }),
  );
  vi.stubGlobal("fetch", fetcher);
  render(<WorkflowReturnBar {...props} />);
  const feedback = await screen.findByRole("region", {
    name: "Review feedback",
  });
  expect(feedback.querySelector("p")?.textContent).toBe(reason);
  expect(screen.queryByText("Obsolete notes")).toBeNull();
  expect(fetcher).toHaveBeenCalledOnce();
  expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual({
    ...scope,
    program: {
      languageVersion: 2,
      function: "application.workflow.occurrence.read",
      arguments: {
        occurrenceId: target.occurrenceId,
        eventLimit: 1,
        afterEventOrdinal: 0,
        includeCurrentReturns: true,
      },
    },
  });
  fireEvent.click(screen.getByRole("button", { name: "Return to activity" }));
  expect(props.onReturn).toHaveBeenCalledOnce();
});

it.each([
  "scope",
  "identity",
  "authority",
  "activity",
  "occurrence",
  "capability",
  "metadata",
])(
  "clears feedback immediately after a %s change and ignores the previous response",
  async (change) => {
    const pending: { finish: (r: Response) => void; signal: AbortSignal }[] =
      [];
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url, init) =>
          new Promise<Response>((finish) =>
            pending.push({ finish, signal: init.signal }),
          ),
      ),
    );
    const view = render(<WorkflowReturnBar {...props} />);
    await act(async () =>
      pending[0].finish(Response.json({ result: occurrence })),
    );
    expect(
      screen.getByRole("region", { name: "Review feedback" }),
    ).toBeVisible();
    const refreshing = {
      ...catalog,
      revisions: { ...catalog.revisions, commit: 2 },
    };
    view.rerender(<WorkflowReturnBar {...props} catalog={refreshing} />);
    expect(
      screen.getByRole("region", { name: "Review feedback" }),
    ).toBeVisible();
    const next = {
      ...props,
      ...(change === "scope"
        ? { scope: { ...scope, applicationId: "other" } }
        : {}),
      ...(change === "activity"
        ? { target: { ...target, activityId: "other" } }
        : {}),
      ...(change === "occurrence"
        ? { target: { ...target, occurrenceId: "2".repeat(32) } }
        : {}),
      catalog:
        change === "identity"
          ? {
              ...refreshing,
              applicationAccess: {
                ...catalog.applicationAccess,
                subjectId: "other",
              },
            }
          : change === "authority"
            ? { ...refreshing, accessContext: "revoked" }
            : change === "capability"
              ? { ...refreshing, functions: {} }
              : change === "metadata"
                ? {
                    ...refreshing,
                    revisions: { ...refreshing.revisions, metadata: 2 },
                  }
                : refreshing,
    };
    view.rerender(<WorkflowReturnBar {...next} />);
    expect(
      screen.queryByRole("region", { name: "Review feedback" }),
    ).toBeNull();
    expect(pending[1].signal.aborted).toBe(true);
    await act(async () =>
      pending[1].finish(Response.json({ result: occurrence })),
    );
    expect(
      screen.queryByRole("region", { name: "Review feedback" }),
    ).toBeNull();
    if (change === "capability") expect(pending).toHaveLength(2);
  },
);

it("keeps feedback steady during a data refresh, then removes it when the activity is complete", async () => {
  let finish!: (r: Response) => void;
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ result: occurrence }))
    .mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
  vi.stubGlobal("fetch", fetcher);
  const view = render(<WorkflowReturnBar {...props} />);
  await screen.findByRole("region", { name: "Review feedback" });
  const details = screen
    .getByRole("region", { name: "Review feedback" })
    .closest("details")!;
  details.open = false;
  view.rerender(
    <WorkflowReturnBar
      {...props}
      catalog={{
        ...catalog,
        revisions: { ...catalog.revisions, data: 2, commit: 2 },
      }}
    />,
  );
  expect(details.isConnected).toBe(true);
  expect(details.open).toBe(false);
  expect(details.querySelector("p")?.textContent).toBe(reason);
  await act(async () =>
    finish(
      Response.json({
        result: {
          ...occurrence,
          activities: occurrence.activities.map((a) => ({
            ...a,
            status: "Completed",
          })),
          currentReturns: [],
        },
      }),
    ),
  );
  expect(screen.queryByText(reason)).toBeNull();
});

it("removes denied feedback and retries only the same current read", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ result: occurrence }))
    .mockResolvedValueOnce(
      Response.json({ code: "APPLICATION_GRANT_REQUIRED" }, { status: 403 }),
    )
    .mockResolvedValueOnce(Response.json({ result: occurrence }));
  vi.stubGlobal("fetch", fetcher);
  const view = render(<WorkflowReturnBar {...props} />);
  await screen.findByRole("region", { name: "Review feedback" });
  view.rerender(
    <WorkflowReturnBar
      {...props}
      catalog={{ ...catalog, revisions: { ...catalog.revisions, commit: 2 } }}
    />,
  );
  const retry = await screen.findByRole("button", { name: "Retry feedback" });
  expect(screen.queryByRole("region", { name: "Review feedback" })).toBeNull();
  fireEvent.click(retry);
  await screen.findByRole("region", { name: "Review feedback" });
  expect(fetcher).toHaveBeenCalledTimes(3);
  const bodies = fetcher.mock.calls.map(([, init]) => JSON.parse(init.body));
  expect(bodies[1]).toEqual(bodies[0]);
  expect(bodies[2]).toEqual(bodies[0]);
});

it("rejects a response from another occurrence", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        result: { ...occurrence, occurrenceId: "2".repeat(32) },
      }),
    ),
  );
  render(<WorkflowReturnBar {...props} />);
  await screen.findByRole("button", { name: "Retry feedback" });
  expect(screen.queryByText(reason)).toBeNull();
});

it.each([
  "cancelled",
  "completed",
  "different operation",
  "different target",
  "future event",
])("does not use %s return instructions", (change) => {
  const value: Occurrence = structuredClone(occurrence);
  if (change === "cancelled") value.status = "Cancelled";
  if (change === "completed") value.activities[0].status = "Completed";
  if (change === "different operation") value.activities[1].operationId = "old";
  if (change === "different target")
    value.activities[1].returnedToActivityId = "other";
  if (change === "future event") value.currentReturns![0].ordinal = 104;
  expect(currentWorkflowReturn(value, "prepare")).toBeUndefined();
});

it("does not restore previous feedback after the current context becomes unavailable", async () => {
  let finish!: (response: Response) => void;
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ result: occurrence }))
    .mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
  vi.stubGlobal("fetch", fetcher);
  const view = render(<WorkflowReturnBar {...props} />);
  await screen.findByRole("region", { name: "Review feedback" });
  view.rerender(<WorkflowReturnBar {...props} disabled />);
  expect(screen.queryByRole("region", { name: "Review feedback" })).toBeNull();
  view.rerender(<WorkflowReturnBar {...props} />);
  expect(screen.queryByRole("region", { name: "Review feedback" })).toBeNull();
  await act(async () =>
    finish(Response.json({ result: { ...occurrence, currentReturns: [] } })),
  );
  expect(screen.queryByText(reason)).toBeNull();
});
