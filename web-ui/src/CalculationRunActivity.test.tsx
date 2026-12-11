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
import { calculationRunPage } from "./CalculationRunActivity";
import { ViewMemoryProvider } from "./view-memory";
import type { ApplicationCatalog } from "./types";

vi.mock("./TaskRuleRun", () => ({
  TaskRuleRun: ({
    workflowId,
    refreshGeneration,
    onChanged,
  }: {
    workflowId: string;
    refreshGeneration: number;
    onChanged?: () => void;
  }) => (
    <div>
      <p>Original run {workflowId}</p>
      <output aria-label="Explicit result refresh">{refreshGeneration}</output>
      <button onClick={onChanged}>Observe completed run</button>
    </div>
  ),
}));
const app = {
  workspaceId: "ws",
  applicationId: "app",
  name: "Plan",
  status: "active",
};
const catalog: ApplicationCatalog = {
  applicationAccess: {
    role: "Editor",
    workspaceAdministrator: false,
    authorizationModel: "group_assignments",
  },
  enabledCapabilities: [],
  revisions: { metadata: 1, data: 1, policy: 1, security: 1, commit: 1 },
  functions: {
    "application.rule.run.list": {},
    "application.rule.run.read": {},
  },
};
const summary = (sequence: number) => ({
  sequence,
  workflowId: sequence.toString(16).padStart(32, "0"),
  ruleId: "budget-uplift",
  status: "published",
  unitCount: 1,
  committedUnits: 1,
  remainingUnits: 0,
  createdAt: "2026-12-04T00:00:00Z",
  updatedAt: "2026-12-04T00:01:00Z",
});

it("refreshes the current filtered older page after a run finishes without re-reading its detail", async () => {
  const requests: Array<Record<string, unknown>> = [];
  let completed = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const args = JSON.parse(String(init.body)).program.arguments;
      requests.push(args);
      const value = page(args.beforeSequence ? 20 : 30, !args.beforeSequence);
      if (!completed)
        value.runs[0] = {
          ...value.runs[0],
          status: "running",
          committedUnits: 0,
          remainingUnits: 1,
        };
      return Response.json({ result: value });
    }),
  );
  render(<Monitor app={app} catalog={catalog} />);
  await screen.findByRole("button", { name: "Open budget-uplift run #30" });
  fireEvent.change(screen.getByRole("searchbox", { name: "Find rule" }), {
    target: { value: "budget" },
  });
  await waitFor(() =>
    expect(requests.at(-1)).toMatchObject({ query: "budget" }),
  );
  await waitFor(() =>
    expect(screen.queryByText("Updating calculation runs…")).toBeNull(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Older runs" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Open budget-uplift run #20" }),
  );
  const observe = screen.getByRole("button", { name: "Observe completed run" });
  observe.focus();
  completed = true;
  fireEvent.click(observe);
  await waitFor(() =>
    expect(
      screen.getByRole("region", { name: "Calculation run records" }),
    ).toHaveTextContent("Completed"),
  );
  expect(requests.at(-1)).toEqual({
    beforeSequence: 30,
    limit: 100,
    query: "budget",
  });
  expect(screen.getByLabelText("Explicit result refresh")).toHaveTextContent(
    "0",
  );
  expect(observe).toHaveFocus();
  expect(
    screen.getByText(`Original run ${summary(20).workflowId}`),
  ).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Refresh runs" }));
  expect(screen.getByLabelText("Explicit result refresh")).toHaveTextContent(
    "1",
  );
  await waitFor(() =>
    expect(requests.at(-1)).toEqual({
      beforeSequence: 0,
      limit: 100,
      query: "budget",
    }),
  );
});
const page = (sequence: number, hasMore = false) => ({
  runs: [summary(sequence)],
  nextSequence: sequence,
  hasMore,
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("quietly follows visible pending rows without opening detail, keeps their admission window and focus, and stops at completion", async () => {
  vi.useFakeTimers();
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const requests: Array<Record<string, unknown>> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      expect(url).toBe("/api/read");
      const body = JSON.parse(String(init.body));
      expect(body.program.function).toBe("application.rule.run.list");
      requests.push(body.program.arguments);
      const committed = Math.min(requests.length - 1, 2);
      return Response.json({
        result: {
          ...page(30),
          runs: [
            {
              ...summary(30),
              unitCount: 2,
              committedUnits: committed,
              remainingUnits: 2 - committed,
              status: committed === 2 ? "published" : "running",
            },
          ],
        },
      });
    }),
  );
  render(<Monitor app={app} catalog={catalog} />);
  await act(() => vi.advanceTimersByTimeAsync(0));
  const opener = screen.getByRole("button", {
    name: "Open budget-uplift run #30",
  });
  opener.focus();
  const records = screen.getByRole("region", {
    name: "Calculation run records",
  });
  expect(records).toHaveTextContent("0 / 2 steps");
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(records).toHaveTextContent("1 / 2 steps");
  expect(
    screen.getByRole("status", { name: "Calculation run updates" }),
  ).toHaveTextContent("budget-uplift run #30: Running. 1 of 2 steps recorded.");
  expect(opener).toHaveFocus();
  expect(screen.queryByText("Updating calculation runs…")).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(records).toHaveTextContent("Completed");
  expect(records).toHaveTextContent("2 / 2 steps");
  expect(
    screen.getByRole("status", { name: "Calculation run updates" }),
  ).toHaveTextContent(
    "budget-uplift run #30: Completed. 2 of 2 steps recorded.",
  );
  expect(opener).toHaveFocus();
  expect(
    screen.queryByRole("complementary", { name: "Selected calculation run" }),
  ).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(20000));
  expect(requests).toEqual([
    { beforeSequence: 0, limit: 100 },
    { beforeSequence: 31, limit: 100 },
    { beforeSequence: 31, limit: 100 },
  ]);
});

it("keeps a running filter when its last row completes and returns lost row focus to that filter", async () => {
  vi.useFakeTimers();
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  let completed = false;
  const requests: Array<Record<string, unknown>> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const args = JSON.parse(String(init.body)).program.arguments;
      requests.push(args);
      return Response.json({
        result: completed
          ? { runs: [], nextSequence: args.beforeSequence, hasMore: false }
          : {
              ...page(30),
              runs: [
                {
                  ...summary(30),
                  status: "running",
                  committedUnits: 0,
                  remainingUnits: 1,
                },
              ],
            },
      });
    }),
  );
  render(<Monitor app={app} catalog={catalog} />);
  await act(() => vi.advanceTimersByTimeAsync(0));
  const filter = screen.getByRole("combobox", { name: "Run status" });
  fireEvent.change(filter, { target: { value: "running" } });
  await act(() => vi.advanceTimersByTimeAsync(0));
  screen.getByRole("button", { name: "Open budget-uplift run #30" }).focus();
  completed = true;
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(
    screen.getByText("No calculation runs match these filters."),
  ).toBeVisible();
  expect(filter).toHaveValue("running");
  expect(filter).toHaveFocus();
  expect(
    screen.getByRole("status", { name: "Calculation run updates" }),
  ).toHaveTextContent("No calculation runs match these filters.");
  expect(requests.at(-1)).toEqual({
    beforeSequence: 31,
    limit: 100,
    status: "running",
  });
  const count = requests.length;
  await act(() => vi.advanceTimersByTimeAsync(20000));
  expect(requests).toHaveLength(count);
});

it("loads readable calculation runs automatically, pages by the returned cursor, and filters on the server", async () => {
  const requests: Array<Record<string, unknown>> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      expect(url).toBe("/api/read");
      const body = JSON.parse(init.body);
      expect(body.program.function).toBe("application.rule.run.list");
      const args = body.program.arguments;
      requests.push(args);
      return Response.json({
        result: args.query
          ? { runs: [], nextSequence: 0, hasMore: false }
          : page(args.beforeSequence ? 20 : 30, !args.beforeSequence),
      });
    }),
  );
  render(<Monitor app={app} catalog={catalog} />);
  expect(
    await screen.findByRole("button", { name: "Open budget-uplift run #30" }),
  ).toBeVisible();
  expect(requests).toEqual([{ beforeSequence: 0, limit: 100 }]);
  fireEvent.click(screen.getByRole("button", { name: "Older runs" }));
  expect(
    await screen.findByRole("button", { name: "Open budget-uplift run #20" }),
  ).toBeVisible();
  expect(requests.at(-1)).toEqual({ beforeSequence: 30, limit: 100 });
  expect(
    screen.queryByRole("button", { name: "Open budget-uplift run #30" }),
  ).not.toBeInTheDocument();
  fireEvent.change(screen.getByRole("searchbox", { name: "Find rule" }), {
    target: { value: "missing" },
  });
  expect(
    await screen.findByText("No calculation runs match these filters."),
  ).toBeVisible();
  expect(requests.at(-1)).toEqual({
    beforeSequence: 0,
    limit: 100,
    query: "missing",
  });
  fireEvent.change(screen.getByRole("combobox", { name: "Run status" }), {
    target: { value: "failed" },
  });
  await waitFor(() =>
    expect(requests.at(-1)).toEqual({
      beforeSequence: 0,
      limit: 100,
      query: "missing",
      status: "failed",
    }),
  );
});

it("opens the selected original, returns focus on close, and preserves the deep-link identity", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ result: page(30) })),
  );
  const selected = vi.fn();
  const view = render(
    <Monitor app={app} catalog={catalog} onCalculationRunChange={selected} />,
  );
  const opener = await screen.findByRole("button", {
    name: "Open budget-uplift run #30",
  });
  fireEvent.click(opener);
  const drawer = screen.getByRole("complementary", {
    name: "Selected calculation run",
  });
  expect(
    within(drawer).getByText(`Original run ${summary(30).workflowId}`),
  ).toBeVisible();
  expect(selected).toHaveBeenLastCalledWith(summary(30).workflowId);
  const close = within(drawer).getByRole("button", {
    name: "Close calculation result",
  });
  await waitFor(() => expect(close).toHaveFocus());
  fireEvent.click(close);
  await waitFor(() => expect(opener).toHaveFocus());
  expect(selected).toHaveBeenLastCalledWith(null);
  view.rerender(
    <Monitor
      app={app}
      catalog={catalog}
      targetCalculationRunId={summary(10).workflowId}
    />,
  );
  expect(
    await screen.findByText(`Original run ${summary(10).workflowId}`),
  ).toBeVisible();
});

it("aborts an old authority read and never displays its late response", async () => {
  let resolve!: (response: Response) => void;
  let signal: AbortSignal | undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn((_url, init) => {
      signal = init.signal;
      return new Promise<Response>((done) => {
        resolve = done;
      });
    }),
  );
  const view = render(<Monitor app={app} catalog={catalog} />);
  await waitFor(() => expect(resolve).toBeDefined());
  view.rerender(<Monitor app={app} catalog={{ ...catalog, functions: {} }} />);
  expect(signal!.aborted).toBe(true);
  await act(async () => resolve(Response.json({ result: page(30) })));
  expect(
    screen.queryByRole("button", { name: "Open budget-uplift run #30" }),
  ).not.toBeInTheDocument();
  expect(
    screen.getByText("Activity is unavailable for your current access."),
  ).toBeVisible();
});

it("rejects repeated, nonadvancing, inconsistent and empty continuation pages", () => {
  const valid = page(20);
  expect(calculationRunPage(valid, 30)).toEqual(valid);
  for (const invalid of [
    page(30),
    { ...valid, nextSequence: 19 },
    { ...valid, runs: [summary(20), summary(20)] },
    { ...valid, runs: [{ ...summary(20), remainingUnits: 1 }] },
    { runs: [], hasMore: true, nextSequence: 30 },
  ]) {
    expect(() => calculationRunPage(invalid, 30)).toThrow(
      "Calculation runs could not be read",
    );
  }
});

it("withdraws displayed results when current access is refused, but preserves them on a connection failure", async () => {
  let refusal = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      refusal
        ? Response.json(
            {
              code:
                refusal === 403
                  ? "APPLICATION_ACTION_REQUIRED"
                  : "TEMPORARILY_UNAVAILABLE",
            },
            { status: refusal },
          )
        : Response.json({ result: page(30) }),
    ),
  );
  const changed = vi.fn();
  render(
    <Monitor app={app} catalog={catalog} onCalculationRunChange={changed} />,
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Open budget-uplift run #30" }),
  );
  expect(
    screen.getByText(`Original run ${summary(30).workflowId}`),
  ).toBeVisible();
  refusal = 503;
  fireEvent.change(screen.getByRole("combobox", { name: "Run status" }), {
    target: { value: "published" },
  });
  await screen.findByRole("alert");
  expect(
    screen.getByText(`Original run ${summary(30).workflowId}`),
  ).toBeVisible();
  refusal = 403;
  fireEvent.change(screen.getByRole("combobox", { name: "Run status" }), {
    target: { value: "running" },
  });
  await waitFor(() =>
    expect(
      screen.queryByRole("complementary", { name: "Selected calculation run" }),
    ).not.toBeInTheDocument(),
  );
  expect(changed).toHaveBeenLastCalledWith(null);
});

const runningPage = (sequence: number, hasMore = false) => ({
  ...page(sequence, hasMore),
  runs: [
    {
      ...summary(sequence),
      status: "running",
      committedUnits: 0,
      remainingUnits: 1,
    },
  ],
});

it("keeps unchanged reads silent and announces a batch of completed runs once", async () => {
  vi.useFakeTimers();
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  let completed = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        result: {
          runs: [30, 20].map((sequence) =>
            completed ? summary(sequence) : runningPage(sequence).runs[0],
          ),
          nextSequence: 20,
          hasMore: false,
        },
      }),
    ),
  );
  render(<Monitor app={app} catalog={catalog} />);
  await act(() => vi.advanceTimersByTimeAsync(0));
  const live = screen.getByRole("status", { name: "Calculation run updates" });
  expect(live).toHaveAttribute("aria-atomic", "true");
  const initial = live.textContent;
  const changes: string[] = [];
  const observer = new MutationObserver(() =>
    changes.push(live.textContent || ""),
  );
  observer.observe(live, {
    childList: true,
    subtree: true,
    characterData: true,
  });
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(live.textContent).toBe(initial);
  expect(changes).toEqual([]);
  completed = true;
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(live).toHaveTextContent(
    "2 calculation runs updated. 2 completed. 2 of 2 steps recorded on this page.",
  );
  expect(changes).toHaveLength(1);
  observer.disconnect();
});

it("updates a filtered older page in place without opening a result", async () => {
  vi.useFakeTimers();
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  let completed = false;
  const requests: Array<Record<string, unknown>> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const args = JSON.parse(String(init.body)).program.arguments;
      requests.push(args);
      return Response.json({
        result:
          args.beforeSequence === 30
            ? completed
              ? page(20)
              : runningPage(20)
            : runningPage(30, true),
      });
    }),
  );
  render(<Monitor app={app} catalog={catalog} />);
  await act(() => vi.advanceTimersByTimeAsync(0));
  fireEvent.change(screen.getByRole("searchbox", { name: "Find rule" }), {
    target: { value: "budget" },
  });
  await act(() => vi.advanceTimersByTimeAsync(200));
  fireEvent.click(screen.getByRole("button", { name: "Older runs" }));
  await act(() => vi.advanceTimersByTimeAsync(200));
  const opener = screen.getByRole("button", {
    name: "Open budget-uplift run #20",
  });
  opener.focus();
  completed = true;
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(
    screen.getByRole("region", { name: "Calculation run records" }),
  ).toHaveTextContent("Completed");
  expect(requests.at(-1)).toEqual({
    beforeSequence: 30,
    limit: 100,
    query: "budget",
  });
  expect(screen.getByRole("searchbox", { name: "Find rule" })).toHaveValue(
    "budget",
  );
  expect(opener).toHaveFocus();
  expect(screen.getByRole("button", { name: "Newer runs" })).toBeEnabled();
  expect(
    screen.queryByRole("complementary", { name: "Selected calculation run" }),
  ).toBeNull();
});

it("keeps newer submissions outside quiet observation and discovers them on explicit Refresh", async () => {
  vi.useFakeTimers();
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  let newer = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const args = JSON.parse(String(init.body)).program.arguments;
      return Response.json({
        result: !newer
          ? runningPage(30)
          : args.beforeSequence === 31
            ? page(30)
            : {
                runs: [summary(40), summary(30)],
                nextSequence: 30,
                hasMore: false,
              },
      });
    }),
  );
  render(<Monitor app={app} catalog={catalog} />);
  await act(() => vi.advanceTimersByTimeAsync(0));
  const opener = screen.getByRole("button", {
    name: "Open budget-uplift run #30",
  });
  opener.focus();
  newer = true;
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(opener).toHaveFocus();
  expect(
    screen.queryByRole("button", { name: "Open budget-uplift run #40" }),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Refresh runs" }));
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(
    screen.getByRole("button", { name: "Open budget-uplift run #40" }),
  ).toBeVisible();
  expect(opener).toBeVisible();
});

it.each(["refresh", "authority"] as const)(
  "pauses hidden observation, stays single-flight and retires a late background response on %s",
  async (transition) => {
    vi.useFakeTimers();
    let hidden = true;
    vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
    let reads = 0;
    let resolve!: (response: Response) => void;
    let pendingSignal!: AbortSignal;
    vi.stubGlobal(
      "fetch",
      vi.fn((_url, init) => {
        reads++;
        if (reads === 2) {
          pendingSignal = init.signal;
          return new Promise<Response>((done) => {
            resolve = done;
          });
        }
        return Promise.resolve(
          Response.json({ result: reads === 1 ? runningPage(30) : page(40) }),
        );
      }),
    );
    const view = render(<Monitor app={app} catalog={catalog} />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    await act(() => vi.advanceTimersByTimeAsync(20000));
    expect(reads).toBe(1);
    hidden = false;
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(reads).toBe(2);
    await act(() => vi.advanceTimersByTimeAsync(20000));
    expect(reads).toBe(2);
    if (transition === "refresh") {
      fireEvent.click(screen.getByRole("button", { name: "Refresh runs" }));
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(
        screen.getByRole("button", { name: "Open budget-uplift run #40" }),
      ).toBeVisible();
    } else {
      view.rerender(
        <Monitor app={app} catalog={{ ...catalog, functions: {} }} />,
      );
      expect(
        screen.getByText("Activity is unavailable for your current access."),
      ).toBeVisible();
    }
    expect(pendingSignal.aborted).toBe(true);
    await act(async () => resolve(Response.json({ result: runningPage(30) })));
    expect(
      screen.queryByRole("button", { name: "Open budget-uplift run #30" }),
    ).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(20000));
    expect(reads).toBe(transition === "refresh" ? 3 : 2);
  },
);

it.each([403, 503])(
  "clears a refused background list and waits for explicit recovery after %s",
  async (failureStatus) => {
    vi.useFakeTimers();
    vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    let reads = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        reads++;
        return reads === 2
          ? Response.json(
              {
                code:
                  failureStatus === 403
                    ? "APPLICATION_ACTION_REQUIRED"
                    : "TEMPORARILY_UNAVAILABLE",
              },
              { status: failureStatus },
            )
          : Response.json({ result: reads < 4 ? runningPage(30) : page(30) });
      }),
    );
    render(<Monitor app={app} catalog={catalog} />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    fireEvent.click(
      screen.getByRole("button", { name: "Open budget-uplift run #30" }),
    );
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(screen.getByRole("alert")).toBeVisible();
    expect(
      screen.queryByRole("region", { name: "Calculation run records" }),
    ).toBeNull();
    if (failureStatus === 403)
      expect(
        screen.queryByRole("complementary", {
          name: "Selected calculation run",
        }),
      ).toBeNull();
    else
      fireEvent.click(
        screen.getByRole("button", { name: "Observe completed run" }),
      );
    await act(() => vi.advanceTimersByTimeAsync(20000));
    expect(reads).toBe(2);
    fireEvent.click(screen.getByRole("button", { name: "Refresh runs" }));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      screen.getByRole("region", { name: "Calculation run records" }),
    ).toHaveTextContent("Running");
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(
      screen.getByRole("region", { name: "Calculation run records" }),
    ).toHaveTextContent("Completed");
    await act(() => vi.advanceTimersByTimeAsync(20000));
    expect(reads).toBe(4);
  },
);

it("returns to an older filtered page with fresh results and keeps newer navigation and authority isolation", async () => {
  const requests: Array<Record<string, unknown>> = [];
  let unavailable = false;
  let completed = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const args = JSON.parse(String(init.body)).program.arguments;
      requests.push(args);
      if (unavailable)
        return Response.json({ error: "Connection lost" }, { status: 503 });
      const value = page(args.beforeSequence ? 20 : 30, !args.beforeSequence);
      if (!completed)
        value.runs[0] = {
          ...value.runs[0],
          status: "failed",
          committedUnits: 0,
          remainingUnits: 1,
        };
      return Response.json({ result: value });
    }),
  );
  const tree = (
    visible: boolean,
    currentCatalog = catalog,
    identity = "alice",
  ) => (
    <ViewMemoryProvider identity={identity}>
      {visible && <Monitor app={app} catalog={currentCatalog} />}
    </ViewMemoryProvider>
  );
  const rendered = render(tree(true));
  await screen.findByRole("button", { name: "Open budget-uplift run #30" });
  fireEvent.change(screen.getByRole("searchbox", { name: "Find rule" }), {
    target: { value: "budget" },
  });
  await waitFor(() =>
    expect(requests.at(-1)).toMatchObject({ query: "budget" }),
  );
  await waitFor(() =>
    expect(screen.queryByText("Updating calculation runs…")).toBeNull(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Older runs" }));
  await screen.findByRole("button", { name: "Open budget-uplift run #20" });
  rendered.rerender(tree(false));
  completed = true;
  unavailable = true;
  rendered.rerender(tree(true));
  await screen.findByRole("alert");
  expect(requests.at(-1)).toMatchObject({
    beforeSequence: 30,
    query: "budget",
  });
  expect(
    screen.queryByRole("button", { name: "Open budget-uplift run #20" }),
  ).toBeNull();
  rendered.rerender(tree(false));
  unavailable = false;
  rendered.rerender(tree(true));
  await screen.findByRole("button", { name: "Open budget-uplift run #20" });
  expect(requests.at(-1)).toMatchObject({
    beforeSequence: 30,
    query: "budget",
  });
  expect(
    screen.getByRole("region", { name: "Calculation run records" }),
  ).toHaveTextContent("Completed");
  expect(screen.getByRole("searchbox", { name: "Find rule" })).toHaveValue(
    "budget",
  );
  fireEvent.click(screen.getByRole("button", { name: "Newer runs" }));
  await screen.findByRole("button", { name: "Open budget-uplift run #30" });
  expect(requests.at(-1)).toMatchObject({ beforeSequence: 0, query: "budget" });
  fireEvent.click(screen.getByRole("button", { name: "Older runs" }));
  await screen.findByRole("button", { name: "Open budget-uplift run #20" });
  const newAccess = {
    ...catalog,
    revisions: { ...catalog.revisions, security: 2 },
  };
  rendered.rerender(tree(true, newAccess));
  await screen.findByRole("button", { name: "Open budget-uplift run #30" });
  expect(requests.at(-1)).toEqual({ beforeSequence: 0, limit: 100 });
  rendered.rerender(tree(false, catalog, "bob"));
  rendered.rerender(tree(true, catalog, "bob"));
  await screen.findByRole("button", { name: "Open budget-uplift run #30" });
  expect(requests.at(-1)).toEqual({ beforeSequence: 0, limit: 100 });
});

it("returns a restored result to its current original row after navigation", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ result: page(20) })),
  );
  const tree = (visible: boolean) => (
    <ViewMemoryProvider identity="alice">
      {visible && (
        <Monitor
          app={app}
          catalog={catalog}
          targetCalculationRunId={summary(20).workflowId}
        />
      )}
    </ViewMemoryProvider>
  );
  const rendered = render(tree(true));
  await screen.findByRole("button", { name: "Open budget-uplift run #20" });
  rendered.rerender(tree(false));
  rendered.rerender(tree(true));
  const row = await screen.findByRole("button", {
    name: "Open budget-uplift run #20",
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Close calculation result" }),
  );
  await waitFor(() => expect(row).toHaveFocus());
});

it("returns a route-selected result to its own row instead of the previously clicked row", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        result: {
          runs: [summary(30), summary(20)],
          nextSequence: 20,
          hasMore: false,
        },
      }),
    ),
  );
  const tree = (target?: string) => (
    <Monitor app={app} catalog={catalog} targetCalculationRunId={target} />
  );
  const rendered = render(tree());
  fireEvent.click(
    await screen.findByRole("button", { name: "Open budget-uplift run #30" }),
  );
  rendered.rerender(tree(summary(20).workflowId));
  await screen.findByText(`Original run ${summary(20).workflowId}`);
  fireEvent.click(
    screen.getByRole("button", { name: "Close calculation result" }),
  );
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Open budget-uplift run #20" }),
    ).toHaveFocus(),
  );
});

it("uses the list control when the selected row is unavailable and never steals focus when its read arrives later", async () => {
  let resolveRead!: (response: Response) => void;
  vi.stubGlobal(
    "fetch",
    vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveRead = resolve;
        }),
    ),
  );
  render(
    <Monitor
      app={app}
      catalog={catalog}
      targetCalculationRunId={summary(20).workflowId}
    />,
  );
  await screen.findByText(`Original run ${summary(20).workflowId}`);
  await waitFor(() => expect(resolveRead).toBeTypeOf("function"));
  fireEvent.click(
    screen.getByRole("button", { name: "Close calculation result" }),
  );
  const search = screen.getByRole("searchbox", { name: "Find rule" });
  expect(search).toHaveFocus();
  const filter = screen.getByRole("combobox", { name: "Run status" });
  filter.focus();
  await act(async () => resolveRead(Response.json({ result: page(20) })));
  await screen.findByRole("button", { name: "Open budget-uplift run #20" });
  expect(filter).toHaveFocus();
});

it("does not return focus to a different visible row when the selected result is filtered out", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ result: page(30) })),
  );
  const rendered = render(<Monitor app={app} catalog={catalog} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Open budget-uplift run #30" }),
  );
  rendered.rerender(
    <Monitor
      app={app}
      catalog={catalog}
      targetCalculationRunId={summary(20).workflowId}
    />,
  );
  await screen.findByText(`Original run ${summary(20).workflowId}`);
  fireEvent.click(
    screen.getByRole("button", { name: "Close calculation result" }),
  );
  expect(screen.getByRole("searchbox", { name: "Find rule" })).toHaveFocus();
});
