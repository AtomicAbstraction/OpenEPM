import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, vi, it } from "vitest";
import { TaskJob, jobReadBody, jobCancelBody, jobStatusLabel } from "./TaskJob";
const scope = { workspaceId: "ws", applicationId: "app" };
const catalog = {
  applicationAccess: { role: "Editor", workspaceAdministrator: false },
  enabledCapabilities: [],
  functions: { "application.operation.receipt.read": {} },
  revisions: { metadata: 1, data: 1, policy: 1, security: 1, commit: 1 },
};
it("reads requested targets independently of the current page and clears them on loss of access", async () => {
  const id = "a".repeat(32);
  let denied = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      denied
        ? Response.json({ error: "Job unavailable" }, { status: 403 })
        : Response.json({
            job_id: id,
            status: "published",
            target_summary: {
              dimensionCount: 17,
              dimensions: Array.from({ length: 16 }, (_, index) => ({
                dimensionId: `Axis${String(index).padStart(2, "0")}`,
                memberCount: index === 0 ? 5 : 1,
                memberIds: index === 0 ? ["A", "B", "C"] : ["Selected"],
              })),
            },
          }),
    ),
  );
  render(<TaskJob scope={scope} catalog={catalog} jobId={id} />);
  const targets = await screen.findByRole("region", {
    name: "Requested targets",
  });
  expect(within(targets).getByText("A, B, C · +2 more")).toBeVisible();
  expect(targets).toHaveTextContent("1 additional dimension is not shown");
  expect(targets).toHaveTextContent(
    "not every combination is a requested cell",
  );
  denied = true;
  fireEvent.click(screen.getByRole("button", { name: "Check current job" }));
  await screen.findByRole("alert");
  expect(
    screen.queryByRole("region", { name: "Requested targets" }),
  ).not.toBeInTheDocument();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
it.each(["published", "needs_inspection"])(
  "reads the retained outcome when %s wins a cancellation race",
  async (terminal) => {
    const id = "c".repeat(32);
    const requests: Array<{ url: string; body: unknown }> = [];
    let reads = 0;
    vi.spyOn(window, "confirm").mockReturnValue(true);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input, init) => {
        const url = String(input);
        requests.push({ url, body: JSON.parse(String(init.body)) });
        if (url === "/api/job")
          return Response.json(
            ++reads === 1
              ? { job_id: id, status: "running" }
              : { job_id: id, status: terminal, receipt_revision: 9 },
          );
        if (url === "/api/cancel")
          return Response.json({ jobId: id, status: terminal });
        throw new Error("Unexpected route");
      }),
    );
    render(<TaskJob scope={scope} catalog={catalog} jobId={id} />);
    const jobs = within(screen.getByRole("region", { name: "Background job" }));
    const cancel = jobs.getByRole("button", { name: "Request cancellation" });
    await waitFor(() => expect(cancel).toBeEnabled());
    fireEvent.click(cancel);
    expect(
      await jobs.findByRole("button", {
        name:
          terminal === "published"
            ? "View publication outcome"
            : "Inspect recorded receipt",
      }),
    ).toBeVisible();
    expect(cancel).toBeDisabled();
    expect(
      jobs
        .queryAllByRole("status")
        .every((status) => status.textContent?.trim()),
    ).toBe(true);
    expect(requests.filter(({ url }) => url === "/api/cancel")).toEqual([
      {
        url: "/api/cancel",
        body: jobCancelBody({ workspaceId: "ws", applicationId: "app" }, id),
      },
    ]);
    expect(requests.filter(({ url }) => url === "/api/job")).toEqual([
      {
        url: "/api/job",
        body: jobReadBody({ workspaceId: "ws", applicationId: "app" }, id),
      },
      {
        url: "/api/job",
        body: jobReadBody({ workspaceId: "ws", applicationId: "app" }, id),
      },
    ]);
  },
);

it.each(["unavailable", "different-job", "access-withdrawn"])(
  "keeps cancellation distinct from a %s follow-up read",
  async (failure) => {
    const id = "d".repeat(32);
    let reads = 0;
    let cancellations = 0;
    const refresh = vi.fn(async () => catalog);
    vi.spyOn(window, "confirm").mockReturnValue(true);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input) => {
        const url = String(input);
        if (url === "/api/cancel") {
          cancellations++;
          return Response.json({ jobId: id, status: "published" });
        }
        if (url === "/api/job") {
          reads++;
          if (reads === 1)
            return Response.json({ job_id: id, status: "running" });
          if (reads === 2) {
            if (failure === "different-job")
              return Response.json({
                job_id: "e".repeat(32),
                status: "published",
                receipt_revision: 9,
              });
            return Response.json(
              {
                code:
                  failure === "access-withdrawn"
                    ? "APPLICATION_GRANT_REQUIRED"
                    : "HTTP_503",
              },
              { status: failure === "access-withdrawn" ? 403 : 503 },
            );
          }
          return Response.json({
            job_id: id,
            status: "published",
            receipt_revision: 9,
          });
        }
        throw new Error("Unexpected route");
      }),
    );
    render(
      <TaskJob
        scope={scope}
        catalog={catalog}
        jobId={id}
        onRefreshCatalog={refresh}
      />,
    );
    const jobs = within(screen.getByRole("region", { name: "Background job" }));
    const cancel = jobs.getByRole("button", { name: "Request cancellation" });
    await waitFor(() => expect(cancel).toBeEnabled());
    fireEvent.click(cancel);
    expect(await jobs.findByRole("alert")).toHaveTextContent(
      "Could not load job details.",
    );
    expect(jobs.queryByText(/Cancellation outcome unconfirmed/)).toBeNull();
    expect(jobs.queryByText(/Cancellation was refused/)).toBeNull();
    expect(
      jobs.queryByRole("button", { name: "View publication outcome" }),
    ).toBeNull();
    expect(cancel).toBeDisabled();
    if (failure === "access-withdrawn") {
      expect(jobs.queryByText("Status")).toBeNull();
      expect(
        jobs.queryByText("This job finished before it could be cancelled."),
      ).toBeNull();
    } else {
      expect(jobs.getByText("Status").parentElement).toHaveTextContent(
        "Succeeded",
      );
      expect(
        jobs.getByText("This job finished before it could be cancelled."),
      ).toBeVisible();
    }
    fireEvent.click(jobs.getByRole("button", { name: "Check current job" }));
    expect(
      await jobs.findByRole("button", { name: "View publication outcome" }),
    ).toBeVisible();
    expect(cancellations).toBe(1);
    expect(reads).toBe(3);
    expect(refresh).toHaveBeenCalledTimes(
      failure === "access-withdrawn" ? 1 : 0,
    );
  },
);

it.each([
  ["/api/job", 409, "JOB_READ_AUTHORIZATION_STALE"],
  ["/api/job", 403, "APPLICATION_GRANT_REQUIRED"],
])(
  "clears cached job evidence after %s returns %s and rechecks access before recovery",
  async (failedRoute, status, code) => {
    const jobId = "a".repeat(32);
    const requests: [string, Record<string, unknown>][] = [];
    let refuse = false;
    const refresh = vi.fn(async () => {
      requests.push(["catalogue", {}]);
      return catalog;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, init) => {
        const body = JSON.parse(String(init?.body));
        requests.push([url, body]);
        if (url === failedRoute && refuse)
          return Response.json({ code }, { status });
        if (url === "/api/job")
          return Response.json({
            job_id: jobId,
            status: "published",
            receipt_revision: 8,
          });
        if (url === "/api/read")
          return Response.json({
            result: {
              operationId: jobId,
              commandDigest: "b".repeat(64),
              actorId: "planner",
              committedRevision: 8,
              committedAt: "2026-11-21T07:00:00Z",
              outcome: { setCount: 19 },
            },
          });
        throw new Error("Unexpected request");
      }),
    );
    render(
      <TaskJob
        scope={scope}
        catalog={catalog}
        jobId={jobId}
        onRefreshCatalog={refresh}
      />,
    );
    const jobs = within(screen.getByRole("region", { name: "Background job" }));
    fireEvent.click(
      await jobs.findByRole("button", { name: "View publication outcome" }),
    );
    expect(await jobs.findByText("Activity outcome loaded.")).toBeVisible();
    refuse = true;
    const trigger = jobs.getByRole("button", {
      name: "Check current job",
    });
    trigger.focus();
    fireEvent.click(trigger);
    expect(await jobs.findByRole("alert")).toHaveTextContent(code);
    expect(jobs.queryByText("No recent jobs are visible.")).toBeNull();
    expect(jobs.queryByText("Status")).toBeNull();
    expect(jobs.queryByText("Activity outcome loaded.")).toBeNull();
    expect(jobs.queryByRole("button", { name: /^published/ })).toBeNull();
    expect(
      jobs.getByRole("button", { name: "Request cancellation" }),
    ).toBeDisabled();
    expect(refresh).not.toHaveBeenCalled();
    refuse = false;
    fireEvent.click(jobs.getByRole("button", { name: "Check current job" }));
    expect(await jobs.findByText("Status")).toBeVisible();
    expect(requests.slice(-2)).toEqual([
      ["catalogue", {}],
      ["/api/job", { workspaceId: "ws", applicationId: "app", jobId }],
    ]);
  },
);

it("preserves exact job read and confirmed cancellation contracts", () => {
  const app = { ...scope, name: "Forecast", status: "Active" };
  expect(jobReadBody(app, "a".repeat(32))).toEqual({
    ...scope,
    jobId: "a".repeat(32),
  });
  expect(jobCancelBody(app, "a".repeat(32))).toEqual({
    ...scope,
    jobId: "a".repeat(32),
    confirmed: true,
  });
});

it.each([
  ["cancel_requested", 503, false],
  ["published", 200, false],
  ["running", 403, true],
  ["running", 429, false],
  ["running", 403, false],
] as const)(
  "requires a fresh exact read before showing %s after cancellation returned %i (retryable %s)",
  async (reading, status, retryable) => {
    const id = "a".repeat(32);
    const other = "b".repeat(32);
    const traffic: Array<{ url: unknown; body: unknown }> = [];
    let reads = 0;
    const fetch = vi.fn(async (url, init) => {
      traffic.push({ url, body: JSON.parse(String(init.body)) });
      if (url === "/api/cancel")
        return status === 200
          ? Response.json({ jobId: other, status: "cancelled" })
          : Response.json({ code: "JOB_UNAVAILABLE", retryable }, { status });
      if (url === "/api/job") {
        reads += 1;
        if (reads === 1)
          return Response.json({ job_id: id, status: "running" });
        if (reads === 2)
          return Response.json({
            job_id: other,
            status: "published",
            receipt_revision: 9,
          });
        return Response.json({
          job_id: id,
          status: reading,
          ...(reading === "published" ? { receipt_revision: 9 } : {}),
        });
      }
      throw new Error("Unexpected route");
    });
    vi.stubGlobal("fetch", fetch);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const refreshAccess = vi.fn(async () => catalog);
    render(
      <TaskJob
        scope={scope}
        catalog={catalog}
        jobId={id}
        onRefreshCatalog={refreshAccess}
      />,
    );
    const console = within(
      screen.getByRole("region", { name: "Background job" }),
    );
    const review = () =>
      console.getByRole("button", { name: "Request cancellation" });
    const request = () =>
      console.getByRole("button", { name: "Request cancellation" });
    await waitFor(() => expect(review()).toBeEnabled());
    request().focus();
    fireEvent.click(request());
    const refused = status === 403 && !retryable;
    expect(
      await console.findByText(
        refused
          ? "Cancellation was refused. Check the current job before requesting cancellation again."
          : "Cancellation outcome unconfirmed. Check the current job before requesting cancellation again.",
      ),
    ).toBeVisible();
    const check = console.getByRole("button", { name: "Check current job" });
    await waitFor(() => expect(check).toHaveFocus());
    expect(request()).toBeDisabled();
    fireEvent.click(request());
    expect(traffic.filter(({ url }) => url === "/api/cancel")).toHaveLength(1);
    fireEvent.click(check);
    expect(await console.findByRole("alert")).toHaveTextContent(
      "The response does not match the requested job.",
    );
    expect(
      console.queryByRole("button", { name: "View publication outcome" }),
    ).not.toBeInTheDocument();
    expect(request()).toBeDisabled();
    fireEvent.click(check);
    const state = await console.findByText("Status");
    expect(state.parentElement).toHaveTextContent(jobStatusLabel(reading));
    if (reading === "running") {
      expect(request()).toBeEnabled();
    } else if (reading === "published") {
      expect(
        console.getByRole("button", { name: "View publication outcome" }),
      ).toBeEnabled();
    } else {
      expect(
        console.getByText(
          "Cancellation requested. Waiting for the final outcome.",
        ),
      ).toBeVisible();
      expect(review()).toBeDisabled();
    }
    expect(
      traffic.filter(({ url }) => url === "/api/job").map(({ body }) => body),
    ).toEqual(
      Array(3).fill(
        jobReadBody({ workspaceId: "ws", applicationId: "app" }, id),
      ),
    );
    expect(confirm).toHaveBeenCalledOnce();
    expect(refreshAccess).toHaveBeenCalledTimes(status === 403 ? 1 : 0);
    confirm.mockRestore();
  },
);

it("uses only the current job's durable worker retry schedule and attempt limit", async () => {
  const id = "c".repeat(32);
  const retryAt = "2026-11-23T04:00:05.20+00:00";
  let reads = 0;
  const fetch = vi.fn(async (url) => {
    if (url === "/api/tasks")
      return Response.json({ tasks: [], nextSequence: 0, hasMore: false });
    if (url === "/api/events")
      return Response.json({
        events: [{ sequence: 1, job_id: id, status: "running" }],
        nextSequence: 1,
        hasMore: false,
      });
    if (url === "/api/job")
      return Response.json(
        ++reads === 1
          ? { job_id: id, status: "ready", next_attempt_at: retryAt }
          : {
              job_id: id,
              status: "failed",
              error_code: "RETRY_LIMIT",
              receipt_revision: 9,
            },
      );
    throw new Error("Unexpected route");
  });
  vi.stubGlobal("fetch", fetch);
  render(<TaskJob scope={scope} catalog={catalog} jobId={id} />);
  const jobs = within(screen.getByRole("region", { name: "Background job" }));
  expect(
    (
      await jobs.findByText(/same job is eligible for another worker attempt/)
    ).querySelector("time"),
  ).toHaveAttribute("datetime", retryAt);
  fireEvent.click(jobs.getByRole("button", { name: "Check current job" }));
  expect(await jobs.findByText(/reached its worker retry limit/)).toBeVisible();
  expect(
    jobs.queryByText(/eligible for another worker attempt/),
  ).not.toBeInTheDocument();
  expect(
    jobs.queryByRole("button", { name: "View publication outcome" }),
  ).not.toBeInTheDocument();
  expect(
    jobs.getByRole("button", { name: "Request cancellation" }),
  ).toBeDisabled();
  expect(fetch.mock.calls.filter(([url]) => url === "/api/job")).toHaveLength(
    2,
  );
});

it("keeps an outstanding cancellation intact during a surrounding task refresh", async () => {
  const id = "a".repeat(32);
  let finish: (value: Response) => void = () => {};
  let signal: AbortSignal | undefined;
  const calls: string[] = [];
  const changed = vi.fn();
  vi.spyOn(window, "confirm").mockReturnValue(true);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      calls.push(String(url));
      if (url === "/api/job")
        return Response.json({ job_id: id, status: "running" });
      if (url === "/api/cancel") {
        signal = init?.signal;
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      }
      throw new Error("Unexpected route");
    }),
  );
  const { rerender } = render(
    <TaskJob scope={scope} catalog={catalog} jobId={id} onChanged={changed} />,
  );
  const cancel = screen.getByRole("button", { name: "Request cancellation" });
  await waitFor(() => expect(cancel).toBeEnabled());
  fireEvent.click(cancel);
  rerender(
    <TaskJob
      scope={scope}
      catalog={catalog}
      jobId={id}
      refreshGeneration={1}
      onChanged={changed}
    />,
  );
  expect(signal?.aborted).toBe(false);
  expect(cancel).toBeDisabled();
  await act(async () =>
    finish(Response.json({ jobId: id, status: "cancelled" })),
  );
  expect(screen.getByText("Interrupted")).toBeVisible();
  expect(changed).toHaveBeenCalledOnce();
  expect(calls).toEqual(["/api/job", "/api/cancel"]);
});

it("withdraws a failed job read and retries the same task without another effect", async () => {
  const id = "a".repeat(32);
  let available = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url) => {
      expect(url).toBe("/api/job");
      return available
        ? Response.json({ job_id: id, status: "running" })
        : Response.json({ code: "READ_UNAVAILABLE" }, { status: 503 });
    }),
  );
  render(<TaskJob scope={scope} catalog={catalog} jobId={id} />);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "READ_UNAVAILABLE",
  );
  expect(screen.queryByText("Status")).toBeNull();
  expect(
    screen.getByRole("button", { name: "Request cancellation" }),
  ).toBeDisabled();
  available = true;
  fireEvent.click(screen.getByRole("button", { name: "Check current job" }));
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Request cancellation" }),
    ).toBeEnabled(),
  );
});

it("discards a late read from a different selected job", async () => {
  const first = "a".repeat(32),
    second = "b".repeat(32);
  let finish!: (response: Response) => void;
  let firstSignal!: AbortSignal;
  vi.stubGlobal(
    "fetch",
    vi.fn((input, init) => {
      expect(String(input)).toBe("/api/job");
      const body = JSON.parse(String(init?.body));
      if (body.jobId === first) {
        firstSignal = init.signal;
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      }
      expect(body.jobId).toBe(second);
      return Promise.resolve(
        Response.json({ job_id: second, status: "running" }),
      );
    }),
  );
  const view = render(
    <TaskJob key={first} scope={scope} catalog={catalog} jobId={first} />,
  );
  view.rerender(
    <TaskJob key={second} scope={scope} catalog={catalog} jobId={second} />,
  );
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Request cancellation" }),
    ).toBeEnabled(),
  );
  expect(firstSignal.aborted).toBe(true);
  await act(async () => {
    finish(
      Response.json({
        job_id: first,
        status: "published",
        receipt_revision: 7,
      }),
    );
  });
  expect(screen.getByText("Status").parentElement).toHaveTextContent("Running");
  expect(
    screen.queryByRole("button", { name: "View publication outcome" }),
  ).toBeNull();
});

it.each([false, true])(
  "uses the authorized numeric job result under group access (policy receipt capability: %s)",
  async (policyReceipts) => {
    const jobId = "e".repeat(32);
    const fetch = vi.fn(async (url) => {
      expect(url).toBe("/api/job");
      return Response.json({
        job_id: jobId,
        status: "published",
        receipt_revision: 8,
        result: { changedCount: 48, committedRevision: 8 },
      });
    });
    vi.stubGlobal("fetch", fetch);
    render(
      <TaskJob
        scope={scope}
        jobId={jobId}
        catalog={{
          ...catalog,
          applicationAccess: {
            ...catalog.applicationAccess,
            authorizationModel: "group_assignments",
          },
          functions: policyReceipts ? catalog.functions : {},
          ownedJobOperations: ["read"],
        }}
      />,
    );
    await screen.findByText("Succeeded");
    expect(
      screen.queryByRole("button", { name: "View publication outcome" }),
    ).toBeNull();
    expect(screen.getByText("Published 48 cells")).toBeVisible();
    expect(fetch).toHaveBeenCalledTimes(1);
  },
);

it.each([
  { changedCount: 48, committedRevision: 7 },
  { changedCount: "48", committedRevision: 8 },
  { changedCount: -1, committedRevision: 8 },
  { changedCount: 1.5, committedRevision: 8 },
])(
  "does not show an invalid or unrelated publication summary %j",
  async (result) => {
    const jobId = "e".repeat(32);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          job_id: jobId,
          status: "published",
          receipt_revision: 8,
          result,
        }),
      ),
    );
    render(
      <TaskJob
        scope={scope}
        jobId={jobId}
        catalog={{
          ...catalog,
          applicationAccess: {
            ...catalog.applicationAccess,
            authorizationModel: "group_assignments",
          },
          ownedJobOperations: ["read"],
        }}
      />,
    );
    await screen.findByText("Succeeded");
    expect(screen.queryByText(/^Published [0-9]/)).toBeNull();
    expect(
      screen.queryByRole("button", { name: "View publication outcome" }),
    ).toBeNull();
  },
);

it("shows an authorized job failure in read-only inspection without cancellation", async () => {
  const id = "e".repeat(32);
  const fetch = vi.fn(async (url, init) => {
    expect(url).toBe("/api/job");
    expect(JSON.parse(String(init.body))).toEqual({ ...scope, jobId: id });
    return Response.json({
      job_id: id,
      status: "failed",
      error_code: "NUMERIC_SEQUENCE_REFERENCED_VALUE_MISSING",
    });
  });
  vi.stubGlobal("fetch", fetch);
  render(<TaskJob scope={scope} catalog={catalog} jobId={id} readOnly />);
  expect(
    await screen.findByText("A required numeric value is missing."),
  ).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "Request cancellation" }),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Check current job" }));
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
});

it.each(["ready", "cancel_requested"])(
  "quietly observes %s through completion, preserving focus and stopping at the terminal result",
  async (initial) => {
    vi.useFakeTimers();
    vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const id = "a".repeat(32);
    let finish!: (value: Response) => void;
    let reads = 0;
    const changed = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn((url, init) => {
        expect(url).toBe("/api/job");
        expect(JSON.parse(String(init?.body))).toEqual(jobReadBody(scope, id));
        reads++;
        return reads === 1
          ? Promise.resolve(Response.json({ job_id: id, status: initial }))
          : new Promise<Response>((resolve) => {
              finish = resolve;
            });
      }),
    );
    await act(async () => {
      render(
        <TaskJob
          scope={scope}
          catalog={catalog}
          jobId={id}
          onChanged={changed}
        />,
      );
    });
    const check = screen.getByRole("button", { name: "Check current job" });
    check.focus();
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(reads).toBe(2);
    expect(
      screen.getByText(
        initial === "ready" ? "Waiting" : "Interruption requested",
        { exact: true },
      ),
    ).toBeVisible();
    expect(screen.queryByText("Reading current job…")).toBeNull();
    expect(check).toHaveFocus();
    await act(async () => {
      finish(
        Response.json({ job_id: id, status: "published", receipt_revision: 7 }),
      );
    });
    const status = screen.getByText("Succeeded", { exact: true }).parentElement;
    expect(status).toHaveAttribute("role", "status");
    expect(status).toHaveAttribute("aria-atomic", "true");
    expect(check).toHaveFocus();
    expect(changed).toHaveBeenCalledOnce();
    await act(() => vi.advanceTimersByTimeAsync(150000));
    expect(reads).toBe(2);
  },
);

it("aborts an automatic read before cancellation and observes its acknowledged final outcome", async () => {
  vi.useFakeTimers();
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const id = "a".repeat(32);
  let finishRead!: (value: Response) => void;
  let finishCancel!: (value: Response) => void;
  let observationSignal!: AbortSignal;
  let cancellationSignal!: AbortSignal;
  let reads = 0;
  const changed = vi.fn();
  vi.stubGlobal(
    "fetch",
    vi.fn((url, init) => {
      if (url === "/api/cancel") {
        expect(JSON.parse(String(init.body))).toEqual(jobCancelBody(scope, id));
        cancellationSignal = init.signal;
        return new Promise<Response>((resolve) => {
          finishCancel = resolve;
        });
      }
      expect(url).toBe("/api/job");
      reads++;
      if (reads === 2) {
        observationSignal = init.signal;
        return new Promise<Response>((resolve) => {
          finishRead = resolve;
        });
      }
      return Promise.resolve(
        Response.json({
          job_id: id,
          status: reads === 1 ? "running" : "cancelled",
        }),
      );
    }),
  );
  await act(async () => {
    render(
      <TaskJob
        scope={scope}
        catalog={catalog}
        jobId={id}
        onChanged={changed}
      />,
    );
  });
  await act(() => vi.advanceTimersByTimeAsync(2000));
  fireEvent.click(screen.getByRole("button", { name: "Request cancellation" }));
  expect(observationSignal.aborted).toBe(true);
  await act(async () => {
    finishRead(
      Response.json({ job_id: id, status: "published", receipt_revision: 9 }),
    );
  });
  await act(() => vi.advanceTimersByTimeAsync(10000));
  expect(cancellationSignal.aborted).toBe(false);
  expect(reads).toBe(2);
  expect(screen.getByText("Requesting cancellation…")).toBeVisible();
  expect(screen.queryByText("Succeeded")).toBeNull();
  await act(async () => {
    finishCancel(Response.json({ jobId: id, status: "cancel_requested" }));
  });
  expect(
    screen.getByText("Interruption requested", { exact: true }),
  ).toBeVisible();
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(screen.getByText("Interrupted", { exact: true })).toBeVisible();
  expect(changed).toHaveBeenCalledTimes(2);
});

it.each(["unavailable", "wrong-job", "authorization"])(
  "stops on automatic %s failure and recovers only through an explicit exact read",
  async (failure) => {
    vi.useFakeTimers();
    vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const id = "a".repeat(32);
    let reads = 0;
    const refresh = vi.fn(async () => catalog);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, init) => {
        expect(url).toBe("/api/job");
        expect(JSON.parse(String(init.body))).toEqual(jobReadBody(scope, id));
        reads++;
        if (reads === 2)
          return failure === "wrong-job"
            ? Response.json({
                job_id: "b".repeat(32),
                status: "published",
                receipt_revision: 9,
              })
            : Response.json(
                {
                  code:
                    failure === "authorization"
                      ? "APPLICATION_GRANT_REQUIRED"
                      : "READ_UNAVAILABLE",
                },
                { status: failure === "authorization" ? 403 : 503 },
              );
        return Response.json({
          job_id: id,
          status: reads < 4 ? "running" : "failed",
          error_code: reads === 4 ? "RETRY_LIMIT" : undefined,
        });
      }),
    );
    await act(async () => {
      render(
        <TaskJob
          scope={scope}
          catalog={catalog}
          jobId={id}
          onRefreshCatalog={refresh}
        />,
      );
    });
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(screen.getByRole("alert")).toBeVisible();
    expect(screen.queryByText("Status")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Request cancellation" }),
    ).toBeDisabled();
    expect(
      screen.queryByRole("button", { name: "View publication outcome" }),
    ).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(150000));
    expect(reads).toBe(2);
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Check current job" }),
      );
    });
    expect(refresh).toHaveBeenCalledTimes(failure === "authorization" ? 1 : 0);
    expect(screen.getByText("Running", { exact: true })).toBeVisible();
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(screen.getByText("Failed", { exact: true })).toBeVisible();
    expect(reads).toBe(4);
  },
);

it.each([
  [409, "JOB_READ_AUTHORIZATION_STALE", true],
  [403, "APPLICATION_GRANT_REQUIRED", true],
  [409, "JOB_READ_AUTHORIZATION_STALE", false],
  [403, "APPLICATION_GRANT_REQUIRED", false],
] as const)(
  "resumes exact status reads without a catalogue callback after %s %s (read-only %s), keeping actions guarded",
  async (status, code, readOnly) => {
    vi.useFakeTimers();
    vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const id = "a".repeat(32);
    let reads = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, init) => {
        expect(url).toBe("/api/job");
        expect(JSON.parse(String(init.body))).toEqual(jobReadBody(scope, id));
        reads++;
        if (reads === 1) return Response.json({ code }, { status });
        return Response.json({
          job_id: id,
          status: reads === 2 ? "ready" : reads === 3 ? "running" : "published",
          receipt_revision: reads >= 4 ? 9 : null,
        });
      }),
    );
    await act(async () => {
      render(
        <TaskJob
          scope={scope}
          catalog={catalog}
          jobId={id}
          readOnly={readOnly}
        />,
      );
    });
    expect(screen.getByRole("alert")).toHaveTextContent(code);
    expect(screen.queryByText("Status")).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(20000));
    expect(reads).toBe(1);
    const check = screen.getByRole("button", { name: "Check current job" });
    await act(async () => {
      check.focus();
      fireEvent.click(check);
    });
    expect(screen.getByText("Waiting", { exact: true })).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
    if (readOnly)
      expect(
        screen.queryByRole("button", { name: "Request cancellation" }),
      ).toBeNull();
    else
      expect(
        screen.getByRole("button", { name: "Request cancellation" }),
      ).toBeDisabled();
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(reads).toBe(3);
    expect(screen.getByText("Running", { exact: true })).toBeVisible();
    expect(check).toHaveFocus();
    if (!readOnly)
      expect(
        screen.getByRole("button", { name: "Request cancellation" }),
      ).toBeDisabled();
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(screen.getByText("Succeeded", { exact: true })).toBeVisible();
    await act(() => vi.advanceTimersByTimeAsync(20000));
    expect(reads).toBe(4);
  },
);

it("stops again when access is refused after a successful read-only recovery", async () => {
  vi.useFakeTimers();
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const id = "a".repeat(32);
  let reads = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url) => {
      expect(url).toBe("/api/job");
      reads++;
      return [1, 3].includes(reads)
        ? Response.json({ code: "APPLICATION_GRANT_REQUIRED" }, { status: 403 })
        : Response.json({
            job_id: id,
            status: reads < 5 ? "ready" : "cancelled",
          });
    }),
  );
  await act(async () => {
    render(<TaskJob scope={scope} catalog={catalog} jobId={id} readOnly />);
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Check current job" }));
  });
  expect(screen.getByText("Waiting", { exact: true })).toBeVisible();
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(screen.getByRole("alert")).toHaveTextContent(
    "APPLICATION_GRANT_REQUIRED",
  );
  expect(screen.queryByText("Status")).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(20000));
  expect(reads).toBe(3);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Check current job" }));
  });
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(screen.getByText("Interrupted", { exact: true })).toBeVisible();
  expect(reads).toBe(5);
  expect(
    screen.queryByRole("button", { name: "Request cancellation" }),
  ).toBeNull();
});

it("keeps observation and cancellation stopped when a required catalogue refresh fails", async () => {
  vi.useFakeTimers();
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const id = "a".repeat(32);
  let reads = 0,
    refreshFails = true;
  const refresh = vi.fn(async () => {
    if (refreshFails) throw new Error("Catalogue unavailable");
    return catalog;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url) => {
      expect(url).toBe("/api/job");
      return ++reads === 1
        ? Response.json(
            { code: "JOB_READ_AUTHORIZATION_STALE" },
            { status: 409 },
          )
        : Response.json({ job_id: id, status: "ready" });
    }),
  );
  await act(async () => {
    render(
      <TaskJob
        scope={scope}
        catalog={catalog}
        jobId={id}
        onRefreshCatalog={refresh}
      />,
    );
  });
  const check = screen.getByRole("button", { name: "Check current job" });
  await act(async () => {
    fireEvent.click(check);
  });
  expect(screen.getByRole("alert")).toHaveTextContent("Catalogue unavailable");
  expect(
    screen.getByRole("button", { name: "Request cancellation" }),
  ).toBeDisabled();
  await act(() => vi.advanceTimersByTimeAsync(20000));
  expect(reads).toBe(1);
  refreshFails = false;
  await act(async () => {
    fireEvent.click(check);
  });
  expect(refresh).toHaveBeenCalledTimes(2);
  expect(screen.getByText("Waiting", { exact: true })).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Request cancellation" }),
  ).toBeEnabled();
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(reads).toBe(3);
});

it("ignores a late automatic response after the selected job changes", async () => {
  vi.useFakeTimers();
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const first = "a".repeat(32),
    second = "b".repeat(32);
  let firstReads = 0;
  let finish!: (value: Response) => void;
  let oldSignal!: AbortSignal;
  const changed = vi.fn();
  vi.stubGlobal(
    "fetch",
    vi.fn((url, init) => {
      expect(url).toBe("/api/job");
      const { jobId } = JSON.parse(String(init.body));
      if (jobId === first && ++firstReads === 2) {
        oldSignal = init.signal;
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      }
      return Promise.resolve(
        Response.json({
          job_id: jobId,
          status: jobId === first ? "running" : "cancelled",
        }),
      );
    }),
  );
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(
      <TaskJob
        key={first}
        scope={scope}
        catalog={catalog}
        jobId={first}
        onChanged={changed}
      />,
    );
  });
  await act(() => vi.advanceTimersByTimeAsync(2000));
  await act(async () => {
    view.rerender(
      <TaskJob
        key={second}
        scope={scope}
        catalog={catalog}
        jobId={second}
        onChanged={changed}
      />,
    );
  });
  expect(oldSignal.aborted).toBe(true);
  await act(async () => {
    finish(
      Response.json({
        job_id: first,
        status: "published",
        receipt_revision: 9,
      }),
    );
  });
  expect(screen.getByText("Interrupted", { exact: true })).toBeVisible();
  expect(screen.queryByText("Succeeded")).toBeNull();
  expect(changed).not.toHaveBeenCalled();
});

it("pauses hidden observation and keeps manual reads available in read-only inspection", async () => {
  vi.useFakeTimers();
  const visibility = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const id = "a".repeat(32);
  let reads = 0;
  let completed = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url) => {
      expect(url).toBe("/api/job");
      reads += 1;
      return Response.json({
        job_id: id,
        status: completed ? "published" : "running",
        receipt_revision: 9,
      });
    }),
  );
  await act(async () => {
    render(<TaskJob scope={scope} catalog={catalog} jobId={id} readOnly />);
  });
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(reads).toBe(2);
  visibility.mockReturnValue(true);
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  await act(() => vi.advanceTimersByTimeAsync(124000));
  expect(reads).toBe(2);
  expect(
    screen.queryByRole("button", { name: "Request cancellation" }),
  ).toBeNull();
  visibility.mockReturnValue(false);
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(reads).toBe(3);
  completed = true;
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Check current job" }));
  });
  expect(screen.getByText("Succeeded", { exact: true })).toBeVisible();
  expect(reads).toBe(4);
});

it.each([
  { initial: "ready", terminal: "published", label: "Succeeded" },
  { initial: "cancel_requested", terminal: "cancelled", label: "Interrupted" },
])(
  "follows $initial beyond the old wait limit until $terminal",
  async ({ initial, terminal, label }) => {
    vi.useFakeTimers();
    vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const id = "f".repeat(32);
    let status = initial;
    let reads = 0;
    const changed = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, init) => {
        expect(url).toBe("/api/job");
        expect(JSON.parse(String(init?.body))).toEqual(jobReadBody(scope, id));
        reads += 1;
        return Response.json({
          job_id: id,
          status,
          ...(status === "published" ? { receipt_revision: 7 } : {}),
        });
      }),
    );
    await act(async () => {
      render(
        <TaskJob
          scope={scope}
          catalog={catalog}
          jobId={id}
          onChanged={changed}
        />,
      );
    });
    const check = screen.getByRole("button", { name: "Check current job" });
    check.focus();
    await act(() => vi.advanceTimersByTimeAsync(150000));
    expect(reads).toBe(76);
    expect(screen.queryByText(/Automatic status updates paused/)).toBeNull();
    expect(check).toHaveFocus();
    expect(changed).not.toHaveBeenCalled();
    status = terminal;
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(screen.getByText(label, { exact: true })).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Request cancellation" }),
    ).toBeDisabled();
    expect(check).toHaveFocus();
    expect(changed).toHaveBeenCalledOnce();
    const finalReads = reads;
    await act(() => vi.advanceTimersByTimeAsync(150000));
    expect(reads).toBe(finalReads);
  },
);
