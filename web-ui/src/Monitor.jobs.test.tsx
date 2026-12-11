import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Monitor } from "./Monitor";
import type { ApplicationCatalog } from "./types";

const app = {
  workspaceId: "ws",
  applicationId: "app",
  name: "Plan",
  status: "active",
};
const catalog = {
  applicationAccess: { role: "Editor", workspaceAdministrator: false },
  enabledCapabilities: [],
  functions: {
    "facts.numeric.batch": {},
    "application.operation.receipt.read": {},
  },
  revisions: { metadata: 1, data: 1, policy: 1, security: 1, commit: 1 },
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("finds the newest owned job beyond a full page of older transitions in one directory read", async () => {
  const newest = "f".repeat(32);
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input) => {
      const url = String(input);
      calls.push(url);
      if (url === "/api/events")
        return Response.json({
          events: Array.from({ length: 100 }, (_, index) => ({
            sequence: index + 1,
            job_id: "a".repeat(32),
            status: "ready",
            occurred_at: "2026-12-01T00:00:00Z",
          })),
          nextSequence: 100,
          hasMore: true,
        });
      if (url === "/api/jobs")
        return Response.json({
          jobs: [
            {
              sequence: 120,
              job_id: newest,
              function_name: "facts.numeric.batch",
              status: "published",
              cell_count: 3,
              created_at: "2026-12-03T12:00:00Z",
              updated_at: "2026-12-03T12:01:00Z",
            },
          ],
          nextSequence: 120,
          hasMore: false,
        });
      throw new Error("Unexpected route: " + url);
    }),
  );
  render(
    <Monitor
      app={app}
      catalog={{
        ...catalog,
        applicationAccess: {
          ...catalog.applicationAccess,
          authorizationModel: "group_assignments",
        },
        ownedJobOperations: ["list", "events", "read"],
      }}
    />,
  );
  expect(
    await screen.findByRole("button", { name: "Open 3 cells #120" }),
  ).toBeVisible();
  expect(calls).toEqual(["/api/jobs"]);
  expect(screen.getByText("Succeeded", { exact: true })).toBeVisible();
});

it("finds a job through current tasks and retains its cancellation outcome while refreshing the task", async () => {
  const id = "a".repeat(32);
  let published = false;
  const calls: string[] = [];
  const task = () => ({
    taskId: id,
    sequence: 105,
    sourceFamily: "Job",
    sourceId: id,
    function: "facts.numeric.batch",
    status: published ? "Succeeded" : "Running",
    progressState: published ? "succeeded" : "inProgress",
    interruptible: !published,
    rerunSupported: false,
    createdAt: "2026-12-01T12:00:00Z",
    updatedAt: published ? "2026-12-01T12:01:00Z" : "2026-12-01T12:00:00Z",
    latestEvent: null,
    events: [],
  });
  vi.spyOn(window, "confirm").mockReturnValue(true);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input, init) => {
      const url = String(input),
        body = JSON.parse(String(init?.body));
      calls.push(url);
      if (url === "/api/tasks")
        return Response.json({
          tasks: [task()],
          nextSequence: 105,
          hasMore: false,
        });
      if (url === "/api/task") {
        expect(body.taskId).toBe(id);
        return Response.json(task());
      }
      if (url === "/api/job") {
        expect(body.jobId).toBe(id);
        return Response.json({
          job_id: id,
          status: published ? "published" : "running",
          receipt_revision: published ? 9 : null,
        });
      }
      if (url === "/api/cancel") {
        expect(body).toEqual({
          workspaceId: "ws",
          applicationId: "app",
          jobId: id,
          confirmed: true,
        });
        published = true;
        return Response.json({ jobId: id, status: "published" });
      }
      throw new Error("Unexpected route: " + url);
    }),
  );
  render(<Monitor app={app} catalog={catalog} />);
  const records = within(screen.getByRole("region", { name: "Task records" }));
  fireEvent.click(
    await records.findByRole("button", {
      name: "Update numeric data",
    }),
  );
  const detail = within(
    await screen.findByRole("complementary", { name: "Selected task detail" }),
  );
  const cancel = await detail.findByRole("button", {
    name: "Request cancellation",
  });
  await waitFor(() => expect(cancel).toBeEnabled());
  fireEvent.click(cancel);
  expect(
    await detail.findByText("This job finished before it could be cancelled."),
  ).toBeVisible();
  await waitFor(() =>
    expect(records.getByRole("table")).toHaveTextContent("Succeeded"),
  );
  expect(
    detail.getByText("This job finished before it could be cancelled."),
  ).toBeVisible();
  expect(
    detail.getByRole("button", { name: "View publication outcome" }),
  ).toBeVisible();
  expect(calls.filter((x) => x === "/api/cancel")).toHaveLength(1);
  expect(calls).not.toContain("/api/events");
  expect(screen.queryByRole("button", { name: "Show jobs" })).toBeNull();
});

it.each([true, false])(
  "reads group-assigned activity through the current job directory and respects cancellation grant=%s",
  async (cancel) => {
    const id = "b".repeat(32);
    const calls: { url: string; body: any }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input, init) => {
        const url = String(input),
          body = JSON.parse(String(init?.body));
        calls.push({ url, body });
        if (url === "/api/jobs") {
          return Response.json({
            jobs: [
              {
                sequence: body.beforeSequence ? 100 : 101,
                job_id: body.beforeSequence ? "e".repeat(32) : id,
                status: body.beforeSequence ? "ready" : "running",
                function_name: "facts.numeric.batch",
                cell_count: 1,
                created_at: "2026-12-03T00:00:00Z",
                updated_at: "2026-12-03T00:00:00Z",
              },
            ],
            nextSequence: body.beforeSequence ? 100 : 101,
            hasMore: !body.beforeSequence,
          });
        }
        if (url === "/api/job")
          return Response.json({
            job_id: id,
            status: "running",
            receipt_revision: null,
          });
        throw new Error("Unexpected route: " + url);
      }),
    );
    render(
      <Monitor
        app={app}
        catalog={{
          ...catalog,
          applicationAccess: {
            ...catalog.applicationAccess,
            role: cancel ? "Reader" : "Editor",
            authorizationModel: "group_assignments",
          },
          ownedJobOperations: cancel
            ? ["list", "events", "read", "cancel"]
            : ["list", "events", "read"],
        }}
      />,
    );
    const activity = within(
      await screen.findByRole("region", { name: "Your data changes" }),
    );
    await activity.findByText("Running");
    fireEvent.click(activity.getByRole("button", { name: "Older changes" }));
    await activity.findByText("Waiting");
    expect(
      activity.queryByText("Running", { exact: true }),
    ).not.toBeInTheDocument();
    fireEvent.click(activity.getByRole("button", { name: "Newer changes" }));
    await activity.findByText("Running");
    const open = activity.getByRole("button", {
      name: "Open 1 cell #101",
    });
    fireEvent.click(open);
    const detail = within(
      await screen.findByRole("complementary", {
        name: "Selected data change",
      }),
    );
    expect(detail.getByRole("heading", { name: "Change #101" })).toBeVisible();
    expect(detail.getByText(id)).not.toBeVisible();
    fireEvent.click(detail.getByText("Change reference"));
    await waitFor(() => expect(detail.getByText(id)).toBeVisible());
    const cancellation = await detail.findByRole("button", {
      name: "Request cancellation",
    });
    await waitFor(() =>
      expect(detail.getByText("Running", { exact: true })).toBeVisible(),
    );
    if (cancel) expect(cancellation).toBeEnabled();
    else expect(cancellation).toBeDisabled();
    fireEvent.click(detail.getByRole("button", { name: "Close data change" }));
    await waitFor(() => expect(open).toHaveFocus());
    expect(calls.map(({ url }) => url)).toEqual([
      "/api/jobs",
      "/api/jobs",
      "/api/jobs",
      "/api/job",
    ]);
    expect(calls[1].body).toEqual({
      workspaceId: "ws",
      applicationId: "app",
      beforeSequence: 101,
      limit: 100,
    });
  },
);

it("keeps a direct-linked job identifiable while the directory is pending and preserves its opened reference", async () => {
  const selected = "f".repeat(32);
  let finish!: (value: Response) => void;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input) => {
      if (String(input) === "/api/jobs")
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      if (String(input) === "/api/job")
        return Response.json({
          job_id: selected,
          status: "published",
          receipt_revision: 9,
        });
      throw new Error("Unexpected route");
    }),
  );
  render(
    <Monitor
      app={app}
      targetTaskId={selected}
      catalog={{
        ...catalog,
        applicationAccess: {
          ...catalog.applicationAccess,
          authorizationModel: "group_assignments",
        },
        ownedJobOperations: ["list", "read"],
      }}
    />,
  );
  const detail = within(
    await screen.findByRole("complementary", { name: "Selected data change" }),
  );
  expect(detail.getByRole("heading", { name: "Data change" })).toBeVisible();
  expect(detail.getByText(selected)).toBeVisible();
  await act(async () =>
    finish(
      Response.json({
        jobs: [
          {
            sequence: 108,
            job_id: selected,
            function_name: "facts.numeric.batch",
            status: "published",
            cell_count: 48,
            created_at: "2026-12-03T12:00:00Z",
            updated_at: "2026-12-03T12:01:00Z",
          },
        ],
        nextSequence: 108,
        hasMore: false,
      }),
    ),
  );
  expect(detail.getByRole("heading", { name: "Change #108" })).toBeVisible();
  expect(detail.getByText(selected)).toBeVisible();
  expect(detail.getByText(/Update 48 cells/)).toBeVisible();
});

it("withdraws owner activity on an access change and discards its late response", async () => {
  let finish!: (value: Response) => void;
  let signal!: AbortSignal;
  const fetch = vi.fn((_input, init) => {
    signal = init.signal;
    return new Promise<Response>((resolve) => {
      finish = resolve;
    });
  });
  vi.stubGlobal("fetch", fetch);
  const group: ApplicationCatalog = {
    ...catalog,
    applicationAccess: {
      ...catalog.applicationAccess,
      authorizationModel: "group_assignments",
    },
    ownedJobOperations: ["list", "events", "read"],
  };
  const view = render(<Monitor app={app} catalog={group} />);
  await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  view.rerender(
    <Monitor app={app} catalog={{ ...group, ownedJobOperations: [] }} />,
  );
  expect(signal.aborted).toBe(true);
  await act(async () =>
    finish(
      Response.json({
        jobs: [
          {
            sequence: 1,
            job_id: "c".repeat(32),
            status: "published",
            function_name: "facts.numeric.batch",
            cell_count: 1,
            created_at: "2026-12-03T00:00:00Z",
            updated_at: "2026-12-03T00:00:00Z",
          },
        ],
        nextSequence: 1,
        hasMore: false,
      }),
    ),
  );
  expect(
    screen.queryByRole("region", { name: "Your data changes" }),
  ).toBeNull();
  expect(
    screen.getByText("Activity is unavailable for your current access."),
  ).toBeVisible();
  expect(fetch).toHaveBeenCalledOnce();
});

it("rejects a non-advancing owned-job page without presenting old activity as current", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        jobs: [
          {
            sequence: 1,
            job_id: "d".repeat(32),
            status: "published",
            function_name: "facts.numeric.batch",
            cell_count: 1,
            created_at: "2026-12-03T00:00:00Z",
            updated_at: "2026-12-03T00:00:00Z",
          },
        ],
        nextSequence: 1,
        hasMore: true,
      }),
    ),
  );
  render(
    <Monitor
      app={app}
      catalog={{
        ...catalog,
        applicationAccess: {
          ...catalog.applicationAccess,
          authorizationModel: "group_assignments",
        },
        ownedJobOperations: ["list", "events", "read"],
      }}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Older changes" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Activity could not be read.",
  );
  expect(
    screen.queryByRole("button", { name: /^Open [0-9]+ cells? #/ }),
  ).toBeNull();
  expect(screen.queryByText("No data changes are available.")).toBeNull();
});
