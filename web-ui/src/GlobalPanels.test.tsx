import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { GlobalSearch, Notifications } from "./GlobalPanels";
import type { ApplicationCatalog } from "./types";

afterEach(() => vi.unstubAllGlobals());

it("opens function contracts beyond the first page, resets narrowed results and removes withdrawn access", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const catalog: ApplicationCatalog = {
    applicationAccess: { role: "Reader", workspaceAdministrator: false },
    enabledCapabilities: [],
    revisions: { metadata: 1, data: 1, policy: 1, security: 1, commit: 1 },
    functions: Object.fromEntries(
      Array.from({ length: 15 }, (_, index) => [
        `source.evidence.record${String(index).padStart(2, "0")}.read`,
        {
          result: `Published result ${index}`,
          programSchema: { type: "object", title: `Schema ${index}` },
        },
      ]),
    ),
  };
  const props = {
    open: true,
    close: vi.fn(),
    applications: [],
    targets: [],
    catalog,
    go: vi.fn(),
    chooseApplication: vi.fn(),
  };
  const view = render(<GlobalSearch {...props} />);
  const query = screen.getByRole("textbox");
  fireEvent.change(query, { target: { value: "source evidence" } });
  expect(
    screen.queryByText("source.evidence.record14.read"),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Next functions" }));
  expect(
    screen.getByText("source.evidence.record12.read").closest("summary"),
  ).toHaveFocus();
  expect(screen.getByRole("button", { name: "Next functions" })).toBeDisabled();
  const entry = screen
    .getByText("source.evidence.record14.read")
    .closest("details")!;
  entry.open = true;
  fireEvent(entry, new Event("toggle"));
  expect(await screen.findByText("Published result 14")).toBeVisible();
  fireEvent.change(query, { target: { value: "record14" } });
  expect(screen.getByText("source.evidence.record14.read")).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "Next functions" }),
  ).not.toBeInTheDocument();
  view.rerender(
    <GlobalSearch {...props} catalog={{ ...catalog, functions: {} }} />,
  );
  expect(
    screen.queryByText("source.evidence.record14.read"),
  ).not.toBeInTheDocument();
  expect(screen.queryByText("Published result 14")).not.toBeInTheDocument();
  expect(
    screen.getByText("No accessible result matches your search."),
  ).toBeVisible();
  expect(fetch).not.toHaveBeenCalled();
  expect(props.go).not.toHaveBeenCalled();
});

it("searches only accessible applications, destinations and authorized functions", () => {
  const go = vi.fn();
  render(
    <GlobalSearch
      open
      close={() => undefined}
      applications={[
        {
          workspaceId: "ws",
          applicationId: "plan",
          name: "FP&A Plan",
          status: "Active",
        },
      ]}
      selectedApplication={{
        workspaceId: "ws",
        applicationId: "plan",
        name: "FP&A Plan",
        status: "Active",
      }}
      targets={[
        { id: "analyze", label: "Analyze", keywords: ["data", "cube"] },
      ]}
      catalog={{
        applicationAccess: { role: "Reader", workspaceAdministrator: false },
        enabledCapabilities: [],
        functions: { "facts.cube.scan": {} },
        revisions: { metadata: 1, data: 1, policy: 1, security: 1, commit: 1 },
      }}
      go={go}
      chooseApplication={() => undefined}
    />,
  );
  expect(screen.getByRole("button", { name: /Analyze/ })).toBeVisible();
  expect(screen.getByRole("button", { name: /FP&A Plan/ })).toHaveTextContent(
    "ws",
  );
  fireEvent.change(
    screen.getByPlaceholderText(
      "Search applications, pages or authorized functions",
    ),
    { target: { value: "cube" } },
  );
  expect(screen.getByText("facts.cube.scan")).toBeInTheDocument();
  expect(screen.queryByText("facts.numeric.batch")).not.toBeInTheDocument();
  fireEvent.change(
    screen.getByPlaceholderText(
      "Search applications, pages or authorized functions",
    ),
    { target: { value: "data Analyze" } },
  );
  fireEvent.click(screen.getByRole("button", { name: /Analyze/ }));
  expect(go).toHaveBeenCalledWith("analyze");
});

it("distinguishes identical application names and selects their original discovery index", () => {
  const chooseApplication = vi.fn();
  render(
    <GlobalSearch
      open
      close={() => undefined}
      selectedApplication={undefined}
      applications={[
        {
          workspaceId: "corporate",
          workspaceName: "Corporate planning",
          applicationId: "forecast-a",
          name: "Forecast",
          status: "Active",
        },
        {
          workspaceId: "corporate",
          workspaceName: "Corporate planning",
          applicationId: "forecast-b",
          name: "Forecast",
          status: "Active",
        },
        {
          workspaceId: "regional",
          workspaceName: "Regional finance",
          applicationId: "regional-forecast",
          name: "Forecast",
          status: "Active",
        },
      ]}
      targets={[]}
      catalog={null}
      go={() => undefined}
      chooseApplication={chooseApplication}
    />,
  );
  expect(screen.getByRole("button", { name: /forecast-a/ })).toBeVisible();
  expect(screen.getByRole("button", { name: /forecast-b/ })).toBeVisible();
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "Regional Forecast" },
  });
  const result = screen.getByRole("button", {
    name: /Forecast Regional finance/,
  });
  fireEvent.click(result);
  expect(chooseApplication).toHaveBeenCalledExactlyOnceWith(2);
});

it("derives notifications from the existing durable task list", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body))).toEqual({
        workspaceId: "ws",
        applicationId: "app",
        afterSequence: 0,
        limit: 100,
        attentionOnly: true,
        includeCalculationSteps: false,
      });
      return new Response(
        JSON.stringify({
          tasks: [
            {
              taskId: "task-1",
              function: "python.program.build",
              sourceFamily: "PythonBuild",
              status: "Failed",
              progressState: "attention",
              sequence: 1,
            },
          ],
          nextSequence: 1,
          hasMore: false,
        }),
      );
    }),
  );
  const goMonitor = vi.fn();
  render(
    <Notifications
      open
      close={() => undefined}
      app={{
        workspaceId: "ws",
        applicationId: "app",
        name: "Plan",
        status: "Active",
      }}
      goMonitor={goMonitor}
    />,
  );
  await waitFor(() =>
    expect(screen.getByText("Build Python source")).toBeInTheDocument(),
  );
  expect(screen.getByText("Failed")).toBeInTheDocument();
  expect(screen.getByText("Work needing attention")).toBeInTheDocument();
  expect(screen.queryByText("task-1")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Build Python source" }));
  expect(goMonitor).toHaveBeenCalledExactlyOnceWith("task-1");
});

it("moves into notifications and dismisses the nonmodal panel when focus returns to work", () => {
  const close = vi.fn();
  render(
    <>
      <button>Outside work</button>
      <Notifications open close={close} goMonitor={() => undefined} />
    </>,
  );
  expect(
    screen.getByRole("button", { name: "Close notifications" }),
  ).toHaveFocus();
  fireEvent.keyDown(window, { key: "Tab" });
  screen.getByRole("button", { name: "Outside work" }).focus();
  expect(close).toHaveBeenCalledOnce();
  expect(screen.getByRole("button", { name: "Outside work" })).toHaveFocus();
});

it("hides the previous application's notifications immediately and ignores its late responses", async () => {
  const requests: Array<{
    resolve: (response: Response) => void;
    signal?: AbortSignal | null;
  }> = [];
  const toast = (subject: string) =>
    Response.json({
      tasks: [
        {
          taskId: subject,
          sequence: 3,
          function: subject,
          status: "Interrupted",
          progressState: "attention",
          sourceFamily: "Job",
        },
      ],
      nextSequence: 3,
      hasMore: false,
    });
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((resolve) =>
          requests.push({ resolve, signal: init?.signal }),
        ),
    ),
  );
  const panel = (applicationId?: string) => (
    <Notifications
      open
      close={() => undefined}
      goMonitor={() => undefined}
      app={
        applicationId
          ? {
              workspaceId: "ws",
              applicationId,
              name: applicationId,
              status: "Active",
            }
          : undefined
      }
    />
  );
  const view = render(panel("alpha"));
  await act(async () => requests[0].resolve(toast("alpha task")));
  expect(screen.getByText("alpha task")).toBeVisible();

  view.rerender(panel("beta"));
  expect(screen.queryByText("alpha task")).toBeNull();
  expect(screen.getByRole("status")).toHaveTextContent("Reading task status");
  expect(screen.queryByText("No task currently needs attention")).toBeNull();
  view.rerender(panel());
  expect(requests[1].signal?.aborted).toBe(true);
  expect(screen.queryByRole("button", { name: /Open Monitor/ })).toBeNull();
  await act(async () => requests[1].resolve(toast("beta task")));
  expect(screen.queryByText("beta task")).toBeNull();
  expect(
    screen.getByText("Choose an application to see its notifications."),
  ).toBeVisible();

  view.rerender(panel("gamma"));
  await act(async () =>
    requests[2].resolve(
      Response.json({ tasks: [], nextSequence: 0, hasMore: false }),
    ),
  );
  expect(screen.getByText("No task currently needs attention")).toBeVisible();
});

it("opens an exact nested destination instead of dropping its local section", () => {
  const go = vi.fn();
  render(
    <GlobalSearch
      open
      close={() => undefined}
      applications={[]}
      targets={[
        {
          id: "metadata",
          label: "Model · Attributes",
          focus: {
            metadataSection: "attributes",
            dimensionId: "Entity",
            hierarchyId: "Legal",
          },
        },
      ]}
      catalog={null}
      go={go}
      chooseApplication={() => undefined}
    />,
  );
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "Attributes" },
  });
  fireEvent.click(screen.getByRole("button", { name: /Model · Attributes/ }));
  expect(go).toHaveBeenCalledExactlyOnceWith("metadata", {
    metadataSection: "attributes",
    dimensionId: "Entity",
    hierarchyId: "Legal",
  });
});
