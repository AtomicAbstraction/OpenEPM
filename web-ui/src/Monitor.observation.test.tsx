import { act, fireEvent, render, screen, within } from "@testing-library/react";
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
  applicationAccess: {
    role: "Editor",
    issuer: "issuer",
    subjectId: "user",
    workspaceAdministrator: false,
  },
  functions: {},
  enabledCapabilities: [],
  revisions: { metadata: 1, data: 1, policy: 1, security: 1, commit: 1 },
} as ApplicationCatalog;
const task = (sequence: number, status = "Running") => ({
  taskId: sequence.toString(16).padStart(32, "0"),
  sequence,
  sourceFamily: "Job",
  sourceId: sequence.toString(16).padStart(32, "0"),
  function: "facts.numeric.batch",
  status,
  progressState: status === "Running" ? "inProgress" : "succeeded",
  interruptible: status === "Running",
  rerunSupported: false,
  latestEvent: null,
  events: [],
});
const page = (
  tasks: ReturnType<typeof task>[],
  hasMore = false,
  cursor = 0,
) => ({ tasks, hasMore, nextSequence: tasks.at(-1)?.sequence ?? cursor });
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("returns focus to search when current access removes the only row on an older result page", async () => {
  vi.useFakeTimers();
  const newer = Array.from({ length: 100 }, (_, index) =>
    task(200 - index, "Succeeded"),
  );
  const bodies: Record<string, any>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      expect(url).toBe("/api/tasks");
      const body = JSON.parse(init.body);
      bodies.push(body);
      return Response.json(
        body.taskIds
          ? page([])
          : body.afterSequence
            ? page([task(100)])
            : page(newer, true),
      );
    }),
  );
  await act(async () => {
    render(<Monitor app={app} catalog={catalog} />);
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Load older tasks" }));
  });
  const records = screen.getByRole("region", { name: "Task records" });
  expect(within(records).getAllByRole("row")).toHaveLength(2);
  within(records).getByRole("button").focus();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  expect(within(records).getAllByRole("row")).toHaveLength(101);
  expect(within(records).getAllByRole("row")[1]).toHaveAttribute(
    "aria-rowindex",
    "2",
  );
  expect(
    screen.getByRole("searchbox", { name: "Search loaded tasks" }),
  ).toHaveFocus();
  expect(
    screen.queryByRole("navigation", { name: "Task result pages" }),
  ).toBeNull();
  expect(bodies.map((body) => body.taskIds ?? body.afterSequence)).toEqual([
    0,
    101,
    [task(100).taskId],
  ]);
});
it("updates a pending task without opening detail or rereading completed history", async () => {
  vi.useFakeTimers();
  let done = false;
  const bodies: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(String(init.body));
      bodies.push(body);
      return Response.json(
        page(
          body.taskIds
            ? [task(101, done ? "Succeeded" : "Running")]
            : [task(101), task(100, "Succeeded")],
        ),
      );
    }),
  );
  await act(async () => {
    render(<Monitor app={app} catalog={catalog} />);
  });
  const records = within(screen.getByRole("region", { name: "Task records" }));
  const open = records.getAllByRole("button", {
    name: "Update numeric data",
  })[0];
  open.focus();
  done = true;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  expect(records.queryByText("Running")).not.toBeInTheDocument();
  expect(records.getAllByText("Succeeded")).toHaveLength(2);
  expect(open).toHaveFocus();
  expect(bodies).toHaveLength(2);
  expect(bodies[1].taskIds).toEqual([task(101).taskId]);
  expect(screen.queryByText("Reading task results…")).not.toBeInTheDocument();
});

it("keeps loaded older tasks searchable and updates only pending summaries", async () => {
  vi.useFakeTimers();
  let done = false;
  const bodies: Record<string, any>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body);
      bodies.push(body);
      if (body.taskIds)
        return Response.json(page([task(10, done ? "Succeeded" : "Running")]));
      return Response.json(
        body.afterSequence
          ? page([task(10), task(9, "Succeeded")])
          : page([task(20, "Succeeded"), task(19, "Succeeded")], true),
      );
    }),
  );
  await act(async () => {
    render(<Monitor app={app} catalog={catalog} />);
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Load older tasks" }));
  });
  const search = screen.getByRole("searchbox", { name: "Search loaded tasks" });
  fireEvent.change(search, { target: { value: task(10).taskId } });
  search.focus();
  done = true;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  expect(search).toHaveValue(task(10).taskId);
  expect(search).toHaveFocus();
  expect(screen.getByText("1 matching · 4 loaded")).toBeVisible();
  expect(
    within(screen.getByRole("region", { name: "Task records" })).getByText(
      "Succeeded",
    ),
  ).toBeVisible();
  expect(bodies.map((b) => b.taskIds ?? b.afterSequence)).toEqual([
    0,
    19,
    [task(10).taskId],
  ]);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15000);
  });
  expect(bodies).toHaveLength(3);
});

it.each([403, 503])(
  "withdraws an unavailable list on %s and recovers by explicit Refresh",
  async (status) => {
    vi.useFakeTimers();
    let fail = true;
    const calls: any[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, init) => {
        const body = JSON.parse(init.body);
        calls.push({ url, body });
        if (url === "/api/task") return Response.json(task(10));
        if (body.taskIds && fail)
          return Response.json(
            { code: status === 403 ? "ACCESS_DENIED" : "SERVICE_UNAVAILABLE" },
            { status },
          );
        return Response.json(page([task(10, fail ? "Running" : "Succeeded")]));
      }),
    );
    await act(async () => {
      render(<Monitor app={app} catalog={catalog} />);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(
      screen.queryByRole("button", { name: "Update numeric data" }),
    ).not.toBeInTheDocument();
    const count = calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });
    expect(calls).toHaveLength(count);
    fail = false;
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    });
    expect(
      screen.getByRole("region", { name: "Task records" }),
    ).toHaveTextContent("Succeeded");
  },
);

it("retires an in-flight status read before explicit refresh and ignores its late result", async () => {
  vi.useFakeTimers();
  let release!: (r: Response) => void;
  let signal!: AbortSignal;
  let refreshed = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body);
      if (body.taskIds) {
        signal = init.signal;
        return new Promise<Response>((r) => {
          release = r;
        });
      }
      return Response.json(
        page([task(10, refreshed ? "Succeeded" : "Running")]),
      );
    }),
  );
  await act(async () => {
    render(<Monitor app={app} catalog={catalog} />);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  refreshed = true;
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  });
  expect(signal.aborted).toBe(true);
  await act(async () => {
    release(Response.json(page([task(10)])));
  });
  expect(
    screen.getByRole("region", { name: "Task records" }),
  ).toHaveTextContent("Succeeded");
  expect(
    screen.getByRole("region", { name: "Task records" }),
  ).not.toHaveTextContent("Running");
});

it("does not label missing tasks as completed and returns focus from the removed row", async () => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) =>
      Response.json(page(JSON.parse(init.body).taskIds ? [] : [task(10)])),
    ),
  );
  await act(async () => {
    render(<Monitor app={app} catalog={catalog} />);
  });
  screen.getByRole("button", { name: "Update numeric data" }).focus();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  expect(
    screen.getByRole("searchbox", { name: "Search loaded tasks" }),
  ).toHaveFocus();
  expect(
    screen.getByRole("status", { name: "Task updates" }),
  ).toHaveTextContent("Task list updated. 0 tasks loaded.");
});
