import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  PythonExecutionInspection,
  ScheduleRunFailure,
} from "./PythonExecutionInspection";
const scope = { workspaceId: "ws", applicationId: "app" };
const catalog = {
  applicationAccess: {
    role: "Administrator",
    issuer: "issuer",
    subjectId: "executor",
    workspaceAdministrator: false,
  },
  enabledCapabilities: [],
  functions: { "application.operation.receipt.read": {} },
  revisions: { metadata: 1, policy: 1, security: 1, data: 1, commit: 1 },
};
const buildId = "b".repeat(32),
  workflowId = "c".repeat(32),
  jobId = "d".repeat(32),
  planDigest = "e".repeat(64);
const build = { buildId, status: "sealed", purpose: "Plan", planDigest };
const run = {
  workflowId,
  buildId,
  planDigest,
  status: "published",
  unitCount: 1,
  committedUnits: 1,
  remainingUnits: 0,
  checkpoints: [{ ordinal: 1, jobId, committed: true, receiptId: "receipt-1" }],
};
const diagnostics = {
  format: "openepm-diagnostics-v1",
  sourceDigest: "a".repeat(64),
  positionEncoding: "utf-16",
  truncated: false,
  diagnostics: [
    {
      code: "FORECAST_INPUT_MISSING",
      severity: "error",
      stage: "execution",
      message: "Forecast driver is missing.",
      hint: "Provide the forecast rate in the schedule inputs.",
      span: { startLine: 4, startColumn: 1, endLine: 4, endColumn: 8 },
    },
  ],
};
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const view = (props = {}) => (
  <PythonExecutionInspection
    scope={scope}
    catalog={catalog}
    buildId={buildId}
    workflowId={workflowId}
    {...props}
  />
);
it("reads exact preparation diagnostics without starting or cancelling work", async () => {
  const fetch = vi.fn(async (_url, init) => {
    expect(JSON.parse(init.body)).toEqual({
      ...scope,
      action: "read",
      buildId,
    });
    return Response.json({
      result: {
        buildId,
        purpose: "Plan",
        status: "failed",
        errorCode: "PYTHON_BUILD_FAILED",
        diagnostics,
      },
    });
  });
  vi.stubGlobal("fetch", fetch);
  render(view({ workflowId: null }));
  expect(await screen.findByText("Forecast driver is missing.")).toBeVisible();
  expect(
    screen.getByText("Provide the forecast rate in the schedule inputs."),
  ).toBeVisible();
  expect(screen.getByText("Executed source, line 4")).toBeVisible();
  expect(screen.queryByText(/No execution was started/)).toBeNull();
  expect(fetch).toHaveBeenCalledOnce();
});
it("reads publication counts and receipt actions from the linked current workflow", async () => {
  const calls: any[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      calls.push(JSON.parse(init.body));
      return Response.json({
        result: url === "/api/python-build" ? build : run,
      });
    }),
  );
  render(view());
  await screen.findByText("Execution completed");
  expect(screen.getByText(/1 of 1 step completed/)).toBeVisible();
  expect(
    screen.getByRole("button", { name: "View outcome for step 1" }),
  ).toBeEnabled();
  expect(calls).toEqual(
    expect.arrayContaining([
      { ...scope, action: "read", buildId },
      { ...scope, action: "read", workflowId },
    ]),
  );
  expect(calls).toHaveLength(2);
});
it.each(["workflow", "build", "digest", "counts"])(
  "withdraws a mismatched %s execution response",
  async (kind) => {
    const bad = {
      ...run,
      ...(kind === "workflow"
        ? { workflowId: "f".repeat(32) }
        : kind === "build"
          ? { buildId: "f".repeat(32) }
          : kind === "digest"
            ? { planDigest: "f".repeat(64) }
            : { remainingUnits: 1 }),
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) =>
        Response.json({ result: url === "/api/python-build" ? build : bad }),
      ),
    );
    render(view());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Execution details could not be read",
    );
    expect(screen.queryByText("Execution completed")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Step results" })).toBeNull();
  },
);
it("refuses a different preparation identity or purpose", async () => {
  let purpose = "Validation";
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        result: {
          ...build,
          purpose,
          buildId: purpose === "Plan" ? "f".repeat(32) : buildId,
        },
      }),
    ),
  );
  render(view({ workflowId: null }));
  await screen.findByRole("alert");
  expect(screen.queryByText(/Preparation: Ready/)).toBeNull();
  purpose = "Plan";
  fireEvent.click(
    screen.getByRole("button", { name: "Retry execution details" }),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "does not match this run",
  );
});
it("inspects the failed step through the job reader without offering cancellation and restores focus", async () => {
  const requests: any[] = [];
  const failed = {
    ...run,
    status: "failed",
    committedUnits: 0,
    remainingUnits: 1,
    checkpoints: [{ ordinal: 1, jobId, committed: false, receiptId: null }],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      requests.push({ url, body: JSON.parse(init.body) });
      if (url === "/api/task")
        return Response.json({
          taskId: `w:${workflowId}`,
          sourceFamily: "PythonWorkflow",
          sourceId: workflowId,
          function: "python.program.run",
          status: "Failed",
          latestEvent: { event: 5, status: "Failed", errorCode: null },
        });
      return url === "/api/job"
        ? Response.json({
            job_id: jobId,
            status: "failed",
            error_code: "NUMERIC_SEQUENCE_DIVISION_BY_ZERO",
          })
        : Response.json({
            result: url === "/api/python-build" ? build : failed,
          });
    }),
  );
  render(view({ scope: { ...scope, name: "Forecast", status: "Active" } }));
  await screen.findByText("Execution failed");
  const inspect = screen.getByRole("button", { name: "Inspect step 1" });
  inspect.focus();
  fireEvent.click(inspect);
  expect(screen.getByRole("heading", { name: "Step 1" })).toHaveFocus();
  expect(
    await screen.findByText("A calculation divided by zero."),
  ).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "Request cancellation" }),
  ).toBeNull();
  expect(requests).toContainEqual({
    url: "/api/job",
    body: { ...scope, jobId },
  });
  const count = requests.length;
  fireEvent.click(
    screen.getByRole("button", { name: "Close step inspection" }),
  );
  expect(inspect).toHaveFocus();
  expect(requests).toHaveLength(count);
  expect(screen.getByText(/0 of 1 step completed/)).toBeVisible();
});
it("withdraws technical results on access change and ignores old reads after refusal", async () => {
  let current = false;
  const held: Array<{
    resolve: (r: Response) => void;
    signal: AbortSignal;
    url: string;
  }> = [];
  const fetch = vi.fn(async (url, init) =>
    current
      ? Response.json({ code: "APPLICATION_ACTION_REQUIRED" }, { status: 403 })
      : new Promise<Response>((resolve) =>
          held.push({ resolve, signal: init.signal, url }),
        ),
  );
  vi.stubGlobal("fetch", fetch);
  const { rerender } = render(view());
  await waitFor(() => expect(held).toHaveLength(2));
  current = true;
  rerender(
    view({
      catalog: { ...catalog, revisions: { ...catalog.revisions, security: 2 } },
    }),
  );
  await screen.findAllByRole("alert");
  expect(held.every((x) => x.signal.aborted)).toBe(true);
  await act(async () =>
    held.forEach((x) =>
      x.resolve(
        Response.json({
          result:
            x.url === "/api/python-build" ? { ...build, diagnostics } : run,
        }),
      ),
    ),
  );
  expect(screen.queryByText("Forecast driver is missing.")).toBeNull();
  expect(screen.queryByText("Execution completed")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "View outcome for step 1" }),
  ).toBeNull();
});
it("aborts both linked reads when the run details are closed", async () => {
  const signals: AbortSignal[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      signals.push(init.signal);
      return new Promise<Response>(() => {});
    }),
  );
  const { unmount } = render(view());
  await waitFor(() => expect(signals).toHaveLength(2));
  unmount();
  expect(signals.every((s) => s.aborted)).toBe(true);
});
it("keeps known causes actionable and technical codes secondary", () => {
  render(<ScheduleRunFailure code="PYTHON_SCHEDULE_BUILD_FAILED" />);
  expect(
    screen.getByText(/correct the program or schedule inputs/),
  ).toBeVisible();
  const details = screen.getByText("Error code").closest("details")!;
  expect(details.open).toBe(false);
  expect(
    within(details).getByText("PYTHON_SCHEDULE_BUILD_FAILED"),
  ).not.toBeVisible();
});

const stoppedBeforeJob = {
  ...run,
  status: "failed",
  committedUnits: 0,
  remainingUnits: 1,
  checkpoints: [],
};
const stoppedTask = {
  taskId: `w:${workflowId}`,
  sourceFamily: "PythonWorkflow",
  sourceId: workflowId,
  function: "python.program.run",
  status: "Failed",
  latestEvent: {
    event: 7,
    status: "Failed",
    errorCode: "PYTHON_WORKFLOW_STALE_CONTEXT",
  },
};
it("reads the exact latest native task diagnostic when execution stopped without a child job", async () => {
  const calls: any[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return url === "/api/task"
        ? Response.json(stoppedTask)
        : Response.json({
            result: url === "/api/python-build" ? build : stoppedBeforeJob,
          });
    }),
  );
  render(view({ scope: { ...scope, name: "Forecast", status: "Active" } }));
  expect(
    await screen.findByText(
      "The execution's expected data or settings do not match the current application.",
    ),
  ).toBeVisible();
  expect(
    screen.getByText("No step record is available for this execution."),
  ).toBeVisible();
  expect(screen.queryByRole("button", { name: "Inspect step 1" })).toBeNull();
  expect(calls.find((c) => c.url === "/api/task").body).toEqual({
    ...scope,
    taskId: `w:${workflowId}`,
    afterEvent: 0,
    eventLimit: 1,
  });
  expect(calls).toHaveLength(3);
  expect(screen.queryByText(/No execution was started/)).toBeNull();
});
it.each([
  { taskId: `w:${"f".repeat(32)}` },
  { sourceId: "f".repeat(32) },
  { sourceFamily: "Job" },
  { function: "application.rule.run" },
  { status: "Succeeded" },
  { latestEvent: { ...stoppedTask.latestEvent, status: "Running" } },
  { latestEvent: { ...stoppedTask.latestEvent, event: 0 } },
  { latestEvent: { ...stoppedTask.latestEvent, errorCode: {} } },
])("refuses inconsistent workflow task diagnostics %j", async (patch) => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url) =>
      url === "/api/task"
        ? Response.json({ ...stoppedTask, ...patch })
        : Response.json({
            result: url === "/api/python-build" ? build : stoppedBeforeJob,
          }),
    ),
  );
  render(view());
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Execution diagnostic could not be read.",
  );
  expect(
    screen.queryByText(
      "The execution's expected data or settings do not match the current application.",
    ),
  ).toBeNull();
  expect(screen.getByText("Execution failed")).toBeVisible();
});
it("aborts a pending task diagnostic on authority change and ignores its late cause", async () => {
  let current = false;
  let held:
    | { resolve: (response: Response) => void; signal: AbortSignal }
    | undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      if (current)
        return Response.json(
          { code: "APPLICATION_ACTION_REQUIRED" },
          { status: 403 },
        );
      if (url === "/api/task")
        return new Promise<Response>((resolve) => {
          held = { resolve, signal: init.signal };
        });
      return Response.json({
        result: url === "/api/python-build" ? build : stoppedBeforeJob,
      });
    }),
  );
  const { rerender } = render(view());
  await waitFor(() => expect(held).toBeDefined());
  current = true;
  rerender(
    view({
      catalog: { ...catalog, revisions: { ...catalog.revisions, security: 2 } },
    }),
  );
  await screen.findAllByRole("alert");
  expect(held!.signal.aborted).toBe(true);
  await act(async () => held!.resolve(Response.json(stoppedTask)));
  expect(
    screen.queryByText(
      "The execution's expected data or settings do not match the current application.",
    ),
  ).toBeNull();
  expect(screen.queryByText("Execution failed")).toBeNull();
});

it("advances the same linked execution quietly, preserves focus, and stops when complete", async () => {
  let completed = false;
  const fetch = vi.fn(async (url) =>
    Response.json({
      result:
        url === "/api/python-build"
          ? build
          : completed
            ? run
            : {
                ...run,
                status: "running",
                checkpoints: [],
                committedUnits: 0,
                remainingUnits: 1,
              },
    }),
  );
  vi.stubGlobal("fetch", fetch);
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  render(view());
  await screen.findByText("Execution running");
  const refresh = screen.getByRole("button", {
    name: "Refresh execution details",
  });
  refresh.focus();
  vi.useFakeTimers();
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  completed = true;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
  });
  expect(screen.getByText("Execution completed")).toBeVisible();
  expect(
    screen.queryByText("Reading preparation and execution details…"),
  ).toBeNull();
  expect(refresh).toHaveFocus();
  expect(
    screen.getByRole("button", { name: "View outcome for step 1" }),
  ).toBeEnabled();
  const reads = fetch.mock.calls.length;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  expect(fetch).toHaveBeenCalledTimes(reads);
});

it("withdraws inconsistent progress, stops automatic reads, and recovers through Retry", async () => {
  let stage = "running";
  const fetch = vi.fn(async (url) =>
    Response.json({
      result:
        url === "/api/python-build"
          ? build
          : stage === "complete"
            ? run
            : {
                ...run,
                status: "running",
                checkpoints: [],
                committedUnits: 0,
                remainingUnits: 1,
                buildId: stage === "wrong" ? "a".repeat(32) : buildId,
              },
    }),
  );
  vi.stubGlobal("fetch", fetch);
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  render(view());
  await screen.findByText("Execution running");
  vi.useFakeTimers();
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  stage = "wrong";
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
  });
  expect(screen.getByRole("alert")).toHaveTextContent(
    "does not match this run's preparation",
  );
  expect(screen.queryByText("Execution running")).toBeNull();
  const reads = fetch.mock.calls.length;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  expect(fetch).toHaveBeenCalledTimes(reads);
  stage = "complete";
  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", { name: "Retry execution details" }),
    );
  });
  expect(screen.getByText("Execution completed")).toBeVisible();
});

it("aborts pending execution reads when the run panel closes and ignores late replies", async () => {
  let finish!: (r: Response) => void;
  let signal!: AbortSignal;
  let reads = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      if (url === "/api/python-build") return Response.json({ result: build });
      if (++reads === 2) {
        signal = init.signal;
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      }
      return Response.json({
        result: {
          ...run,
          status: "running",
          checkpoints: [],
          committedUnits: 0,
          remainingUnits: 1,
        },
      });
    }),
  );
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const { rerender } = render(view());
  await screen.findByText("Execution running");
  vi.useFakeTimers();
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
  });
  rerender(view({ active: false }));
  expect(signal.aborted).toBe(true);
  await act(async () => {
    finish(Response.json({ result: run }));
  });
  expect(
    screen.queryByRole("region", { name: "Scheduled execution details" }),
  ).toBeNull();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  expect(reads).toBe(2);
});
