import { useState } from "react";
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
import { ViewMemoryProvider } from "./view-memory";
import type { ApplicationCatalog } from "./types";

afterEach(() => vi.unstubAllGlobals());
const app = {
  workspaceId: "ws",
  applicationId: "app",
  name: "Plan",
  status: "Active",
};
const catalog: ApplicationCatalog = {
  applicationAccess: {
    role: "Editor",
    workspaceAdministrator: false,
    issuer: "issuer",
    subjectId: "operator",
  },
  enabledCapabilities: [],
  functions: {},
  revisions: { metadata: 1, security: 1, data: 1, policy: 1, commit: 1 },
};
const rows = [400, 300, 200, 100].map((sequence) => ({
  taskId: `task-${sequence}`,
  sequence,
  sourceFamily: "PythonBuild",
  sourceId: String(sequence),
  function: `build-${sequence}`,
  status: "Succeeded",
  progressState: "succeeded",
  interruptible: false,
  rerunSupported: false,
  latestEvent: null,
  events: [],
}));
function Journey() {
  const [away, setAway] = useState(false);
  return (
    <ViewMemoryProvider identity="operator">
      <button onClick={() => setAway(!away)}>
        {away ? "Return from definition" : "Visit definition"}
      </button>
      {!away && <Monitor app={app} catalog={catalog} />}
    </ViewMemoryProvider>
  );
}

it("pages loaded history locally, searches every loaded row and restores the selected older page through current reads", async () => {
  const history = Array.from({ length: 205 }, (_, index) => ({
    ...rows[0],
    sequence: 205 - index,
    taskId: `task-${205 - index}`,
    function: `build-${205 - index}`,
  }));
  const calls: number[] = [];
  let returning = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      const body = JSON.parse(init.body);
      if (url === "/api/task")
        return Response.json(history.find((row) => row.taskId === body.taskId));
      if (url !== "/api/tasks") throw Error("Unexpected request");
      calls.push(body.afterSequence);
      const source = returning
        ? [
            {
              ...history[0],
              sequence: 206,
              taskId: "new-task",
              function: "new-work",
            },
            ...history,
          ]
        : history;
      const eligible = source.filter(
        (row) => !body.afterSequence || row.sequence < body.afterSequence,
      );
      const tasks = eligible.slice(0, 100);
      return Response.json({
        tasks,
        hasMore: eligible.length > 100,
        nextSequence: tasks.at(-1)?.sequence ?? body.afterSequence,
      });
    }),
  );
  render(<Journey />);
  await screen.findByRole("button", { name: "build-205" });
  fireEvent.click(screen.getByRole("button", { name: "Load older tasks" }));
  await screen.findByRole("button", { name: "build-105" });
  const records = screen.getByRole("region", { name: "Task records" });
  expect(within(records).getAllByRole("row")).toHaveLength(101);
  expect(within(records).getByRole("table")).toHaveAttribute(
    "aria-rowcount",
    "201",
  );
  expect(within(records).getAllByRole("row")[1]).toHaveAttribute(
    "aria-rowindex",
    "102",
  );
  const next = screen.getByRole("button", { name: "Next page" });
  expect(next).toHaveAttribute("aria-disabled", "true");
  fireEvent.click(screen.getByRole("button", { name: "Previous page" }));
  expect(screen.getByRole("button", { name: "build-205" })).toBeVisible();
  fireEvent.click(next);
  expect(screen.getByRole("button", { name: "build-105" })).toBeVisible();
  const search = screen.getByRole("searchbox");
  fireEvent.change(search, { target: { value: "task-205" } });
  expect(screen.getByRole("button", { name: "build-205" })).toBeVisible();
  expect(within(records).getAllByRole("row")).toHaveLength(2);
  fireEvent.change(search, { target: { value: "" } });
  expect(screen.getByRole("button", { name: "build-205" })).toBeVisible();
  expect(calls).toEqual([0, 106]);
  fireEvent.click(screen.getByRole("button", { name: "build-205" }));
  await screen.findByRole("button", { name: "Close task detail" });
  fireEvent.click(screen.getByRole("button", { name: "Load older tasks" }));
  await screen.findByRole("button", { name: "build-1" });
  expect(
    screen.queryByRole("button", { name: "Close task detail" }),
  ).toBeNull();
  expect(within(records).getAllByRole("row")).toHaveLength(6);
  const opener = screen.getByRole("button", { name: "build-1" });
  opener.focus();
  fireEvent.click(opener);
  const close = await screen.findByRole("button", {
    name: "Close task detail",
  });
  expect(close).toHaveFocus();
  fireEvent.click(close);
  expect(opener).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "Visit definition" }));
  returning = true;
  fireEvent.click(
    screen.getByRole("button", { name: "Return from definition" }),
  );
  await screen.findByRole("button", { name: "build-1" });
  expect(screen.getByText("201–205 of 205 matching")).toBeVisible();
  expect(calls).toEqual([0, 106, 6, 206, 106, 6]);
  expect(screen.queryByRole("button", { name: "new-work" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show newest work" }));
  await screen.findByRole("button", { name: "new-work" });
  expect(screen.queryByRole("button", { name: "build-1" })).toBeNull();
});

it("restores previously loaded work through current reads and clears the old range on Refresh", async () => {
  const calls: number[] = [];
  let returning = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      const body = JSON.parse(init.body);
      if (url === "/api/task")
        return Response.json(rows.find((row) => row.taskId === body.taskId));
      if (url !== "/api/tasks") throw Error("Unexpected request");
      calls.push(body.afterSequence);
      const source = returning
        ? [
            {
              ...rows[0],
              taskId: "new-task",
              sequence: 401,
              function: "new-work",
            },
            ...rows,
          ]
        : rows;
      const eligible = source.filter(
        (row) => !body.afterSequence || row.sequence < body.afterSequence,
      );
      const tasks = eligible.slice(0, 2);
      return Response.json({
        tasks,
        nextSequence: tasks.at(-1)?.sequence ?? body.afterSequence,
        hasMore: eligible.length > tasks.length,
      });
    }),
  );
  render(<Journey />);
  await screen.findByRole("button", { name: "build-400" });
  fireEvent.click(screen.getByRole("button", { name: "Load older tasks" }));
  await screen.findByRole("button", { name: "build-100" });
  fireEvent.change(
    screen.getByRole("searchbox", { name: "Search loaded tasks" }),
    { target: { value: "task-100" } },
  );
  fireEvent.click(screen.getByRole("button", { name: "build-100" }));
  await screen.findByRole("button", { name: "Close task detail" });
  fireEvent.click(screen.getByRole("button", { name: "Visit definition" }));
  returning = true;
  fireEvent.click(
    screen.getByRole("button", { name: "Return from definition" }),
  );
  await screen.findByRole("button", { name: "build-100" });
  expect(screen.getByRole("searchbox")).toHaveValue("task-100");
  expect(screen.getByText("1 matching · 4 loaded")).toBeVisible();
  expect(calls).toEqual([0, 300, 401, 300]);
  expect(screen.queryByRole("button", { name: "new-work" })).toBeNull();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Show newest work" }));
  await screen.findByRole("button", { name: "new-work" });
  expect(calls.at(-1)).toBe(0);
  expect(screen.queryByText(/Previous task list/)).toBeNull();
});

it("abandons a pending range on navigation and never lets a late page populate another application", async () => {
  let release!: (value: Response) => void;
  let pending = false;
  const signals: AbortSignal[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      const body = JSON.parse(init.body);
      if (url !== "/api/tasks") throw Error("Unexpected request");
      signals.push(init.signal);
      if (body.applicationId === "other")
        return Response.json({ tasks: [], nextSequence: 0, hasMore: false });
      if (pending)
        return new Promise<Response>((resolve) => {
          release = resolve;
        });
      const tasks = body.afterSequence ? rows.slice(2) : rows.slice(0, 2);
      return Response.json({
        tasks,
        nextSequence: tasks.at(-1)!.sequence,
        hasMore: !body.afterSequence,
      });
    }),
  );
  function Harness({ applicationId }: { applicationId: string }) {
    return (
      <ViewMemoryProvider identity="operator">
        <Monitor app={{ ...app, applicationId }} catalog={catalog} />
      </ViewMemoryProvider>
    );
  }
  const { rerender } = render(<Harness applicationId="app" />);
  await screen.findByRole("button", { name: "build-400" });
  pending = true;
  fireEvent.click(screen.getByRole("button", { name: "Load older tasks" }));
  await waitFor(() => expect(release).toBeDefined());
  const oldSignal = signals.at(-1)!;
  rerender(<Harness applicationId="other" />);
  await screen.findByText("No visible durable tasks for this application.");
  expect(oldSignal.aborted).toBe(true);
  await act(async () =>
    release(
      Response.json({
        tasks: rows.slice(2),
        nextSequence: 100,
        hasMore: false,
      }),
    ),
  );
  expect(screen.queryByRole("button", { name: "build-100" })).toBeNull();
});

it("can leave an unfinished restoration for the newest work and ignores the abandoned response", async () => {
  const calls: number[] = [];
  let restore = false;
  let release!: (value: Response) => void;
  let pendingSignal!: AbortSignal;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      if (url !== "/api/tasks") throw Error("Unexpected request");
      const body = JSON.parse(init.body);
      calls.push(body.afterSequence);
      if (restore && body.afterSequence === 401) {
        pendingSignal = init.signal;
        return new Promise<Response>((resolve) => {
          release = resolve;
        });
      }
      const tasks = restore
        ? [
            {
              ...rows[0],
              taskId: "new-task",
              sequence: 401,
              function: "new-work",
            },
          ]
        : rows.slice(0, 2);
      return Response.json({
        tasks,
        nextSequence: tasks.at(-1)!.sequence,
        hasMore: true,
      });
    }),
  );
  render(<Journey />);
  await screen.findByRole("button", { name: "build-400" });
  fireEvent.click(screen.getByRole("button", { name: "Visit definition" }));
  restore = true;
  fireEvent.click(
    screen.getByRole("button", { name: "Return from definition" }),
  );
  await waitFor(() => expect(release).toBeDefined());
  expect(screen.getByText("Restoring your previous task list…")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Show newest work" }));
  await screen.findByRole("button", { name: "new-work" });
  expect(pendingSignal.aborted).toBe(true);
  await act(async () =>
    release(
      Response.json({
        tasks: rows.slice(0, 2),
        nextSequence: 300,
        hasMore: true,
      }),
    ),
  );
  expect(screen.queryByRole("button", { name: "build-400" })).toBeNull();
  expect(calls).toEqual([0, 401, 0]);
  expect(screen.queryByText(/Previous task list/)).toBeNull();
});
