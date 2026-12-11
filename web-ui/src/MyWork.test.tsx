import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import axe from "axe-core";
import { useLayoutEffect, useRef } from "react";
import { ViewMemoryProvider } from "./view-memory";
import { afterEach, expect, it, vi } from "vitest";
import {
  MyWork,
  readCompleteWaitingTasks,
  readCompleteWorkflowWorklist,
} from "./MyWork";

afterEach(() => vi.unstubAllGlobals());

it("shows the first validated work page while preserving incomplete-search semantics", async () => {
  let finish!: (response: Response) => void;
  const continuation = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  const first = {
    occurrenceId: "first",
    activityId: "prepare",
    name: "Prepare regional forecast",
    flowId: "regional-plan",
  };
  const last = {
    occurrenceId: "last",
    activityId: "review",
    name: "Review final consolidation",
    flowId: "close",
  };
  const fetchWork = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        result: {
          items: [first],
          blockedItems: [],
          waitingItems: [],
          nextCursor: {
            afterOccurrenceId: "first",
            afterActivityId: "prepare",
          },
        },
      }),
    )
    .mockReturnValueOnce(continuation);
  vi.stubGlobal("fetch", fetchWork);
  const open = vi.fn();
  render(
    <MyWork
      app={{ ...scope, name: "Plan", status: "Active" }}
      catalog={nativeWaitingCatalog}
      open={open}
    />,
  );
  const activity = await screen.findByRole("button", {
    name: "Open activity Prepare regional forecast",
  });
  expect(
    screen.getByText("Loading remaining work… Counts show loaded activities."),
  ).toBeVisible();
  expect(screen.queryByText("No work waiting on dependencies")).toBeNull();
  expect(screen.getByText("Still loading waiting activities…")).toBeVisible();
  fireEvent.click(activity);
  expect(open).toHaveBeenCalledWith("flows", {
    ...scope,
    occurrenceId: "first",
    activityId: "prepare",
  });
  fireEvent.change(screen.getByLabelText("Find an activity"), {
    target: { value: "consolidation" },
  });
  expect(screen.queryByText("No work is currently ready")).toBeNull();
  expect(screen.getByText("Still loading ready activities…")).toBeVisible();
  await act(async () =>
    finish(
      Response.json({
        result: {
          items: [last],
          blockedItems: [],
          waitingItems: [],
          nextCursor: null,
        },
      }),
    ),
  );
  expect(
    await screen.findByRole("button", {
      name: "Open activity Review final consolidation",
    }),
  ).toBeVisible();
  expect(
    screen.queryByText(
      "Loading remaining work… Counts show loaded activities.",
    ),
  ).toBeNull();
  expect(screen.getByRole("button", { name: "Ready 1" })).toBeVisible();
  expect(fetchWork).toHaveBeenCalledTimes(2);
});

it.each(["denied", "duplicate"])(
  "withdraws the provisional page when continuation is %s",
  async (failure) => {
    let finish!: (response: Response) => void;
    const continuation = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const item = {
      occurrenceId: "first",
      activityId: "prepare",
      name: "Prepare forecast",
      flowId: "forecast",
    };
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          Response.json({
            result: {
              items: [item],
              blockedItems: [],
              waitingItems: [],
              nextCursor: {
                afterOccurrenceId: "first",
                afterActivityId: "prepare",
              },
            },
          }),
        )
        .mockReturnValueOnce(continuation),
    );
    render(
      <MyWork
        app={{ ...scope, name: "Plan", status: "Active" }}
        catalog={nativeWaitingCatalog}
        open={vi.fn()}
      />,
    );
    await screen.findByRole("button", {
      name: "Open activity Prepare forecast",
    });
    await act(async () =>
      finish(
        failure === "denied"
          ? Response.json({ error: "AccessDenied" }, { status: 403 })
          : Response.json({
              result: {
                items: [item],
                blockedItems: [],
                waitingItems: [],
                nextCursor: null,
              },
            }),
      ),
    );
    expect(
      await screen.findByRole("button", { name: "Retry worklist" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Open activity Prepare forecast" }),
    ).toBeNull();
    expect(screen.queryByText("No work is currently ready")).toBeNull();
  },
);

const scope = { workspaceId: "ws", applicationId: "app" };

const workCatalog = {
  applicationAccess: { role: "Reader", workspaceAdministrator: false },
  enabledCapabilities: [],
  functions: { "application.workflow.worklist": {} },
  revisions: { metadata: 1, data: 1, policy: 1, security: 1, commit: 1 },
};

const nativeWaitingCatalog = {
  ...workCatalog,
  functions: {
    "application.workflow.worklist": {
      programSchema: {
        properties: {
          arguments: { properties: { includeWaiting: { type: "boolean" } } },
        },
      },
    },
  },
};

it("distinguishes repeated activity names by recorded run context and opens the exact run", async () => {
  const items = [
    {
      occurrenceId: "1".repeat(32),
      occurrenceStartedAt: "2026-11-28T09:15:00+00:00",
    },
    {
      occurrenceId: "2".repeat(32),
      occurrenceStartedAt: "2026-11-29T14:30:00+00:00",
    },
  ].map((run) => ({
    ...run,
    activityId: "review",
    name: "Review forecast",
    flowId: "regional-plan",
    flowName: "Northern Europe personnel forecast",
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      Response.json({
        result: { items, blockedItems: [], waitingItems: [], nextCursor: null },
      }),
    ),
  );
  const open = vi.fn();
  render(
    <MyWork
      app={{ ...scope, name: "Plan", status: "Active" }}
      catalog={nativeWaitingCatalog}
      open={open}
    />,
  );
  const choices = await screen.findAllByRole("button", {
    name: "Open activity Review forecast",
  });
  expect(choices).toHaveLength(2);
  const rows = choices.map((button) => button.closest("article")!);
  expect(
    rows.map((row) => row.querySelector("time")?.getAttribute("datetime")),
  ).toEqual(items.map((item) => item.occurrenceStartedAt));
  expect(choices[0]).toHaveAccessibleDescription(/Run started.*2026/);
  expect(choices[0].getAttribute("aria-describedby")).not.toBe(
    choices[1].getAttribute("aria-describedby"),
  );
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "Northern Europe" },
  });
  expect(
    screen.getAllByRole("button", {
      name: "Open activity Review forecast",
    }),
  ).toHaveLength(2);
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "2026-11-29" },
  });
  const chosen = screen.getByRole("button", {
    name: "Open activity Review forecast",
  });
  expect(chosen.closest("article")?.querySelector("time")).toHaveAttribute(
    "datetime",
    items[1].occurrenceStartedAt,
  );
  fireEvent.click(chosen);
  expect(open).toHaveBeenCalledWith("flows", {
    ...scope,
    occurrenceId: items[1].occurrenceId,
    activityId: "review",
  });
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: items[0].occurrenceId },
  });
  expect(
    screen
      .getByRole("button", {
        name: "Open activity Review forecast",
      })
      .closest("article")
      ?.querySelector("time"),
  ).toHaveAttribute("datetime", items[0].occurrenceStartedAt);
});

it.each([
  { flowName: "" },
  { flowName: 42 },
  { occurrenceStartedAt: "not a date" },
  { occurrenceStartedAt: "2026-11-29T10:00:00" },
])("rejects malformed supplied run context %j", async (invalid) => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      Response.json({
        result: {
          items: [
            {
              occurrenceId: "1".repeat(32),
              activityId: "review",
              name: "Review",
              flowId: "plan",
              ...invalid,
            },
          ],
          blockedItems: [],
          waitingItems: [],
          nextCursor: null,
        },
      }),
    ),
  );
  await expect(
    readCompleteWorkflowWorklist(scope, undefined, { includeWaiting: true }),
  ).rejects.toThrow("invalid run context");
});

it("does not replace a new application's work with a late continuation", async () => {
  let finish!: (response: Response) => void;
  const continuation = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  const item = {
    occurrenceId: "first",
    activityId: "prepare",
    name: "Old application work",
    flowId: "forecast",
  };
  const fetchWork = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        result: {
          items: [item],
          blockedItems: [],
          waitingItems: [],
          nextCursor: {
            afterOccurrenceId: "first",
            afterActivityId: "prepare",
          },
        },
      }),
    )
    .mockReturnValueOnce(continuation)
    .mockResolvedValueOnce(
      Response.json({
        result: {
          items: [{ ...item, name: "New application work" }],
          blockedItems: [],
          waitingItems: [],
          nextCursor: null,
        },
      }),
    );
  vi.stubGlobal("fetch", fetchWork);
  const tree = (applicationId: string) => (
    <MyWork
      app={{ ...scope, applicationId, name: "Plan", status: "Active" }}
      catalog={nativeWaitingCatalog}
      open={vi.fn()}
    />
  );
  const view = render(tree("app"));
  await screen.findByRole("button", {
    name: "Open activity Old application work",
  });
  view.rerender(tree("other"));
  await screen.findByRole("button", {
    name: "Open activity New application work",
  });
  await act(async () =>
    finish(
      Response.json({
        result: {
          items: [
            {
              ...item,
              occurrenceId: "last",
              name: "Late old application work",
            },
          ],
          blockedItems: [],
          waitingItems: [],
          nextCursor: null,
        },
      }),
    ),
  );
  expect(
    screen.getByRole("button", { name: "Open activity New application work" }),
  ).toBeVisible();
  expect(screen.queryByText("Late old application work")).toBeNull();
  expect(screen.queryByText("Old application work")).toBeNull();
});

it("waits for complete work before declaring a returning activity missing", async () => {
  const origin = {
    occurrenceId: "origin",
    activityId: "review",
    name: "Review regional forecast",
    flowId: "forecast",
  };
  let finish!: (response: Response) => void;
  const continuation = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          result: {
            items: [origin],
            blockedItems: [],
            waitingItems: [],
            nextCursor: null,
          },
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          result: {
            items: [
              {
                ...origin,
                occurrenceId: "earlier",
                name: "Prepare regional forecast",
              },
            ],
            blockedItems: [],
            waitingItems: [],
            nextCursor: {
              afterOccurrenceId: "earlier",
              afterActivityId: "review",
            },
          },
        }),
      )
      .mockReturnValueOnce(continuation),
  );
  const tree = (visible: boolean) => (
    <ViewMemoryProvider identity="alice">
      {visible && (
        <MyWork
          app={{ ...scope, name: "Plan", status: "Active" }}
          catalog={nativeWaitingCatalog}
          open={vi.fn()}
        />
      )}
    </ViewMemoryProvider>
  );
  const view = render(tree(true));
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Open activity Review regional forecast",
    }),
  );
  view.rerender(tree(false));
  view.rerender(tree(true));
  await screen.findByRole("button", {
    name: "Open activity Prepare regional forecast",
  });
  expect(
    screen.queryByText(
      "The activity you opened is no longer in your current worklist.",
    ),
  ).toBeNull();
  await act(async () =>
    finish(
      Response.json({
        result: {
          items: [origin],
          blockedItems: [],
          waitingItems: [],
          nextCursor: null,
        },
      }),
    ),
  );
  await waitFor(() =>
    expect(
      screen.getByRole("button", {
        name: "Open activity Review regional forecast",
      }),
    ).toHaveFocus(),
  );
});

it("restores the filtered queue through fresh reads and finds the originating activity on its current page", async () => {
  let items = Array.from({ length: 51 }, (_, i) => ({
    occurrenceId: `occurrence-${i}`,
    activityId: "review",
    name: `Review forecast ${i}`,
    flowId: "forecast",
  }));
  const fetchWork = vi.fn(async () =>
    Response.json({
      result: { items, blockedItems: [], waitingItems: [], nextCursor: null },
    }),
  );
  vi.stubGlobal("fetch", fetchWork);
  const tree = (visible: boolean) => (
    <ViewMemoryProvider identity="alice">
      {visible && (
        <MyWork
          app={{ ...scope, name: "Plan", status: "Active" }}
          catalog={nativeWaitingCatalog}
          open={vi.fn()}
        />
      )}
    </ViewMemoryProvider>
  );
  const view = render(tree(true));
  await screen.findByRole("button", {
    name: "Open activity Review forecast 0",
  });
  fireEvent.change(screen.getByLabelText("Find an activity"), {
    target: { value: "forecast" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Ready 51" }));
  fireEvent.click(
    screen.getByRole("button", { name: "Next ready activities" }),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Open activity Review forecast 50" }),
  );
  view.rerender(tree(false));
  items = [
    { ...items[50], name: "Review forecast 50 revised" },
    ...items.slice(0, 50),
  ];
  view.rerender(tree(true));
  expect(screen.getByLabelText("Find an activity")).toHaveValue("forecast");
  const current = await screen.findByRole("button", {
    name: "Open activity Review forecast 50 revised",
  });
  await waitFor(() => expect(current).toHaveFocus());
  expect(screen.getByRole("button", { name: "Ready 51" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(screen.getByRole("status")).toHaveTextContent(
    "1–50 of 51 ready activities",
  );
  expect(fetchWork).toHaveBeenCalledTimes(2);
});

it.each(["missing", "waiting"] as const)(
  "keeps the queue filter and explains an originating activity that is now %s",
  async (result) => {
    const row = {
      occurrenceId: "occurrence",
      activityId: "review",
      name: "Review forecast",
      flowId: "forecast",
    };
    let returning = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          result: {
            items: returning ? [] : [row],
            blockedItems: [],
            waitingItems:
              returning && result === "waiting"
                ? [{ ...row, reason: "DependencyPending" }]
                : [],
            nextCursor: null,
          },
        }),
      ),
    );
    const tree = (visible: boolean) => (
      <ViewMemoryProvider identity="alice">
        {visible && (
          <MyWork
            app={{ ...scope, name: "Plan", status: "Active" }}
            catalog={nativeWaitingCatalog}
            open={vi.fn()}
          />
        )}
      </ViewMemoryProvider>
    );
    const view = render(tree(true));
    await screen.findByRole("button", {
      name: "Open activity Review forecast",
    });
    fireEvent.click(screen.getByRole("button", { name: "Ready 1" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Open activity Review forecast" }),
    );
    view.rerender(tree(false));
    returning = true;
    view.rerender(tree(true));
    await screen.findByText(
      result === "waiting"
        ? "The activity you opened is no longer in this filtered list. Your filters are unchanged."
        : "The activity you opened is no longer in your current worklist.",
    );
    expect(screen.getByRole("heading", { name: "My Work" })).toHaveFocus();
    expect(screen.getByRole("button", { name: "Ready 0" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(
      screen.queryByRole("button", { name: "Open activity Review forecast" }),
    ).toBeNull();
  },
);

it("does not steal focus when the user starts searching during a delayed return read", async () => {
  const row = {
    occurrenceId: "occurrence",
    activityId: "review",
    name: "Review forecast",
    flowId: "forecast",
  };
  const response = () =>
    Response.json({
      result: {
        items: [row],
        blockedItems: [],
        waitingItems: [],
        nextCursor: null,
      },
    });
  let finish!: (response: Response) => void;
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(response())
      .mockImplementationOnce(
        () =>
          new Promise((done) => {
            finish = done;
          }),
      ),
  );
  const tree = (visible: boolean) => (
    <ViewMemoryProvider identity="alice">
      {visible && (
        <MyWork
          app={{ ...scope, name: "Plan", status: "Active" }}
          catalog={nativeWaitingCatalog}
          open={vi.fn()}
        />
      )}
    </ViewMemoryProvider>
  );
  const view = render(tree(true));
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Open activity Review forecast",
    }),
  );
  view.rerender(tree(false));
  view.rerender(tree(true));
  const search = screen.getByLabelText("Find an activity");
  fireEvent.pointerDown(search);
  search.focus();
  fireEvent.change(search, { target: { value: "Review" } });
  await act(async () => finish(response()));
  expect(
    await screen.findByRole("button", {
      name: "Open activity Review forecast",
    }),
  ).not.toHaveFocus();
  expect(search).toHaveFocus();
});

it("isolates remembered queue choices when current read authority changes", async () => {
  const row = {
    occurrenceId: "occurrence",
    activityId: "review",
    name: "Review forecast",
    flowId: "forecast",
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        result: {
          items: [row],
          blockedItems: [],
          waitingItems: [],
          nextCursor: null,
        },
      }),
    ),
  );
  const tree = (visible: boolean, security = 1) => (
    <ViewMemoryProvider identity="alice">
      {visible && (
        <MyWork
          app={{ ...scope, name: "Plan", status: "Active" }}
          catalog={{
            ...nativeWaitingCatalog,
            revisions: { ...nativeWaitingCatalog.revisions, security },
          }}
          open={vi.fn()}
        />
      )}
    </ViewMemoryProvider>
  );
  const view = render(tree(true));
  await screen.findByRole("button", { name: "Open activity Review forecast" });
  fireEvent.change(screen.getByLabelText("Find an activity"), {
    target: { value: "forecast" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Ready 1" }));
  fireEvent.click(
    screen.getByRole("button", { name: "Open activity Review forecast" }),
  );
  view.rerender(tree(false));
  view.rerender(tree(true, 2));
  expect(screen.getByLabelText("Find an activity")).toHaveValue("");
  await screen.findByRole("button", { name: "All 1" });
  expect(screen.getByRole("button", { name: "All 1" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(
    screen.getByRole("button", { name: "Open activity Review forecast" }),
  ).not.toHaveFocus();
});

it("keeps pagination focus on the boundary and opens the exact activity from the new page", async () => {
  const open = vi.fn();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        result: {
          items: Array.from({ length: 51 }, (_, index) => ({
            occurrenceId: `occurrence-${index + 1}`,
            activityId: "review",
            name: `Review forecast ${index + 1}`,
            flowId: "forecast",
          })),
          blockedItems: [],
          waitingItems: [],
          nextCursor: null,
        },
      }),
    ),
  );
  render(
    <MyWork
      app={{ ...scope, name: "Plan", status: "Active" }}
      catalog={nativeWaitingCatalog}
      open={open}
    />,
  );
  const next = await screen.findByRole("button", {
    name: "Next ready activities",
  });
  const previous = screen.getByRole("button", {
    name: "Previous ready activities",
  });
  expect(screen.getByRole("status")).toHaveTextContent(
    "1–50 of 51 ready activities",
  );
  next.focus();
  fireEvent.click(next);
  expect(next).toHaveFocus();
  expect(next).toHaveAttribute("aria-disabled", "true");
  fireEvent.click(next);
  expect(screen.getByRole("status")).toHaveTextContent(
    "51–51 of 51 ready activities",
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Open activity Review forecast 51" }),
  );
  expect(open).toHaveBeenCalledWith("flows", {
    ...scope,
    occurrenceId: "occurrence-51",
    activityId: "review",
  });
  previous.focus();
  fireEvent.click(previous);
  expect(previous).toHaveFocus();
  expect(previous).toHaveAttribute("aria-disabled", "true");
  expect(screen.getByRole("status")).toHaveTextContent(
    "1–50 of 51 ready activities",
  );
});

it("uses only the discovered workflow worklist for Ready, Waiting and Blocked", async () => {
  const open = vi.fn();
  const row = {
    occurrenceId: "occurrence",
    activityId: "prepare",
    name: "Prepare forecast",
    flowId: "forecast",
  };
  const fetchWork = vi.fn(async (url, init) => {
    expect(String(url)).toBe("/api/read");
    const args = JSON.parse(String(init.body)).program.arguments;
    const continuing = Boolean(args.afterActivityId);
    expect(args).toEqual({
      limit: 100,
      includeBlocked: true,
      includeWaiting: true,
      ...(continuing
        ? {
            afterOccurrenceId: row.occurrenceId,
            afterActivityId: row.activityId,
          }
        : {}),
    });
    return new Response(
      JSON.stringify({
        result: {
          items: continuing ? [] : [row],
          blockedItems: continuing
            ? [
                {
                  ...row,
                  occurrenceId: "previous",
                  name: "Previous forecast",
                  reason: "WorkflowDefinitionUnavailable",
                },
              ]
            : [],
          waitingItems: continuing
            ? [
                {
                  ...row,
                  activityId: "review",
                  name: "Review forecast",
                  reason: "ReturnedForRework",
                },
              ]
            : [],
          nextCursor: continuing
            ? null
            : {
                afterOccurrenceId: row.occurrenceId,
                afterActivityId: row.activityId,
              },
        },
      }),
    );
  });
  vi.stubGlobal("fetch", fetchWork);

  render(
    <MyWork
      app={{ ...scope, name: "Plan", status: "Active" }}
      catalog={nativeWaitingCatalog}
      open={open}
    />,
  );
  const waiting = await screen.findByText("Review forecast");
  expect(
    screen.getByText("Waiting for the returned work to be completed"),
  ).toBeVisible();
  expect(screen.getByText("Prepare forecast")).toBeVisible();
  expect(screen.getByText("Previous forecast")).toBeVisible();
  expect(screen.getByRole("button", { name: "All 3" })).toBeEnabled();
  fireEvent.click(
    within(waiting.closest("article")!).getByRole("button", {
      name: /Open activity/,
    }),
  );
  expect(open).toHaveBeenCalledWith("flows", {
    ...scope,
    occurrenceId: "occurrence",
    activityId: "review",
  });
  expect(fetchWork).toHaveBeenCalledTimes(2);
});

it.each([{ blockedItems: [] }, { waitingItems: [] }])(
  "fails closed when the advertised worklist omits a requested projection (%j)",
  async (present) => {
    const fetchWork = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            result: { items: [], ...present, nextCursor: null },
          }),
        ),
    );
    vi.stubGlobal("fetch", fetchWork);

    render(
      <MyWork
        app={{ ...scope, name: "Plan", status: "Active" }}
        catalog={nativeWaitingCatalog}
        open={vi.fn()}
      />,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Workflow worklist rows are invalid",
    );
    expect(screen.queryByText("No work waiting on dependencies")).toBeNull();
    expect(screen.getByRole("button", { name: "Waiting —" })).toBeDisabled();
    expect(fetchWork).toHaveBeenCalledOnce();
  },
);

it("withdraws an old assignment before painting a renewed catalogue", async () => {
  const layouts: string[] = [];
  let finishRead: (value: Response) => void = () => undefined;
  let readCount = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url) => {
      if (String(url) === "/api/tasks")
        return new Response(JSON.stringify({ tasks: [], hasMore: false }));
      if (readCount++ > 0)
        return new Promise<Response>((resolve) => {
          finishRead = resolve;
        });
      return new Response(
        JSON.stringify({
          result: {
            items: [
              {
                occurrenceId: "one",
                activityId: "review",
                name: "Previously assigned review",
                flowId: "close",
              },
            ],
            nextCursor: null,
          },
        }),
      );
    }),
  );
  function Host({ catalog }: { catalog: typeof workCatalog }) {
    const host = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
      layouts.push(host.current?.textContent || "");
    }, [catalog]);
    return (
      <div ref={host}>
        <MyWork
          app={{ ...scope, name: "Plan", status: "Active" }}
          catalog={catalog}
          open={vi.fn()}
        />
      </div>
    );
  }
  const view = render(<Host catalog={workCatalog} />);
  await screen.findByText("Previously assigned review");
  view.rerender(
    <Host
      catalog={{
        ...workCatalog,
        revisions: { ...workCatalog.revisions, policy: 2 },
      }}
    />,
  );
  expect(layouts.at(-1)).toContain("Loading your work");
  expect(layouts.at(-1)).not.toContain("Previously assigned review");
  expect(
    screen.queryByText("No work is currently ready"),
  ).not.toBeInTheDocument();
  await act(async () =>
    finishRead(
      new Response(JSON.stringify({ result: { items: [], nextCursor: null } })),
    ),
  );
  await screen.findByText("No work is currently ready");
});

it.each([
  "WORK_READ_FAILED",
  "APPLICATION_WORKFLOW_WORKLIST_SEARCH_INCOMPLETE",
])(
  "distinguishes %s from an empty worklist and supports an explicit retry",
  async (error) => {
    let failed = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) =>
        failed
          ? new Response(JSON.stringify({ error }), {
              status: 400,
            })
          : new Response(
              JSON.stringify(
                String(url) === "/api/tasks"
                  ? { tasks: [], hasMore: false, nextSequence: 0 }
                  : { result: { items: [], nextCursor: null } },
              ),
            ),
      ),
    );
    render(
      <MyWork
        app={{ ...scope, name: "Work fixture", status: "Active" }}
        catalog={workCatalog}
        open={vi.fn()}
      />,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(error);
    expect(screen.queryByText("No work is currently ready")).toBeNull();
    expect(screen.getByRole("button", { name: "Ready —" })).toBeDisabled();
    failed = false;
    const retry = screen.getByRole("button", { name: "Retry worklist" });
    retry.focus();
    fireEvent.click(retry);
    expect(screen.getByRole("heading", { name: "My Work" })).toHaveFocus();
    expect(await screen.findByText("No work is currently ready")).toBeVisible();
    expect(screen.getByRole("button", { name: "Ready 0" })).toBeEnabled();
  },
);

it("opens confirmed Ready work while Waiting loads and retries only an unavailable Waiting list", async () => {
  const open = vi.fn();
  const requestWaiting: Array<(response: Response) => void> = [];
  const fetchWork = vi.fn(async (url) => {
    if (String(url) === "/api/tasks")
      return new Promise<Response>((resolve) => {
        requestWaiting.push(resolve);
      });
    return new Response(
      JSON.stringify({
        result: {
          items: [
            {
              occurrenceId: "occurrence",
              activityId: "review",
              name: "Review export",
              flowId: "review-flow",
            },
          ],
          nextCursor: null,
        },
      }),
    );
  });
  vi.stubGlobal("fetch", fetchWork);
  render(
    <MyWork
      app={{ ...scope, name: "Plan", status: "Active" }}
      catalog={workCatalog}
      open={open}
    />,
  );
  const review = await screen.findByText("Review export");
  expect(screen.getByRole("status")).toHaveTextContent("Loading waiting work");
  expect(screen.getByRole("button", { name: "All —" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Ready 1" })).toBeEnabled();
  fireEvent.click(within(review.closest("article")!).getByRole("button"));
  expect(open).toHaveBeenCalledWith("flows", {
    ...scope,
    occurrenceId: "occurrence",
    activityId: "review",
  });

  await act(async () =>
    requestWaiting[0](
      new Response(
        JSON.stringify({ code: "TASK_VISIBILITY_SEARCH_INCOMPLETE" }),
        { status: 400 },
      ),
    ),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "TASK_VISIBILITY_SEARCH_INCOMPLETE",
  );
  expect(screen.queryByText("No work waiting on dependencies")).toBeNull();
  const retry = screen.getByRole("button", { name: "Retry Waiting" });
  const waitingHeader = retry.closest(".work-column")?.querySelector("header");
  retry.focus();
  fireEvent.click(retry);
  expect(waitingHeader).toHaveFocus();
  expect(screen.getByText("Review export")).toBe(review);
  expect(
    fetchWork.mock.calls.filter(([url]) => String(url) === "/api/read"),
  ).toHaveLength(1);

  await act(async () =>
    requestWaiting[1](
      new Response(
        JSON.stringify({
          tasks: [
            {
              sourceFamily: "ApplicationWorkflowActivity",
              status: "Waiting",
              taskId: "stale",
              sourceId: "occurrence/review",
            },
          ],
          hasMore: false,
        }),
      ),
    ),
  );
  expect(
    await screen.findByText("No work waiting on dependencies"),
  ).toBeVisible();
  expect(screen.getByRole("button", { name: "All 1" })).toBeEnabled();
  expect(waitingHeader).toHaveFocus();
});

it("withdraws previously loaded Ready work after a Waiting read denies application access", async () => {
  let waiting: (response: Response) => void = () => undefined;
  let attempts = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url) => {
      if (String(url) === "/api/tasks") {
        if (attempts++ === 0)
          return new Promise<Response>((resolve) => {
            waiting = resolve;
          });
        return new Response(JSON.stringify({ tasks: [], hasMore: false }));
      }
      return new Response(
        JSON.stringify({
          result: {
            items: [
              {
                occurrenceId: "current",
                activityId: "prepare",
                name: "Prepare forecast",
                flowId: "forecast",
              },
            ],
            nextCursor: null,
          },
        }),
      );
    }),
  );
  render(
    <MyWork
      app={{ ...scope, name: "Plan", status: "Active" }}
      catalog={workCatalog}
      open={vi.fn()}
    />,
  );
  await screen.findByText("Prepare forecast");
  await act(async () =>
    waiting(
      new Response(JSON.stringify({ code: "APPLICATION_GRANT_REQUIRED" }), {
        status: 403,
      }),
    ),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "APPLICATION_GRANT_REQUIRED",
  );
  expect(screen.queryByText("Prepare forecast")).toBeNull();
  expect(screen.getByRole("button", { name: "Ready —" })).toBeDisabled();
  expect(screen.queryByRole("button", { name: "Retry Waiting" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry worklist" }));
  expect(await screen.findByText("Prepare forecast")).toBeVisible();
  expect(
    await screen.findByText("No work waiting on dependencies"),
  ).toBeVisible();
});

it("discards a late Waiting response when the application changes", async () => {
  let finishOld: (response: Response) => void = () => undefined;
  const open = vi.fn();
  const fetchWork = vi.fn(async (url, init) => {
    const payload = JSON.parse(String(init?.body));
    if (String(url) !== "/api/tasks")
      return new Response(
        JSON.stringify({ result: { items: [], nextCursor: null } }),
      );
    if (payload.applicationId === scope.applicationId)
      return new Promise<Response>((resolve) => {
        finishOld = resolve;
      });
    return new Response(JSON.stringify({ tasks: [], hasMore: false }));
  });
  vi.stubGlobal("fetch", fetchWork);
  const view = render(
    <MyWork
      app={{ ...scope, name: "Old", status: "Active" }}
      catalog={workCatalog}
      open={open}
    />,
  );
  await screen.findByText("No work is currently ready");
  expect(screen.getByText("Loading waiting work…")).toBeVisible();

  view.rerender(
    <MyWork
      app={{ ...scope, applicationId: "other", name: "New", status: "Active" }}
      catalog={workCatalog}
      open={open}
    />,
  );
  await screen.findByText("No work waiting on dependencies");
  await act(async () =>
    finishOld(
      new Response(
        JSON.stringify({
          tasks: [
            {
              taskId: "old",
              sourceFamily: "ApplicationWorkflowActivity",
              sourceId: "old/review",
              status: "Waiting",
            },
          ],
          hasMore: false,
        }),
      ),
    ),
  );
  expect(screen.getByText("No work waiting on dependencies")).toBeVisible();
  expect(screen.queryByRole("button", { name: /Open activity/ })).toBeNull();
  expect(
    fetchWork.mock.calls.find(([url]) => String(url) === "/api/tasks")?.[1]
      .signal.aborted,
  ).toBe(true);
});

it("reports a missing worklist in the catalogue without inferring a role denial or zero assignments", () => {
  render(
    <MyWork
      app={{ ...scope, name: "Work fixture", status: "Active" }}
      catalog={{ ...workCatalog, functions: {} }}
      open={vi.fn()}
    />,
  );
  expect(
    screen.getByText(
      "The current application catalogue does not include assigned work.",
    ),
  ).toBeVisible();
  expect(screen.queryByText("No work is currently ready")).toBeNull();
  expect(screen.getByRole("button", { name: "All —" })).toBeDisabled();
});

it.each([0, 8, 9, 7.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1])(
  "rejects a repeated, increasing or inexact task continuation %s",
  async (next) => {
    let page = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              tasks: [],
              hasMore: true,
              nextSequence: page++ ? next : 8,
            }),
          ),
      ),
    );
    await expect(readCompleteWaitingTasks(scope)).rejects.toThrow(
      "Task worklist continuation is invalid",
    );
  },
);

it("rejects repeated task rows across continuation pages", async () => {
  let page = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            tasks: [
              {
                taskId: "same",
                sourceFamily: "ApplicationWorkflowActivity",
                sourceId: "occ/activity",
                status: "Waiting",
              },
            ],
            hasMore: page++ === 0,
            nextSequence: 8,
          }),
        ),
    ),
  );
  await expect(readCompleteWaitingTasks(scope)).rejects.toThrow(
    "invalid or repeated task",
  );
});

it("presents populated ready and waiting work with semantic keyboard controls", async () => {
  const open = vi.fn();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === "/api/tasks")
        return new Response(
          JSON.stringify({
            tasks: [
              {
                taskId: "task-waiting",
                sourceFamily: "ApplicationWorkflowActivity",
                sourceId: `${"2".repeat(32)}/review`,
                status: "Waiting",
              },
            ],
            nextSequence: 1,
            hasMore: false,
          }),
        );
      return new Response(
        JSON.stringify({
          result: {
            items: [
              {
                occurrenceId: "1".repeat(32),
                activityId: "prepare",
                name: "Prepare forecast",
                flowId: "forecast-flow",
                version: 3,
              },
            ],
            nextCursor: null,
          },
        }),
      );
    }),
  );
  const rendered = render(
    <MyWork
      app={{
        workspaceId: "ws",
        applicationId: "app",
        name: "Plan",
        status: "Active",
      }}
      catalog={{
        applicationAccess: { role: "Reader", workspaceAdministrator: false },
        enabledCapabilities: [],
        functions: { "application.workflow.worklist": {} },
        revisions: {
          metadata: 1,
          data: 1,
          policy: 1,
          security: 1,
          commit: 1,
        },
      }}
      open={open}
    />,
  );
  await screen.findByText("Prepare forecast");
  expect(screen.queryByText("Ready for your action")).toBeNull();
  await screen.findByText("Waiting on an earlier workflow dependency");
  expect(screen.getByText("forecast-flow")).toBeInTheDocument();
  expect(screen.queryByText("prepare")).not.toBeInTheDocument();
  expect(screen.queryByText("2".repeat(32))).not.toBeInTheDocument();
  expect(screen.queryByText("review")).not.toBeInTheDocument();
  expect(
    screen.getByRole("group", { name: "Filter work by state" }),
  ).toBeInTheDocument();
  const waiting = screen.getByRole("button", { name: "Waiting 1" });
  waiting.focus();
  expect(waiting).toHaveFocus();
  fireEvent.click(waiting);
  expect(waiting).toHaveAttribute("aria-pressed", "true");
  const continueWork = screen.getByRole("button", {
    name: /Open activity/,
  });
  fireEvent.click(continueWork);
  expect(open).toHaveBeenCalledWith(
    "flows",
    expect.objectContaining({
      occurrenceId: "2".repeat(32),
      activityId: "review",
    }),
  );
  await waitFor(async () =>
    expect(
      (
        await axe.run(rendered.container, {
          rules: { "color-contrast": { enabled: false } },
        })
      ).violations,
    ).toEqual([]),
  );
});

it("continues from an assigned blocked activity to the next Ready activity", async () => {
  const calls: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      calls.push(body.program.arguments);
      const continued = Boolean(body.program.arguments.afterOccurrenceId);
      return new Response(
        JSON.stringify({
          result: {
            items: continued
              ? [
                  {
                    occurrenceId: "2".repeat(32),
                    activityId: "review",
                    name: "Review",
                    flowId: "close",
                  },
                ]
              : [],
            blockedItems: continued
              ? []
              : [
                  {
                    occurrenceId: "1".repeat(32),
                    activityId: "prepare",
                    name: "Prepare",
                    flowId: "close",
                    reason: "SelectionMetadataChanged",
                  },
                ],
            nextCursor: continued
              ? null
              : {
                  afterOccurrenceId: "1".repeat(32),
                  afterActivityId: "prepare",
                },
          },
        }),
      );
    }),
  );

  const result = await readCompleteWorkflowWorklist(scope);
  expect(result.items.map((item) => item.name)).toEqual(["Review"]);
  expect(result.blockedItems.map((item) => [item.name, item.reason])).toEqual([
    ["Prepare", "SelectionMetadataChanged"],
  ]);
  expect(calls).toEqual([
    { limit: 100, includeBlocked: true },
    {
      limit: 100,
      includeBlocked: true,
      afterOccurrenceId: "1".repeat(32),
      afterActivityId: "prepare",
    },
  ]);
});

it("shows blocked work alongside Ready activities and opens its exact history", async () => {
  const open = vi.fn();
  const blocked = {
    occurrenceId: "stale",
    activityId: "prepare",
    name: "Prepare old plan",
    flowId: "close",
    reason: "SelectionMetadataChanged",
  };
  const ready = {
    occurrenceId: "current",
    activityId: "review",
    name: "Review new plan",
    flowId: "current",
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async (url) =>
        new Response(
          JSON.stringify(
            String(url) === "/api/tasks"
              ? { tasks: [], hasMore: false }
              : {
                  result: {
                    items: [ready],
                    blockedItems: [blocked],
                    nextCursor: null,
                  },
                },
          ),
        ),
    ),
  );

  render(
    <MyWork
      app={{ ...scope, name: "Plan", status: "Active" }}
      catalog={workCatalog}
      open={open}
    />,
  );
  expect(await screen.findByText("Review new plan")).toBeVisible();
  const card = screen.getByText("Prepare old plan").closest("article");
  expect(card).toHaveTextContent(
    "The model changed after this workflow was published.",
  );
  fireEvent.click(within(card!).getByRole("button", { name: /Open activity/ }));
  expect(open).toHaveBeenCalledWith("flows", {
    ...scope,
    occurrenceId: "stale",
    activityId: "prepare",
  });
});

it("rejects duplicate workflow rows and malformed continuation cursors", async () => {
  const row = {
    occurrenceId: "1".repeat(32),
    activityId: "prepare",
    name: "Prepare",
    flowId: "close",
    version: 1,
  };
  let calls = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      calls += 1;
      return new Response(
        JSON.stringify({
          result: {
            items: [row],
            nextCursor:
              calls === 1
                ? {
                    afterOccurrenceId: row.occurrenceId,
                    afterActivityId: row.activityId,
                  }
                : null,
          },
        }),
      );
    }),
  );
  await expect(readCompleteWorkflowWorklist(scope)).rejects.toThrow(
    "Workflow worklist continuation repeated a row.",
  );

  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            result: {
              items: [row],
              nextCursor: {
                afterOccurrenceId: row.occurrenceId,
                afterActivityId: "",
              },
            },
          }),
        ),
    ),
  );
  await expect(readCompleteWorkflowWorklist(scope)).rejects.toThrow(
    "Workflow worklist cursor is invalid.",
  );
});

it("consumes three descending durable-task pages and rejects repeated cursors", async () => {
  let calls = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls += 1;
      const body = JSON.parse(String(init?.body));
      expect(body.afterSequence).toBe([0, 80, 40][calls - 1]);
      return new Response(
        JSON.stringify({
          tasks: [
            {
              taskId: `task-${calls}`,
              sourceFamily: "ApplicationWorkflowActivity",
              sourceId: `${"1".repeat(32)}/activity-${calls}`,
              status: "Waiting",
            },
          ],
          nextSequence: [80, 40, 10][calls - 1],
          hasMore: calls < 3,
        }),
      );
    }),
  );
  expect(
    (await readCompleteWaitingTasks(scope)).map((task) => task.taskId),
  ).toEqual(["task-1", "task-2", "task-3"]);

  calls = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({ tasks: [], nextSequence: 8, hasMore: true }),
        ),
    ),
  );
  await expect(readCompleteWaitingTasks(scope)).rejects.toThrow(
    "Task worklist continuation is invalid.",
  );
});
