import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { OwnedJobActivity } from "./OwnedJobActivity";
import { ViewMemoryProvider } from "./view-memory";
import type { ApplicationCatalog } from "./types";

const fixture = vi.hoisted(() => ({ published: false }));
vi.mock("./TaskJob", async (original) => ({
  ...(await original<typeof import("./TaskJob")>()),
  TaskJob: ({ onChanged }: { onChanged: () => void }) => (
    <button
      onClick={() => {
        fixture.published = true;
        onChanged();
      }}
    >
      Observe completed detail
    </button>
  ),
}));
const app = {
  workspaceId: "ws",
  applicationId: "app",
  name: "Plan",
  status: "active",
};
const catalog = {
  ownedJobOperations: ["list", "read"],
  applicationAccess: {},
  revisions: { metadata: 1, data: 1, policy: 1, security: 1, commit: 1 },
} as ApplicationCatalog;
const row = (sequence: number, status = "ready") => ({
  sequence,
  job_id: sequence.toString(16).padStart(32, "0"),
  function_name: "facts.numeric.batch",
  status,
  cell_count: 1,
  created_at: "2026-12-06T10:00:00Z",
  updated_at: "2026-12-06T10:00:00Z",
});
const page = <T extends ReturnType<typeof row>>(
  jobs: T[],
  hasMore = false,
  cursor = 0,
) => ({
  jobs,
  hasMore,
  nextSequence: jobs.at(-1)?.sequence ?? cursor,
});
const target = (account: string, members = [account]) => ({
  dimensionCount: 3,
  dimensions: [
    { dimensionId: "Account", memberCount: members.length, memberIds: members },
    { dimensionId: "Entity", memberCount: 1, memberIds: ["North"] },
    { dimensionId: "Year", memberCount: 1, memberIds: ["FY2027"] },
  ],
});

it("compares changing targets and shows shared selections once without detail reads", async () => {
  const fetch = vi.fn(async () =>
    Response.json(
      page([
        { ...row(102, "published"), target_summary: target("Revenue") },
        { ...row(101, "published"), target_summary: target("Costs") },
      ]),
    ),
  );
  vi.stubGlobal("fetch", fetch);
  render(<OwnedJobActivity app={app} catalog={catalog} />);
  const revenue = await screen.findByRole("button", {
    name: "Open 1 cell #102 — Account: Revenue",
  });
  const common = screen.getByRole("group", {
    name: "Shared targets on this page",
  });
  expect(within(common).getByText("FY2027")).toBeVisible();
  expect(within(common).getByText("North")).toBeVisible();
  expect(screen.getByRole("columnheader", { name: "Account" })).toBeVisible();
  expect(
    screen.queryByRole("columnheader", { name: "Year" }),
  ).not.toBeInTheDocument();
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith("/api/jobs", expect.anything());
  fireEvent.click(revenue);
  fireEvent.click(screen.getByRole("button", { name: "Close data change" }));
  expect(revenue).toHaveFocus();
});

it("does not present identical multi-member summaries as a shared single selection", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json(
        page([
          {
            ...row(102, "published"),
            cell_count: 2,
            target_summary: target("Costs", ["Costs", "Revenue"]),
          },
          {
            ...row(101, "published"),
            cell_count: 2,
            target_summary: target("Costs", ["Costs", "Revenue"]),
          },
        ]),
      ),
    ),
  );
  render(<OwnedJobActivity app={app} catalog={catalog} />);
  await screen.findByRole("button", {
    name: "Open 2 cells #102 — Account: Costs, Revenue",
  });
  expect(screen.getByRole("columnheader", { name: "Account" })).toBeVisible();
  expect(
    within(
      screen.getByRole("group", { name: "Shared targets on this page" }),
    ).queryByText("Account"),
  ).not.toBeInTheDocument();
});

it("removes target context when a later response has inconsistent member counts", async () => {
  let malformed = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json(
        page([
          {
            ...row(102, "published"),
            target_summary: {
              dimensionCount: 1,
              dimensions: [
                {
                  dimensionId: "Account",
                  memberCount: malformed ? 4 : 1,
                  memberIds: ["Revenue"],
                },
              ],
            },
          },
        ]),
      ),
    ),
  );
  render(<OwnedJobActivity app={app} catalog={catalog} />);
  await screen.findByRole("button", {
    name: "Open 1 cell #102 — Account: Revenue",
  });
  malformed = true;
  fireEvent.click(screen.getByRole("button", { name: "Refresh activity" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "targets could not be read",
  );
  expect(
    screen.queryByRole("region", { name: "Data change records" }),
  ).not.toBeInTheDocument();
  expect(screen.queryByText("Revenue")).not.toBeInTheDocument();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fixture.published = false;
});

it("observes list-only completion without a manual refresh or detail", async () => {
  vi.useFakeTimers();
  const fetch = vi.fn(async () =>
    Response.json(page([row(101, fixture.published ? "published" : "ready")])),
  );
  vi.stubGlobal("fetch", fetch);
  await act(async () => {
    render(<OwnedJobActivity app={app} catalog={catalog} />);
  });
  expect(screen.getByText("Waiting")).toBeVisible();
  const open = screen.getByRole("button", { name: "Open 1 cell #101" });
  open.focus();
  fixture.published = true;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  expect(screen.getByText("Succeeded")).toBeVisible();
  expect(open).toHaveFocus();
  expect(screen.queryByText("Reading activity…")).not.toBeInTheDocument();
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("keeps the older history location when a selected change completes", async () => {
  let finishPublished: (() => void) | undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input, init) => {
      const { beforeSequence } = JSON.parse(String(init.body));
      if (beforeSequence === 101 && fixture.published)
        return new Promise<Response>((resolve) => {
          finishPublished = () =>
            resolve(Response.json(page([row(100, "published")])));
        });
      return Response.json(
        beforeSequence === 101
          ? page([row(100, fixture.published ? "published" : "ready")])
          : page([row(101, "cancelled")], true),
      );
    }),
  );
  render(<OwnedJobActivity app={app} catalog={catalog} />);
  await screen.findByRole("button", { name: "Open 1 cell #101" });
  fireEvent.click(
    screen.getByRole("button", {
      name: /^(Show older changes|Older changes)$/,
    }),
  );
  const open = await screen.findByRole("button", { name: "Open 1 cell #100" });
  fireEvent.click(open);
  fireEvent.click(
    screen.getByRole("button", { name: "Observe completed detail" }),
  );
  try {
    await waitFor(() => expect(finishPublished).toBeTypeOf("function"));
    expect(screen.queryByText("Reading activity…")).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Open 1 cell #100" }),
    ).toBeVisible();
  } finally {
    if (finishPublished) await act(async () => finishPublished?.());
  }
  expect(
    screen.getByRole("button", { name: "Open 1 cell #100" }),
  ).toBeVisible();
  expect(
    await within(
      screen.getByRole("region", { name: "Data change records" }),
    ).findByText("Succeeded"),
  ).toBeVisible();
});

it("keeps new submissions outside quiet updates and stops after terminal rows", async () => {
  vi.useFakeTimers();
  const cursors: number[] = [];
  let newest = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const { beforeSequence } = JSON.parse(String(init.body));
      cursors.push(beforeSequence);
      return Response.json(
        page([
          ...(newest && !beforeSequence ? [row(102, "cancelled")] : []),
          row(101, fixture.published ? "published" : "ready"),
        ]),
      );
    }),
  );
  await act(async () => {
    render(<OwnedJobActivity app={app} catalog={catalog} />);
  });
  newest = true;
  fixture.published = true;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  expect(cursors).toEqual([0, 102]);
  expect(
    screen.queryByRole("button", { name: "Open 1 cell #102" }),
  ).not.toBeInTheDocument();
  expect(
    screen.getByRole("status", { name: "Data change updates" }),
  ).toHaveTextContent("Change #101: Succeeded.");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(20000);
  });
  expect(cursors).toEqual([0, 102]);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Refresh activity" }));
  });
  expect(cursors).toEqual([0, 102, 0]);
  expect(
    screen.getByRole("button", { name: "Open 1 cell #102" }),
  ).toBeVisible();
});

it.each([403, 503])(
  "clears failed reads, stops observation and explicitly recovers the same older page (%s)",
  async (status) => {
    vi.useFakeTimers();
    let refused = false;
    const cursors: number[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init) => {
        const { beforeSequence } = JSON.parse(String(init.body));
        cursors.push(beforeSequence);
        if (refused)
          return Response.json({ error: "Activity unavailable" }, { status });
        return Response.json(
          beforeSequence === 101
            ? page([row(100)])
            : page([row(101, "cancelled")], true),
        );
      }),
    );
    await act(async () => {
      render(<OwnedJobActivity app={app} catalog={catalog} />);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Older changes" }));
    });
    fireEvent.click(screen.getByRole("button", { name: "Open 1 cell #100" }));
    refused = true;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(screen.getByRole("alert")).toHaveTextContent("Activity unavailable");
    expect(
      screen.queryByRole("region", { name: "Data change records" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    expect(
      screen.getByRole("status", { name: "Data change updates" }),
    ).toBeEmptyDOMElement();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20000);
    });
    expect(cursors).toEqual([0, 101, 101]);
    refused = false;
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Refresh activity" }));
    });
    expect(cursors).toEqual([0, 101, 101, 101]);
    expect(
      screen.getByRole("button", { name: "Open 1 cell #100" }),
    ).toBeVisible();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(cursors).toEqual([0, 101, 101, 101, 101]);
  },
);

it("pauses hidden reads, avoids overlap and retires a late read on navigation", async () => {
  vi.useFakeTimers();
  let hidden = true;
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  let finish: ((response: Response) => void) | undefined;
  let signal: AbortSignal | undefined;
  const cursors: number[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const { beforeSequence } = JSON.parse(String(init.body));
      cursors.push(beforeSequence);
      if (beforeSequence === 102) {
        signal = init.signal;
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      }
      return Response.json(
        beforeSequence === 101
          ? page([row(100, "cancelled")])
          : page([row(101)], true),
      );
    }),
  );
  await act(async () => {
    render(<OwnedJobActivity app={app} catalog={catalog} />);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10000);
  });
  expect(cursors).toEqual([0]);
  hidden = false;
  fireEvent(document, new Event("visibilitychange"));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15000);
  });
  expect(cursors).toEqual([0, 102]);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Older changes" }));
  });
  expect(signal?.aborted).toBe(true);
  await act(async () => {
    finish!(Response.json(page([row(101, "published")], true)));
  });
  expect(
    screen.getByRole("button", { name: "Open 1 cell #100" }),
  ).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "Open 1 cell #101" }),
  ).not.toBeInTheDocument();
  expect(cursors).toEqual([0, 102, 101]);
});

it("returns focus if current visibility removes its row without claiming completion", async () => {
  vi.useFakeTimers();
  let absent = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const { beforeSequence } = JSON.parse(String(init.body));
      return Response.json(
        page(absent ? [] : [row(101)], false, beforeSequence),
      );
    }),
  );
  await act(async () => {
    render(<OwnedJobActivity app={app} catalog={catalog} />);
  });
  screen.getByRole("button", { name: "Open 1 cell #101" }).focus();
  absent = true;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  expect(
    screen.getByRole("button", { name: "Refresh activity" }),
  ).toHaveFocus();
  expect(
    screen.getByRole("status", { name: "Data change updates" }),
  ).toHaveTextContent("No data changes are available on this page.");
  expect(screen.queryByText(/Succeeded/)).not.toBeInTheDocument();
});

it.each(["Newer changes", "Latest changes"])(
  "preserves keyboard orientation after %s",
  async (control) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init) => {
        const { beforeSequence } = JSON.parse(String(init.body));
        return Response.json(
          beforeSequence === 101
            ? page([row(100, "cancelled")])
            : page([row(101, "cancelled")], true),
        );
      }),
    );
    render(<OwnedJobActivity app={app} catalog={catalog} />);
    await screen.findByRole("button", { name: "Open 1 cell #101" });
    fireEvent.click(screen.getByRole("button", { name: "Older changes" }));
    await screen.findByRole("button", { name: "Open 1 cell #100" });
    const button = screen.getByRole("button", { name: control });
    button.focus();
    fireEvent.click(button);
    await screen.findByRole("button", { name: "Open 1 cell #101" });
    expect(
      screen.getByRole("button", {
        name: control === "Latest changes" ? "Refresh activity" : control,
      }),
    ).toHaveFocus();
  },
);

it("returns to the same older page through a fresh read without retaining prior job results", async () => {
  const cursors: number[] = [];
  let completed = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const { beforeSequence } = JSON.parse(String(init.body));
      cursors.push(beforeSequence);
      return Response.json(
        page(
          [row(beforeSequence ? 100 : 101, completed ? "published" : "failed")],
          !beforeSequence,
        ),
      );
    }),
  );
  const tree = (visible: boolean, identity = "alice", currentApp = app) => (
    <ViewMemoryProvider identity={identity}>
      {visible && <OwnedJobActivity app={currentApp} catalog={catalog} />}
    </ViewMemoryProvider>
  );
  const rendered = render(tree(true));
  await screen.findByRole("button", { name: "Open 1 cell #101" });
  fireEvent.click(screen.getByRole("button", { name: "Older changes" }));
  await screen.findByRole("button", { name: "Open 1 cell #100" });
  rendered.rerender(tree(false));
  completed = true;
  rendered.rerender(tree(true));
  await screen.findByRole("button", { name: "Open 1 cell #100" });
  expect(cursors).toEqual([0, 101, 101]);
  expect(
    screen.getByRole("region", { name: "Data change records" }),
  ).toHaveTextContent("Succeeded");
  fireEvent.click(screen.getByRole("button", { name: "Newer changes" }));
  await screen.findByRole("button", { name: "Open 1 cell #101" });
  fireEvent.click(screen.getByRole("button", { name: "Older changes" }));
  await screen.findByRole("button", { name: "Open 1 cell #100" });
  rendered.rerender(tree(false));
  rendered.rerender(
    tree(true, "alice", { ...app, applicationId: "different" }),
  );
  await screen.findByRole("button", { name: "Open 1 cell #101" });
  expect(cursors.at(-1)).toBe(0);
  rendered.rerender(tree(false, "bob"));
  rendered.rerender(tree(true, "bob"));
  await screen.findByRole("button", { name: "Open 1 cell #101" });
  expect(cursors.at(-1)).toBe(0);
});

it("returns a restored result to its current original row after navigation", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(page([row(20, "published")]))),
  );
  const tree = (visible: boolean) => (
    <ViewMemoryProvider identity="alice">
      {visible && (
        <OwnedJobActivity
          app={app}
          catalog={catalog}
          targetTaskId={row(20).job_id}
        />
      )}
    </ViewMemoryProvider>
  );
  const rendered = render(tree(true));
  await screen.findByRole("button", { name: "Open 1 cell #20" });
  rendered.rerender(tree(false));
  rendered.rerender(tree(true));
  const original = await screen.findByRole("button", {
    name: "Open 1 cell #20",
  });
  fireEvent.click(screen.getByRole("button", { name: "Close data change" }));
  await waitFor(() => expect(original).toHaveFocus());
});

it("returns a route-selected result to its own row instead of the previously clicked row", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json(page([row(30, "published"), row(20, "published")])),
    ),
  );
  const tree = (target?: string) => (
    <OwnedJobActivity app={app} catalog={catalog} targetTaskId={target} />
  );
  const rendered = render(tree());
  fireEvent.click(
    await screen.findByRole("button", { name: "Open 1 cell #30" }),
  );
  rendered.rerender(tree(row(20).job_id));
  await screen.findByRole("heading", { name: "Change #20" });
  fireEvent.click(screen.getByRole("button", { name: "Close data change" }));
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Open 1 cell #20" }),
    ).toHaveFocus(),
  );
});

it("uses a usable list control when the route-selected row is unavailable or cannot be opened", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(page([row(30, "published")]))),
  );
  const rendered = render(<OwnedJobActivity app={app} catalog={catalog} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Open 1 cell #30" }),
  );
  rendered.rerender(
    <OwnedJobActivity
      app={app}
      catalog={catalog}
      targetTaskId={row(20).job_id}
    />,
  );
  await waitFor(() =>
    expect(screen.getByRole("heading", { name: "Data change" })).toBeVisible(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Close data change" }));
  expect(
    screen.getByRole("button", { name: "Refresh activity" }),
  ).toHaveFocus();
  rendered.rerender(
    <OwnedJobActivity
      app={app}
      catalog={{ ...catalog, ownedJobOperations: ["list"] }}
      targetTaskId={row(30).job_id}
    />,
  );
  await screen.findByRole("heading", { name: "Change #30" });
  expect(
    screen.getByRole("button", { name: "Open 1 cell #30" }),
  ).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Close data change" }));
  expect(
    screen.getByRole("button", { name: "Refresh activity" }),
  ).toHaveFocus();
});
