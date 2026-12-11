import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Overview } from "./App";
import type { ApplicationCatalog, ApplicationSummary } from "./types";

const app: ApplicationSummary = {
  workspaceId: "ws",
  applicationId: "forecast",
  name: "Forecast",
  status: "Active",
};
const catalog: ApplicationCatalog = {
  applicationAccess: {
    role: "Planner",
    authorizationModel: "group_assignments",
    workspaceAdministrator: false,
  },
  enabledCapabilities: [],
  functions: { "application.workflow.worklist": {} },
  revisions: { metadata: 1, data: 1, policy: 1, security: 1, commit: 1 },
};
const row = (index: number) => ({
  occurrenceId: `run-${index}`,
  activityId: "review",
  flowId: "quarterly-forecast",
  flowName: "Quarterly forecast",
  name: "Review regional forecast",
  occurrenceStartedAt: `2026-11-${String(index + 1).padStart(2, "0")}T10:00:00Z`,
});
const reply = (result: unknown) => new Response(JSON.stringify({ result }));
afterEach(() => vi.unstubAllGlobals());

it("opens an exact assigned activity from a bounded preview without reading the continuation or executing work", async () => {
  const fetch = vi.fn(async () =>
    reply({
      items: Array.from({ length: 8 }, (_, i) => row(i)),
      nextCursor: { afterOccurrenceId: "run-7", afterActivityId: "review" },
    }),
  );
  vi.stubGlobal("fetch", fetch);
  const openWork = vi.fn();
  render(
    <Overview app={app} catalog={catalog} go={vi.fn()} openWork={openWork} />,
  );
  await screen.findByText("Showing 4 of 8+ ready activities.");
  const work = screen.getByRole("region", { name: "Ready for you" });
  const links = within(work).getAllByRole("button", {
    name: "Review regional forecast",
  });
  expect(links).toHaveLength(4);
  expect(within(work).getAllByText("Quarterly forecast")).toHaveLength(4);
  expect(
    new Set(
      within(work)
        .getAllByText(/^Started /)
        .map((item) => item.textContent),
    ).size,
  ).toBe(4);
  fireEvent.click(links[2]);
  expect(openWork).toHaveBeenCalledExactlyOnceWith("run-2", "review");
  expect(fetch).toHaveBeenCalledTimes(1);
  const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe("/api/read");
  expect(JSON.parse(String(init.body))).toMatchObject({
    workspaceId: "ws",
    applicationId: "forecast",
    program: {
      function: "application.workflow.worklist",
      arguments: { limit: 100 },
    },
  });
});

it.each([
  { items: [row(0)], nextCursor: "invalid" },
  { items: [row(0), row(0)] },
  { items: [{ ...row(0), occurrenceStartedAt: "yesterday" }] },
])(
  "withdraws invalid work rather than presenting a clickable or empty queue: %j",
  async (result) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => reply(result)),
    );
    render(
      <Overview app={app} catalog={catalog} go={vi.fn()} openWork={vi.fn()} />,
    );
    await screen.findByText(
      "Assigned work could not be loaded. Open My Work to retry.",
    );
    expect(
      screen.queryByRole("button", {
        name: "Review regional forecast",
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("No activities are ready for you."),
    ).not.toBeInTheDocument();
    expect(screen.getByLabelText("Ready activity count")).toHaveTextContent(
      "—",
    );
  },
);

it("does not show an earlier application's work after a delayed response", async () => {
  let finish!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  const fetch = vi.fn((_url: unknown, init?: RequestInit) =>
    JSON.parse(String(init?.body)).applicationId === "forecast"
      ? pending
      : Promise.resolve(
          reply({ items: [{ ...row(1), name: "Review capital plan" }] }),
        ),
  );
  vi.stubGlobal("fetch", fetch);
  const { rerender } = render(
    <Overview app={app} catalog={catalog} go={vi.fn()} />,
  );
  expect(screen.getByText("Loading assigned work…")).toBeVisible();
  rerender(
    <Overview
      app={{ ...app, applicationId: "capital", name: "Capital" }}
      catalog={catalog}
      go={vi.fn()}
    />,
  );
  await screen.findByRole("button", {
    name: "Review capital plan",
  });
  await act(async () => finish(reply({ items: [row(0)] })));
  expect(
    screen.queryByRole("button", {
      name: "Review regional forecast",
    }),
  ).not.toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Review capital plan" }),
  ).toBeVisible();
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
});

it("shows a neutral empty state only after a successful complete empty read", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => reply({ items: [], nextCursor: null })),
  );
  render(<Overview app={app} catalog={catalog} go={vi.fn()} />);
  await screen.findByText("No activities are ready for you.");
  expect(screen.getByLabelText("Ready activity count")).toHaveTextContent(
    /^0$/,
  );
});

it.each([
  {
    role: "Reader",
    functions: ["facts.cube.resolved.read"],
    expected: ["Data views"],
    absent: ["Work", "Transfers", "Model", "Calculations", "Administration"],
    target: "grid",
  },
  {
    role: "Model author",
    functions: [
      "metadata.dimension.list",
      "metadata.member_list.list",
      "application.rule.list",
    ],
    expected: ["Model", "Calculations"],
    absent: ["Data views", "Work", "Transfers", "Administration"],
    target: "metadata",
  },
  {
    role: "Access administrator",
    functions: ["security.application.authorization.read"],
    expected: ["Administration"],
    absent: ["Data views", "Work", "Transfers", "Model", "Calculations"],
    target: "security",
  },
])(
  "shows $role only the application areas admitted by the current catalogue",
  ({ role, functions, expected, absent, target }) => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const go = vi.fn();
    render(
      <Overview
        home
        app={app}
        catalog={{
          ...catalog,
          applicationAccess: { ...catalog.applicationAccess, role },
          functions: Object.fromEntries(functions.map((name) => [name, {}])),
        }}
        go={go}
      />,
    );
    const areas = screen.getByRole("region", { name: "Application areas" });
    for (const label of expected)
      expect(
        within(areas).getByRole("button", { name: new RegExp(`^${label} `) }),
      ).toBeVisible();
    for (const label of absent)
      expect(
        within(areas).queryByRole("button", { name: new RegExp(`^${label} `) }),
      ).not.toBeInTheDocument();
    fireEvent.click(
      within(areas).getByRole("button", {
        name: new RegExp(`^${expected[0]} `),
      }),
    );
    expect(go).toHaveBeenCalledWith(target, undefined);
    fireEvent.click(
      screen.getByRole("button", { name: "Choose another application" }),
    );
    expect(go).toHaveBeenLastCalledWith("applications");
    expect(fetch).not.toHaveBeenCalled();
  },
);

it("keeps Home scoped to the current application's exact assigned activity", async () => {
  const fetch = vi.fn(async () => reply({ items: [row(3)], nextCursor: null }));
  vi.stubGlobal("fetch", fetch);
  const openWork = vi.fn();
  render(
    <Overview
      home
      app={app}
      catalog={catalog}
      go={vi.fn()}
      openWork={openWork}
    />,
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Review regional forecast" }),
  );
  expect(openWork).toHaveBeenCalledExactlyOnceWith("run-3", "review");
  expect(fetch).toHaveBeenCalledOnce();
  const request = JSON.parse(
    String((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body),
  );
  expect(request).toMatchObject({
    workspaceId: "ws",
    applicationId: "forecast",
    program: { function: "application.workflow.worklist" },
  });
  expect(
    screen.queryByRole("button", { name: "Open application" }),
  ).not.toBeInTheDocument();
});

it("does not advertise a data or operation destination while current access is unavailable", () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  render(
    <Overview
      home
      app={app}
      catalog={null}
      catalogueUnavailable
      go={vi.fn()}
    />,
  );
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Assigned work is unavailable",
  );
  expect(
    screen.queryByRole("button", { name: /Open data views/ }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("region", { name: "Application areas" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("region", { name: "Recent activity" }),
  ).not.toBeInTheDocument();
  expect(fetch).not.toHaveBeenCalled();
});
