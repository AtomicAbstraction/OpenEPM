import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import axe from "axe-core";
import { StrictMode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { Monitor, mergeTaskLogPage, taskProgressRows } from "./Monitor";
import {
  mergeTaskListPage,
  taskListBody,
  taskSubjectId,
  taskCalculation,
} from "./task-list";
import serverContracts from "./server-contract-fixtures.json";

afterEach(() => vi.unstubAllGlobals());

const catalog = {
  applicationAccess: { role: "Editor", workspaceAdministrator: false },
  enabledCapabilities: [],
  functions: { "facts.expression.calculate": {} },
  revisions: { metadata: 1, data: 1, policy: 1, security: 1, commit: 1 },
};

const monitorApplication = {
  workspaceId: "ws",
  applicationId: "app",
  name: "Plan",
  status: "active",
};

const selectionTasks = ["task-one", "task-two"].map((taskId, index) => ({
  taskId,
  sequence: 2 - index,
  sourceFamily: "Job",
  function: `${taskId}.calculate`,
  status: "Running",
  progressState: "inProgress" as const,
  interruptible: true,
  rerunSupported: true,
  latestEvent: null,
  events: [],
}));

it("uses only a recognized native rule subject as display identity", () => {
  const row = { ...selectionTasks[0], sourceFamily: "ApplicationRuleWorkflow" };
  expect(
    taskSubjectId({
      ...row,
      subject: { kind: "ApplicationRule", id: "Forecast.Revenue" },
    }),
  ).toBe("Forecast.Revenue");
  for (const subject of [
    null,
    { kind: "Unknown", id: "Forecast.Revenue" },
    { kind: "ApplicationRule", id: "Forecast.Revenue\n" },
    { kind: "ApplicationRule", id: "" },
  ]) {
    expect(taskSubjectId({ ...row, subject })).toBeNull();
  }
  expect(
    taskSubjectId({
      ...row,
      sourceFamily: "PythonBuild",
      subject: { kind: "ApplicationRule", id: "Forecast.Revenue" },
    }),
  ).toBeNull();
});

it("finds a run by its authorized rule identity and withdraws that identity on reread", async () => {
  const sourceId = "e".repeat(32);
  let subject: { kind: string; id: string } | null = {
    kind: "ApplicationRule",
    id: "Forecast.Revenue",
  };
  const task = () => ({
    ...selectionTasks[0],
    taskId: `u:${sourceId}`,
    sourceId,
    sourceFamily: "ApplicationRuleWorkflow",
    function: "application.rule.run",
    subject,
  });
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url) => {
      calls.push(url);
      if (url === "/api/tasks")
        return Response.json({
          tasks: [task()],
          nextSequence: 2,
          hasMore: false,
        });
      if (url === "/api/task")
        return Response.json({
          ...task(),
          events: [],
          nextEvent: 0,
          hasMoreEvents: false,
        });
      throw new Error(`Unexpected request: ${url}`);
    }),
  );
  render(<Monitor app={monitorApplication} catalog={catalog} />);
  await screen.findByRole("button", { name: "Forecast.Revenue" });
  expect(screen.queryByText(sourceId)).toBeNull();
  const search = screen.getByRole("searchbox", { name: "Search loaded tasks" });
  fireEvent.change(search, { target: { value: "revenue" } });
  fireEvent.click(screen.getByRole("button", { name: "Forecast.Revenue" }));
  expect(
    await screen.findByRole("heading", { name: "Forecast.Revenue" }),
  ).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Close task detail" }));
  fireEvent.change(search, { target: { value: sourceId } });
  expect(
    screen.getByRole("button", { name: "Forecast.Revenue" }),
  ).toBeVisible();
  subject = null;
  fireEvent.click(screen.getByRole("button", { name: /^Refresh$/ }));
  await waitFor(() =>
    expect(
      screen.queryByRole("button", { name: "Forecast.Revenue" }),
    ).toBeNull(),
  );
  expect(calls.every((url) => ["/api/tasks", "/api/task"].includes(url))).toBe(
    true,
  );
  fireEvent.change(search, { target: { value: "revenue" } });
  expect(
    screen.getByText("No loaded tasks match the current filters."),
  ).toBeVisible();
});

it("shows an incomplete attention search as unavailable instead of an empty task list", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      if (url !== "/api/tasks") throw new Error("Unexpected request");
      const body = JSON.parse(init.body);
      return body.attentionOnly
        ? new Response(
            JSON.stringify({ code: "TASK_VISIBILITY_SEARCH_INCOMPLETE" }),
            { status: 400 },
          )
        : taskListResponse();
    }),
  );
  render(<Monitor app={monitorApplication} catalog={catalog} />);
  await screen.findByRole("button", { name: "task-one.calculate" });
  fireEvent.click(screen.getByRole("button", { name: "Needs attention" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "TASK_VISIBILITY_SEARCH_INCOMPLETE",
  );
  expect(
    screen.getByText("Task results are unavailable. Refresh to retry."),
  ).toBeVisible();
  expect(
    screen.queryByText("No visible durable tasks for this application."),
  ).toBeNull();
  expect(screen.queryByText("No task families are visible.")).toBeNull();
  expect(screen.queryByText(/0 matching/)).toBeNull();
});

it("loads older task pages with the visible cursor and preserves the loaded counts", async () => {
  const cursors: number[] = [];
  const newest = { ...selectionTasks[0], sequence: 9 };
  const older = {
    ...selectionTasks[1],
    sequence: 4,
    status: "NeedsInspection",
    progressState: "attention",
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      if (url !== "/api/tasks") throw new Error("Unexpected request");
      const { afterSequence } = JSON.parse(init.body);
      cursors.push(afterSequence);
      return new Response(
        JSON.stringify(
          afterSequence === 0
            ? { tasks: [newest], nextSequence: 9, hasMore: true }
            : afterSequence === 9
              ? { tasks: [older], nextSequence: 4, hasMore: true }
              : { tasks: [], nextSequence: 4, hasMore: false },
        ),
      );
    }),
  );
  render(<Monitor app={monitorApplication} catalog={catalog} />);
  await screen.findByRole("button", { name: newest.function });
  expect(screen.getByRole("status")).toHaveTextContent(
    "1 task loaded. More tasks are available.",
  );
  fireEvent.click(
    screen.getByText("Workload by type", { selector: "summary" }),
  );
  expect(
    screen.getByRole("region", { name: "Task progress matrix" }),
  ).toHaveAttribute("tabindex", "0");
  fireEvent.click(screen.getByRole("button", { name: "Load older tasks" }));
  await screen.findByRole("button", { name: older.function });
  expect(
    screen.getByText(/2 matching · 2 loaded · more available/),
  ).toBeVisible();
  const next = screen.getByRole("button", { name: "Load older tasks" });
  next.focus();
  fireEvent.click(next);
  await waitFor(() => {
    expect(screen.getByText("2 matching · 2 loaded")).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent(/^2 tasks loaded\.$/);
    expect(next).toHaveAttribute("aria-disabled", "true");
  });
  expect(next).toHaveFocus();
  expect(next).toHaveAccessibleDescription("2 tasks loaded.");
  expect(cursors).toEqual([0, 9, 4]);
});

it("settles the task list after Escape closes a detail during Refresh", async () => {
  let finishList: (response: Response) => void = () => {};
  let finishDetail: (response: Response) => void = () => {};
  const refreshedList = new Promise<Response>((resolve) => {
    finishList = resolve;
  });
  const refreshedDetail = new Promise<Response>((resolve) => {
    finishDetail = resolve;
  });
  let listSignal: AbortSignal | null | undefined;
  let detailSignal: AbortSignal | null | undefined;
  const [original, replacement] = selectionTasks;
  let refreshing = false;
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/tasks") {
        if (!refreshing)
          return Promise.resolve(
            Response.json({
              tasks: [original],
              nextSequence: original.sequence,
              hasMore: false,
            }),
          );
        listSignal = init?.signal;
        return refreshedList;
      }
      if (String(input) === "/api/task") {
        if (!refreshing) return Promise.resolve(Response.json(original));
        detailSignal = init?.signal;
        return refreshedDetail;
      }
      throw new Error("Unexpected route");
    }),
  );

  render(<Monitor app={monitorApplication} catalog={catalog} />);
  fireEvent.click(
    await screen.findByRole("button", { name: original.function }),
  );
  const close = await screen.findByRole("button", {
    name: "Close task detail",
  });
  refreshing = true;
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  fireEvent.keyDown(close, { key: "Escape" });

  expect(detailSignal?.aborted).toBe(true);
  expect(listSignal?.aborted).toBe(false);
  expect(
    screen.getByRole("searchbox", { name: "Search loaded tasks" }),
  ).toHaveFocus();

  await act(async () =>
    finishList(
      Response.json({
        tasks: [replacement],
        nextSequence: replacement.sequence,
        hasMore: false,
      }),
    ),
  );
  expect(
    screen.getByRole("button", { name: replacement.function }),
  ).toBeVisible();
  expect(screen.getByRole("status")).toHaveTextContent(/^1 task loaded\.$/);

  await act(async () => finishDetail(Response.json(original)));
  expect(
    screen.queryByRole("complementary", { name: "Selected task detail" }),
  ).toBeNull();
});

it("announces a direct task reference only while its detail read is pending", async () => {
  const [task] = selectionTasks;
  let finishDetail: (response: Response) => void = () => {};
  const detail = new Promise<Response>((resolve) => {
    finishDetail = resolve;
  });
  const fetch = vi.fn(async (url) => {
    if (url === "/api/tasks") return taskListResponse();
    if (url === "/api/task") return detail;
    throw new Error("Unexpected route");
  });
  vi.stubGlobal("fetch", fetch);
  render(
    <Monitor
      app={monitorApplication}
      catalog={catalog}
      targetTaskId={task.taskId}
    />,
  );
  const pending = "Checking current access to the referenced task…";
  expect(await screen.findByText(pending)).toBeVisible();
  await act(async () => finishDetail(Response.json(task)));
  fireEvent.click(
    await screen.findByRole("button", { name: "Close task detail" }),
  );
  expect(screen.queryByText(pending)).not.toBeInTheDocument();
  expect(fetch.mock.calls.filter(([url]) => url === "/api/task")).toHaveLength(
    1,
  );
});

it("refreshes the exact open task from waiting through success and clears it on refusal", async () => {
  const calls: string[] = [];
  let state = "Waiting";
  const task = { ...selectionTasks[0], sourceFamily: "Job" };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push(url);
      if (url === "/api/tasks")
        return new Response(
          JSON.stringify({
            tasks:
              state === "Denied"
                ? []
                : [
                    {
                      ...task,
                      status: state,
                      progressState:
                        state === "Succeeded" ? "succeeded" : "inProgress",
                    },
                  ],
            nextSequence: state === "Denied" ? 0 : task.sequence,
            hasMore: false,
          }),
        );
      if (url !== "/api/task" || body.taskId !== task.taskId)
        throw new Error("Unexpected request");
      return state === "Denied"
        ? new Response(JSON.stringify({ error: "TASK_UNAVAILABLE" }), {
            status: 403,
          })
        : new Response(
            JSON.stringify({
              ...task,
              status: state,
              progressState: state === "Succeeded" ? "succeeded" : "inProgress",
            }),
          );
    }),
  );
  render(
    <Monitor
      app={monitorApplication}
      catalog={catalog}
      targetTaskId={task.taskId}
    />,
  );
  expect(
    await screen.findByRole("region", { name: "Recorded task outcome" }),
  ).toHaveTextContent("Waiting");
  const refresh = screen.getByRole("button", { name: "Refresh" });
  refresh.focus();
  state = "Succeeded";
  fireEvent.click(refresh);
  await waitFor(() =>
    expect(
      screen.getByRole("region", { name: "Recorded task outcome" }),
    ).toHaveTextContent("Succeeded"),
  );
  expect(refresh).toHaveFocus();
  state = "Denied";
  fireEvent.click(refresh);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "TASK_UNAVAILABLE",
  );
  expect(
    screen.queryByRole("complementary", { name: "Selected task detail" }),
  ).toBeNull();
  expect(calls).toEqual([
    "/api/tasks",
    "/api/task",
    "/api/tasks",
    "/api/task",
    "/api/tasks",
    "/api/task",
  ]);
});

it("explains the recorded calculation cause in a scheduled task", async () => {
  const task = {
    ...selectionTasks[0],
    sourceFamily: "ApplicationScheduleOccurrence",
    function: "schedule.occurrence.run",
    status: "Failed",
    progressState: "attention",
    latestEvent: {
      status: "Failed",
      errorCode: "NUMERIC_SEQUENCE_DIVISION_BY_ZERO",
    },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async (url) =>
        new Response(
          JSON.stringify(
            url === "/api/tasks"
              ? { tasks: [task], nextSequence: task.sequence, hasMore: false }
              : task,
          ),
        ),
    ),
  );
  render(
    <Monitor
      app={monitorApplication}
      catalog={catalog}
      targetTaskId={task.taskId}
    />,
  );
  const outcome = await screen.findByRole("region", {
    name: "Recorded task outcome",
  });
  expect(outcome).toHaveTextContent("A calculation divided by zero.");
  expect(outcome).toHaveTextContent(
    "Correct the denominator in the rule or its input data",
  );
  const code = within(outcome).getByText("NUMERIC_SEQUENCE_DIVISION_BY_ZERO");
  expect(code).not.toBeVisible();
  fireEvent.click(within(outcome).getByText("Error code"));
  expect(code).toBeVisible();
});

it("puts a recovered task that needs inspection in the attention count and explains receipt recovery", async () => {
  const task = {
    ...selectionTasks[0],
    status: "NeedsInspection",
    progressState: "attention",
    interruptible: false,
    rerunSupported: false,
    latestEvent: {
      status: "NeedsInspection",
      errorCode: "RECEIPT_REQUIRES_PUBLICATION_REVIEW",
    },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async (url) =>
        new Response(
          JSON.stringify(
            url === "/api/tasks"
              ? { tasks: [task], nextSequence: task.sequence, hasMore: false }
              : task,
          ),
        ),
    ),
  );
  render(
    <Monitor
      app={monitorApplication}
      catalog={catalog}
      targetTaskId={task.taskId}
    />,
  );
  expect(
    await screen.findByRole("button", {
      name: "Background jobs, attention, 1",
    }),
  ).toBeEnabled();
  expect(
    await screen.findByText(
      /Reconcile the original task and receipt before submitting new work/,
    ),
  ).toBeVisible();
});

it.each([false, true])(
  "keeps keyboard context through a delayed task read and Escape when focus moved elsewhere (%s)",
  async (movedFocus) => {
    let deliver!: (value: Response) => void;
    const detail = new Promise<Response>((resolve) => {
      deliver = resolve;
    });
    const fetch = vi.fn(async (url) =>
      url === "/api/tasks" ? taskListResponse() : detail,
    );
    vi.stubGlobal("fetch", fetch);
    render(<Monitor app={monitorApplication} catalog={catalog} />);
    const opener = await screen.findByRole("button", {
      name: "task-one.calculate",
    });
    const search = screen.getByRole("searchbox", {
      name: "Search loaded tasks",
    });
    opener.focus();
    fireEvent.click(opener);
    expect(opener).toHaveFocus();
    if (movedFocus) search.focus();
    await act(async () => deliver(Response.json(selectionTasks[0])));
    const close = await screen.findByRole("button", {
      name: "Close task detail",
    });
    expect(movedFocus ? search : close).toHaveFocus();

    close.focus();
    fireEvent.keyDown(close, { key: "Escape" });
    expect(
      screen.queryByRole("complementary", { name: "Selected task detail" }),
    ).toBeNull();
    expect(opener).toHaveFocus();
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      "/api/tasks",
      "/api/task",
    ]);
  },
);

it("opens an exact referenced task outside the loaded list using only its native read", async () => {
  const context = vi.fn();
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ url, body });
      return url === "/api/tasks"
        ? taskListResponse()
        : new Response(
            JSON.stringify({
              ...selectionTasks[0],
              taskId: "exact-origin",
              function: "origin.inspect",
            }),
          );
    }),
  );
  render(
    <Monitor
      app={monitorApplication}
      catalog={catalog}
      targetTaskId="exact-origin"
      onTaskContextChange={context}
    />,
  );
  expect(
    await screen.findByRole("heading", { name: "origin.inspect" }),
  ).toBeVisible();
  expect(calls).toContainEqual({
    url: "/api/task",
    body: {
      workspaceId: "ws",
      applicationId: "app",
      taskId: "exact-origin",
      afterEvent: 0,
      eventLimit: 100,
    },
  });
  expect(calls.map((call) => call.url)).toEqual(["/api/tasks", "/api/task"]);
  expect(context).toHaveBeenLastCalledWith("exact-origin");
  const close = screen.getByRole("button", { name: "Close task detail" });
  close.focus();
  fireEvent.click(close);
  expect(context).toHaveBeenLastCalledWith(null);
  expect(
    screen.getByRole("searchbox", { name: "Search loaded tasks" }),
  ).toHaveFocus();
});

it.each([403, 404])(
  "does not replace an unavailable origin with a visible task (%i)",
  async (status) => {
    const context = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) =>
        url === "/api/tasks"
          ? taskListResponse()
          : new Response(JSON.stringify({ error: "TASK_UNAVAILABLE" }), {
              status,
            }),
      ),
    );
    render(
      <Monitor
        app={monitorApplication}
        catalog={catalog}
        targetTaskId="revoked-origin"
        onTaskContextChange={context}
      />,
    );
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(
      screen.queryByRole("complementary", { name: "Selected task detail" }),
    ).toBeNull();
    expect(context.mock.calls.every(([task]) => task === null)).toBe(true);
  },
);

it("rejects a task response whose identity differs from the requested target", async () => {
  const context = vi.fn();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url) =>
      url === "/api/tasks"
        ? taskListResponse()
        : new Response(JSON.stringify(selectionTasks[0])),
    ),
  );
  render(
    <Monitor
      app={monitorApplication}
      catalog={catalog}
      targetTaskId="exact-origin"
      onTaskContextChange={context}
    />,
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "does not match the requested reference",
  );
  expect(context.mock.calls.every(([task]) => task === null)).toBe(true);
});

it("ignores a delayed origin response after the application changes", async () => {
  let finishOld!: (response: Response) => void;
  const context = vi.fn();
  const calls: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push(body);
      if (url === "/api/tasks") return taskListResponse();
      if (body.applicationId === "app")
        return new Promise<Response>((resolve) => {
          finishOld = resolve;
        });
      return new Response(
        JSON.stringify({
          ...selectionTasks[0],
          taskId: "current-origin",
          function: "current.inspect",
        }),
      );
    }),
  );
  const rendered = render(
    <Monitor
      app={monitorApplication}
      catalog={catalog}
      targetTaskId="old-origin"
      onTaskContextChange={context}
    />,
  );
  await waitFor(() => expect(finishOld).toBeDefined());
  rendered.rerender(
    <Monitor
      app={{ ...monitorApplication, applicationId: "other" }}
      catalog={catalog}
      targetTaskId="current-origin"
      onTaskContextChange={context}
    />,
  );
  await screen.findByRole("heading", { name: "current.inspect" });
  await act(async () =>
    finishOld(
      new Response(
        JSON.stringify({
          ...selectionTasks[0],
          taskId: "old-origin",
          function: "old.inspect",
        }),
      ),
    ),
  );
  expect(screen.queryByRole("heading", { name: "old.inspect" })).toBeNull();
  expect(context).toHaveBeenLastCalledWith("current-origin");
  expect(context).not.toHaveBeenCalledWith("old-origin");
  expect(calls.filter((body) => body.taskId === "current-origin")).toEqual([
    {
      workspaceId: "ws",
      applicationId: "other",
      taskId: "current-origin",
      afterEvent: 0,
      eventLimit: 100,
    },
  ]);
});

function taskListResponse() {
  return new Response(
    JSON.stringify({ tasks: selectionTasks, nextSequence: 1, hasMore: false }),
  );
}

it.each([false, true])(
  "keeps a dismissed task closed through filters and refresh (StrictMode: %s)",
  async (strict) => {
    const reads: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, init) => {
        if (url === "/api/tasks") return taskListResponse();
        const { taskId } = JSON.parse(init.body);
        reads.push(taskId);
        return Response.json(
          selectionTasks.find((task) => task.taskId === taskId),
        );
      }),
    );
    const monitor = (
      <Monitor
        app={monitorApplication}
        catalog={catalog}
        targetTaskId="task-one"
      />
    );
    render(strict ? <StrictMode>{monitor}</StrictMode> : monitor);
    await screen.findByRole("heading", { name: "task-one.calculate" });
    screen.getByRole("button", { name: "Close task detail" }).focus();
    fireEvent.click(screen.getByRole("button", { name: "Close task detail" }));
    expect(
      screen.getByRole("searchbox", { name: "Search loaded tasks" }),
    ).toHaveFocus();
    const initialReads = [...reads];
    for (const name of [
      "Needs attention",
      "Refresh",
      "Show all operations",
      "Refresh",
    ]) {
      fireEvent.click(screen.getByRole("button", { name }));
      await waitFor(() =>
        expect(
          screen.getByRole("group", { name: "Loaded task counts" }),
        ).toHaveTextContent("Loaded work2"),
      );
      expect(
        screen.queryByRole("complementary", { name: "Selected task detail" }),
      ).toBeNull();
      expect(reads).toEqual(initialReads);
    }
    const row = screen.getByRole("button", { name: "task-two.calculate" });
    row.focus();
    fireEvent.click(row);
    await screen.findByRole("heading", { name: "task-two.calculate" });
    expect(
      screen.getByRole("button", { name: "Close task detail" }),
    ).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Close task detail" }));
    expect(row).toHaveFocus();
    expect(reads).toEqual([...initialReads, "task-two"]);
  },
);

it("retries the current failed task read, including a reference outside the list", async () => {
  const reads: string[] = [];
  let fail = true;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      if (url === "/api/tasks") return taskListResponse();
      const { taskId } = JSON.parse(init.body);
      reads.push(taskId);
      if (fail)
        return Response.json({ error: "TASK_READ_FAILED" }, { status: 500 });
      return Response.json({
        ...selectionTasks[0],
        taskId,
        function: `${taskId}.calculate`,
      });
    }),
  );
  render(
    <Monitor
      app={monitorApplication}
      catalog={catalog}
      targetTaskId="outside-list"
    />,
  );
  await screen.findByRole("alert");
  fail = false;
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await screen.findByRole("heading", { name: "outside-list.calculate" });
  fail = true;
  fireEvent.click(screen.getByRole("button", { name: "task-two.calculate" }));
  await screen.findByRole("alert");
  expect(
    screen.queryByRole("complementary", { name: "Selected task detail" }),
  ).toBeNull();
  fail = false;
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await screen.findByRole("heading", { name: "task-two.calculate" });
  expect(reads).toEqual([
    "outside-list",
    "outside-list",
    "task-two",
    "task-two",
  ]);
});

it("opens a new reference after dismissing the previous one, including returning to the same task", async () => {
  const reads: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      if (url === "/api/tasks") return taskListResponse();
      const { taskId } = JSON.parse(init.body);
      reads.push(taskId);
      return Response.json(
        selectionTasks.find((task) => task.taskId === taskId),
      );
    }),
  );
  const props = { app: monitorApplication, catalog };
  const rendered = render(<Monitor {...props} targetTaskId="task-one" />);
  await screen.findByRole("heading", { name: "task-one.calculate" });
  fireEvent.click(screen.getByRole("button", { name: "Close task detail" }));
  rendered.rerender(<Monitor {...props} targetTaskId="task-two" />);
  await screen.findByRole("heading", { name: "task-two.calculate" });
  fireEvent.click(screen.getByRole("button", { name: "Close task detail" }));
  fireEvent.click(screen.getByRole("button", { name: "Needs attention" }));
  await waitFor(() =>
    expect(
      screen.getByRole("group", { name: "Loaded task counts" }),
    ).toHaveTextContent("Loaded work2"),
  );
  expect(
    screen.queryByRole("complementary", { name: "Selected task detail" }),
  ).toBeNull();
  rendered.rerender(<Monitor {...props} targetTaskId="task-one" />);
  await screen.findByRole("heading", { name: "task-one.calculate" });
  expect(reads).toEqual(["task-one", "task-two", "task-one"]);
});

function diagnosticResponse(taskId: string, text: string) {
  return new Response(
    JSON.stringify({
      taskId,
      lifecycle: { events: [], nextEvent: 0, hasMore: false },
      sourceLog: {
        kind: "Worker",
        text,
        totalCharacters: text.length,
        nextCharacter: text.length,
        hasMore: false,
      },
    }),
  );
}

it("preserves the bounded application task-list contract", () => {
  expect(taskListBody({ workspaceId: "ws", applicationId: "app" }, 44)).toEqual(
    {
      workspaceId: "ws",
      applicationId: "app",
      afterSequence: 44,
      limit: 100,
      attentionOnly: false,
      includeCalculationSteps: false,
    },
  );
});

it.each([
  ["Show calculation steps", "Hide calculation steps"],
  ["Needs attention", "Show all operations"],
])(
  "keeps focus on %s while its list changes and ignores repeat activation",
  async (label, changedLabel) => {
    let finishList!: (value: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finishList = resolve;
    });
    const page = { tasks: selectionTasks, nextSequence: 1, hasMore: false };
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json(page))
      .mockReturnValue(pending);
    vi.stubGlobal("fetch", fetch);
    render(<Monitor app={monitorApplication} catalog={catalog} />);
    await screen.findByRole("button", { name: "task-one.calculate" });
    const toggle = screen.getByRole("button", { name: label });
    toggle.focus();
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(toggle).toHaveAttribute("aria-disabled", "true"),
    );
    expect(toggle).not.toBeDisabled();
    expect(toggle).toHaveFocus();
    expect(toggle).toHaveAccessibleName(changedLabel);
    fireEvent.click(toggle);
    expect(fetch).toHaveBeenCalledTimes(2);
    await act(async () => finishList(Response.json(page)));
    await waitFor(() => expect(toggle).not.toHaveAttribute("aria-disabled"));
    expect(toggle).toHaveFocus();
    expect(fetch).toHaveBeenCalledTimes(2);
  },
);

it("shows primary work, reveals named steps and reads the exact original parent", async () => {
  const jobId = "a".repeat(32),
    parentId = "u:" + "b".repeat(32);
  const parent = {
    ...selectionTasks[0],
    taskId: parentId,
    sequence: 3,
    sourceFamily: "ApplicationRuleWorkflow",
    function: "application.rule.run",
    subject: { kind: "ApplicationRule", id: "Forecast.Revenue" },
  };
  const child = {
    ...selectionTasks[0],
    taskId: jobId,
    sequence: 4,
    sourceFamily: "Job",
    function: "facts.numeric.transform",
    relatedCalculation: {
      taskId: parentId,
      ruleId: "Forecast.Revenue",
      stepOrdinal: 21,
    },
  };
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ url, body });
      if (url === "/api/tasks")
        return Response.json({
          tasks: body.includeCalculationSteps ? [child, parent] : [parent],
          nextSequence: 3,
          hasMore: false,
        });
      if (url === "/api/task")
        return Response.json(body.taskId === jobId ? child : parent);
      if (url === "/api/job")
        return Response.json({
          job_id: jobId,
          status: "published",
          receipt_revision: 2,
        });
      throw new Error("Unexpected operation " + url);
    }),
  );
  render(<Monitor app={monitorApplication} catalog={catalog} />);
  await screen.findByRole("button", { name: "Forecast.Revenue" });
  expect(
    screen.queryByRole("button", { name: "Forecast.Revenue · Step 21" }),
  ).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Show calculation steps" }),
  );
  const step = await screen.findByRole("button", {
    name: "Forecast.Revenue · Step 21",
  });
  fireEvent.click(step);
  const panel = await screen.findByRole("complementary", {
    name: "Selected task detail",
  });
  expect(
    within(panel).getByRole("heading", { name: "Forecast.Revenue · Step 21" }),
  ).toBeVisible();
  const open = within(panel).getByRole("button", { name: "Open calculation" });
  open.focus();
  fireEvent.click(open);
  await screen.findByRole("heading", { name: "Forecast.Revenue" });
  expect(
    screen.getByRole("button", { name: "Close task detail" }),
  ).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "Close task detail" }));
  expect(step).toHaveFocus();
  fireEvent.click(
    screen.getByRole("button", { name: "Hide calculation steps" }),
  );
  await waitFor(() =>
    expect(
      screen.queryByRole("button", { name: "Forecast.Revenue · Step 21" }),
    ).toBeNull(),
  );
  expect(
    screen.queryByRole("complementary", { name: "Selected task detail" }),
  ).toBeNull();
  expect(
    calls
      .filter((c) => c.url === "/api/tasks")
      .map((c) => [c.body.afterSequence, c.body.includeCalculationSteps]),
  ).toEqual([
    [0, false],
    [0, true],
    [0, false],
  ]);
  expect(
    calls.filter((c) => c.url === "/api/task").map((c) => c.body.taskId),
  ).toEqual([jobId, parentId]);
  expect(
    calls.every((c) => ["/api/tasks", "/api/task", "/api/job"].includes(c.url)),
  ).toBe(true);
});

it("does not infer a step relationship from missing or invalid step identity", () => {
  const row = {
    ...selectionTasks[0],
    relatedCalculation: {
      taskId: "parent",
      ruleId: "Forecast.Revenue",
      stepOrdinal: 1,
    },
  };
  for (const stepOrdinal of [undefined, null, 0, -1, 501, 1.5, "1"])
    expect(
      taskCalculation({
        ...row,
        relatedCalculation: { ...row.relatedCalculation, stepOrdinal },
      }),
    ).toBeNull();
});

it("accepts descending visible task cursors and rejects repeated, reversed or unbound continuations", () => {
  const task = {
    taskId: "task-1",
    sequence: 8,
    sourceFamily: "Import",
    function: "facts.source.import",
    status: "Running",
    progressState: "inProgress" as const,
    interruptible: true,
    rerunSupported: false,
    latestEvent: null,
  };
  expect(
    mergeTaskListPage(
      [],
      { tasks: [task], nextSequence: 8, hasMore: true },
      0,
      false,
    ),
  ).toEqual({ tasks: [task], nextSequence: 8, hasMore: true });
  const older = { ...task, taskId: "older", sequence: 3 };
  expect(
    mergeTaskListPage(
      [task],
      { tasks: [older], nextSequence: 3, hasMore: true },
      8,
      true,
    ),
  ).toEqual({ tasks: [task, older], nextSequence: 3, hasMore: true });
  expect(
    mergeTaskListPage(
      [task],
      { tasks: [], nextSequence: 8, hasMore: false },
      8,
      true,
    ),
  ).toEqual({ tasks: [task], nextSequence: 8, hasMore: false });
  expect(() =>
    mergeTaskListPage(
      [task],
      { tasks: [task], nextSequence: 9, hasMore: true },
      8,
      true,
    ),
  ).toThrow("Task continuation repeated a task.");
  expect(() =>
    mergeTaskListPage(
      [task],
      {
        tasks: [{ ...older, sequence: 9 }],
        nextSequence: 9,
        hasMore: false,
      },
      8,
      true,
    ),
  ).toThrow("Task continuation is out of order.");
  expect(() =>
    mergeTaskListPage(
      [task],
      {
        tasks: [older],
        nextSequence: 2,
        hasMore: false,
      },
      8,
      true,
    ),
  ).toThrow("Task continuation cursor is invalid.");
  expect(() =>
    mergeTaskListPage(
      [],
      { tasks: [], nextSequence: 8, hasMore: true },
      8,
      true,
    ),
  ).toThrow("Task continuation cursor is invalid.");
  expect(() =>
    mergeTaskListPage(
      [],
      { tasks: [], nextSequence: 0, hasMore: false },
      8,
      true,
    ),
  ).toThrow("Task continuation cursor is invalid.");
});

it("merges diagnostic continuations only when exact cursors advance", () => {
  const first = {
    taskId: "task-1",
    lifecycle: {
      events: [{ event: 1, status: "Running" }],
      nextEvent: 1,
      hasMore: true,
    },
    sourceLog: {
      kind: "Worker",
      text: "first",
      totalCharacters: 11,
      nextCharacter: 5,
      hasMore: true,
    },
  };
  const second = {
    taskId: "task-1",
    lifecycle: {
      events: [{ event: 2, status: "Succeeded" }],
      nextEvent: 2,
      hasMore: false,
    },
    sourceLog: {
      kind: "Worker",
      text: "second",
      totalCharacters: 11,
      nextCharacter: 11,
      hasMore: false,
    },
  };
  expect(mergeTaskLogPage(first, second)).toMatchObject({
    taskId: "task-1",
    lifecycle: { nextEvent: 2, events: [{ event: 1 }, { event: 2 }] },
    sourceLog: { text: "firstsecond", nextCharacter: 11 },
  });
  expect(() =>
    mergeTaskLogPage(first, { ...second, taskId: "task-2" }),
  ).toThrow("Task diagnostic identity changed between pages.");
  expect(() =>
    mergeTaskLogPage(first, {
      ...second,
      lifecycle: { ...second.lifecycle, nextEvent: 1 },
    }),
  ).toThrow("Task diagnostic event cursor did not advance.");
  expect(() =>
    mergeTaskLogPage(first, {
      ...second,
      sourceLog: { ...second.sourceLog, nextCharacter: 5 },
    }),
  ).toThrow("Task diagnostic character cursor did not advance.");
  expect(() =>
    mergeTaskLogPage(
      {
        taskId: "task-1",
        lifecycle: { events: [], nextEvent: 0, hasMore: true },
        sourceLog: null,
      },
      {
        ...second,
        lifecycle: {
          events: [{ status: "Succeeded" }],
          nextEvent: 2,
          hasMore: false,
        },
      },
    ),
  ).toThrow("Task diagnostic lifecycle is invalid.");
});

it("uses native Unicode character cursors and rejects gaps, reversed events and false continuations", () => {
  const first = {
    taskId: "p:" + "a".repeat(32),
    lifecycle: {
      events: [{ event: 1, status: "Accepted" }],
      nextEvent: 1,
      hasMore: true,
    },
    sourceLog: {
      kind: "PythonBuild",
      text: "測😀",
      totalCharacters: 3,
      nextCharacter: 2,
      hasMore: true,
    },
  };
  const next = {
    ...first,
    lifecycle: {
      events: [{ event: 2, status: "Succeeded" }],
      nextEvent: 2,
      hasMore: false,
    },
    sourceLog: {
      ...first.sourceLog,
      text: "終",
      nextCharacter: 3,
      hasMore: false,
    },
  };
  expect(mergeTaskLogPage(first, next).sourceLog?.text).toBe("測😀終");
  expect(
    mergeTaskLogPage(first, { ...next, sourceLog: null }).sourceLog,
  ).toBeNull();
  expect(() =>
    mergeTaskLogPage(first, {
      ...next,
      sourceLog: { ...next.sourceLog, nextCharacter: 4 },
    }),
  ).toThrow("character cursor is invalid");
  expect(() =>
    mergeTaskLogPage(first, {
      ...next,
      lifecycle: { ...next.lifecycle, nextEvent: 3 },
    }),
  ).toThrow("event cursor is invalid");
  expect(() =>
    mergeTaskLogPage(first, {
      ...next,
      lifecycle: { events: [], nextEvent: 1, hasMore: true },
    }),
  ).toThrow("event cursor is invalid");
  expect(() =>
    mergeTaskLogPage(first, {
      ...next,
      lifecycle: {
        events: [
          { event: 3, status: "Running" },
          { event: 2, status: "Running" },
        ],
        nextEvent: 3,
        hasMore: false,
      },
    }),
  ).toThrow("out of order");
});

it("uses one paged history, opens native diagnostics on demand and clears a newly denied task", async () => {
  const events = Array.from({ length: 103 }, (_, index) => ({
    event: index + 1,
    status: index === 102 ? "Succeeded" : "Running",
  }));
  const task = {
    ...selectionTasks[0],
    sourceFamily: "PythonBuild",
    status: "Succeeded",
    progressState: "succeeded",
    events: events.slice(0, 100),
    nextEvent: 100,
    hasMoreEvents: true,
    latestEvent: events[102],
  };
  let denied = false;
  const requests: any[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      const body = JSON.parse(init.body);
      if (url === "/api/tasks")
        return Response.json({
          tasks: [task],
          nextSequence: task.sequence,
          hasMore: false,
        });
      if (url === "/api/task") return Response.json(task);
      expect(url).toBe("/api/task-logs");
      requests.push(body);
      if (denied)
        return Response.json({ code: "TASK_UNAVAILABLE" }, { status: 403 });
      const page = events
        .filter((event) => event.event > body.afterEvent)
        .slice(0, 100);
      return Response.json({
        taskId: task.taskId,
        lifecycle: {
          events: page,
          nextEvent: page.at(-1)?.event ?? body.afterEvent,
          hasMore: page.at(-1)?.event !== 103,
        },
        sourceLog: {
          kind: "PythonBuild",
          text: body.afterCharacter ? "" : "測😀",
          nextCharacter: 2,
          totalCharacters: 2,
          hasMore: false,
        },
      });
    }),
  );
  render(<Monitor app={monitorApplication} catalog={catalog} />);
  fireEvent.click(await screen.findByRole("button", { name: task.function }));
  const panel = await screen.findByRole("complementary", {
    name: "Selected task detail",
  });
  expect(panel.querySelectorAll(".task-timeline")).toHaveLength(1);
  expect(panel.querySelectorAll(".current")).toHaveLength(0);
  expect(requests).toHaveLength(0);
  expect(screen.queryByRole("columnheader", { name: "Initiator" })).toBeNull();
  fireEvent.click(
    within(panel).getByText("Diagnostic log", { selector: "summary" }),
  );
  await screen.findByText("測😀");
  expect(requests).toHaveLength(1);
  fireEvent.click(within(panel).getByRole("button", { name: "More history" }));
  await waitFor(() =>
    expect(panel.querySelectorAll(".task-timeline > li")).toHaveLength(2),
  );
  expect(panel.querySelectorAll(".current")).toHaveLength(1);
  const updates = panel.querySelector(".task-progress-events")!;
  expect(updates.querySelector("summary")).toHaveTextContent("102 updates");
  fireEvent.click(updates.querySelector("summary")!);
  expect(within(updates as HTMLElement).getByText("Event 102")).toBeVisible();
  expect(requests).toHaveLength(2);
  expect(requests[1]).toMatchObject({
    taskId: task.taskId,
    afterEvent: 100,
    afterCharacter: 2,
    eventLimit: 100,
    characterLimit: 16384,
  });
  denied = true;
  fireEvent.click(
    within(panel).getByRole("button", { name: "Refresh history and log" }),
  );
  await screen.findByRole("alert");
  expect(screen.queryByText("測😀")).toBeNull();
  expect(
    screen.queryByRole("complementary", { name: "Selected task detail" }),
  ).toBeNull();
  expect(
    screen.getByRole("searchbox", { name: "Search loaded tasks" }),
  ).toHaveFocus();
});

it("derives a deterministic task-family progress matrix", () => {
  expect(
    taskProgressRows([
      {
        taskId: "1",
        sequence: 4,
        sourceFamily: "Planning",
        function: "plan",
        status: "Running",
        progressState: "inProgress",
        interruptible: true,
        rerunSupported: false,
        latestEvent: null,
      },
      {
        taskId: "2",
        sequence: 3,
        sourceFamily: "Planning",
        function: "plan",
        status: "Failed",
        progressState: "attention",
        interruptible: false,
        rerunSupported: true,
        latestEvent: null,
      },
      {
        taskId: "3",
        sequence: 2,
        sourceFamily: "Import",
        function: "load",
        status: "Succeeded",
        progressState: "succeeded",
        interruptible: false,
        rerunSupported: true,
        latestEvent: null,
      },
      {
        taskId: "4",
        sequence: 1,
        sourceFamily: "Import",
        function: "load",
        status: "Waiting",
        progressState: "inProgress",
        interruptible: false,
        rerunSupported: false,
        latestEvent: null,
      },
    ]),
  ).toEqual([
    {
      sourceFamily: "Planning",
      attention: 1,
      running: 1,
      succeeded: 0,
      other: 0,
      total: 2,
    },
    {
      sourceFamily: "Import",
      attention: 0,
      running: 1,
      succeeded: 1,
      other: 0,
      total: 2,
    },
  ]);
});

it("renders authoritative task state and its durable timeline", async () => {
  const bodies: unknown[] = [];
  const taskId = serverContracts.taskRead.taskId;
  const taskName = "Update numeric data";
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body));
      bodies.push(body);
      if (url === "/api/task-logs")
        return new Response(JSON.stringify(serverContracts.taskLogs));
      if ("limit" in body)
        return new Response(JSON.stringify(serverContracts.taskList));
      return new Response(JSON.stringify(serverContracts.taskRead));
    }),
  );
  const rendered = render(
    <Monitor
      app={{
        workspaceId: "ws",
        applicationId: "app",
        name: "Plan",
        status: "active",
      }}
      catalog={catalog}
    />,
  );
  await waitFor(() =>
    expect(screen.getByRole("button", { name: taskName })).toBeEnabled(),
  );
  expect(
    screen.getByRole("table", { name: "Loaded operations" }),
  ).toBeInTheDocument();
  fireEvent.click(
    screen.getByText("Workload by type", { selector: "summary" }),
  );
  expect(
    screen.getByRole("table", { name: "Task progress by work family" }),
  ).toBeInTheDocument();
  expect(
    (
      await axe.run(rendered.container, {
        rules: { "color-contrast": { enabled: false } },
      })
    ).violations,
  ).toEqual([]);
  expect(
    screen.getByRole("button", { name: "Background jobs, succeeded, 1" }),
  ).toBeEnabled();
  fireEvent.click(
    screen.getByRole("button", { name: "Background jobs, succeeded, 1" }),
  );
  expect(
    screen.getByRole("button", { name: "Clear matrix filter" }),
  ).toBeEnabled();
  expect(screen.queryByText(taskId)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: taskName }));
  await waitFor(() =>
    expect(screen.getAllByText("Succeeded").length).toBeGreaterThan(0),
  );
  expect(screen.getAllByText("Succeeded").length).toBeGreaterThan(0);
  expect(bodies[1]).toEqual({
    workspaceId: "ws",
    applicationId: "app",
    taskId,
    afterEvent: 0,
    eventLimit: 100,
  });
  fireEvent.click(screen.getByText("Diagnostic log", { selector: "summary" }));
  await waitFor(() =>
    expect(
      screen.getByText("No source log is available for this task."),
    ).toBeInTheDocument(),
  );
  expect(bodies[2]).toEqual({
    workspaceId: "ws",
    applicationId: "app",
    taskId,
    afterEvent: 0,
    eventLimit: 100,
    afterCharacter: 0,
    characterLimit: 16384,
  });

  expect(
    screen.queryByRole("heading", { name: "Governed controls" }),
  ).not.toBeInTheDocument();
});

it("keeps diagnostics with their selected task when an older read finishes late", async () => {
  let finishOldLog: (value: Response) => void = () => {};
  const oldLog = new Promise<Response>((resolve) => {
    finishOldLog = resolve;
  });
  let oldSignal: AbortSignal | null | undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/tasks") return taskListResponse();
      const body = JSON.parse(String(init?.body));
      if (String(input) === "/api/task-logs") {
        if (body.taskId === "task-one") {
          oldSignal = init?.signal;
          return oldLog;
        }
        return diagnosticResponse("task-two", "Current task diagnostics");
      }
      return new Response(
        JSON.stringify(
          selectionTasks.find((task) => task.taskId === body.taskId),
        ),
      );
    }),
  );
  render(<Monitor app={monitorApplication} catalog={catalog} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "task-one.calculate" }),
  );
  fireEvent.click(
    await screen.findByText("Diagnostic log", { selector: "summary" }),
  );
  await waitFor(() => expect(oldSignal).toBeDefined());
  fireEvent.click(screen.getByRole("button", { name: "task-two.calculate" }));
  await screen.findByRole("heading", { name: "task-two.calculate" });
  expect(oldSignal?.aborted).toBe(true);
  fireEvent.click(screen.getByText("Diagnostic log", { selector: "summary" }));
  await screen.findByText("Current task diagnostics");
  await act(async () =>
    finishOldLog(diagnosticResponse("task-one", "Obsolete diagnostics")),
  );
  expect(screen.getByText("Current task diagnostics")).toBeInTheDocument();
  expect(screen.queryByText("Obsolete diagnostics")).not.toBeInTheDocument();
});

it("delegates explicit-origin Close without a second guard or clearing selected context", async () => {
  const context = vi.fn();
  const close = vi.fn();
  const transition = vi.fn((action: () => void) => action());
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url) =>
      url === "/api/tasks"
        ? taskListResponse()
        : new Response(
            JSON.stringify({
              ...selectionTasks[0],
              taskId: "exact-origin",
              function: "origin.inspect",
            }),
          ),
    ),
  );
  render(
    <Monitor
      app={monitorApplication}
      catalog={catalog}
      targetTaskId="exact-origin"
      onTaskContextChange={context}
      onRequestTransition={transition}
      onCloseTask={close}
    />,
  );
  await screen.findByRole("heading", { name: "origin.inspect" });
  fireEvent.click(screen.getByRole("button", { name: "Close task detail" }));
  expect(close).toHaveBeenCalledOnce();
  expect(transition).not.toHaveBeenCalled();
  expect(context).toHaveBeenLastCalledWith("exact-origin");
  expect(
    screen.getByRole("complementary", { name: "Selected task detail" }),
  ).toBeVisible();
});

it.each(["PythonWorkflow", "ApplicationRuleWorkflow"])(
  "explains the existing safe cancellation retry for a parked %s task",
  async (sourceFamily) => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) => {
        calls.push(String(url));
        return url === "/api/tasks"
          ? taskListResponse()
          : new Response(
              JSON.stringify({
                ...selectionTasks[0],
                sourceFamily,
                status: "InterruptRequested",
                progressState: "attention",
                recoveryState: "workflowCancellationPaused",
                events: Array.from({ length: 100 }, (_, index) => ({
                  event: index + 1,
                  status: "Running",
                  errorCode: null,
                })),
                nextEvent: 100,
                hasMoreEvents: true,
                latestEvent: {
                  event: 140,
                  status: "InterruptRequested",
                  errorCode: null,
                },
              }),
            );
      }),
    );
    render(
      <Monitor
        app={monitorApplication}
        catalog={catalog}
        targetTaskId="task-one"
      />,
    );
    expect(
      await screen.findByText(/Cancellation recovery is paused/),
    ).toHaveTextContent(
      "request interruption again for this same task with an authorized client",
    );
    expect(
      screen.getByText(/Cancellation recovery is paused/),
    ).toHaveTextContent(
      "A step without a recorded result may still have changed data",
    );
    expect(
      screen.getByText(/Cancellation recovery is paused/),
    ).toHaveTextContent(
      "Repeating interruption continues cancellation reconciliation only; it does not restart the workflow",
    );
    expect(calls).toEqual(["/api/tasks", "/api/task"]);
    expect(
      screen.queryByRole("button", { name: /restart|retry|interrupt/i }),
    ).not.toBeInTheDocument();
  },
);

it.each([
  [
    "PythonWorkflow",
    "InterruptRequested",
    "WORKFLOW_CANCELLATION_RECOVERY_PARKED",
  ],
  [
    "PythonWorkflow",
    "InterruptRequested",
    "PYTHON_WORKFLOW_AUTHORIZATION_REVOKED",
  ],
  ["Job", "InterruptRequested", "WORKFLOW_CANCELLATION_RECOVERY_PARKED"],
  [
    "ApplicationRuleWorkflow",
    "Running",
    "WORKFLOW_CANCELLATION_RECOVERY_PARKED",
  ],
])(
  "does not invent parked cancellation guidance for %s / %s / %s",
  async (sourceFamily, status, errorCode) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) =>
        url === "/api/tasks"
          ? taskListResponse()
          : new Response(
              JSON.stringify({
                ...selectionTasks[0],
                sourceFamily,
                status,
                recoveryState: null,
                events: [{ status, errorCode }],
                latestEvent: { event: 140, status, errorCode },
              }),
            ),
      ),
    );
    render(
      <Monitor
        app={monitorApplication}
        catalog={catalog}
        targetTaskId="task-one"
      />,
    );
    expect(
      await screen.findByRole("heading", { name: "task-one.calculate" }),
    ).toBeVisible();
    expect(
      screen.queryByText(/Cancellation recovery is paused/),
    ).not.toBeInTheDocument();
  },
);

it.each([null, { event: 141, status: "InterruptRequested", errorCode: null }])(
  "does not reuse old parked events when latest observation is %j",
  async (latestEvent) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) =>
        url === "/api/tasks"
          ? taskListResponse()
          : new Response(
              JSON.stringify({
                ...selectionTasks[0],
                sourceFamily: "PythonWorkflow",
                status: "InterruptRequested",
                events: [
                  {
                    event: 100,
                    status: "InterruptRequested",
                    errorCode: "WORKFLOW_CANCELLATION_RECOVERY_PARKED",
                  },
                ],
                nextEvent: 100,
                hasMoreEvents: true,
                latestEvent,
              }),
            ),
      ),
    );
    render(
      <Monitor
        app={monitorApplication}
        catalog={catalog}
        targetTaskId="task-one"
      />,
    );
    expect(
      await screen.findByRole("heading", { name: "task-one.calculate" }),
    ).toBeVisible();
    expect(
      screen.queryByText(/Cancellation recovery is paused/),
    ).not.toBeInTheDocument();
  },
);

it("uses the server's progress state for parked and rearmed workflow counts", () => {
  const base = {
    ...selectionTasks[0],
    sourceFamily: "PythonWorkflow",
    status: "InterruptRequested",
  };
  expect(
    taskProgressRows([
      {
        ...base,
        progressState: "attention",
        latestEvent: {
          event: 140,
          status: "InterruptRequested",
          errorCode: "WORKFLOW_CANCELLATION_RECOVERY_PARKED",
        },
      },
      {
        ...base,
        latestEvent: {
          event: 141,
          status: "InterruptRequested",
          errorCode: null,
        },
      },
      { ...base, latestEvent: null },
    ]),
  ).toEqual([
    {
      sourceFamily: "PythonWorkflow",
      attention: 1,
      running: 2,
      succeeded: 0,
      other: 0,
      total: 3,
    },
  ]);
});

it("uses the same server progress state for the headline, matrix and task detail", async () => {
  const task = {
    ...selectionTasks[0],
    status: "Published",
    progressState: "succeeded",
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url) =>
      url === "/api/tasks"
        ? Response.json({ tasks: [task], nextSequence: 2, hasMore: false })
        : Response.json(task),
    ),
  );
  render(<Monitor app={monitorApplication} catalog={catalog} />);
  await screen.findByRole("button", { name: "Background jobs, succeeded, 1" });
  const counts = screen.getByRole("group", { name: "Loaded task counts" });
  expect(within(counts).getByText("Succeeded").parentElement).toHaveTextContent(
    "Succeeded1",
  );
  fireEvent.click(screen.getByRole("button", { name: task.function }));
  await waitFor(() =>
    expect(
      screen.getByRole("region", { name: "Recorded task outcome" }),
    ).toHaveTextContent("Published"),
  );
  expect(
    screen.getByRole("region", { name: "Recorded task outcome" }),
  ).toHaveClass("succeeded");
});

it.each([
  "PYTHON_SCHEDULE_CANCELLATION_RECOVERY_PARKED",
  "PYTHON_SCHEDULE_ADMISSION_UNRESOLVED",
  "PYTHON_SCHEDULE_CONTROL_AUTHORITY_REQUIRED",
])(
  "explains unresolved scheduled cancellation when the core reports it with %s",
  async (errorCode) => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) => {
        calls.push(String(url));
        return url === "/api/tasks"
          ? taskListResponse()
          : new Response(
              JSON.stringify({
                ...selectionTasks[0],
                sourceFamily: "PythonScheduleOccurrence",
                status: "InterruptRequested",
                progressState: "attention",
                recoveryState: "scheduleCancellationUnresolved",
                events: [{ event: 1, status: "Running", errorCode: null }],
                hasMoreEvents: true,
                latestEvent: {
                  event: 150,
                  status: "InterruptRequested",
                  errorCode,
                },
              }),
            );
      }),
    );
    render(
      <Monitor
        app={monitorApplication}
        catalog={catalog}
        targetTaskId="task-one"
      />,
    );
    const guidance = await screen.findByText(
      /Scheduled cancellation remains unresolved/,
    );
    expect(guidance).toHaveTextContent("current application administrator");
    expect(guidance).toHaveTextContent(
      "unknown work stays unresolved and is never attached by guessing",
    );
    expect(guidance).toHaveTextContent(
      "Repeating cancellation cannot build, rerun or admit new work",
    );
    expect(guidance).toHaveTextContent(
      "Restoring access alone does not resume parked recovery",
    );
    expect(calls).toEqual(["/api/tasks", "/api/task"]);
  },
);

it.each([
  ["PythonScheduleOccurrence", "InterruptRequested", null],
  [
    "PythonScheduleOccurrence",
    "InterruptRequested",
    "PYTHON_SCHEDULE_ADMISSION_UNRESOLVED",
  ],
  [
    "PythonScheduleOccurrence",
    "Running",
    "PYTHON_SCHEDULE_ADMISSION_UNRESOLVED",
  ],
  ["Job", "InterruptRequested", "PYTHON_SCHEDULE_ADMISSION_UNRESOLVED"],
])(
  "does not infer scheduled parking from diagnostics for %s/%s/%s",
  async (sourceFamily, status, errorCode) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) =>
        url === "/api/tasks"
          ? taskListResponse()
          : new Response(
              JSON.stringify({
                ...selectionTasks[0],
                sourceFamily,
                status,
                recoveryState: null,
                events: [
                  {
                    event: 149,
                    status: "InterruptRequested",
                    errorCode: "PYTHON_SCHEDULE_ADMISSION_UNRESOLVED",
                  },
                ],
                latestEvent: { event: 150, status, errorCode },
              }),
            ),
      ),
    );
    render(
      <Monitor
        app={monitorApplication}
        catalog={catalog}
        targetTaskId="task-one"
      />,
    );
    await screen.findByRole("complementary", { name: "Selected task detail" });
    expect(
      screen.queryByText(/Scheduled cancellation remains unresolved/),
    ).not.toBeInTheDocument();
  },
);

it("finds an exact operation reference or source identity without requiring its function name", async () => {
  const tasks = selectionTasks.map((task, index) => ({
    ...task,
    sourceId: index ? "regional-personnel-adjustments" : "regional-personnel",
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({ tasks, nextSequence: 1, hasMore: false }),
        ),
    ),
  );
  render(<Monitor app={monitorApplication} catalog={catalog} />);
  await screen.findByRole("button", { name: "task-one.calculate" });
  const search = screen.getByRole("searchbox", { name: "Search loaded tasks" });
  fireEvent.change(search, { target: { value: "task-two" } });
  expect(
    screen.queryByRole("button", { name: "task-one.calculate" }),
  ).toBeNull();
  expect(
    screen.getByRole("button", { name: "task-two.calculate" }),
  ).toBeVisible();
  fireEvent.change(search, {
    target: { value: "regional-personnel-adjustments" },
  });
  expect(
    screen.queryByRole("button", { name: "task-one.calculate" }),
  ).toBeNull();
  expect(
    screen.getByRole("button", { name: "task-two.calculate" }),
  ).toBeVisible();
});

it.each([false, true])(
  "opens the server-linked calculation and handles lost access (%s)",
  async (denied) => {
    const calls: { url: string; taskId?: string }[] = [];
    const parent = {
      ...selectionTasks[0],
      taskId: "schedule-parent",
      sourceFamily: "ApplicationScheduleOccurrence",
      function: "schedule.occurrence.run",
      subject: { kind: "ApplicationSchedule", id: "Daily.Forecast" },
      relatedCalculation: {
        taskId: "exact-child-task",
        ruleId: "Forecast.Revenue",
      },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, init) => {
        const body = JSON.parse(init.body);
        calls.push({ url, taskId: body.taskId });
        if (url === "/api/tasks")
          return Response.json({
            tasks: [parent],
            nextSequence: 2,
            hasMore: false,
          });
        if (body.taskId === "exact-child-task")
          return denied
            ? Response.json({ code: "TASK_UNAVAILABLE" }, { status: 400 })
            : Response.json({
                ...selectionTasks[1],
                taskId: "exact-child-task",
                sourceFamily: "ApplicationRuleWorkflow",
                function: "application.rule.run",
                subject: { kind: "ApplicationRule", id: "Forecast.Revenue" },
              });
        return Response.json(parent);
      }),
    );
    render(<Monitor app={monitorApplication} catalog={catalog} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Daily.Forecast" }),
    );
    const open = await screen.findByRole("button", {
      name: "Open calculation",
    });
    open.focus();
    fireEvent.click(open);
    if (denied) {
      await screen.findByText(/TASK_UNAVAILABLE/);
      expect(
        screen.queryByRole("complementary", { name: "Selected task detail" }),
      ).toBeNull();
    } else {
      await screen.findByRole("heading", { name: "Forecast.Revenue" });
      expect(
        screen.getByRole("button", { name: "Close task detail" }),
      ).toHaveFocus();
    }
    expect(calls).toEqual([
      { url: "/api/tasks", taskId: undefined },
      { url: "/api/task", taskId: "schedule-parent" },
      { url: "/api/task", taskId: "exact-child-task" },
    ]);
  },
);

it("refreshes a calculation task without losing its selected step page or receipt", async () => {
  const { ruleValueDigest } = await import("./application-rule-run");
  const workflowId = "c".repeat(32),
    taskId = `u:${workflowId}`;
  const bindings = {},
    bindingDigest = await ruleValueDigest(bindings);
  let failRead = false;
  let committed = 21,
    updatedAt = "2026-12-03T10:00:00Z",
    runReads = 0,
    receiptReads = 0;
  const task = () => ({
    ...selectionTasks[0],
    taskId,
    sourceId: workflowId,
    sourceFamily: "ApplicationRuleWorkflow",
    function: "application.rule.run",
    subject: { kind: "ApplicationRule", id: "forecast-review" },
    updatedAt,
  });
  const job = (ordinal: number) => ordinal.toString(16).padStart(32, "0");
  const run = () => ({
    workflowId,
    ruleId: "forecast-review",
    stateToken: "a".repeat(64),
    planDigest: "b".repeat(64),
    status: "running",
    unitCount: 25,
    committedUnits: committed,
    remainingUnits: 25 - committed,
    checkpoints: Array.from({ length: committed }, (_, i) => ({
      ordinal: i + 1,
      jobId: job(i + 1),
      committed: true,
      receiptId: job(i + 1),
    })),
    bindings,
    bindingDigest,
    argumentsDigest: "d".repeat(64),
    sealedPlanDigest: "b".repeat(64),
    publishedRule: {
      ruleId: "forecast-review",
      stateToken: "a".repeat(64),
      programDigest: "e".repeat(64),
    },
    freshness: { current: true, staleReasons: [] },
    lineageComplete: false,
    lineage: Array.from({ length: 25 }, (_, i) => ({
      ordinal: i + 1,
      unitName: `Calculate-${i + 1}`,
      function: "facts.numeric.transform",
      jobId: i < committed ? job(i + 1) : null,
      jobStatus: i < committed ? "published" : "not_admitted",
      committed: i < committed,
      receiptId: i < committed ? job(i + 1) : null,
      receiptRevision: i < committed ? i + 1 : null,
      errorCode: null,
    })),
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      if (url === "/api/tasks")
        return Response.json({
          tasks: [task()],
          nextSequence: 2,
          hasMore: false,
        });
      if (url === "/api/task") return Response.json(task());
      const program = JSON.parse(init.body).program;
      if (program.function === "application.rule.run.read") {
        runReads++;
        if (failRead)
          return Response.json(
            { code: "TASK_RESULT_READ_INTERRUPTED" },
            { status: 503 },
          );
        return Response.json({ result: run() });
      }
      if (program.function === "application.operation.receipt.read") {
        receiptReads++;
        return Response.json({
          result: {
            operationId: program.arguments.operationId,
            commandDigest: "f".repeat(64),
            actorId: "planner",
            committedRevision: 21,
            committedAt: "2026-12-03T10:00:00Z",
            outcome: {
              function: "facts.numeric.transform",
              status: "published",
              changedCount: 1,
            },
          },
        });
      }
      throw new Error(`Unexpected request ${url}`);
    }),
  );
  render(
    <Monitor
      app={monitorApplication}
      catalog={{
        ...catalog,
        functions: {
          "application.rule.run.read": {},
          "application.operation.receipt.read": {},
        },
      }}
      targetTaskId={taskId}
    />,
  );
  await screen.findByText("21 of 25 steps published");
  fireEvent.click(screen.getByRole("button", { name: "Next steps" }));
  fireEvent.click(
    screen.getByRole("button", { name: "View result for step 21" }),
  );
  const receipt = await screen.findByRole("region", { name: "Step result" });
  await within(receipt).findByText("Activity outcome loaded.");
  committed = 22;
  updatedAt = "2026-12-03T10:01:00Z";
  const refresh = screen.getByRole("button", { name: "Refresh" });
  refresh.focus();
  fireEvent.click(refresh);
  await screen.findByText("22 of 25 steps published");
  expect(screen.getByText("Steps 21–25 of 25")).toBeVisible();
  expect(screen.getByRole("region", { name: "Step result" })).toBe(receipt);
  expect(refresh).toHaveFocus();
  expect(runReads).toBe(2);
  expect(receiptReads).toBe(1);
  // Explicit refresh still rereads the result when the task timestamp is unchanged.
  fireEvent.click(refresh);
  await waitFor(() => expect(runReads).toBe(3));
  expect(screen.getByText("Steps 21–25 of 25")).toBeVisible();
  expect(screen.getByRole("region", { name: "Step result" })).toBe(receipt);
  await waitFor(() =>
    expect(screen.queryByText("Updating rule result…")).not.toBeInTheDocument(),
  );
  failRead = true;
  fireEvent.click(refresh);
  const retry = await screen.findByRole("button", {
    name: "Retry rule details",
  });
  expect(
    screen.queryByRole("region", { name: "Step result" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("table", { name: "Execution steps" }),
  ).not.toBeInTheDocument();
  failRead = false;
  retry.focus();
  fireEvent.click(retry);
  await screen.findByText("22 of 25 steps published");
  expect(screen.getByText("Steps 21–25 of 25")).toBeVisible();
  expect(screen.getByRole("heading", { name: "Run details" })).toHaveFocus();
  expect(runReads).toBe(5);
});
