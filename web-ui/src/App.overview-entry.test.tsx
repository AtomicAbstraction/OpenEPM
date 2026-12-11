import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Overview } from "./App";
import type { ApplicationCatalog } from "./types";
import { resetBrowserLifecycleForTests } from "./browser-lifecycle";

const app = {
  workspaceId: "ws",
  applicationId: "plan",
  name: "Sales planning",
  status: "Active",
};
function catalog(author = false): ApplicationCatalog {
  return {
    applicationAccess: { role: "Reader", workspaceAdministrator: false },
    enabledCapabilities: [],
    functions: {
      "application.workflow.worklist": {},
      ...(author ? { "metadata.dimension.create": {} } : {}),
    },
    revisions: { metadata: 1, data: 1, policy: 1, security: 1, commit: 1 },
  };
}
const emptyWork = () =>
  Response.json({ result: { items: [], nextCursor: null } });
const emptyActivity = () =>
  Response.json({ tasks: [], hasMore: false, nextSequence: 0 });
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetBrowserLifecycleForTests();
});

it.each([false, true])(
  "uses current authoring capability for model entry, not the role name (author: %s)",
  async (author) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input) =>
        String(input) === "/api/tasks" ? emptyActivity() : emptyWork(),
      ),
    );
    const go = vi.fn();
    render(<Overview app={app} catalog={catalog(author)} go={go} />);
    await screen.findByText("No activities are ready for you.");
    if (author) {
      fireEvent.click(screen.getByRole("button", { name: "Open model →" }));
      expect(go).toHaveBeenLastCalledWith("metadata");
    } else
      expect(
        screen.queryByRole("button", { name: "Open model →" }),
      ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open data views →" }));
    expect(go).toHaveBeenLastCalledWith("grid");
    expect(
      screen.getByRole("region", { name: "Application areas" }),
    ).toBeVisible();
  },
);

it("keeps pending and failed reads distinct from confirmed empty work and activity", async () => {
  let resolveWork!: (response: Response) => void;
  let resolveActivity!: (response: Response) => void;
  const work = new Promise<Response>((resolve) => {
    resolveWork = resolve;
  });
  const activity = new Promise<Response>((resolve) => {
    resolveActivity = resolve;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn((input) => (String(input) === "/api/tasks" ? activity : work)),
  );
  render(<Overview app={app} catalog={catalog(true)} go={vi.fn()} />);
  expect(screen.getByText("Loading assigned work…")).toBeVisible();
  expect(screen.getByText("Loading recent activity…")).toBeVisible();
  expect(screen.getByLabelText("Ready activity count")).toHaveTextContent(
    /^—$/,
  );
  expect(screen.queryByText("Needs attention")).not.toBeInTheDocument();
  await act(async () => {
    resolveWork(emptyWork());
    resolveActivity(
      Response.json({ error: "ACTIVITY_READ_FAILED" }, { status: 400 }),
    );
  });
  expect(
    await screen.findByText("No activities are ready for you."),
  ).toBeVisible();
  expect(screen.getByLabelText("Ready activity count")).toHaveTextContent(
    /^0$/,
  );
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Activity could not be loaded. Open Activity to retry.",
  );
  expect(
    screen.queryByText("No recent activity is visible."),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByText("Within 0 loaded operations."),
  ).not.toBeInTheDocument();
});

it("retains real assigned work, loaded-operation counts and exact destinations", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input) =>
      String(input) === "/api/tasks"
        ? Response.json({
            tasks: [
              {
                taskId: "task-17",
                sequence: 17,
                function: "facts.numeric.batch",
                status: "Running",
                progressState: "inProgress",
              },
            ],
            hasMore: true,
            nextSequence: 17,
          })
        : Response.json({
            result: {
              items: [
                {
                  occurrenceId: "run-7",
                  activityId: "review",
                  name: "Review forecast",
                  flowName: "Forecast",
                  flowId: "forecast",
                },
              ],
              nextCursor: null,
            },
          }),
    ),
  );
  const openWork = vi.fn();
  const openTask = vi.fn();
  render(
    <Overview
      app={app}
      catalog={catalog()}
      go={vi.fn()}
      openWork={openWork}
      openTask={openTask}
    />,
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Review forecast" }),
  );
  expect(openWork).toHaveBeenCalledWith("run-7", "review");
  const activity = screen.getByRole("region", { name: "Recent activity" });
  expect(
    within(activity).getByText("Within 1 loaded operations; more available."),
  ).toBeVisible();
  expect(
    within(activity)
      .getByText("In progress")
      .parentElement?.querySelector("strong"),
  ).toHaveTextContent(/^1$/);
  fireEvent.click(
    within(activity).getByRole("button", { name: "Update numeric data" }),
  );
  expect(openTask).toHaveBeenCalledWith("task-17");
});

it("does not carry old activity or an empty result into a newly selected application", async () => {
  const reads: Array<{
    body: Record<string, unknown>;
    finish: (value: Response) => void;
  }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (_input, init) =>
        new Promise<Response>((finish) =>
          reads.push({ body: JSON.parse(String(init?.body)), finish }),
        ),
    ),
  );
  const value = catalog(true);
  const { rerender } = render(
    <Overview app={app} catalog={value} go={vi.fn()} />,
  );
  const old = reads.slice();
  rerender(
    <Overview
      app={{ ...app, applicationId: "other", name: "Other application" }}
      catalog={value}
      go={vi.fn()}
    />,
  );
  await act(async () => {
    for (const item of old)
      item.finish("program" in item.body ? emptyWork() : emptyActivity());
  });
  expect(screen.getByText("Loading assigned work…")).toBeVisible();
  expect(screen.getByText("Loading recent activity…")).toBeVisible();
  expect(
    screen.queryByText("No activities are ready for you."),
  ).not.toBeInTheDocument();
  expect(screen.getByLabelText("Ready activity count")).toHaveTextContent(
    /^—$/,
  );
});
